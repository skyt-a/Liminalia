import { CLIENT_VERSION } from "../env.ts";
import { jsonRpc, LATER, RpcError, SAFE_MCP_TOOLS, startLineProcess, withTimeout } from "../rpc.ts";
import { approvalLevel } from "../approval.ts";
import { proposal, shortPath, unifiedToPair, type EditProposal } from "./edit-proposal.ts";
import { codexLoginFrom, LOGIN_PROBE_TIMEOUT, providerErrorDetail, providerStopReason, type AgentProbe } from "../login.ts";
import { imageBase64, withAttachmentNote } from "../attachments.ts";
import type { AgentCapabilities, AgentDefinition, AgentEvent, AgentOption, AgentSession, ApprovalOption, PromptAttachment, SessionStart } from "../types.ts";

/**
 * Codex App Server（`codex app-server`）アダプタ。stdio 上の JSON-RPC（jsonrpc フィールド省略形式）で通信する
 * （https://developers.openai.com/codex/app-server）。メッセージ形式は `codex app-server generate-ts` の型定義に準拠する。
 *
 * - initialize（clientInfo）→ initialized 通知 → thread/start（cwd, sandbox: workspace-write, approvalPolicy: on-request,
 *   プロジェクト用 MCP サーバーは config.mcp_servers で指定）→ turn/start
 * - item/agentMessage/delta、item/started・item/completed（コマンド実行、ファイル変更、MCP ツール）、turn/completed を AgentEvent に変換する
 * - item/commandExecution/requestApproval と item/fileChange/requestApproval はユーザーに承認を求める
 * - turn/interrupt で実行中のターンを中断する
 * 認証は Codex 側の設定（ChatGPT ログインまたは API キー）をそのまま利用する。
 */

const START_TIMEOUT = 60_000;
const TURN_LIMITS = { start: START_TIMEOUT, idle: 30 * 60_000, stop: 15_000 };

type TurnEnd = AgentEvent & { type: "turn-end" };
interface Turn {
  id?: string;
  stopping?: "timeout" | "cancel";
  interruptSent?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  terminalError?: string;
  resolve: (end: TurnEnd) => void;
}

const APPROVAL_OPTIONS: ApprovalOption[] = [
  { id: "accept", name: "許可", kind: "allow_once" },
  { id: "acceptForSession", name: "この作業の間は許可", kind: "allow_always" },
  { id: "decline", name: "断る", kind: "reject_once" },
];

export async function startCodex(def: AgentDefinition, start: SessionStart, limits = TURN_LIMITS): Promise<AgentSession> {
  const proc = startLineProcess(def.command, def.args, { cwd: start.cwd, env: start.env, overrides: def.env });
  const rpc = jsonRpc(proc, { jsonrpcField: false });
  const emit = start.onEvent;
  const approvals = new Map<string, string | number>();
  /** MCP ツール実行の承認リクエスト ID 集合（通常の承認とはレスポンス形式が異なる）。 */
  const elicitations = new Set<string>();
  /** 実行中のコマンドとファイル変更のキャッシュ（item/started のペイロード。承認リクエストに詳細が含まれない場合の補完用）。 */
  const items = new Map<string, Record<string, unknown>>();
  let approvalCount = 0;
  let closed = false;
  let threadId = "";
  let active: Turn | undefined;
  let pending: Promise<TurnEnd> | undefined;
  let previousId: string | undefined;

  function finish(turn: Turn, end: TurnEnd): void {
    if (active !== turn) return;
    clearTimeout(turn.timer);
    active = undefined;
    pending = undefined;
    previousId = turn.id;
    items.clear();
    approvals.clear();
    elicitations.clear();
    turn.resolve(end);
    emit(end);
  }

  function interrupt(turn: Turn): void {
    if (!turn.id || turn.interruptSent) return;
    turn.interruptSent = true;
    // interrupt の受理だけでは停止完了ではない。応答が来なくても完了通知または期限で決着する。
    void rpc.request("turn/interrupt", { threadId, turnId: turn.id }).catch(() => {
      // 完了通知と行き違った場合も、その通知を優先する
    });
  }

  function stop(turn: Turn, reason: "cancel" | "timeout"): void {
    if (closed || turn.stopping || active !== turn) return;
    turn.stopping = reason;
    clearTimeout(turn.timer);
    turn.timer = setTimeout(() => {
      if (active !== turn || closed) return;
      closed = true;
      // 応答が途絶えたプロセスを止めてから作業コピーを回収する。未確認の中断を成功扱いしない。
      void proc.close().then(
        () => finish(turn, { type: "turn-end", reason: "failed", error: turn.terminalError ?? "Codex の停止を確認できず、接続を終了しました" }),
        () => finish(turn, { type: "turn-end", reason: "failed", error: turn.terminalError ?? "Codex の停止に失敗しました" }),
      );
    }, limits.stop);
    interrupt(turn);
    for (const [key, id] of approvals) {
      rpc.respond(id, elicitations.has(key) ? { action: "cancel", content: null, _meta: null } : { decision: "cancel" });
      emit({ type: "approval-resolved", id: key, choice: "cancel" });
    }
    approvals.clear();
    elicitations.clear();
  }

  function watch(turn: Turn, ms: number): void {
    clearTimeout(turn.timer);
    turn.timer = setTimeout(() => stop(turn, "timeout"), ms);
  }

  function identify(turn: Turn, id: string): void {
    if (closed || active !== turn || turn.id || !id) return;
    turn.id = id;
    if (turn.stopping) interrupt(turn);
    else watch(turn, limits.idle);
  }

  proc.onExit((code, stderr) => {
    if (closed) return;
    closed = true;
    emit({ type: "log", text: `Codex が終わりました（${code ?? "?"}）${stderr ? `: ${stderr.split("\n").slice(-4).join(" / ")}` : ""}` });
    if (active) finish(active, { type: "turn-end", reason: "failed", error: active.terminalError ?? (providerStopReason(stderr) ? stderr : "Codex が終わりました") });
  });

  rpc.onRequest((method, params, id) => {
    if (closed || !active || active.stopping || (params.threadId && params.threadId !== threadId) || (active.id && params.turnId && params.turnId !== active.id)) return method === "mcpServer/elicitation/request"
      ? { action: "cancel", content: null, _meta: null } : { decision: "cancel" };
    if (start.readOnly && (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval" || method === "execCommandApproval" || method === "applyPatchApproval")) return { decision: "decline" };
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval" || method === "execCommandApproval" || method === "applyPatchApproval") {
      const key = `a${++approvalCount}`;
      approvals.set(key, id);
      // 承認ルールの照合とリスク判定に使う情報（コマンド文字列、変更対象ファイル、編集差分）。リクエストに含まれなければ先行する item/started の情報を補完する
      const item = typeof params.itemId === "string" ? items.get(params.itemId) : undefined;
      const command = commandText(params.command) ?? commandText(item?.command);
      const file = method.includes("fileChange") || method === "applyPatchApproval";
      const changes = file ? codexChanges(params.fileChanges ?? item?.changes, start.cwd) : [];
      // 承認するとセッション中そのディレクトリ配下への書き込みが許可されるパス（grantRoot）。対象パスに含めてリスク判定に渡し、作業コピー外ならユーザーに確認を求める
      const grant = file && typeof params.grantRoot === "string" && params.grantRoot.trim() !== "" ? params.grantRoot : null;
      const paths = [...changes.map((c) => c.path), ...(grant ? [grant] : [])];
      const title = file ? "ファイルを書き換える" : command ? `コマンドを動かす: ${command}` : "コマンドを動かす";
      const description = typeof params.reason === "string" && params.reason.trim() ? params.reason.trim() : undefined;
      emit({
        type: "approval",
        id: key,
        title,
        ...(typeof params.reason === "string" ? { detail: params.reason } : {}),
        ...(description ? { description: description.slice(0, 400) } : {}),
        // Codex 側のセッション単位許可（acceptForSession）は選択肢に出さず、「この依頼の間は許可」は Studio 側の承認ルールで管理する
        options: APPROVAL_OPTIONS.filter((o) => o.kind !== "allow_always"),
        kind: file ? "edit" : "command",
        ...(command ? { command } : {}),
        ...(paths.length > 0 ? { paths } : {}),
        ...(changes[0]?.edit ? { edit: changes[0].edit } : {}),
      });
      return LATER;
    }
    if (method === "mcpServer/elicitation/request") {
      if (start.readOnly) {
        // 相談モードでも許可リストに含まれる MCP ツールだけは実行を認める
        const meta = (params._meta ?? {}) as { codex_approval_kind?: string; tool_name?: string };
        const ok = meta.codex_approval_kind === "mcp_tool_call" && start.mcp && params.serverName === start.mcp.name && start.readOnlyMcpTools?.includes(String(meta.tool_name ?? ""));
        return ok ? { action: "accept", content: {}, _meta: null } : { action: "decline", content: null, _meta: null };
      }
      const meta = (params._meta ?? {}) as { codex_approval_kind?: string; tool_name?: string };
      // プロジェクト MCP ツールの実行確認（Codex は MCP elicitation で問い合わせる）。読み取り・構文チェック・シナリオ編集用の安全なツールは自動承認し、それ以外はユーザーに確認を求める
      if (meta.codex_approval_kind === "mcp_tool_call") {
        const tool = String(meta.tool_name ?? "");
        if (start.mcp && params.serverName === start.mcp.name && SAFE_MCP_TOOLS.includes(tool) && approvalLevel(start.options) !== "ask") return { action: "accept", content: {}, _meta: null };
        const key = `a${++approvalCount}`;
        approvals.set(key, id);
        elicitations.add(key);
        emit({ type: "approval", id: key, title: `${String(params.serverName)}: ${tool}`, options: [{ id: "accept", name: "許可", kind: "allow_once" }, { id: "decline", name: "断る", kind: "reject_once" }], kind: "tool", tool: `mcp__${String(params.serverName)}__${tool}` });
        return LATER;
      }
      // フォーム形式のユーザー入力要求（elicitation）は UI 未対応のため拒否する
      return { action: "decline", content: null, _meta: null };
    }
    if (method === "item/tool/requestUserInput") {
      // ツールからのユーザー入力要求は UI 未対応のためエラーを返す
      throw new RpcError("Liminalia Studio はこの頼みに答えられません", -32601);
    }
    throw new RpcError(`Method not found: ${method}`, -32601);
  });

  rpc.onNotification((method, p) => {
    if (closed || (threadId && p.threadId && p.threadId !== threadId)) return;
    if (active?.id && p.turnId && p.turnId !== active.id) return;
    if (active?.id && !active.stopping) active.timer?.refresh();
    if (method === "item/agentMessage/delta") emit({ type: "message", text: String(p.delta ?? ""), ...(typeof p.itemId === "string" ? { id: p.itemId } : {}) });
    else if (method === "item/reasoning/summaryTextDelta") emit({ type: "thought", text: String(p.delta ?? "") });
    else if (method === "item/started" || method === "item/completed") {
      const item = (p.item ?? {}) as Record<string, unknown>;
      const done = method === "item/completed";
      const status = String(item.status ?? "");
      const failed = /fail|declin|error/i.test(status);
      const s = done ? (failed ? "failed" : "done") : "running";
      // 承認リクエスト時に詳細を補完できるよう実行中の項目を保持し、完了時に破棄する
      if (typeof item.id === "string" && (item.type === "commandExecution" || item.type === "fileChange")) {
        if (done) items.delete(item.id);
        else items.set(item.id, item);
      }
      if (item.type === "commandExecution") emit({ type: "tool", id: String(item.id), title: String(item.command ?? "コマンド"), kind: "execute", status: s });
      else if (item.type === "fileChange") {
        const changes = (item.changes ?? []) as { path?: string; kind?: unknown }[];
        emit({ type: "tool", id: String(item.id), title: "ファイルを書き換える", kind: "edit", status: s, detail: changes.map((c) => c.path ?? "").filter(Boolean).join(", ") });
      } else if (item.type === "mcpToolCall") emit({ type: "tool", id: String(item.id), title: `${String(item.server)}: ${String(item.tool)}`, kind: "mcp", status: s });
      else if (item.type === "agentMessage" && done) emit({ type: "message", text: "", id: String(item.id), done: true });
    } else if (method === "turn/started") {
      const turn = (p.turn ?? {}) as { id?: string };
      if (active && turn.id && turn.id !== previousId) identify(active, turn.id);
    } else if (method === "turn/completed") {
      const turn = (p.turn ?? {}) as { id?: string; status?: string; error?: { message?: string } | null };
      // 同じ入力チャンクに含まれた先行の承認リクエストも処理してから詳細を破棄する。
      const current = active;
      queueMicrotask(() => {
        if (closed || !current || current !== active) return;
        if (turn.id && (current.id ? turn.id !== current.id : turn.id === previousId)) return;
        if (turn.id) current.id = turn.id;
        const reason = turn.status === "interrupted" ? "cancelled" : turn.status === "failed" ? "failed" : "done";
        const detail = turn.error ? providerErrorDetail(turn.error) : "";
        const error = reason === "failed" && current.terminalError && !providerStopReason(detail) ? current.terminalError : detail;
        const end: TurnEnd = { type: "turn-end", reason, ...(error ? { error } : {}) };
        finish(current, current.stopping === "timeout" && reason === "cancelled"
          ? { type: "turn-end", reason: "failed", error: current.terminalError ?? "Codex の応答がないため中断しました" } : end);
      });
    } else if (method === "turn/plan/updated") {
      const plan = (p.plan ?? []) as { step?: string; status?: string }[];
      emit({ type: "plan", entries: plan.map((e) => ({ text: String(e.step ?? ""), status: String(e.status ?? "") })) });
    } else if (method === "error") {
      const detail = providerErrorDetail(p.error ?? p);
      if (active && p.willRetry !== true && providerStopReason(detail)) active.terminalError = detail;
      emit({ type: "log", text: detail.slice(0, 400) });
    }
  });

  let info: { name?: string; version?: string } = {};
  try {
    const init = await withTimeout(rpc.request<{ userAgent?: string }>("initialize", { clientInfo: { name: "liminalia_studio", title: "Liminalia Studio", version: CLIENT_VERSION }, capabilities: null }), START_TIMEOUT, "Codex の起動（initialize）");
    rpc.notify("initialized");
    if (init.userAgent) info = { name: "Codex", version: init.userAgent };
    const config: Record<string, unknown> = {};
    if (start.mcp) config[`mcp_servers.${start.mcp.name}`] = { command: start.mcp.command, args: start.mcp.args, env: start.mcp.env };
    const threadParams = {
      cwd: start.cwd,
      sandbox: start.readOnly ? "read-only" : "workspace-write",
      // 「毎回確認」は untrusted（作業コピー内の編集も確認する）、それ以外は on-request（「すべて任せる」は TaskManager 側で自動承認する）
      approvalPolicy: approvalLevel(start.options) === "ask" ? "untrusted" : "on-request",
      ...(start.options?.model ? { model: start.options.model } : {}),
      ...(start.options?.serviceTier ? { serviceTier: start.options.serviceTier } : {}),
      developerInstructions: start.instructions,
      serviceName: "liminalia_studio",
      ...(Object.keys(config).length > 0 ? { config } : {}),
    };
    const openThread = start.resumeSessionId
      ? rpc
          .request<{ thread: { id: string } }>("thread/resume", { threadId: start.resumeSessionId, ...threadParams })
          .catch((e: unknown) => {
            if (providerStopReason(providerErrorDetail(e))) throw e;
            // 既存スレッドを再開できない場合は新規スレッドの開始にフォールバックする
            return rpc.request<{ thread: { id: string } }>("thread/start", threadParams);
          })
      : rpc.request<{ thread: { id: string } }>("thread/start", threadParams);
    const started = await withTimeout(
      openThread,
      START_TIMEOUT,
      "作業の始まり（thread/start）",
    );
    threadId = started.thread.id;
  } catch (e) {
    closed = true;
    await proc.close();
    const msg = providerErrorDetail(e);
    throw new Error(/auth|login|unauthor/i.test(msg) ? `Codex にログインしていません。ターミナルで codex login を実行してください（${msg}）` : msg);
  }

  const capabilities: AgentCapabilities = { streaming: true, cancel: true, approvals: true, followUp: true, mcp: true, toolEvents: true, images: true };
  return {
    capabilities,
    info,
    get closed() { return closed; },
    get providerSessionId() {
      return threadId || undefined;
    },
    prompt(text, attachments) {
      if (closed || active) return Promise.reject(new Error(closed ? "Codex が終わりました" : "前の返事を待っています"));
      const imageInputs: ({ type: "localImage"; path: string } | { type: "image"; url: string })[] = [];
      const sentImages = new Set<PromptAttachment>();
      if (attachments) {
        for (const a of attachments) {
          if (a.kind !== "image") continue;
          if (a.path) {
            imageInputs.push({ type: "localImage", path: a.path });
            sentImages.add(a);
          } else {
            const data = imageBase64(a);
            if (data) {
              imageInputs.push({ type: "image", url: `data:${a.mimeType};base64,${data}` });
              sentImages.add(a);
            }
          }
        }
      }
      const body = withAttachmentNote(text, attachments, { includePaths: !start.readOnly, imageSent: (a) => sentImages.has(a) });
      pending = new Promise<TurnEnd>((resolve) => {
        const turn: Turn = { resolve };
        active = turn;
        watch(turn, limits.start);
        rpc
          .request<{ turn: { id: string } }>("turn/start", { threadId, input: [{ type: "text", text: body, text_elements: [] }, ...imageInputs], ...(start.options?.effort ? { effort: start.options.effort } : {}) })
          .then((r) => identify(turn, r.turn.id))
          .catch((e: unknown) => {
            if (!closed) finish(turn, { type: "turn-end", reason: "failed", error: providerErrorDetail(e) });
          });
      });
      return pending;
    },
    async cancel() {
      if (active) stop(active, "cancel");
      await pending;
    },
    answer(approvalId, optionId) {
      const id = approvals.get(approvalId);
      if (id === undefined) return;
      approvals.delete(approvalId);
      if (elicitations.delete(approvalId)) rpc.respond(id, { action: optionId === "accept" || optionId === "acceptForSession" ? "accept" : "decline", content: optionId.startsWith("accept") ? {} : null, _meta: null });
      else rpc.respond(id, { decision: optionId });
      emit({ type: "approval-resolved", id: approvalId, choice: optionId });
    },
    async close() {
      closed = true;
      try {
        await proc.close();
        if (active) finish(active, { type: "turn-end", reason: "cancelled" });
      } catch (error) {
        if (active) finish(active, { type: "turn-end", reason: "failed", error: providerErrorDetail(error) });
        throw error;
      }
    },
  };
}

type RawModel = { id: string; displayName?: string; description?: string; isDefault?: boolean; hidden?: boolean; supportedReasoningEfforts?: (string | { reasoningEffort?: string; description?: string })[]; defaultReasoningEffort?: string; serviceTiers?: (string | { id?: string; name?: string; description?: string })[]; defaultServiceTier?: string | null };

/** Codex のモデル一覧から設定オプション（モデル、推論の深さ、サービスティア）を構築する。 */
export function codexOptionsFrom(models: readonly RawModel[]): AgentOption[] {
  const shown = models.filter((m) => !m.hidden);
  if (shown.length === 0) return [];
  const def = shown.find((m) => m.isDefault) ?? shown[0]!;
  const effortsOf = (m: RawModel) => (m.supportedReasoningEfforts ?? []).map((e) => (typeof e === "string" ? e : String(e.reasoningEffort ?? ""))).filter(Boolean).map((e) => ({ value: e, name: e }));
  const tiersOf = (m: RawModel) => (m.serviceTiers ?? []).map((t) => (typeof t === "string" ? { value: t, name: t } : { value: String(t.id ?? ""), name: String(t.name ?? t.id ?? "") })).filter((t) => t.value);
  const out: AgentOption[] = [{ id: "model", name: "Model", category: "model", current: def.id, choices: shown.map((m) => ({ value: m.id, name: m.displayName ?? m.id, ...(m.description ? { description: m.description } : {}) })) }];
  if (shown.some((m) => effortsOf(m).length > 0))
    out.push({ id: "effort", name: "Effort", category: "model_config", current: def.defaultReasoningEffort ?? "", choices: effortsOf(def), dependsOn: { option: "model", choices: Object.fromEntries(shown.map((m) => [m.id, effortsOf(m)])), current: Object.fromEntries(shown.map((m) => [m.id, m.defaultReasoningEffort ?? ""])) } });
  if (shown.some((m) => tiersOf(m).length > 0))
    out.push({ id: "serviceTier", name: "Speed", category: "model_config", current: def.defaultServiceTier ?? "", choices: tiersOf(def), dependsOn: { option: "model", choices: Object.fromEntries(shown.map((m) => [m.id, tiersOf(m)])), current: Object.fromEntries(shown.map((m) => [m.id, m.defaultServiceTier ?? ""])) } });
  return out;
}

/** コマンド文字列を整形する（文字列または引数配列。配列の場合は空白等を含む引数をシングルクォートで囲んで連結する）。 */
function commandText(v: unknown): string | null {
  if (typeof v === "string" && v.trim() !== "") return v;
  if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string")) return (v as string[]).map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`)).join(" ");
  return null;
}

/**
 * ファイル変更情報（v2 の changes: [{ path, kind, diff }]、旧形式の fileChanges: { [path]: { add | delete | update } | { type, content, unified_diff } }）
 * から変更対象パスと差分プレビュー用データを抽出する。解釈できない形式は除外する。
 */
function codexChanges(raw: unknown, cwd: string): { path: string; edit?: EditProposal }[] {
  const out: { path: string; edit?: EditProposal }[] = [];
  const one = (path: string, c: Record<string, unknown>) => {
    const kind = (typeof c.kind === "object" && c.kind ? (c.kind as { type?: unknown }).type : c.kind ?? c.type) as unknown;
    const add = (c.add ?? null) as { content?: unknown } | null;
    const update = (c.update ?? null) as { unified_diff?: unknown } | null;
    const content = typeof c.content === "string" ? c.content : typeof add?.content === "string" ? add.content : null;
    const diff = typeof c.diff === "string" ? c.diff : typeof c.unified_diff === "string" ? c.unified_diff : typeof update?.unified_diff === "string" ? update.unified_diff : null;
    let edit: EditProposal | null = null;
    if ((kind === "add" || add) && content !== null) edit = proposal(cwd, path, "", content);
    else if (kind === "delete" && content !== null) edit = proposal(cwd, path, content, "");
    else if (diff !== null) {
      const pair = unifiedToPair(diff);
      edit = proposal(cwd, path, pair.before, pair.after);
    }
    out.push({ path: shortPath(cwd, path), ...(edit ? { edit } : {}) });
  };
  if (Array.isArray(raw)) for (const c of raw as Record<string, unknown>[]) if (c && typeof c.path === "string") one(c.path, c);
  if (raw && typeof raw === "object" && !Array.isArray(raw)) for (const [path, c] of Object.entries(raw as Record<string, unknown>)) if (c && typeof c === "object") one(path, c as Record<string, unknown>);
  return out;
}

/** Codex で選択可能な設定オプション一覧（model/list）を取得する。取得失敗時は空配列。 */
export async function codexOptions(command: string, env: Record<string, string | undefined>, cwd: string): Promise<AgentOption[]> {
  return (await codexProbe(command, env, cwd)).options;
}

/** 設定オプション一覧（model/list）とログイン状態（account/read, login.ts）を取得する。account/read がタイムアウトした場合は unknown とする。 */
export async function codexProbe(command: string, env: Record<string, string | undefined>, cwd: string): Promise<AgentProbe> {
  const proc = startLineProcess(command, ["app-server"], { cwd, env });
  const rpc = jsonRpc(proc, { jsonrpcField: false });
  try {
    await withTimeout(rpc.request("initialize", { clientInfo: { name: "liminalia_studio", title: "Liminalia Studio", version: CLIENT_VERSION }, capabilities: null }), 15_000, "Codex の起動");
    rpc.notify("initialized");
    const errors: string[] = [];
    const [models, account] = await Promise.all([
      // モデル一覧を取得できなければ選択肢を出さない（デフォルトモデルで動作する）
      withTimeout(rpc.request<{ data: RawModel[] }>("model/list", {}), 15_000, "モデルの一覧").then((r) => codexOptionsFrom(r.data), (e: unknown) => { errors.push(providerErrorDetail(e)); return null; }),
      // 未応答またはレスポンス形式が異なるバージョンではログイン状態を unknown とする
      withTimeout(rpc.request<unknown>("account/read", { refreshToken: false }), LOGIN_PROBE_TIMEOUT, "アカウントの確認").then(codexLoginFrom, (e: unknown) => { errors.push(providerErrorDetail(e)); return "unknown" as const; }),
    ]);
    return { options: models ?? [], login: account, reached: models !== null, ...(errors.length ? { errors } : {}) };
  } catch (e) {
    // プロセス起動失敗
    return { options: [], login: "unknown", reached: false, errors: [providerErrorDetail(e)] };
  } finally {
    await proc.close();
  }
}
