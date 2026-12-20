import { containedFile as workFile, containedPath, within } from "@liminalia/project/contained-path";
import { randomInt, randomUUID } from "node:crypto";
import { APPROVAL_OPTION_ID, approvalLevel } from "./approval.ts";
import { decideApproval, rememberable, ruleLabel } from "@liminalia/editor/approval-rules";
import { assessApproval } from "./risk.ts";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { PLAN_PARALLEL_DEFAULT, type ApprovalLevel, type CharacterAsk, type PlanIssue, type PlanJob } from "@liminalia/editor/agent-types";
import { cleanJobs, clampParallel, nextJobs, overlappingJobs, parsePlanAnswer, sceneRanges, scopeRanges, type JobState } from "@liminalia/editor/plan";
import { startAcp } from "./adapters/acp.ts";
import { startClaude } from "./adapters/claude.ts";
import { startCli } from "./adapters/cli.ts";
import { startCodex } from "./adapters/codex.ts";
import { AgentGuard } from "./guard.ts";
import { adopt, allChangesApplied, readTaken, readTakenRaw, writeTakenRaw, type AdoptRewrite, type AdoptWriter } from "./adopt.ts";
import { checkAsset, checkProposal, proposal, reviewAssets, reviewPair, staleProposal, takenDigest, type ProposalReview } from "./review.ts";
import { diffAssets, workcopyAssets } from "./assets.ts";
import { cleanTaskTargets, type TaskTargetItem } from "@liminalia/editor/agent-targets";
import { agentInstructions, targetsNote } from "./instructions.ts";
import { attachmentMeta, stageTaskAttachments } from "./attachments.ts";
import { mergeChildren, type ChildResult } from "./plan-merge.ts";
import { FOLLOW_UP_PREFIX, threadOf, type AgentDefinition, type AgentEvent, type AgentSession, type ApprovalOption, type ApprovalRule, type ChangedFile, type ConsultInfo, type GateResult, type PromptAttachment, type SessionStart, type TaskRecord } from "./types.ts";
import { expandWork, workStorage, type WorkStorage } from "./work-storage.ts";
import { assetsTouched, draftText, changedFiles, createWorkcopy, openWorkcopy, removeWorkcopy, type Workcopy } from "./workcopy.ts";

/**
 * エージェントタスクの実行・状態管理。作業コピーを作成してエージェントを起動し、完了後に変更ファイルの収集と品質ゲート（構文チェック・テスト等）を実行して、
 * ユーザーが反映（adopt）または破棄（discard）を選択するまで待機する。同一プロンプトを複数エージェントに並列実行した場合は同じ group ID で比較できる。
 *
 * タスク記録は store（プロジェクト外。デスクトップ版 Studio の userData または CLI のキャッシュディレクトリ）配下の tasks/<id>.json に保存し、
 * 作業コピーは store/work/<id> に配置する。UI・Electron・Studio サーバーには直接依存せず、呼び出し側が gate と writer を注入する。
 */

export interface TaskHost {
  /** プロジェクトのルートディレクトリ。 */
  root: string;
  /** プロジェクトのタイトル（システム指示に含める）。 */
  title: string;
  /** タスク記録と作業コピーの保存先ディレクトリ（プロジェクト外）。 */
  store: string;
  /** エージェント起動時に渡す環境変数（ログインシェルの PATH 等を含む）。 */
  env: Record<string, string | undefined>;
  /** プロジェクト用 MCP サーバーの起動設定を返す（作業コピーのパスとツール絞り込みプロファイルを受け取る）。 */
  mcp?(workcopy: string, profile?: "scenario" | "full"): { name: string; command: string; args: string[]; env: Record<string, string> };
  /** 品質ゲートを実行する（作業コピー上での `lim check`、`lim test`、未到達行の検証）。 */
  gate(workcopy: string, changes: readonly ChangedFile[]): Promise<GateResult>;
  /** 分割実行のマージ後シナリオに対して、サブタスク間の担当範囲をまたぐ整合性問題を検査する。 */
  checkPlan?(base: ReadonlyMap<string, string>, merged: ReadonlyMap<string, string>, jobs: readonly PlanJob[]): Promise<PlanIssue[]>;
  /** プロジェクト本体へ変更を書き込む AdoptWriter（Studio サーバーでは変更履歴を記録する）。 */
  writer: AdoptWriter;
  /** 確認画面と反映で共用する、別名で取り込んだ素材の参照書き換え。 */
  rewrite?(w: Workcopy): AdoptRewrite | undefined;
  /** タスク記録の更新通知コールバック（UI への配信用）。 */
  changed(task: TaskRecord): void;
  /** アセットディレクトリのパス（プロジェクトルートからの相対パス）。 */
  assets?: string;
  /** 取り込み可能な素材 1 件の最大バイト数。 */
  assetLimit?: number;
  /** シナリオディレクトリのパス（プロジェクトルートからの相対パス。分割実行のスコープ解決に使用、デフォルトは "scenario"）。 */
  scenario?: string;
  /** タスク記録削除時のクリーンアップコールバック（相談セッションの破棄など）。 */
  removed?(task: TaskRecord): void;
  /** 追加依頼が受理され、作業コピーを再利用する直前の通知。 */
  continuing?(task: TaskRecord): void;
  /** エージェント別の永続承認ルールを取得する（ローカル設定のみ）。承認リクエストのたびに参照し、未設定時は空扱い。 */
  approvalRules?(agentId: string): ApprovalRule[];
  /** システム指示に追記するプロジェクト固有の指示を取得する（空なら省略）。エージェント起動時に毎回読み取る（起動済みセッションの指示は変更されない）。 */
  projectInstructions?(): string;
  /** キャラクター関連タスク用の追加指示を生成する（キャラクター定義・メモ・台詞・参照範囲など。未設定時は省略）。 */
  characterInstructions?(character: CharacterAsk, signal?: AbortSignal): Promise<string>;
  /** 同一エージェントへの同時多重起動とレート制限・規約拒否時のクールダウン保護。省くと最小間隔なしの既定保護を使う。 */
  guard?: AgentGuard;
}

/** 相談タスク（作業コピーを作成せずテキスト応答のみを受け取る実行モード）の起動パラメータ。start の consult に渡す。 */
export interface ConsultStart {
  /** 相談リクエストのメタデータ（実行結果は未格納）。 */
  info: ConsultInfo;
  /** 継続相談の場合に引き継ぐ既存スレッド ID（threadOf）。未指定時は今回の group が新規スレッド ID になる。 */
  thread?: string;
  /**
   * 相談の応答生成処理（選択された agents の数だけ並列に呼ばれ、完了まで待機する）。
   * 進行状況は push と touch で記録し、完了時に status を ready 等へ更新する。例外スロー時は failed になる。
   */
  run(task: TaskRecord, agent: AgentDefinition): Promise<void>;
}

/** タスク記録に保持するイベント数の上限（超過時は古いものから削除し、メッセージチャンクは結合する）。 */
const EVENT_KEEP = 600;
/** 一つの思考イベントに保持する最大文字数（長い思考で記録や通知が肥大化しないようにする）。 */
const THOUGHT_KEEP = 8000;

/** ConsultInfo として妥当な構造か検証する（不正な場合は通常の編集タスク記録として扱う）。 */
function consultInfoOk(v: unknown): v is ConsultInfo {
  const c = v as Partial<ConsultInfo> | null;
  const s = c?.source;
  if (!c || typeof c !== "object" || (c.mode !== "chat" && c.mode !== "action")) return false;
  // 行範囲指定のない自由形式チャット相談（mode: "chat"）は source を持たない
  if (s === undefined) return c.mode === "chat";
  return !!s && typeof s.file === "string" && Number.isInteger(s.from) && Number.isInteger(s.to) && typeof s.expect === "string";
}

/** CharacterAsk として妥当な構造か検証する（不正な場合は該当フィールドを除外して通常の相談として扱う）。 */
function characterOk(v: unknown): boolean {
  const c = v as { id?: unknown; speakers?: unknown; name?: unknown; until?: { file?: unknown; line?: unknown } } | null;
  if (!c || typeof c !== "object" || typeof c.id !== "string" || c.id === "" || !Array.isArray(c.speakers) || !c.speakers.every((x) => typeof x === "string")) return false;
  if (c.name !== undefined && typeof c.name !== "string") return false;
  return c.until === undefined || (!!c.until && typeof c.until.file === "string" && Number.isInteger(c.until.line));
}

/**
 * 読み込んだタスク記録を正規化・検証する。形式が不正な相談データ（破損した記録や未知のステージ）は相談フィールドを除去して通常タスクとして扱う
 * （旧バージョンの記録は相談フィールドを持たず、UI は stage と consult が揃った記録のみを相談として表示する）。
 */
function sanitize(t: TaskRecord): void {
  if (t.stage !== "consult" || !consultInfoOk(t.consult)) {
    delete t.stage;
    delete t.consult;
  }
  // キャラクター指定フィールドと台詞応答（形式不正な場合は除去する）
  if (t.consult?.character !== undefined && !characterOk(t.consult.character)) delete t.consult.character;
  if (t.character !== undefined && !characterOk(t.character)) delete t.character;
  const say = t.consult?.result?.say;
  if (say !== undefined && !(Array.isArray(say) && say.every((l) => typeof l === "string"))) delete t.consult!.result!.say;
  if (typeof t.thread !== "string" || t.thread === "") delete t.thread;
  if (t.stopped !== true) delete t.stopped;
  // ターゲット配列（有効な要素のみ残し、空ならプロパティごと削除する）および追加プロンプト時のターゲット
  const targets = cleanTaskTargets(t.targets);
  if (targets.length > 0) t.targets = targets;
  else delete t.targets;
  if (Array.isArray(t.events)) for (const e of t.events) {
    if (e.type !== "status" || e.targets === undefined) continue;
    const aimed = cleanTaskTargets(e.targets);
    if (aimed.length > 0) e.targets = aimed;
    else delete e.targets;
  }
  // タスク単位の承認ルール（有効な要素のみ残し、空ならプロパティごと削除する）
  const rules = Array.isArray(t.approvalRules) ? t.approvalRules.filter(ruleOk) : [];
  if (rules.length > 0) t.approvalRules = rules;
  else delete t.approvalRules;
  if (t.providerThreads !== undefined) {
    if (!t.providerThreads || typeof t.providerThreads !== "object" || Array.isArray(t.providerThreads)) {
      delete t.providerThreads;
    } else {
      const cleaned: NonNullable<TaskRecord["providerThreads"]> = {};
      for (const [k, v] of Object.entries(t.providerThreads)) {
        if (!v || typeof v !== "object" || !Number.isInteger(v.turnCursor) || v.turnCursor < 0) continue;
        cleaned[k] = {
          turnCursor: v.turnCursor,
          ...(typeof v.sessionId === "string" && v.sessionId !== "" ? { sessionId: v.sessionId } : {}),
          ...(typeof v.name === "string" && v.name !== "" ? { name: v.name } : {}),
        };
      }
      if (Object.keys(cleaned).length > 0) t.providerThreads = cleaned;
      else delete t.providerThreads;
    }
  }
}

/** シンボリックリンク解決後の実パスを取得する（native: true の場合は大文字・小文字を区別しない OS でも実ディレクトリの大文字・小文字表記を返す）。失敗時は null。 */
function realOf(path: string, native: boolean): string | null {
  try {
    return native ? realpathSync.native(path) : realpathSync(path);
  } catch {
    // パスが未作成または削除済みの場合は解決できないため null を返し、呼び出し側で字句上のパスのみを使って判定する
    return null;
  }
}

/**
 * 字句上は作業コピー内に見えても、シンボリックリンク解決後の実体パス（未作成ファイルは既存の親ディレクトリの実体に末尾を連結したパス）が
 * 作業コピー外を指しているパスを抽出する。相対パスは cwd（作業コピー）基準で解決し、roots には論理パスと実パスの両方を渡す。
 */
export function linkEscapes(paths: readonly string[], roots: readonly string[], cwd: string): string[] {
  return paths.filter((p) => {
    if (p.trim() === "") return false;
    const abs = isAbsolute(p) ? p : resolve(cwd, p);
    return !roots.some((r) => within(r, abs) && containedPath(r, abs));
  });
}

const RULE_KINDS = new Set(["edit", "command", "tool", "read"]);
const ruleOk = (r: unknown): r is ApprovalRule => {
  const x = r as Partial<ApprovalRule> | null;
  return !!x && typeof x === "object" && typeof x.id === "string" && RULE_KINDS.has(String(x.kind)) && typeof x.key === "string" && x.key !== "" && (x.action === "allow" || x.action === "ask") && x.origin === "request";
};

/** 承認リクエストイベント型。 */
type Approval = Extract<AgentEvent, { type: "approval" }>;

/** 完了扱いのタスク状態集合（同一スレッドの全タスクがこの状態になったら、スレッド単位の一時承認ルールを破棄する）。 */
const FINISHED = new Set<TaskRecord["status"]>(["adopted", "discarded", "failed", "cancelled"]);

/** 単発許可の選択肢を取り出す（承認ルールは Studio 側で管理するため、エージェント側の「常に許可」は使わない）。 */
const allowOption = (options: readonly ApprovalOption[]): ApprovalOption | undefined => options.find((o) => o.kind === "allow_once");

/** リスク判定ラベル（自動承認時のステータスログに付記する）。 */
const RISK_NOTE: Record<string, string> = { inside: "作業コピーの中", outside: "作業コピーの外", network: "ネットワーク" };

/** 反映処理（adopt）によって変化するタスク記録のスナップショット（adoptState / restoreAdopt で Undo に使用）。 */
export interface AdoptState {
  status: TaskRecord["status"];
  adopted?: NonNullable<TaskRecord["adopted"]>;
  /** 部分反映済みファイルのスナップショット（作業コピー内 taken.json の生テキスト。未作成なら null）。 */
  taken: string | null;
  /** 分割実行における各サブタスクの状態一覧（親タスクのみ保持）。 */
  children: { id: string; status: TaskRecord["status"] }[];
}

/** 分割実行のサブタスクに割り当てるエージェント定義と選択オプション。 */
export type PlanAgent = AgentDefinition & { options?: Record<string, string>; label?: string };

/** 分割実行（plan）として妥当な記録か検証する（不正な場合は plan フィールドを除去して通常タスクとして扱う）。 */
const PLAN_PHASES = ["planning", "review", "running", "merging", "done", "paused", "stopped", "failed"];
function planOk(v: unknown): v is NonNullable<TaskRecord["plan"]> {
  const p = v as Partial<NonNullable<TaskRecord["plan"]>> | null;
  return !!p && typeof p === "object" && PLAN_PHASES.includes(p.phase as string) && Array.isArray(p.jobs) && typeof p.parallel === "number";
}

/** サブタスクの実行状態をタスク記録から導出する（未作成の場合は waiting）。 */
function jobState(t: TaskRecord | undefined): JobState {
  if (!t) return "waiting";
  if (t.status === "ready" || t.status === "adopted" || t.status === "failed") return t.status;
  return t.status === "cancelled" || t.status === "discarded" ? "cancelled" : "running";
}

/** 承認段階を除いたハーネス・モデル設定の識別キー（ProviderThread の対応づけに使う）。 */
export function providerKeyOf(agent: { id: string; options?: Record<string, string> }): string {
  const entries = Object.entries(agent.options ?? {})
    .filter(([k, v]) => k !== APPROVAL_OPTION_ID && v !== "")
    .sort(([a], [b]) => a.localeCompare(b));
  return `${agent.id}|${JSON.stringify(entries)}`;
}

interface CompletedTaskTurn {
  prompt: string;
  agentName: string;
  reply: string;
}

/** 記録から完了済みのターン履歴（初回の依頼と、これまでの follow-up ごとの指示・担当者・応答要約）を復元する。 */
export function taskTurnsOf(t: Pick<TaskRecord, "prompt" | "agent" | "events" | "providerThreads">): CompletedTaskTurn[] {
  const firstProviderName = Object.values(t.providerThreads ?? {})[0]?.name;
  let currentAgent = firstProviderName ?? t.agent.name;
  let currentPrompt = t.prompt;
  let messages: string[] = [];
  let finishedTurn = false;
  const turns: CompletedTaskTurn[] = [];
  for (const e of t.events) {
    if (e.type === "status" && e.text.startsWith(FOLLOW_UP_PREFIX)) {
      if (finishedTurn || messages.length > 0) {
        turns.push({ prompt: currentPrompt, agentName: currentAgent, reply: messages.at(-1)?.trim() ?? "" });
      }
      currentPrompt = e.text.slice(FOLLOW_UP_PREFIX.length);
      if (e.agent?.name) currentAgent = e.agent.name;
      messages = [];
      finishedTurn = false;
    } else if (e.type === "message" && e.text.trim()) {
      messages.push(e.text);
    } else if (e.type === "turn-end") {
      finishedTurn = true;
    }
  }
  if (finishedTurn || messages.length > 0) {
    turns.push({ prompt: currentPrompt, agentName: currentAgent, reply: messages.at(-1)?.trim() ?? "" });
  }
  return turns;
}

/** 未同期のターン履歴と作業コピーの現況から、別ハーネスや再接続セッションへ渡す引き継ぎ差分を作る。 */
function buildTaskDeltaNote(
  missed: readonly CompletedTaskTurn[],
  t: Pick<TaskRecord, "changes" | "gate">,
  fullHandoff: boolean,
): string {
  if (missed.length === 0 && !fullHandoff) return "";
  const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n)}…`);
  const lines: string[] = [
    fullHandoff
      ? "## これまでの作業経緯（この作業コピーの引き継ぎ）"
      : "## 前回の応答以降の差分（別エージェントによる作業とやり取り）",
  ];
  for (const [i, turn] of missed.entries()) {
    lines.push(`- ターン ${i + 1} 作者の指示: ${clip(turn.prompt, 800)}`);
    if (turn.reply) lines.push(`  ${turn.agentName} の応答: ${clip(turn.reply, 1200)}`);
  }
  if (t.changes.length > 0) {
    lines.push(
      "現在の作業コピーで変更されているファイル（編集前に最新の中身を読み直してください）:",
      ...t.changes.slice(0, 24).map((c) => `- ${c.path} (${c.kind}${c.text ? ` +${c.added} -${c.removed}` : ""})`),
    );
  }
  const errors = (t.gate?.check.items ?? []).filter((i) => i.severity === "error").slice(0, 8);
  if (errors.length > 0) {
    lines.push(
      "現在のチェックのエラー:",
      ...errors.map((e) => `- ${e.file}.lim:${e.line} ${e.message}`),
    );
  }
  return lines.join("\n");
}

/** 対象と指示から、画面テンプレート・翻訳・プラグインなど重い MCP ツール群が必要かを判定する。 */
export function mcpProfileOf(t: Pick<TaskRecord, "prompt" | "targets">): "scenario" | "full" {
  if ((t.targets ?? []).some((x) => x.kind === "part")) return "full";
  if (/(?:^|[\s"'`/])(?:ui\/|plugins\/|screens?\b|\.css\b|theme\b|i18n\b|xliff\b|migrate\b|video\b)|画面|テーマ|テンプレート|プラグイン|翻訳|多言語|収録|録画|クラッシュ/i.test(t.prompt)) {
    return "full";
  }
  return "scenario";
}

const WARM_SESSIONS_PER_TASK = 3;

export class TaskManager {
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly reviews = new WeakMap<TaskRecord, ProposalReview>();
  // thread / group と作成時刻は登録後に変わらない。状態や承認内容は常に元の記録から読む。
  private readonly byThread = new Map<string, Set<TaskRecord>>();
  private ordered: TaskRecord[] | null = null;
  private readonly sessions = new Map<string, AgentSession>();
  /** 1つの作業コピー内で複数ハーネスを往復するときの待機セッション（taskId → providerKey → AgentSession）。 */
  private readonly warmSessions = new Map<string, Map<string, AgentSession>>();
  /** 論理タスクと各ディスパッチ試行を分離する世代番号（古いワーカーの遅延イベントや上書きを捨てる）。 */
  private dispatchSeq = 0;
  private readonly activeDispatch = new Map<string, number>();
  private readonly sessionDispatch = new WeakMap<AgentSession, number>();
  private readonly copies = new Map<string, Workcopy>();
  /** セッション開始前の準備中断コールバック（preparing）および外部実行の相談タスク中断コールバック（cancelers）。 */
  private readonly preparing = new Map<string, () => Promise<void>>();
  private readonly cancelers = new Map<string, () => void | Promise<void>>();
  /** 破棄処理中のタスク ID（closeSession 待機中に followUp / adopt / turn が割り込むのを防ぐ）。 */
  private readonly discarding = new Set<string>();
  /** planStop が呼ばれた回数（planRetry の await 中に停止が割り込んだかを検知する）。 */
  private readonly planStopSeq = new Map<string, number>();

  /** タスクが削除・破棄・反映済みかを await 跨ぎでも型絞り込みに邪魔されず判定する。 */
  private isTerminal(t: TaskRecord): boolean {
    return this.tasks.get(t.id) !== t || this.discarding.has(t.id) || t.status === "discarded" || t.status === "adopted";
  }

  /** 親計画が停止・破棄・反映・削除済みか判定する。 */
  private isPlanStopped(parent: TaskRecord): boolean {
    return this.isTerminal(parent) || !parent.plan || parent.plan.phase === "stopped";
  }
  /**
   * ユーザーの応答待ち承認イベント（リスク判定付与済み。taskId → approvalId → Approval）。
   * 承認待ち継続やルール追加時の自動承認判定は、記録内の events ではなくこのマップを参照する
   * （approvalId は各セッション内の連番であり、再接続時に重複しうるため events からは検索しない）。
   */
  private readonly pending = new Map<string, Map<string, Approval>>();

  /**
   * タスク記録と作業コピーの保存先ディレクトリ。OS 上の実際のディレクトリ表記（大文字・小文字）に正規化して保持する。
   * macOS や Windows では呼び出し側の指定（例: cache）と実ディレクトリ名（例: Cache）が異なる場合があり、
   * エージェントが実パス表記で作業ディレクトリを返した際に作業コピー外と誤判定されるのを防ぐ。
   */
  private readonly store: string;
  private readonly guard: AgentGuard;

  constructor(private readonly host: TaskHost) {
    this.guard = host.guard ?? new AgentGuard({ minGapMs: 0 });
    mkdirSync(host.store, { recursive: true });
    this.store = realOf(host.store, true) ?? host.store;
    mkdirSync(join(this.store, "tasks"), { recursive: true });
    for (const f of readdirSync(join(this.store, "tasks"))) {
      if (!f.endsWith(".json")) continue;
      try {
        const { proposalReview, ...t } = JSON.parse(readFileSync(join(this.store, "tasks", f), "utf8")) as TaskRecord & { proposalReview?: ProposalReview };
        if (proposalReview) this.reviews.set(t, proposalReview);
        if (typeof t.id !== "string" || f !== t.id + ".json" || t.id === "." || t.id === ".." || /[/\\]/.test(t.id)) continue;
        if (t.workcopy) t.workcopy.path = workFile(this.store, join("work", t.id));
        if (t.plan !== undefined && !planOk(t.plan)) delete t.plan;
        if (t.plan) {
          // 分割実行の親タスク: 計画作成中に中断された場合は failed にし、サブタスク実行中に中断された場合は paused にして再開可能にする（review 待ちはそのまま維持）
          if (t.plan.phase === "planning") {
            t.plan.phase = "failed";
            t.status = "failed";
            t.error ??= "制作画面を閉じたので、計画を作れませんでした";
          } else if (t.plan.phase === "running" || t.plan.phase === "merging") {
            t.plan.phase = "paused";
            t.status = "ready";
          }
        } else if (t.status === "running" || t.status === "waiting" || t.status === "preparing" || t.status === "checking") {
          // 前回起動時に実行中だったタスクはエージェントプロセスが終了済みのため停止扱いに遷移させる（作業コピーや変更があれば ready として残す）
          t.status = t.changes.length > 0 || t.workcopy ? "ready" : "failed";
          if (t.status === "failed") t.error ??= "制作画面を閉じたので止まりました";
        }
        sanitize(t);
        this.addTask(t);
      } catch {
        // 破損した記録ファイルはスキップする
      }
    }
    // アプリ終了中に完了状態となっていたスレッドの一時承認ルールを整理する
    for (const thread of this.byThread.keys()) this.dropFinishedRules(thread);
  }

  private cleaning: Promise<WorkStorage> | undefined;
  private readonly expanding = new Map<string, Promise<void>>();
  private readonly inUseUntil = new Map<string, number>();

  private storageContext(tasks: TaskRecord[], expand = false, allowPreparing = false) {
    const versions = new Map(tasks.map((t) => [t, t.updated]));
    return {
      store: this.store, root: this.host.root, path: this.host.env.PATH ?? "", assets: this.host.assets ?? "assets",
      current: (t: TaskRecord) => {
        const preparingSelf = expand && allowPreparing && t.status === "preparing";
        if (!t.workcopy || this.get(t.id) !== t || versions.get(t) !== t.updated || this.discarding.has(t.id) ||
            (!preparingSelf && this.preparing.has(t.id)) || t.plan || this.parentOf(t) || t.assetsTouched?.length ||
            (!preparingSelf && !["adopted", "ready", "failed", "cancelled"].includes(t.status))) return false;
        if (!expand && ((this.inUseUntil.get(t.id) ?? 0) > Date.now() || this.expanding.has(t.id) || (t.status !== "adopted" && (t.changes.length || t.adopted)) ||
            t.adopted?.partial?.length || t.adopted?.conflicts.length)) return false;
        // 別のウィンドウから追加依頼・反映が進んだ場合は、古い記録を使わない。
        const disk = JSON.parse(readFileSync(workFile(this.store, join("tasks", t.id + ".json")), "utf8")) as TaskRecord;
        return disk.id === t.id && disk.updated === t.updated && disk.status === t.status && disk.workcopy?.kind === t.workcopy.kind;
      },
      release: (t: TaskRecord) => this.closeSession(t.id),
      installed: (t: TaskRecord) => {
        this.copies.delete(t.id);
        // 旧版のタスク記録も、作業コピーの種類以外のフィールドをそのまま保持する。
        const file = workFile(this.store, join("tasks", t.id + ".json"));
        const disk = JSON.parse(readFileSync(file, "utf8")) as TaskRecord;
        if (disk.workcopy && disk.workcopy.kind !== t.workcopy?.kind) {
          disk.workcopy.kind = "copy";
          const tmp = file + "." + randomUUID();
          writeFileSync(tmp, JSON.stringify(disk), { flag: "wx" });
          renameSync(tmp, file);
        }
        this.host.changed(t);
      },
    };
  }

  storage(mode: "inspect" | "clean" | "auto" = "inspect"): Promise<WorkStorage> {
    if (this.cleaning) return mode === "auto" ? this.cleaning : this.cleaning.then(() => this.storage(mode));
    const tasks = this.list().filter((t) => t.workcopy);
    const run = workStorage(this.storageContext(tasks), tasks, mode).finally(() => { this.cleaning = undefined; });
    this.cleaning = run;
    return run;
  }

  /** 通常の差分表示と Undo は差分だけで動作する。プロジェクト全体を使う操作の直前にだけ再展開する。 */
  ensureFull(id: string, viewing = false, allowPreparing = false): Promise<void> | undefined {
    const t = this.get(id);
    if (viewing && t?.workcopy) this.inUseUntil.set(id, Date.now() + 30 * 60_000);
    if (!t?.workcopy || !this.workcopy(t)?.compact) return;
    const pending = this.expanding.get(id);
    if (pending) return pending;
    const run = expandWork(this.storageContext([t], true, allowPreparing), t).finally(() => this.expanding.delete(id));
    this.expanding.set(id, run);
    return run;
  }

  private addTask(task: TaskRecord): void {
    const previous = this.tasks.get(task.id);
    if (previous) this.dropTask(previous);
    this.tasks.set(task.id, task);
    const thread = threadOf(task);
    let members = this.byThread.get(thread);
    if (!members) this.byThread.set(thread, members = new Set());
    members.add(task);
    this.ordered = null;
  }

  private dropTask(task: TaskRecord): void {
    this.inUseUntil.delete(task.id);
    this.tasks.delete(task.id);
    const thread = threadOf(task);
    const members = this.byThread.get(thread);
    members?.delete(task);
    if (!members?.size) this.byThread.delete(thread);
    this.ordered = null;
  }

  list(): TaskRecord[] {
    this.ordered ??= [...this.tasks.values()].reverse().sort((a, b) => b.created.localeCompare(a.created));
    return this.ordered.slice();
  }

  get(id: string): TaskRecord | null {
    return this.tasks.get(id) ?? null;
  }

  /**
   * タスクを開始する。指定された agents の数だけタスクを作成して並列に起動し、完了を待たずに記録を返す。
   * consult 指定時は相談モードとなり、作業コピーを作成せず consult.run で応答を生成する（stage: "consult" と thread が設定される）。
   */
  start(o: { prompt: string; remote?: boolean; agents: readonly (AgentDefinition & { options?: Record<string, string>; label?: string })[]; target?: TaskRecord["target"]; /** ターゲット一覧（複数指定または行以外のターゲットを含む場合）。 */ targets?: readonly TaskTargetItem[]; /** プロジェクトの外から添えた添付ファイル。 */ attachments?: readonly PromptAttachment[]; blind?: boolean; /** 継続する既存スレッドの ID。未指定時は今回のリクエストが新規スレッドになる。 */ thread?: string; /** キャラクターの視点・記憶を引き継いだ依頼。 */ character?: CharacterAsk; consult?: ConsultStart }): TaskRecord[] {
    const group = randomUUID().slice(0, 8);
    // 表示スロット順。匿名比較（blind）時はリクエスト順からエージェントを推測できないようシャッフルする
    const slots = o.agents.map((_, i) => i);
    if (o.blind) for (let i = slots.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [slots[i], slots[j]] = [slots[j]!, slots[i]!];
    }
    const now = new Date().toISOString();
    const attached = attachmentMeta(o.attachments);
    const made: TaskRecord[] = [];
    for (const [n, def] of o.agents.entries()) {
      const t: TaskRecord = {
        id: `${now.replace(/[-:T.Z]/g, "").slice(0, 14)}-${randomUUID().slice(0, 6)}`,
        prompt: o.prompt,
        group,
        ...(o.blind ? { blind: true } : {}),
        ...(o.remote ? { remote: true } : {}),
        slot: slots[n]!,
        agent: { id: def.id, name: def.name, protocol: def.protocol, ...(def.options && Object.keys(def.options).length > 0 ? { options: def.options } : {}), ...(def.label ? { label: def.label } : {}) },
        capabilities: null,
        status: "preparing",
        workcopy: null,
        created: now,
        updated: now,
        ...(o.target ? { target: o.target } : {}),
        ...(o.targets && o.targets.length > 0 ? { targets: structuredClone([...o.targets]) } : {}),
        ...(attached ? { attachments: structuredClone(attached) } : {}),
        // 通常タスクでは継続実行時のみ thread を持たせ（初回は group ID をスレッド ID として扱う後方互換形式）、相談タスクでは常に thread を明示する
        ...(o.consult ? { stage: "consult" as const, thread: o.consult.thread ?? o.thread ?? group, consult: structuredClone(o.consult.info) } : { ...(o.thread ? { thread: o.thread } : {}), ...(o.character ? { character: structuredClone(o.character) } : {}) }),
        events: [],
        changes: [],
        gate: null,
      };
      this.addTask(t);
      this.save(t);
      made.push(t);
      if (o.consult) void this.runConsult(t, def, o.consult);
      else void this.run(t, def, undefined, o.attachments);
    }
    return made;
  }

  /** 相談タスクを実行する。例外スロー時は failed として記録する（中断時の cancelled 遷移は consult.run 側で行う）。 */
  private async runConsult(t: TaskRecord, def: AgentDefinition, consult: ConsultStart): Promise<void> {
    try {
      await consult.run(t, def);
    } catch (e) {
      if (t.status !== "cancelled") {
        t.status = "failed";
        t.error = e instanceof Error ? e.message : String(e);
      }
      this.touch(t);
    } finally {
      this.cancelers.delete(t.id);
    }
  }

  /** 相談タスクの中断コールバックを登録または解除する（cancel から呼ばれる。null で解除）。 */
  setCanceler(id: string, stop: (() => void | Promise<void>) | null): void {
    if (stop) this.cancelers.set(id, stop);
    else this.cancelers.delete(id);
  }

  /** 完了後のタスクに追加プロンプトを送信する（同一または別のエージェントへ作業コピーを引き継いで継続実行できる）。 */
  async followUp(
    id: string,
    text: string,
    def?: AgentDefinition & { options?: Record<string, string>; label?: string },
    targets?: readonly TaskTargetItem[],
    attachments?: readonly PromptAttachment[],
  ): Promise<void> {
    const t = this.must(id);
    if (t.stage === "consult") throw new Error("相談には続けて頼めません（新しい相談として送ってください）");
    if (t.plan) throw new Error("計画の依頼には続けて頼めません（子の仕事に続けて頼むか、新しい依頼として送ってください）");
    if (t.status === "running" || t.status === "waiting" || t.status === "preparing" || t.status === "checking") throw new Error("動いている途中です");
    if (t.status === "adopted" || t.status === "discarded" || this.discarding.has(id)) throw new Error("反映したか捨てた仕事には頼めません");
    if (!t.workcopy) throw new Error("作業コピーがありません");

    const completedTurns = taskTurnsOf(t);
    const prevKey = providerKeyOf(t.agent);
    if (!t.providerThreads?.[prevKey] && completedTurns.length > 0) {
      const prevSession = this.warmSessions.get(id)?.get(prevKey) ?? this.sessions.get(id);
      t.providerThreads = {
        ...(t.providerThreads ?? {}),
        [prevKey]: {
          turnCursor: completedTurns.length,
          name: t.agent.name,
          ...(prevSession?.providerSessionId ? { sessionId: prevSession.providerSessionId } : {}),
        },
      };
    }

    const prevApproval = t.agent.options?.[APPROVAL_OPTION_ID];
    const switched = !!def && (def.id !== t.agent.id || (def.options !== undefined && providerKeyOf(def) !== prevKey));
    const nextAgent =
      def && switched
        ? (() => {
            const mergedOpts = { ...(def.options ?? {}) };
            if (prevApproval && mergedOpts[APPROVAL_OPTION_ID] === undefined) mergedOpts[APPROVAL_OPTION_ID] = prevApproval;
            return {
              id: def.id,
              name: def.name,
              protocol: def.protocol,
              ...(Object.keys(mergedOpts).length > 0 ? { options: mergedOpts } : {}),
              ...(def.label ? { label: def.label } : {}),
            };
          })()
        : t.agent;

    const nextKey = providerKeyOf(nextAgent);
    const warm = this.warmSessions.get(id)?.get(nextKey) ?? (!switched ? this.sessions.get(id) : undefined);
    if (!warm && !def) throw new Error("エージェントがもう動いていません");

    t.agent = nextAgent;
    const prevState = t.providerThreads?.[nextKey];
    // ユーザー入力は再展開や再接続の待機を待たずに即座に履歴へ積み、直後の prepareTurn の touch で preparing 状態と一緒に即時配信する
    const aimed = targets && targets.length > 0 ? structuredClone([...targets]) : null;
    const attached = attachmentMeta(attachments);
    t.events.push({
      type: "status",
      text: `${FOLLOW_UP_PREFIX}${text}`,
      ...(aimed ? { targets: aimed } : {}),
      ...(attached ? { attachments: attached } : {}),
      ...(switched ? { agent: structuredClone(t.agent) } : {}),
    });
    while (t.events.length > EVENT_KEEP) t.events.shift();

    let inputs: PromptAttachment[] | undefined;
    const setup = async (stopped: () => boolean) => {
      const expanding = this.ensureFull(id, false, true);
      if (expanding) await expanding;
      if (stopped()) return;
      // 再展開が成功して継続実行へ進む直前にだけ反映の控えを解放する
      this.host.continuing?.(t);
      inputs = attachments?.length ? stageTaskAttachments(t.workcopy!.path, attachments) : undefined;
    };
    const send = (session: AgentSession, signal: AbortSignal, dispatchId: number, freshConnect: boolean) => {
      const resumedNative = freshConnect && !!prevState?.sessionId && session.providerSessionId === prevState.sessionId;
      const cursor = !freshConnect || resumedNative ? (prevState?.turnCursor ?? 0) : 0;
      const missed = completedTurns.slice(cursor);
      const delta = buildTaskDeltaNote(missed, t, freshConnect && !resumedNative && completedTurns.length > 0);
      const parts = [
        ...(delta ? [delta] : []),
        ...(aimed ? [targetsNote(aimed, null).join("\n")] : []),
        text,
      ];
      return this.turn(t, session, signal, parts.join("\n\n"), inputs, dispatchId);
    };
    return this.prepareTurn(t, def, send, setup, warm);
  }

  cancel(id: string): Promise<void> {
    // 分割実行（計画作成完了後の親タスク）はサブタスクを含め全体を停止する
    const t = this.tasks.get(id);
    if (t?.plan && t.plan.phase !== "planning") return this.planStop(id).then(() => undefined);
    // 準備中または相談タスクは登録済みの中断コールバックで停止する（相談セッションは TaskManager 側で保持しない）
    const stop = this.preparing.get(id) ?? this.cancelers.get(id);
    if (stop) return Promise.resolve(stop());
    const s = this.sessions.get(id);
    return s ? s.cancel() : Promise.resolve();
  }

  /**
   * 承認リクエストに応答する。remember が "request" かつ許可選択肢が選ばれた場合は、この承認からスレッド単位の承認ルール（種別とキー）を生成して記録し
   * （作業コピー外やネットワーク通信を伴う操作はルール化しない）、エージェント側の永続許可は使わず単発許可（allow_once）で応答する。
   * 同一スレッド内で保留中の他の承認リクエストも新ルールに合致すれば即座に自動承認する。
   */
  answer(id: string, approvalId: string, optionId: string, remember?: "request"): void {
    const t = this.tasks.get(id);
    const e = this.pending.get(id)?.get(approvalId);
    const picked = e?.options.find((o) => o.id === optionId);
    if (!t || !e || !picked) return;
    const rememberAllow = remember === "request" && picked.kind.startsWith("allow");
    if (rememberAllow) {
      const once = allowOption(e.options);
      if (!once) return;
      optionId = once.id;
    }
    let learned = false;
    if (rememberAllow && rememberable({ keys: e.keys ?? [], risk: e.risk ?? { level: "unknown", reasons: [] } })) {
      const kind = e.kind ?? "tool";
      const thread = this.threadTasks(threadOf(t));
      const now = new Date().toISOString();
      for (const key of e.keys ?? []) {
        if (thread.some((x) => x.approvalRules?.some((r) => r.kind === kind && r.key === key))) continue;
        t.approvalRules = [...(t.approvalRules ?? []), { id: `r-${randomUUID().slice(0, 12)}`, kind, key, label: ruleLabel(kind, key), action: "allow", origin: "request", created: now }];
        learned = true;
      }
      if (learned) this.touch(t);
    }
    this.sessions.get(id)?.answer(approvalId, optionId);
    if (remember === "request") this.sweep(threadOf(t), { id, approvalId });
  }

  /** スレッド単位の承認ルールを削除する（同一スレッド内の全タスク記録を走査）。削除できた場合は true を返す。 */
  removeRule(id: string, ruleId: string): boolean {
    const t = this.must(id);
    let removed = false;
    for (const x of this.threadTasks(threadOf(t))) {
      const kept = (x.approvalRules ?? []).filter((r) => r.id !== ruleId);
      if (kept.length === (x.approvalRules ?? []).length) continue;
      if (kept.length > 0) x.approvalRules = kept;
      else delete x.approvalRules;
      removed = true;
      this.touch(x);
    }
    return removed;
  }

  /**
   * タスクの承認レベルを実行中に切り替える（同一スレッドの全タスク記録と分割実行の未開始サブタスクに反映し、
   * 新しい設定で自動承認対象となる保留中リクエストがあれば即座に許可して再開させる）。
   */
  setApproval(id: string, level: ApprovalLevel): TaskRecord {
    const t = this.must(id);
    if (t.stage === "consult") throw new Error("相談には承認の設定はありません");
    const applyOptions = (opts: Record<string, string> | undefined): Record<string, string> | undefined => {
      const next = { ...(opts ?? {}) };
      if (level === "") delete next[APPROVAL_OPTION_ID];
      else next[APPROVAL_OPTION_ID] = level;
      return Object.keys(next).length > 0 ? next : undefined;
    };
    const list = this.threadTasks(threadOf(t));
    const rank = (value: string | undefined) => value === "all" ? 2 : value === "ask" ? 0 : 1;
    const nativeTightened = (x: TaskRecord) => (x.agent.protocol === "claude" || x.agent.protocol === "codex") && rank(level) < rank(x.agent.options?.[APPROVAL_OPTION_ID]);
    if (list.some((x) => nativeTightened(x) && ["preparing", "running", "waiting", "checking"].includes(x.status))) {
      throw new Error("実行中のエージェントを中止してから承認の範囲を狭めてください");
    }
    for (const x of list) {
      if (x.stage === "consult") continue;
      if (nativeTightened(x)) {
        // 旧権限を保持したプロセスやプロバイダーセッションは再利用しない。
        void this.closeSession(x.id);
        if (x.providerThreads) x.providerThreads = Object.fromEntries(Object.entries(x.providerThreads).map(([key, { sessionId: _session, ...thread }]) => [key, thread]));
      }
      const nextOpts = applyOptions(x.agent.options);
      const { options: _prev, ...agentRest } = x.agent;
      x.agent = { ...agentRest, ...(nextOpts ? { options: nextOpts } : {}) };
      if (x.plan) {
        x.plan = {
          ...x.plan,
          jobs: x.plan.jobs.map((job) => {
            if (!job.agent) return job;
            const jobOpts = applyOptions(job.agent.options);
            const { options: _jobPrev, ...jobAgentRest } = job.agent;
            return { ...job, agent: { ...jobAgentRest, ...(jobOpts ? { options: jobOpts } : {}) } };
          }),
        };
      }
      this.touch(x);
    }
    for (const x of list) {
      if (x.stage === "consult") continue;
      const waiting = this.pending.get(x.id);
      if (!waiting) continue;
      for (const e of [...waiting.values()]) {
        const d = decideApproval(
          { kind: e.kind ?? "tool", keys: e.keys ?? [], risk: e.risk ?? { level: "unknown", reasons: [] } },
          { level, request: this.requestRules(x), agent: this.agentRules(x) },
        );
        const allow = allowOption(e.options);
        if (d.action !== "allow" || !allow) continue;
        const note = e.risk && RISK_NOTE[e.risk.level] ? `（${RISK_NOTE[e.risk.level]}）` : "";
        this.push(x, { type: "status", text: `尋ねずに許可しました: ${e.title}${e.detail ? ` ${e.detail.slice(0, 120)}` : ""}${note}` });
        this.sessions.get(x.id)?.answer(e.id, allow.id);
      }
    }
    return t;
  }

  /**
   * 作業コピーの変更をプロジェクト本体へ反映する（paths 指定時は対象ファイルのみ、picks 指定時はシナリオの指定ハンクのみ、rewrite 指定時はテキスト変換後に反映。adopt.ts）。
   * 記録の adopted は既存の反映結果に今回の結果をマージする（今回処理したファイルの競合・部分反映状態は今回の結果で更新する）。
   * 部分反映のファイルや未選択でスキップしたファイルが残っている間は status を adopted にせず、残りの変更を引き続き同じ作業コピーから反映できるようにする。
   */
  adopt(id: string, paths?: readonly string[], picks?: Readonly<Record<string, readonly number[]>>, rewrite?: AdoptRewrite): TaskRecord {
    return this.prepareAdopt(id, paths, picks, rewrite)();
  }

  /** すべての入力を照合してから、素材の反映と同じ同期処理の中で一度だけ実行する。 */
  prepareAdopt(id: string, paths?: readonly string[], picks?: Readonly<Record<string, readonly number[]>>, rewrite?: AdoptRewrite): () => TaskRecord {
    const t = this.must(id);
    // 分割実行の親タスクは、全サブタスクが完了してマージ結果が確定してから一括反映する
    if (t.plan && t.plan.phase !== "done") throw new Error("子の仕事が終わってから、まとめて反映してください");
    // サブタスクへの追加指示実行中や再マージ処理中は、古いマージ結果を反映しないようブロックする
    if (t.plan && (this.childrenOf(t).some((c) => jobState(c) === "running") || (this.mergeBusy.get(t.id) ?? 0) > 0)) throw new Error("子の仕事が動いているか、まとめ直しています。終わってから、まとめて反映してください");
    const w = this.workcopy(t);
    if (!w) throw new Error("作業コピーがありません");
    if (t.status !== "ready" || this.discarding.has(id)) staleProposal();
    const review = this.reviews.get(t);
    if (!review) staleProposal(); // 古い記録は「再チェック」で明示的に移行する。
    const stamp = t.updated;
    const current = proposal(w, this.host.assets, rewrite ?? this.host.rewrite?.(w));
    checkProposal(w, current, review, paths, picks);
    const selected = paths ? [...paths] : undefined;
    const chosen = picks ? structuredClone(picks) : undefined;
    let used = false;
    return () => {
      if (used || this.isTerminal(t) || t.status !== "ready" || t.updated !== stamp || this.reviews.get(t) !== review) staleProposal();
      used = true;
      return this.applyReviewed(t, w, current, review, selected, chosen);
    };
  }

  private applyReviewed(t: TaskRecord, w: Workcopy, currentReview: ReturnType<typeof proposal>, review: ProposalReview, paths?: readonly string[], picks?: Readonly<Record<string, readonly number[]>>): TaskRecord {
    const { changes } = currentReview;
    const id = t.id;
    const snapshot = { ...currentReview, mergeResults: review.mergeResults ??= {} };
    const { skipped, ...r } = adopt(w, changes, this.host.writer, paths, picks, undefined, snapshot);
    review.taken = takenDigest(currentReview.taken);
    const done = new Set(changes.map((c) => c.path).filter((p) => !paths || paths.includes(p)));
    const prev = t.adopted;
    // 前回の競合・部分反映フラグは、今回対象外かつ現在も変更が残っているファイルについてのみ維持する（追加指示で変更が解消されたファイルのフラグを残さない）
    const current = new Set(changes.map((c) => c.path));
    const keep = (list: readonly string[] | undefined) => (list ?? []).filter((p) => !done.has(p) && current.has(p));
    const partial = [...new Set([...keep(prev?.partial), ...(r.partial ?? [])])];
    t.adopted = {
      written: [...new Set([...(prev?.written ?? []), ...r.written])],
      conflicts: [...new Set([...keep(prev?.conflicts), ...r.conflicts])],
      merged: [...new Set([...(prev?.merged ?? []), ...r.merged])],
      ...(partial.length > 0 ? { partial } : {}),
    };
    const allHandled = allChangesApplied(w, changes, this.host.writer, snapshot);
    if (t.adopted.conflicts.length === 0 && partial.length === 0 && !skipped && allHandled) {
      t.status = "adopted";
      void this.closeSession(id);
      // 一括反映が完了した親タスクでは、マージに含まれたサブタスクも adopted に更新する（競合で除外されたサブタスクは ready のまま残す）
      if (t.plan) for (const i of t.plan.merge?.merged ?? []) {
        const c = this.tasks.get(t.plan.jobs[i]?.task ?? "");
        if (c?.status !== "ready") continue;
        c.status = "adopted";
        void this.closeSession(c.id);
        this.touch(c);
      }
    }
    this.touch(t);
    return t;
  }

  /**
   * 反映処理で変化する状態のスナップショット（タスク status、adopted 結果、部分反映の taken.json、サブタスクの status）を取得する。
   * 反映直前に記録し、反映の Undo（restoreAdopt）で元の状態へ戻すために使う。作業コピーが存在しない場合はエラーを投げる。
   */
  adoptState(id: string): AdoptState {
    const t = this.must(id);
    const w = this.workcopy(t);
    if (!w) throw new Error("作業コピーがありません");
    return {
      status: t.status,
      ...(t.adopted ? { adopted: structuredClone(t.adopted) } : {}),
      taken: readTakenRaw(w),
      children: t.plan ? this.childrenOf(t).map((c) => ({ id: c.id, status: c.status })) : [],
    };
  }

  /**
   * 反映の Undo 後にタスク記録を反映直前の状態へ復元する（ready に戻し、部分反映途中だった場合はその途中状態を復元する）。
   * プロジェクト本体のファイル内容の巻き戻しは呼び出し側（Studio サーバーの履歴管理）が担当する。
   */
  restoreAdopt(id: string, state: AdoptState): TaskRecord {
    const t = this.must(id);
    const w = this.workcopy(t);
    if (!w) throw new Error("作業コピーがありません");
    writeTakenRaw(w, state.taken);
    const review = this.reviews.get(t);
    if (review) review.taken = takenDigest(readTaken(w));
    t.status = state.status;
    if (state.adopted) t.adopted = structuredClone(state.adopted);
    else delete t.adopted;
    // 一括反映した分割実行タスクでは、adopted に遷移させたサブタスクの状態も元に戻す
    for (const c of state.children) {
      const child = this.tasks.get(c.id);
      if (!child || child.status === c.status) continue;
      child.status = c.status;
      this.touch(child);
    }
    this.touch(t);
    return t;
  }

  /** タスクの変更を破棄して作業コピーを削除する（タスク記録自体は履歴として残す）。 */
  async discard(id: string): Promise<TaskRecord> {
    const t = this.must(id);
    const parent = this.parentOf(t);
    // 古いターンを無効化する。削除が完了するまでは確認済みの提案と状態を残す。
    this.discarding.add(id);
    this.activeDispatch.set(id, ++this.dispatchSeq);
    try {
      // 分割実行の親タスクはフェーズを停止状態にしてから全サブタスクを破棄する（実行中サブタスクの終了時に待機中ジョブが新規起動しないようにする）
      if (t.plan) await this.cascade(t, (c) => this.discard(c.id));
      await this.preparing.get(id)?.();
      await this.closeSession(id);
      if (t.workcopy) removeWorkcopy(this.host.root, t.workcopy, this.host.env.PATH ?? "");
    } catch (error) {
      // 終了させたセッションは実行中に戻せない。完了済みの案はそのまま再試行できる。
      if (this.get(id) === t && jobState(t) === "running") {
        t.status = "failed";
        t.error = error instanceof Error ? error.message : String(error);
        this.touch(t);
      }
      throw error;
    } finally {
      this.discarding.delete(id);
    }
    this.copies.delete(id);
    if (t.status !== "adopted") t.status = "discarded";
    t.workcopy = null;
    this.reviews.delete(t);
    this.touch(t);
    // 個別のサブタスクを破棄した場合は親タスクのマージ結果を再計算する（破棄したサブタスクの変更を除外する）
    if (parent) this.remergeAfter(parent);
    return t;
  }

  /** 分割実行の親タスクを破棄・削除する際、フェーズを停止させてからサブタスクを順次処理する。カスケード処理中は都度の再マージを抑止する。 */
  private async cascade(parent: TaskRecord, each: (child: TaskRecord) => Promise<unknown>): Promise<void> {
    const plan = parent.plan!;
    if (plan.phase === "running" || plan.phase === "merging") plan.phase = "stopped";
    this.cascading.add(parent.id);
    try {
      for (const c of this.childrenOf(parent)) await each(c);
    } finally {
      this.cascading.delete(parent.id);
    }
  }

  /** サブタスクの破棄・削除後に親タスクのマージ結果を再計算する。 */
  private remergeAfter(parent: TaskRecord): void {
    const phase = parent.plan?.phase;
    if (this.cascading.has(parent.id) || this.tasks.get(parent.id) !== parent || parent.status === "adopted" || parent.status === "discarded" || this.discarding.has(parent.id)) return;
    if (phase === "done" || phase === "running") this.mergeSoon(parent, phase === "done");
  }

  /** タスク記録と作業コピーを完全に削除する。実行中の相談タスクがあれば停止してから削除する。 */
  async remove(id: string): Promise<void> {
    const t = this.tasks.get(id);
    if (!t) return;
    const parent = this.parentOf(t);
    // 分割実行の親タスクはフェーズを停止してからサブタスクの記録もすべて削除する
    if (t.plan) await this.cascade(t, (c) => this.remove(c.id));
    const stop = this.cancelers.get(id);
    this.cancelers.delete(id);
    // すでに完了しているタスクの停止エラーは無視する
    if (stop) await Promise.resolve(stop()).catch(() => undefined);
    // 作業コピーがすでに存在せず破棄に失敗しても記録の削除は続行する
    await this.discard(id).catch(() => undefined);
    this.dropTask(t);
    // ストリーミング用の遅延通知・遅延保存タイマーを解除し、削除後にファイルが書き戻されないようにする
    clearTimeout(this.notifications.get(id)?.timer);
    this.notifications.delete(id);
    clearTimeout(this.saveTimer.get(id));
    this.saveTimer.delete(id);
    rmSync(join(this.store, "tasks", `${id}.json`), { force: true });
    this.host.removed?.(t);
    if (parent) this.remergeAfter(parent);
  }

  /** 作業コピーのディレクトリパスを返す（プレビューでの比較テストプレイ等に使用）。 */
  workcopyPath(id: string): string | null {
    return this.get(id)?.workcopy?.path ?? null;
  }

  /** アセット表示のたびにベース情報をディスクから読み直さずに済むよう、タスクに紐づく Workcopy インスタンスを取得する。 */
  workcopyForTask(id: string): Workcopy | null {
    const task = this.get(id);
    return task ? this.workcopy(task) : null;
  }

  private collectReview(task: TaskRecord, w: Workcopy): void {
    const current = proposal(w, this.host.assets, this.host.rewrite?.(w));
    const assets = reviewAssets(w, this.host.root, this.host.assets, this.host.assetLimit);
    const mergeResults = this.reviews.get(task)?.mergeResults;
    this.reviews.set(task, { source: current.source, shown: current.shown, taken: takenDigest(current.taken), assets, ...(mergeResults ? { mergeResults } : {}) });
    task.changes = current.changes;
  }

  /** 表示時も同じベース、部分反映位置、素材の書き換えを使う。 */
  pair(id: string, path: string) {
    const task = this.must(id);
    const w = this.workcopy(task);
    if (!w) throw new Error("作業コピーがありません");
    return reviewPair(w, path, this.host.writer, task.status === "ready" ? this.reviews.get(task) : undefined, this.host.rewrite?.(w));
  }

  /** 選択した素材を全件確認してから書き込みへ進む。ファイルの読み直し時は実際のバイト列も比較する。 */
  checkAssets(id: string, paths: readonly string[]): void {
    const task = this.must(id);
    const w = this.workcopy(task);
    const review = this.reviews.get(task);
    if (this.discarding.has(id) || !w || !review?.assets || (task.status !== "ready" && task.status !== "adopted")) staleProposal();
    if (new Set(paths).size !== paths.length || paths.some((p) => !Object.hasOwn(review.assets, p))) staleProposal();
    const now = reviewAssets(w, this.host.root, this.host.assets, this.host.assetLimit, paths);
    if (paths.some((p) => review.assets[p] !== now[p])) staleProposal();
  }

  checkAssetBytes(id: string, path: string, bytes: Buffer): void {
    if (this.discarding.has(id)) staleProposal();
    checkAsset(this.reviews.get(this.must(id)), path, bytes);
  }

  /** 素材名が変わったときは確認済みの原文が同じ場合に限り、表示用の照合印を更新する。 */
  assetMovesChanged(id: string): void {
    const task = this.must(id);
    const w = this.workcopy(task);
    const review = this.reviews.get(task);
    if (w && review) {
      try {
        const current = proposal(w, this.host.assets, this.host.rewrite?.(w));
        if (current.source === review.source && takenDigest(current.taken) === review.taken) review.shown = current.shown;
        else this.reviews.delete(task);
      } catch {
        // 書き換え後の提案を確認できなければ、旧い照合印では反映を許可しない。
        this.reviews.delete(task);
      }
    }
    this.touch(task);
  }

  /** 作業コピーの変更ファイル検出と品質ゲートを再実行する。 */
  async recheck(id: string): Promise<TaskRecord> {
    const t = this.must(id);
    if (this.isTerminal(t) || jobState(t) === "running") staleProposal();
    if (t.plan) {
      // 自動マージと同じ列で再実行し、実行中の子や先行中の再マージに割り込まない。
      if (t.plan.phase !== "done" || (this.mergeBusy.get(id) ?? 0) > 0 || this.childrenOf(t).some((c) => jobState(c) === "running")) staleProposal();
      this.mergeSoon(t, true);
      await this.mergeChain.get(id);
    } else {
      const expanding = this.ensureFull(id);
      if (expanding) {
        await expanding;
        return this.recheck(id);
      }
      if (!this.workcopy(t)) staleProposal();
      await this.collect(t);
    }
    if (this.get(id) !== t || t.status !== "ready") staleProposal();
    return t;
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([this.cleaning, ...this.expanding.values()]);
    await Promise.all([...this.preparing.values()].map((stop) => stop()));
    for (const id of [...this.sessions.keys()]) await this.closeSession(id);
    for (const update of this.notifications.values()) clearTimeout(update.timer);
    this.notifications.clear();
    for (const [id, timer] of this.saveTimer) {
      clearTimeout(timer);
      const task = this.get(id);
      if (task) this.save(task);
    }
    this.saveTimer.clear();
  }

  // ---- 分割実行（親エージェントによる計画作成とサブタスク並列実行。docs/design/ai-mode.md 第 10 章 1） ----

  /**
   * 分割実行の計画を作成する。親タスク記録を作成してサブタスク分割を非同期で開始し、即座に記録を返す。
   * 分割が完了すると phase が review になり、ユーザーが確認・開始するまでサブタスクは起動しない。
   * ask は親エージェントへの読み取り専用クエリ関数、defs はサブタスクに割り当て可能なエージェント定義マップ（親自身を含む）。
   */
  plan(o: { prompt: string; agent: PlanAgent; target?: TaskRecord["target"]; planPrompt: string; ask(prompt: string, signal: AbortSignal): Promise<string>; defs: ReadonlyMap<string, PlanAgent> }): TaskRecord {
    const now = new Date().toISOString();
    const t: TaskRecord = {
      id: this.newId(now),
      prompt: o.prompt,
      group: randomUUID().slice(0, 8),
      slot: 0,
      agent: { id: o.agent.id, name: o.agent.name, protocol: o.agent.protocol, ...(o.agent.options && Object.keys(o.agent.options).length > 0 ? { options: o.agent.options } : {}), ...(o.agent.label ? { label: o.agent.label } : {}) },
      capabilities: null,
      status: "running",
      workcopy: null,
      created: now,
      updated: now,
      ...(o.target ? { target: o.target } : {}),
      events: [],
      changes: [],
      gate: null,
      plan: { phase: "planning", jobs: [], parallel: PLAN_PARALLEL_DEFAULT },
    };
    this.addTask(t);
    this.planDefs.set(t.id, o.defs);
    this.save(t);
    void this.runPlan(t, o.planPrompt, o.ask);
    return t;
  }

  private async runPlan(t: TaskRecord, prompt: string, ask: (prompt: string, signal: AbortSignal) => Promise<string>): Promise<void> {
    const ctl = new AbortController();
    this.cancelers.set(t.id, () => ctl.abort());
    try {
      this.push(t, { type: "status", text: "子の仕事に分けています" });
      const answer = await ask(prompt, ctl.signal);
      const plan = ctl.signal.aborted ? null : parsePlanAnswer(answer, (file) => this.scenesOf(file));
      if (ctl.signal.aborted) throw new Error("止めました");
      if (!plan) throw new Error("親のエージェントの答えから、子の仕事の一覧を読めませんでした");
      t.plan = { ...t.plan!, phase: "review", jobs: plan.jobs, ...(plan.shared ? { shared: plan.shared } : {}) };
      t.status = "ready";
      this.push(t, { type: "status", text: `子の仕事 ${plan.jobs.length} 件に分けました` });
    } catch (e) {
      if (ctl.signal.aborted) {
        t.plan!.phase = "stopped";
        t.status = "cancelled";
      } else {
        t.plan!.phase = "failed";
        t.status = "failed";
        t.error = e instanceof Error ? e.message : String(e);
      }
      this.touch(t);
    } finally {
      this.cancelers.delete(t.id);
    }
  }

  /** 分割実行の計画を編集する。review 中は全項目を編集でき、実行開始後は未起動のサブタスクと並列実行数のみ変更できる（起動済みサブタスクは変更不可）。 */
  planEdit(id: string, edit: { jobs?: unknown; parallel?: unknown }): TaskRecord {
    const t = this.mustPlan(id);
    const plan = t.plan!;
    if (plan.phase === "planning") throw new Error("親が分けている途中です");
    if (plan.phase !== "review" && plan.phase !== "running" && plan.phase !== "paused") throw new Error("この計画は直せません");
    if (edit.jobs !== undefined) {
      const { jobs: next, dropped } = cleanJobs(edit.jobs, (file) => this.scenesOf(file), true);
      if (dropped > 0) throw new Error("台本にないファイルかシーンの仕事があります");
      if (plan.phase !== "review") {
        // 起動済みのサブタスクは元のインデックス・内容のまま維持されている必要がある（インデックスがずれると子タスク記録との対応が壊れるため）
        plan.jobs.forEach((job, i) => {
          if (job.task && JSON.stringify(next[i]) !== JSON.stringify(job)) throw new Error("動かし始めた仕事は変えられません");
        });
      } else {
        // review フェーズ中はまだ子タスク記録が存在しないため task ID 参照をクリアする
        for (const job of next) delete job.task;
      }
      plan.jobs = next;
    }
    if (edit.parallel !== undefined) plan.parallel = clampParallel(edit.parallel);
    this.touch(t);
    if (plan.phase === "running") this.schedule(t);
    return t;
  }

  /**
   * 分割実行を開始する（review 完了後の初回開始および Studio 再起動で paused になった計画の再開）。
   * シナリオから担当範囲（シーン実在確認・重複チェック）を再検証し、並列上限数までサブタスクを起動する。
   * defs はサブタスクに割り当て可能なエージェント定義マップ（親自身を含む）。
   */
  planStart(id: string, defs: ReadonlyMap<string, PlanAgent>, context?: string): TaskRecord {
    const t = this.mustPlan(id);
    const plan = t.plan!;
    if (plan.phase !== "review" && plan.phase !== "paused") throw new Error("この計画は、確認のあとにだけ始められます");
    const cleaned = cleanJobs(plan.jobs, (file) => this.scenesOf(file), true).jobs;
    if (cleaned.length === 0) throw new Error("子の仕事がありません");
    if (cleaned.length !== plan.jobs.length) throw new Error("台本にないファイルかシーンの仕事があります。計画を直してください");
    const overlaps = overlappingJobs(cleaned);
    if (overlaps.length > 0) throw new Error(`担当が重なっています: 仕事 ${overlaps[0]![0] + 1} と ${overlaps[0]![1] + 1}${overlaps.length > 1 ? ` ほか ${overlaps.length - 1} 組` : ""}`);
    for (const job of cleaned) {
      const agent = job.agent?.id ?? t.agent.id;
      if (!defs.has(agent)) throw new Error(`エージェント ${agent} が見つかりません`);
    }
    plan.jobs = cleaned;
    if (context && !plan.context) plan.context = context;
    plan.group ??= randomUUID().slice(0, 8);
    plan.phase = "running";
    t.status = "running";
    delete t.error;
    this.planDefs.set(id, defs);
    this.push(t, { type: "status", text: `子の仕事 ${cleaned.length} 件を、同時に ${plan.parallel} 件まで動かします` });
    this.schedule(t);
    return t;
  }

  /** 分割実行全体を停止する。実行中のサブタスクを中断して未開始ジョブの起動を止め、それまでのマージ結果は保持する。 */
  async planStop(id: string): Promise<TaskRecord> {
    const t = this.mustPlan(id);
    const plan = t.plan!;
    if (plan.phase === "planning") {
      await this.cancelers.get(id)?.();
      return t;
    }
    this.planStopSeq.set(id, (this.planStopSeq.get(id) ?? 0) + 1);
    plan.phase = "stopped";
    t.status = "cancelled";
    this.touch(t);
    // すでに終了していたサブタスクの中断エラーは無視する
    for (const c of this.childrenOf(t)) if (jobState(c) === "running") await this.cancel(c.id).catch(() => undefined);
    return t;
  }

  /**
   * 計画の中で失敗・中止したサブタスク単体を再実行する（新しい作業コピーと新しいディスパッチ世代で起動し直し、完了後に再統合する）。
   */
  async planRetry(id: string, jobIndex: number, defs: ReadonlyMap<string, PlanAgent>): Promise<TaskRecord> {
    const t = this.mustPlan(id);
    const plan = t.plan!;
    if (!Number.isInteger(jobIndex) || jobIndex < 0 || jobIndex >= plan.jobs.length) throw new Error("その仕事はありません");
    if (plan.phase !== "running" && plan.phase !== "done" && plan.phase !== "paused" && plan.phase !== "stopped") {
      throw new Error("この計画は直せません");
    }
    const job = plan.jobs[jobIndex]!;
    const old = job.task ? this.tasks.get(job.task) : undefined;
    const state = jobState(old);
    if (!old || (state !== "failed" && state !== "cancelled")) {
      throw new Error("失敗または中止したサブタスクだけ再実行できます");
    }
    const agentId = job.agent?.id ?? t.agent.id;
    if (!defs.has(agentId)) throw new Error(`エージェント ${agentId} が見つかりません`);
    const stopSeq = this.planStopSeq.get(id) ?? 0;
    // 停止・破棄や別の再実行が割り込んだ場合は、旧ジョブの記録も作業コピーも消さない。
    const current = () => !this.isTerminal(t) && t.plan === plan && plan.jobs[jobIndex] === job
      && (this.planStopSeq.get(id) ?? 0) === stopSeq && job.task === old.id && this.get(old.id) === old
      && !this.discarding.has(old.id) && jobState(old) === state;
    await this.preparing.get(old.id)?.();
    if (!current()) return t;
    await this.closeSession(old.id);
    if (!current()) return t;
    if (old.workcopy) removeWorkcopy(this.host.root, old.workcopy, this.host.env.PATH ?? "");
    this.copies.delete(old.id);
    this.activeDispatch.delete(old.id);
    clearTimeout(this.notifications.get(old.id)?.timer);
    this.notifications.delete(old.id);
    clearTimeout(this.saveTimer.get(old.id));
    this.saveTimer.delete(old.id);
    this.dropTask(old);
    rmSync(join(this.store, "tasks", `${old.id}.json`), { force: true });
    delete job.task;
    this.host.removed?.(old);
    this.planDefs.set(id, defs);
    plan.phase = "running";
    t.status = "running";
    delete t.error;
    this.touch(t);
    this.schedule(t);
    return t;
  }

  private mustPlan(id: string): TaskRecord {
    const t = this.must(id);
    if (!t.plan) throw new Error("計画の依頼ではありません");
    return t;
  }

  /** 指定シナリオファイル内のシーンラベル（`#label`）一覧を返す。ファイルが存在しないか不正なパスの場合は null を返す。 */
  private scenesOf(file: string): string[] | null {
    if (file.includes("\\") || file.includes("\0") || file.split("/").some((p) => p === "" || p.startsWith("."))) return null;
    const text = this.host.writer.read(`${this.host.scenario ?? "scenario"}/${file}.lim`);
    return text === null ? null : sceneRanges(text).map((r) => r.label);
  }

  /** 分割実行の親タスクに属するサブタスク記録一覧を返す。 */
  private childrenOf(parent: TaskRecord): TaskRecord[] {
    const group = parent.plan?.group;
    if (!group) return [];
    return this.threadTasks(threadOf(parent)).filter((c) => c.group === group && c.thread === threadOf(parent) && c.id !== parent.id);
  }

  private parentOf(child: TaskRecord): TaskRecord | null {
    if (!child.thread) return null;
    for (const p of this.byThread.get(child.thread) ?? []) if (p.plan && p.plan.group === child.group) return p;
    return null;
  }

  private newId(now: string): string {
    return `${now.replace(/[-:T.Z]/g, "").slice(0, 14)}-${randomUUID().slice(0, 6)}`;
  }

  /** サブタスクのターン終了時（ready, failed, cancelled）に次ジョブのスケジュールと親タスクの再マージを行う。 */
  private onSettled(t: TaskRecord): void {
    const parent = this.parentOf(t);
    if (!parent?.plan) return;
    if (this.cascading.has(parent.id)) return;
    const finished = this.schedule(parent);
    if (finished) return;
    // サブタスクの結果が変化した場合（初回完了、追加プロンプト完了、失敗等）に親タスクのマージ結果を更新する
    if (parent.plan.phase === "running" && jobState(t) === "ready") this.mergeSoon(parent, false);
    else if (parent.plan.phase === "done" && parent.status !== "adopted" && parent.status !== "discarded" && !this.discarding.has(parent.id)) this.mergeSoon(parent, true);
  }

  /** 実行可能な待機中サブタスクを起動する。全ジョブが完了し新規起動対象がなくなった場合は最終マージを開始して true を返す。 */
  private schedule(parent: TaskRecord): boolean {
    const plan = parent.plan;
    const defs = this.planDefs.get(parent.id);
    if (!plan || plan.phase !== "running" || !defs) return false;
    // 記録が削除されたサブタスクは cancelled 扱いとし、再起動しない
    const states = plan.jobs.map((job) => (job.task ? (this.tasks.has(job.task) ? jobState(this.tasks.get(job.task)) : "cancelled") : "waiting"));
    const go = nextJobs(plan.jobs, states, plan.parallel);
    for (const i of go) this.startChild(parent, i, defs);
    if (go.length > 0 || states.includes("running")) return false;
    plan.phase = "merging";
    this.touch(parent);
    this.mergeSoon(parent, true);
    return true;
  }

  /** 単一のサブタスクを起動する（子タスク記録と作業コピーを作成して実行開始。先行依存ジョブがあればその変更を重ねた状態から開始する）。 */
  private startChild(parent: TaskRecord, i: number, defs: ReadonlyMap<string, PlanAgent>): void {
    const plan = parent.plan!;
    const job = plan.jobs[i]!;
    const base = defs.get(job.agent?.id ?? parent.agent.id)!;
    const options = job.agent ? job.agent.options : parent.agent.options;
    const def: PlanAgent = { ...base, ...(options && Object.keys(options).length > 0 ? { options } : {}) };
    const overlay = this.overlayFor(parent, i);
    const scenario = this.host.scenario ?? "scenario";
    const file = `${scenario}/${job.scope.file}.lim`;
    const text = overlay?.get(file) ?? this.host.writer.read(file) ?? "";
    const ranges = scopeRanges(text, job.scope);
    const from = ranges ? Math.min(...ranges.map((r) => r[0])) : 1;
    const to = ranges ? Math.max(...ranges.map((r) => r[1])) : text.split("\n").length;
    const places = job.scope.scenes?.length ? job.scope.scenes.map((s) => `#${s}`).join("、") : "ファイル全体";
    const now = new Date().toISOString();
    const t: TaskRecord = {
      id: this.newId(now),
      prompt: `${job.prompt}\n\n担当: ${file} の ${places}（${from}〜${to} 行）。この外の行は変えないでください。ほかの仕事が、別の作業コピーで同時に進んでいます。`,
      group: plan.group!,
      slot: i,
      thread: threadOf(parent),
      agent: { id: def.id, name: def.name, protocol: def.protocol, ...(def.options && Object.keys(def.options).length > 0 ? { options: def.options } : {}), ...(def.label ? { label: def.label } : {}) },
      capabilities: null,
      status: "preparing",
      workcopy: null,
      created: now,
      updated: now,
      target: { file: job.scope.file, line: from, ...(to > from ? { to } : {}), ...(job.scope.scenes?.length === 1 ? { label: job.scope.scenes[0]! } : {}) },
      events: [],
      changes: [],
      gate: null,
    };
    this.addTask(t);
    job.task = t.id;
    this.save(t);
    this.touch(parent);
    void this.run(t, def, overlay);
  }

  /** 先行依存ジョブ（after）の変更をマージしたオーバーレイファイルマップを生成する（依存なしなら undefined、競合したジョブの変更は除外）。 */
  private overlayFor(parent: TaskRecord, i: number): Map<string, string> | undefined {
    const plan = parent.plan!;
    const after = plan.jobs[i]!.after ?? [];
    if (after.length === 0) return undefined;
    const results = this.resultsOf(parent, after);
    return mergeChildren((p) => this.host.writer.read(p), results, this.host.scenario ?? "scenario").files;
  }

  /** 完了済みサブタスク（ready または adopted）の変更結果（スコープ、初期ベース、変更後ファイル内容）を収集する。 */
  private resultsOf(parent: TaskRecord, only?: readonly number[]): ChildResult[] {
    const out: ChildResult[] = [];
    parent.plan!.jobs.forEach((job, i) => {
      if (only && !only.includes(i)) return;
      const c = job.task ? this.tasks.get(job.task) : undefined;
      if (!c || (c.status !== "ready" && c.status !== "adopted")) return;
      const w = this.workcopy(c);
      if (!w) return;
      const files = new Map<string, string | null>();
      for (const f of changedFiles(w, this.host.assets)) files.set(f.path, f.kind === "deleted" ? null : draftText(w, f.path));
      out.push({ job: i, scope: job.scope, base: w.base, files });
    });
    return out;
  }

  private mergeChain = new Map<string, Promise<void>>();

  /** サブタスク結果を直列キューで再マージする（final が true の場合はマージ完了時点で計画全体を完了状態にする）。 */
  private mergeSoon(parent: TaskRecord, final = false): void {
    this.mergeBusy.set(parent.id, (this.mergeBusy.get(parent.id) ?? 0) + 1);
    const next = (this.mergeChain.get(parent.id) ?? Promise.resolve())
      .then(() => this.mergeNow(parent, final))
      .catch((e: unknown) => {
        if (this.isPlanStopped(parent)) return;
        parent.error = e instanceof Error ? e.message : String(e);
        if (final && parent.plan) {
          parent.plan.phase = "done";
          parent.status = "failed";
        }
        this.touch(parent);
      })
      .finally(() => this.mergeBusy.set(parent.id, (this.mergeBusy.get(parent.id) ?? 1) - 1));
    this.mergeChain.set(parent.id, next);
  }

  /** 親タスクごとの保留中マージ処理カウント（0 より大きい間は古い結果での反映をブロックする）。 */
  private mergeBusy = new Map<string, number>();
  /** カスケード破棄・削除を実行中の親タスク ID 集合（個々の子タスク終了に伴う再マージを抑止する）。 */
  private cascading = new Set<string>();

  /**
   * 完了済みサブタスクの変更を単一の変更セットへマージする。プロジェクト本体の現在状態から親用の新規作業コピーを作成し、
   * 各サブタスクの変更（シナリオ、その他テキストファイル、アセット）を順に重ねて、変更一覧と品質ゲート結果を親タスクに記録する。
   * 前回のマージ用作業コピーは削除し、競合したサブタスクはマージから除外する（子タスク単位で個別確認・反映できる）。
   */
  private async mergeNow(parent: TaskRecord, final: boolean): Promise<void> {
    const plan = parent.plan;
    if (!plan || this.isPlanStopped(parent)) return;
    const scenario = this.host.scenario ?? "scenario";
    const assets = this.host.assets ?? "assets";
    const results = this.resultsOf(parent);
    const outcome = mergeChildren((p) => this.host.writer.read(p), results, scenario);
    if (parent.workcopy) removeWorkcopy(this.host.root, parent.workcopy, this.host.env.PATH ?? "");
    parent.workcopy = null;
    this.copies.delete(parent.id);
    parent.changes = [];
    this.reviews.delete(parent);
    parent.gate = null;
    const conflicts = [...outcome.conflicts];
    let issues: PlanIssue[] = [];
    if (outcome.merged.length > 0) {
      const w = await createWorkcopy(this.host.root, join(this.store, "work", parent.id), { path: this.host.env.PATH ?? "", ...(this.host.assets ? { assets: this.host.assets } : {}) });
      for (const [path, text] of outcome.files) {
        const target = workFile(w.path, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
      }
      // マージされたサブタスクのアセット変更をコピーする（同一アセットを異なる内容で変更したサブタスクがある場合は先行ジョブを優先し、後続を競合として記録する）
      const placed = new Map<string, Buffer>();
      for (const r of results) {
        if (!outcome.merged.includes(r.job)) continue;
        const c = this.tasks.get(plan.jobs[r.job]!.task!)!;
        const cw = this.workcopy(c);
        if (!cw) continue;
        for (const a of diffAssets(cw, this.host.root, assets).changes) {
          const from = workFile(cw.path, join(workcopyAssets(assets), a.path));
          const body = readFileSync(from);
          const earlier = placed.get(a.path);
          if (earlier) {
            if (Buffer.compare(earlier, body) !== 0) conflicts.push({ path: `${assets}/${a.path}`, job: r.job });
            continue;
          }
          placed.set(a.path, body);
          const to = workFile(w.path, join(workcopyAssets(assets), a.path));
          mkdirSync(dirname(to), { recursive: true });
          copyFileSync(from, to);
        }
      }
      // マージ処理中に親タスクが破棄・削除された場合は、作成した作業コピーを破棄して終了する
      if (this.isPlanStopped(parent)) {
        removeWorkcopy(this.host.root, w, this.host.env.PATH ?? "");
        return;
      }
      this.copies.set(parent.id, w);
      parent.workcopy = { kind: w.kind, path: w.path };
      this.collectReview(parent, w);
      parent.gate = parent.changes.length > 0 ? await this.host.gate(w.path, parent.changes).catch((e: unknown) => ({ ok: false, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [], error: e instanceof Error ? e.message : String(e) })) : null;
      if (final && this.host.checkPlan && parent.changes.length > 0) {
        issues = await this.host.checkPlan(w.base, outcome.files, outcome.merged.map((i) => plan.jobs[i]!));
      }
      if (this.isPlanStopped(parent) || parent.workcopy?.path !== w.path) return;
    }
    plan.merge = { merged: outcome.merged, conflicts, outside: outcome.outside, ...(issues.length ? { issues } : {}) };
    if (final) {
      plan.phase = "done";
      parent.status = outcome.merged.length > 0 ? "ready" : "failed";
      if (parent.status === "failed") parent.error = "子の仕事のどれも、まとめられませんでした";
      else delete parent.error;
    }
    this.touch(parent);
  }

  private planDefs = new Map<string, ReadonlyMap<string, PlanAgent>>();

  // ---- 内部ヘルパー ----

  private must(id: string): TaskRecord {
    const t = this.tasks.get(id);
    if (!t) throw new Error(`仕事 ${id} はありません`);
    return t;
  }

  private workcopy(t: TaskRecord): Workcopy | null {
    if (!t.workcopy) return null;
    let w = this.copies.get(t.id);
    if (!w) {
      w = openWorkcopy(t.workcopy.path) ?? undefined;
      if (w) this.copies.set(t.id, w);
    }
    return w ?? null;
  }

  private async run(t: TaskRecord, def: AgentDefinition, overlay?: ReadonlyMap<string, string>, attachments?: readonly PromptAttachment[]): Promise<void> {
    try {
      let inputs: PromptAttachment[] | undefined;
      await this.prepareTurn(t, def, (session, signal, dispatchId) => this.turn(t, session, signal, t.prompt, inputs, dispatchId), async (stopped) => {
        this.push(t, { type: "status", text: "作業コピーを作っています" });
        // 呼び出し元へタスク記録を先に返せるようイベントループを 1 ティック譲り、その間にキャンセルされていたら作業コピー作成もスキップする
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (stopped()) return;
        const dest = join(this.store, "work", t.id);
        const w = await createWorkcopy(this.host.root, dest, { path: this.host.env.PATH ?? "", ...(this.host.assets ? { assets: this.host.assets } : {}), ...(overlay && overlay.size > 0 ? { overlay } : {}) });
        this.copies.set(t.id, w);
        t.workcopy = { kind: w.kind, path: w.path };
        if (attachments?.length && !stopped()) inputs = stageTaskAttachments(w.path, attachments);
        this.push(t, { type: "status", text: w.kind === "worktree" ? "git worktree で作業コピーを作りました" : "作品を写して作業コピーを作りました" });
      });
    } catch (e) {
      if (this.isTerminal(t)) return;
      t.status = "failed";
      t.error = e instanceof Error ? e.message : String(e);
      this.touch(t);
      this.onSettled(t);
    }
  }

  /** 作業コピー準備中やセッション接続中もキャンセルを受け付け、キャンセルされた場合はプロンプト送信前にセッションを閉じる。 */
  private async prepareTurn(
    t: TaskRecord,
    def: AgentDefinition | undefined,
    send: (session: AgentSession, signal: AbortSignal, dispatchId: number, freshConnect: boolean) => Promise<void>,
    setup?: (stopped: () => boolean) => Promise<void>,
    existingSession?: AgentSession,
  ): Promise<void> {
    const ctl = new AbortController();
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    const stop = () => { ctl.abort(); return done; };
    const dispatchId = ++this.dispatchSeq;
    this.activeDispatch.set(t.id, dispatchId);
    this.preparing.set(t.id, stop);
    t.status = "preparing";
    this.touch(t);
    const pKey = providerKeyOf(t.agent);
    let connectedFresh = false;
    try {
      if (setup) await setup(() => ctl.signal.aborted);
      let session = existingSession ?? this.warmSessions.get(t.id)?.get(pKey);
      if (!session || session.closed) {
        session = await this.guard.run(t.agent.id, async () => {
          if (!def) throw new Error("エージェントがもう動いていません");
          connectedFresh = true;
          return this.connect(t, def, dispatchId, t.providerThreads?.[pKey]?.sessionId);
        }, ctl.signal);
      } else {
        this.sessionDispatch.set(session, dispatchId);
        this.sessions.set(t.id, session);
        t.capabilities = session.capabilities;
      }
      await send(session, ctl.signal, dispatchId, connectedFresh);
    } catch (error) {
      if (this.activeDispatch.get(t.id) === dispatchId && !this.isTerminal(t)) {
        if (this.preparing.get(t.id) === stop) await this.dropProviderSession(t.id, pKey);
        if (!ctl.signal.aborted) {
          t.status = "failed";
          t.error = error instanceof Error ? error.message : String(error);
          this.touch(t);
          throw error;
        }
        t.status = "cancelled";
        this.touch(t);
        this.onSettled(t);
      }
    } finally {
      if (this.preparing.get(t.id) === stop) this.preparing.delete(t.id);
      finish();
    }
  }

  private async connect(t: TaskRecord, def: AgentDefinition, dispatchId: number, resumeSessionId?: string): Promise<AgentSession> {
    const w = this.workcopy(t);
    if (!w) throw new Error("作業コピーがありません");
    const mcp = this.host.mcp?.(w.path, mcpProfileOf(t));
    const assets = workcopyAssets(this.host.assets ?? "assets");
    const assetDir = join(w.path, assets);
    const assetsLinked = !!w.assetsLinked || !containedPath(w.path, assetDir) || lstatSync(assetDir, { throwIfNoEntry: false })?.isSymbolicLink() === true;
    const characterInstructions = t.character && this.host.characterInstructions ? await this.host.characterInstructions(t.character) : "";
    let session: AgentSession | null = null;
    const start: SessionStart = {
      cwd: w.path,
      ...(mcp ? { mcp } : {}),
      ...(t.agent.options ? { options: t.agent.options } : {}),
      ...(resumeSessionId ? { resumeSessionId } : {}),
      instructions: agentInstructions({ title: this.host.title, workcopy: w.path, assets, assetsLinked, mcp: !!mcp && def.protocol !== "cli", ...(t.target ? { target: t.target } : {}), ...(t.targets ? { targets: t.targets } : {}), ...(characterInstructions ? { characterInstructions } : {}), projectInstructions: this.host.projectInstructions?.() ?? "" }),
      env: this.host.env,
      onEvent: (e) => {
        if (!session || this.sessionDispatch.get(session) === this.activeDispatch.get(t.id)) {
          this.onEvent(t, e);
        }
      },
    };
    session = def.protocol === "acp" ? await startAcp(def, start)
      : def.protocol === "codex" ? await startCodex(def, start)
      : def.protocol === "claude" ? await startClaude(def, start)
      : await startCli(def, start);
    this.sessionDispatch.set(session, dispatchId);
    this.sessions.set(t.id, session);
    const pKey = providerKeyOf(t.agent);
    const map = this.warmSessions.get(t.id) ?? new Map<string, AgentSession>();
    const prev = map.get(pKey);
    if (prev && prev !== session) {
      void prev.close().catch(() => {
        // 置き換えられた古いセッションの終了失敗は無視する
        return undefined;
      });
    }
    map.delete(pKey);
    map.set(pKey, session);
    while (map.size > WARM_SESSIONS_PER_TASK) {
      const oldestKey = map.keys().next().value!;
      const oldest = map.get(oldestKey);
      map.delete(oldestKey);
      void oldest?.close().catch(() => {
        // 待機上限を超えて追い出したセッションの終了失敗は無視する
        return undefined;
      });
    }
    this.warmSessions.set(t.id, map);
    t.capabilities = session.capabilities;
    if (session.info.name || session.info.version) this.push(t, { type: "status", text: [session.info.name, session.info.version].filter(Boolean).join(" ") });
    return session;
  }

  private async turn(t: TaskRecord, session: AgentSession, signal: AbortSignal, text: string, attachments?: readonly PromptAttachment[], dispatchId?: number): Promise<void> {
    const end = await this.guard.run(t.agent.id, async () => {
      if (this.isTerminal(t) || !t.workcopy || (dispatchId !== undefined && this.activeDispatch.get(t.id) !== dispatchId)) {
        return { reason: "cancelled" as const };
      }
      // セッション実行開始後のキャンセルは実行中の AgentSession へ直接伝播させる
      this.preparing.delete(t.id);
      t.status = "running";
      delete t.error;
      delete t.stopped;
      this.touch(t);
      const plan = this.parentOf(t)?.plan;
      const prompt = plan ? [text, plan.context, plan.shared].filter(Boolean).join("\n\n") : text;
      const result = await session.prompt(prompt, attachments);
      if (session.closed && this.sessions.get(t.id) === session) await this.dropProviderSession(t.id, providerKeyOf(t.agent));
      if (result.reason === "failed" && (dispatchId === undefined || this.activeDispatch.get(t.id) === dispatchId)) {
        t.error = this.guard.recordError(t.agent.id, result.error) ?? result.error ?? "エージェントが失敗しました";
      }
      return result;
    }, signal);
    if (this.isTerminal(t) || (dispatchId !== undefined && this.activeDispatch.get(t.id) !== dispatchId)) return;
    this.forgetPending(t);
    await this.collect(t, dispatchId);
    if (this.isTerminal(t) || (dispatchId !== undefined && this.activeDispatch.get(t.id) !== dispatchId)) return;
    if (end.reason === "cancelled" && t.changes.length === 0) t.status = "cancelled";
    else if (end.reason === "failed" && t.changes.length === 0) t.status = "failed";
    // キャンセル時点で作業コピーに変更ファイルが残っている場合は status を ready のまま stopped フラグを立てる（UI で途中変更の確認と再実行を可能にする）
    else if (end.reason === "cancelled") t.stopped = true;
    if (end.reason !== "failed") {
      const pKey = providerKeyOf(t.agent);
      const turns = taskTurnsOf(t);
      t.providerThreads = {
        ...(t.providerThreads ?? {}),
        [pKey]: {
          turnCursor: turns.length,
          name: t.agent.name,
          ...(session.providerSessionId ? { sessionId: session.providerSessionId } : {}),
        },
      };
    }
    this.touch(t);
    this.onSettled(t);
  }

  /** 作業コピー内の変更ファイルを収集し、品質ゲートを実行する。 */
  private async collect(t: TaskRecord, dispatchId?: number): Promise<void> {
    const w = this.workcopy(t);
    if (!w) return;
    this.collectReview(t, w);
    const checked = this.reviews.get(t);
    // 旧仕様のシンボリックリンク共有時にエージェント（またはユーザー）が更新したアセット一覧を記録する
    const touched = assetsTouched(w, this.host.root, this.host.assets);
    if (touched.length > 0) t.assetsTouched = touched;
    else delete t.assetsTouched;
    t.status = "checking";
    this.touch(t);
    const gate = t.changes.length > 0 ? await this.host.gate(w.path, t.changes).catch((e: unknown) => ({ ok: false, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [], error: e instanceof Error ? e.message : String(e) })) : null;
    if (dispatchId !== undefined && this.activeDispatch.get(t.id) !== dispatchId) return;
    // 検査中に取り消し・破棄・別の版への更新が済んでいたら、以前の検査結果で ready に戻さない。
    if (this.get(t.id) !== t || t.status !== "checking" || this.reviews.get(t) !== checked) return;
    t.gate = gate;
    t.status = "ready";
    this.touch(t);
  }

  private onEvent(t: TaskRecord, e: AgentEvent): void {
    if (e.type === "approval") {
      // リスク判定（種別の正規化、ルール照合キー抽出、リスクレベル評価）を行ったうえで自動承認ルールと照合する
      const seen = this.review(t, e);
      if (this.autoAnswer(t, seen)) return;
      const waiting = this.pending.get(t.id) ?? new Map<string, Approval>();
      waiting.set(seen.id, seen);
      this.pending.set(t.id, waiting);
      t.status = "waiting";
      this.push(t, seen);
      return;
    }
    if (e.type === "approval-resolved") {
      // 自動承認したリクエストは pending に登録していないため解決イベントも記録しない。他に保留中の承認が残っていれば waiting 状態を維持する
      const waiting = this.pending.get(t.id);
      if (!waiting?.delete(e.id)) return;
      if (waiting.size === 0 && t.status === "waiting") t.status = "running";
    }
    this.push(t, e);
  }

  /** 承認イベントに正規化済み種別・照合キー・リスク判定を付与する（作業コピーのパスは論理パスと実パスの両方で照合する）。 */
  private review(t: TaskRecord, e: Approval): Approval {
    const path = t.workcopy?.path;
    const roots = path ? [path] : [];
    if (path) {
      // シンボリックリンク解決後のパスと OS 実表記（大文字・小文字）のパスも候補に加える（作業コピー削除済みの場合は論理パスのみで判定）
      for (const real of [realOf(path, false), realOf(path, true)]) if (real && !roots.includes(real)) roots.push(real);
    }
    const s = assessApproval(e, roots);
    // 読み取り・編集ともに、シンボリックリンク経由で作業コピー外を参照する場合は outside として確認を求める
    if (path && s.risk.level === "inside" && (s.kind === "edit" || s.kind === "read")) {
      const escaped = linkEscapes(e.paths ?? [], roots, path);
      if (escaped.length > 0) return { ...e, kind: s.kind, keys: [], risk: { level: "outside", reasons: escaped.map((p) => `outside:${p}`.slice(0, 200)).slice(0, 8) } };
    }
    return { ...e, kind: s.kind, keys: [...s.keys], risk: s.risk };
  }

  /**
   * 承認ルールにより確認不要と判定された場合は即座に自動承認して true を返す（ステータス履歴に自動承認ログのみ残す）。
   * 判定優先順位は approval-rules.ts の decideApproval（すべて任せる → 固定ルール → スレッドルール → エージェントルール → デフォルト）に従う。
   */
  private autoAnswer(t: TaskRecord, e: Approval): boolean {
    const level = approvalLevel(t.agent.options);
    const d = decideApproval({ kind: e.kind ?? "tool", keys: e.keys ?? [], risk: e.risk ?? { level: "unknown", reasons: [] } }, { level, request: this.requestRules(t), agent: this.agentRules(t) });
    if (d.action !== "allow") return false;
    const allow = allowOption(e.options);
    if (!allow) return false;
    const note = e.risk && RISK_NOTE[e.risk.level] ? `（${RISK_NOTE[e.risk.level]}）` : "";
    this.push(t, { type: "status", text: `尋ねずに許可しました: ${e.title}${e.detail ? ` ${e.detail.slice(0, 120)}` : ""}${note}` });
    // イベントハンドラを抜けてエージェント側が承認待ち状態に入ってから応答を返すようマイクロタスクで遅延させる
    queueMicrotask(() => this.sessions.get(t.id)?.answer(e.id, allow.id));
    return true;
  }

  /** 保留中の承認リクエストをすべてクリアし、未解決だったものには cancelled の解決イベントを記録する。 */
  private forgetPending(t: TaskRecord): void {
    const waiting = this.pending.get(t.id);
    this.pending.delete(t.id);
    for (const id of waiting?.keys() ?? []) this.push(t, { type: "approval-resolved", id, choice: "cancelled" });
  }

  /** 同一スレッドに属する全タスク記録を返す。 */
  private threadTasks(thread: string): TaskRecord[] {
    return [...(this.byThread.get(thread) ?? [])];
  }

  /** スレッド単位の一時承認ルール一覧を集約して返す（同一スレッド内のどのタスク記録に保存されていても有効）。 */
  private requestRules(t: TaskRecord): ApprovalRule[] {
    if (t.remote) return [];
    return this.threadTasks(threadOf(t)).flatMap((x) => x.approvalRules ?? []);
  }

  /** エージェント単位の永続承認ルール一覧を返す（取得失敗時は空配列）。 */
  private agentRules(t: TaskRecord): ApprovalRule[] {
    if (t.remote) return [];
    try {
      return (this.host.approvalRules?.(t.agent.id) ?? []).filter((r) => !r.agent || r.agent === t.agent.id);
    } catch {
      // 設定読み取りに失敗した場合はデフォルト判定（確認を求める側）にフォールバックする
      return [];
    }
  }

  /** 新しい承認ルールが追加された際、同一スレッド内で保留中の他リクエストを再評価し、合致するものを自動承認する（skip は直前に手動応答した承認）。 */
  private sweep(thread: string, skip: { id: string; approvalId: string }): void {
    for (const x of this.threadTasks(thread)) {
      const waiting = this.pending.get(x.id);
      if (!waiting) continue;
      for (const e of [...waiting.values()]) {
        if (x.id === skip.id && e.id === skip.approvalId) continue;
        const level = approvalLevel(x.agent.options);
        const d = decideApproval({ kind: e.kind ?? "tool", keys: e.keys ?? [], risk: e.risk ?? { level: "unknown", reasons: [] } }, { level, request: this.requestRules(x), agent: this.agentRules(x) });
        const allow = allowOption(e.options);
        if (d.action !== "allow" || d.by !== "request" || !allow) continue;
        this.push(x, { type: "status", text: `尋ねずに許可しました: ${e.title}${e.detail ? ` ${e.detail.slice(0, 120)}` : ""}` });
        this.sessions.get(x.id)?.answer(e.id, allow.id);
      }
    }
  }

  /** 同一スレッド内の全タスクが完了状態（adopted, discarded, failed, cancelled）になったら、スレッド単位の一時承認ルールを削除する。 */
  private dropFinishedRules(thread: string): void {
    const list = this.threadTasks(thread);
    if (!list.some((x) => x.approvalRules) || !list.every((x) => FINISHED.has(x.status))) return;
    for (const x of list) {
      if (!x.approvalRules) continue;
      delete x.approvalRules;
      this.host.changed(x);
      this.save(x);
    }
  }

  /** イベントをタスク記録に追加する（連続するメッセージチャンクは 1 件に結合する）。相談タスクの実行側からも利用される。 */
  push(t: TaskRecord, e: AgentEvent): void {
    const last = t.events.at(-1);
    // 同一メッセージ ID（または ID なし）の未完了メッセージチャンクは末尾イベントに追記する
    if (e.type === "message" && last?.type === "message" && !last.done && (e.id === undefined || e.id === last.id)) {
      last.text += e.text;
      if (e.done) last.done = true;
    } else if (e.type === "thought" && last?.type === "thought") {
      last.text += e.text;
      if (last.text.length > THOUGHT_KEEP) last.text = last.text.slice(-THOUGHT_KEEP);
    } else if (e.type === "thought") {
      t.events.push({ type: "thought", text: e.text.length > THOUGHT_KEEP ? e.text.slice(-THOUGHT_KEEP) : e.text });
    } else if (e.type === "tool") {
      const at = t.events.findIndex((x) => x.type === "tool" && x.id === e.id);
      if (at >= 0) {
        const prev = t.events[at] as typeof e;
        t.events[at] = { ...prev, ...e, title: e.title || prev.title, ...(e.detail || prev.detail ? { detail: e.detail || prev.detail } : {}) };
      } else t.events.push(e);
    } else t.events.push(e);
    while (t.events.length > EVENT_KEEP) t.events.shift();
    this.touch(t, (e.type === "message" && !e.done) || e.type === "thought");
  }

  private readonly notifications = new Map<string, { sent: number; timer?: ReturnType<typeof setTimeout> }>();
  private saveTimer = new Map<string, ReturnType<typeof setTimeout>>();

  /** タスク更新を通知してディスクへ保存する（ストリーミング中は通知と書き込みを間引く）。相談タスクの実行側からも利用される。 */
  touch(t: TaskRecord, streaming = false): void {
    if (this.tasks.get(t.id) !== t) return;
    // 連続した再チェック・部分反映でも、直前の確認画面と同じ印を発行しない。
    const previousTime = Date.parse(t.updated);
    t.updated = new Date(Number.isFinite(previousTime) && previousTime < 8.64e15 ? Math.max(Date.now(), previousTime + 1) : Date.now()).toISOString();
    // 状態遷移は複数箇所で起きるため、完了状態への到達をここで検知してスレッド単位の一時承認ルールをクリーンアップする
    if (!streaming && FINISHED.has(t.status)) this.dropFinishedRules(threadOf(t));
    const previous = this.notifications.get(t.id);
    if (!streaming) {
      clearTimeout(this.saveTimer.get(t.id));
      this.saveTimer.delete(t.id);
      clearTimeout(previous?.timer);
      this.notifications.delete(t.id);
      this.host.changed(t);
      return this.save(t);
    }
    // 初回チャンクは即座に通知し、以降は全イベントを記録しつつ一定間隔でスロットリングして最新状態を配信・保存する
    const now = performance.now();
    if (!previous || now - previous.sent >= 32) {
      clearTimeout(previous?.timer);
      this.notifications.set(t.id, { sent: now });
      this.host.changed(t);
    } else if (!previous.timer) {
      previous.timer = setTimeout(() => {
        delete previous.timer;
        previous.sent = performance.now();
        this.host.changed(t);
      }, 32 - (now - previous.sent));
    }
    if (this.saveTimer.has(t.id)) return;
    this.saveTimer.set(
      t.id,
      setTimeout(() => {
        this.saveTimer.delete(t.id);
        this.save(t);
      }, 1000),
    );
  }

  private save(t: TaskRecord): void {
    // 削除済みのタスク記録はディスクへ書き戻さない
    if (this.tasks.get(t.id) !== t) return;
    const dir = join(this.store, "tasks");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.${t.id}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`);
    writeFileSync(tmp, JSON.stringify({ ...t, proposalReview: this.reviews.get(t) }));
    renameSync(tmp, join(dir, `${t.id}.json`));
  }

  private async dropProviderSession(id: string, pKey: string): Promise<void> {
    const map = this.warmSessions.get(id);
    const s = map?.get(pKey);
    map?.delete(pKey);
    if (map && map.size === 0) this.warmSessions.delete(id);
    if (this.sessions.get(id) === s) this.sessions.delete(id);
    const t = this.tasks.get(id);
    if (t) this.forgetPending(t);
    await s?.close().catch(() => {
      // すでに終了しているプロセスの片付け失敗は無視する
      return undefined;
    });
  }

  private async closeSession(id: string): Promise<void> {
    const active = this.sessions.get(id);
    this.sessions.delete(id);
    const warm = this.warmSessions.get(id);
    this.warmSessions.delete(id);
    const all = new Set<AgentSession>();
    if (active) all.add(active);
    for (const s of warm?.values() ?? []) all.add(s);
    const t = this.tasks.get(id);
    if (t) this.forgetPending(t);
    else this.pending.delete(id);
    // すでに終了済みのセッションを閉じる際のエラーは無視する
    await Promise.all([...all].map((s) => s.close().catch(() => undefined)));
  }
}
