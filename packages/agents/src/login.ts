import { RpcError } from "./rpc.ts";
import type { AgentOption, LoginState } from "./types.ts";

/** エージェントへのプローブ結果（設定オプション一覧とログイン状態）。reached はエージェントから応答を得られたかを表す（応答があった結果のみキャッシュする）。 */
export interface AgentProbe {
  options: AgentOption[];
  login: LoginState;
  reached: boolean;
  /** プローブ中に返却されたエラーメッセージ一覧。Studio 内部でクールダウン時間の計算にのみ使用する。 */
  errors?: string[];
}

/**
 * エージェントのログイン状態判定（設定画面やエージェント選択 UI に「ログインが必要です」バッジを表示するために使用）。
 * 明確な根拠がある場合のみ required または ok とし、それ以外は unknown とする。認証情報ファイルや Keychain は直接読み取らない。
 * - ACP: session/new が認証エラー（ACP の auth_required コード -32000、または認証要求を示すメッセージ）で拒否されたら required。
 *   セッション作成に成功しても session/prompt 実行時に初めて認証エラーになる実装があるため unknown とする。
 * - Codex: app-server の account/read を呼び、account が存在すれば ok、account が null かつ requiresOpenaiAuth が true なら required。
 *   レスポンス形式が異なる場合は unknown とする（型は `codex app-server generate-ts` の GetAccountResponse に準拠）。
 * - Claude Code / CLI: プロセス起動やプローブを行わず unknown とする。
 */

/**
 * 認証要求を示すエラーメッセージか判定する（auth_required, Authentication required, Unauthorized, Not logged in, Sign in 等）。
 * author や authors などの無関係な単語にはマッチさせない。
 */
export const isAuthMessage = (message: string): boolean => /\bauth(?![a-z])|authenticat|invalid[ _-]?(?:api[ _-]?key|grant|token)\b|expired[ _-]?token\b|\bHTTP\s*401\b|authori[sz]ation|unauthori[sz]ed|(?<![\w.-])log(?:ged)?[ -]?in(?![\w./-])|sign[ -]?in\b/i.test(message);

/** ACP の session/new 失敗エラーからログイン状態を判定する（成功時は unknown）。 */
export function acpLoginFrom(error: unknown): LoginState {
  if (!(error instanceof RpcError)) return "unknown";
  return error.code === -32000 || isAuthMessage(error.message) ? "required" : "unknown";
}

/** Codex の account/read レスポンスからログイン状態を判定する。 */
export function codexLoginFrom(result: unknown): LoginState {
  if (!result || typeof result !== "object" || !("account" in result)) return "unknown";
  const r = result as { account: unknown; requiresOpenaiAuth?: unknown };
  if (r.account && typeof r.account === "object" && typeof (r.account as { type?: unknown }).type === "string") return "ok";
  if (r.account === null && r.requiresOpenaiAuth === true) return "required";
  return "unknown";
}

/** ログイン状態プローブのタイムアウト時間（ミリ秒）。UI を待たせないよう短めに設定し、超過時は unknown とする。 */
export const LOGIN_PROBE_TIMEOUT = 5_000;

/**
 * エージェントへの追い打ち呼び出しを即座に止めるべき理由の分類。
 * - auth: 未ログイン、セッション期限切れ、API キー無効
 * - subscription: この接続経路でのサブスクリプション利用が拒否された（oauth_org_not_allowed など）
 * - account: アカウントまたは組織の利用制限・規約違反停止
 * - permission: 接続権限の不足
 * - rate_limit: レート制限・利用枠上限（429、usage limit、quota exceeded など）
 */
export type ProviderStopKind = "auth" | "subscription" | "account" | "permission" | "rate_limit";

export interface ProviderStop {
  kind: ProviderStopKind;
  message: string;
}

/** サブスクリプション利用不可・非許可クライアント拒否を示す文か。 */
export const isSubscriptionBlockedMessage = (message: string): boolean =>
  /oauth_org_not_allowed|can'?t use your Claude subscription|subscription is not (?:allowed|permitted|supported)|third[- ]party (?:client|app|application|tool)s? (?:(?:are |is )?(?:not allowed|prohibited|blocked)|now draw from extra usage)|unauthorized[ _-]client/i.test(message);

/** アカウント停止・組織無効化・規約違反制限を示す文か。 */
export const isAccountRestrictedMessage = (message: string): boolean =>
  /\baccount[ _-]?(?:is )?(?:has been )?(?:suspended|disabled|banned|deactivated|terminated|restricted)\b|\borganization[ _-]?(?:has been |is )?(?:disabled|suspended)\b|\bviolation of (?:our )?(?:terms|acceptable use|usage policy)\b|\b(?:usage_policy_violation|terms_of_service_violation)\b/i.test(message);

/** レート制限・利用上限到達を示す文か（日常語との誤一致を避け、制限固有の言い回しだけを拾う）。 */
export const isRateLimitMessage = (message: string): boolean =>
  /\brate[ _-]?limit(?:ed|[ _-]?(?:error|exceeded))?\b|\bresource_exhausted\b|\b(?:credit balance is too low|billing_error)\b|^\s*(?:API )?(?:error\s*:?\s*)?429(?:\s*$|\s*:)|\b(?:HTTP(?:\/\d(?:\.\d)?)?(?:\s+(?:error|status))?|status(?:\s+code)?)\s*[:=]?\s*429\b|\b429\b[\s:.-]*(?:too many|rate|limit|quota)|\btoo many requests\b|\bquota[ _-]?exceeded\b|\busage[ _-]?limit[ _-]?(?:reached|exceeded)\b|\b(?:you['’]?ve|you have) (?:hit|reached) your (?:[\w-]+ ){0,3}limit\b|\bextra usage is required\b|\binsufficient[ _-]quota\b/i.test(message);

/** エラーオブジェクトの既知フィールドのみを停止理由の判定用に抽出する。RPC の data 全体（認証情報やプロンプトを含みうる）は転記しない。 */
export function providerErrorDetail(error: unknown): string {
  const hints = new Set<string>();
  const inspect = (value: unknown, depth: number) => {
    if (!value || typeof value !== "object" || depth > 3) return;
    const v = value as Record<string, unknown>;
    for (const status of [v.httpStatusCode, v.statusCode, v.status, v.code]) {
      if (/^(401|402|403|429)$/.test(String(status))) hints.add("HTTP " + String(status));
    }
    for (const code of [v.code, v.type, v.codexErrorInfo, v.error]) {
      if (typeof code === "string" && /^[\w-]{1,64}$/.test(code) && providerStopReason(code)) hints.add(code);
    }
    const seconds = v.retryAfterSeconds ?? v.retry_after ?? v.retryAfter;
    if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) hints.add("Retry-After: " + Math.ceil(seconds));
    if (typeof v.resetsAt === "number" && v.resetsAt > 0 && v.resetsAt < 1e11) hints.add("resets at " + new Date(v.resetsAt * 1000).toISOString());
    if (depth > 0 && typeof v.message === "string") {
      const kind = providerStopReason(v.message)?.kind;
      // data.message に含まれる非公開の値は転記しない。
      if (kind) hints.add({ account: "account_restricted", subscription: "unauthorized_client", permission: "HTTP 403", rate_limit: "HTTP 429", auth: "Authentication required" }[kind]);
    }
    for (const field of [v.data, v.error, v.codexErrorInfo, v.httpConnectionFailed, v.responseStreamDisconnected, v.responseStreamConnectionFailed, v.responseTooManyFailedAttempts]) inspect(field, depth + 1);
  };
  inspect(error, 0);
  const message = error && typeof error === "object" ? ("message" in error ? String(error.message) : "") : String(error);
  return [...hints, message].filter(Boolean).join(" ");
}

/**
 * レート制限メッセージに含まれる待機時間・リセット時刻（retry after 120s、try again in 15 minutes、resets at 2026-...、resets at 5pm など）から
 * クールダウン時間（ミリ秒）を取り出す。読み取れなければ null。
 */
export function parseRateLimitCooldownMs(detail: string, now = Date.now()): number | null {
  // 週次の上限など、1 時間より先の解除時刻も尊重する。待機は日時比較で、タイマーは作らない。
  const clamp = (ms: number) => Math.min(Number.MAX_SAFE_INTEGER - now, Math.max(1_000, Math.ceil(ms)));
  const header = /\bretry-after\s*:\s*(?:(\d+)\b|(\w{3}, \d{2} \w{3} \d{4} \d\d:\d\d:\d\d GMT))/i.exec(detail);
  if (header) {
    const delay = header[1] ? Number(header[1]) * 1000 : Date.parse(header[2]!) - now;
    if (Number.isFinite(delay) && delay > 0) return clamp(delay);
  }
  const rel = /\b(?:retry|try again|resets?)[\s-]+(?:after|in)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)\b/i.exec(detail);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const mult = unit.startsWith("d") ? 86_400_000 : unit.startsWith("h") ? 3_600_000 : unit.startsWith("m") ? 60_000 : 1_000;
    if (Number.isFinite(n) && n > 0) return clamp(n * mult);
  }
  const iso = /\bresets?(?:[_ ]?at)?[\s:=]+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/i.exec(detail);
  if (iso) {
    const at = Date.parse(iso[1]!);
    if (!Number.isNaN(at) && at > now) return clamp(at - now);
  }
  const clock = /\bresets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(detail);
  if (clock) {
    let hour = Number(clock[1]);
    const minute = clock[2] ? Number(clock[2]) : 0;
    const mer = clock[3]!.toLowerCase();
    if (hour >= 1 && hour <= 12 && minute >= 0 && minute < 60) {
      if (mer === "pm" && hour !== 12) hour += 12;
      if (mer === "am" && hour === 12) hour = 0;
      const d = new Date(now);
      d.setHours(hour, minute, 0, 0);
      let target = d.getTime();
      if (target <= now) target += 24 * 3_600_000;
      return clamp(target - now);
    }
  }
  return null;
}

export const STOP_MESSAGES: Record<ProviderStopKind, string> = {
  account: "AI アカウントまたは組織の利用制限により停止しました。制限解除後に Studio 設定の「エージェント」で再開してください",
  subscription: "この接続ではサブスクリプションを利用できません。契約と認証方法を確認後、Studio 設定の「エージェント」で再開してください",
  permission: "AI サービスがアクセスを拒否しました。利用権限と契約を確認してください",
  rate_limit: "AI の利用上限またはレート制限に達したため停止しました。時間を置いてからもう一度実行してください",
  auth: "AI エージェントの認証に失敗しました。ログイン状態と認証設定を確認してください",
};

/** 失敗、または JSON の代わりに届いた拒否文にだけ使う。通常の回答本文は判定しない。 */
export function providerStopReason(detail: string): ProviderStop | null {
  const trimmed = detail.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  // 上位の自動処理にも同じ分類を返す。原文が長く、拒否理由が表示範囲外でも再試行させない。
  for (const kind of Object.keys(STOP_MESSAGES) as ProviderStopKind[]) {
    if (trimmed.startsWith(STOP_MESSAGES[kind])) return { kind, message: trimmed };
  }
  const kind = isAccountRestrictedMessage(trimmed) ? "account"
    : isSubscriptionBlockedMessage(trimmed) ? "subscription"
    : isRateLimitMessage(trimmed) ? "rate_limit"
    : /\bHTTP\s*(?:402|403)\b|\bpermission_error\b|\b403 Forbidden\b/i.test(trimmed) ? "permission"
    : isAuthMessage(trimmed) ? "auth" : null;
  if (!kind) return null;
  return { kind, message: STOP_MESSAGES[kind] + "（" + trimmed.slice(0, 160) + "）" };
}
