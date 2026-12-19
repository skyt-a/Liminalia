import { characterOf, isConsult, threadOf, type PlanPhase } from "@liminalia/editor/agent-types";
import type { AgentTaskView, AiThreadMeta } from "../../protocol.ts";
import { APPROVAL_EDITS } from "./ai-prefs.ts";
import { consultTitle } from "./consult.ts";
import { splitContext } from "./pick-info.ts";
import { targetWords } from "./agent-targets.ts";

/**
 * AI 依頼一覧および会話スレッドのデータモデル（UI 非依存: `docs/design/ai-mode.md` 第4.3章）。
 * フラットな `AgentTaskView` 配列を「スレッド（1つの会話 `Thread`）」と「ターン（1回の送信に対する複数案グループ `Turn`）」に階層化し、
 * 「要対応」「作業中」「完了」の3セクションに分類する。`thread` を持たない旧レコードは `group` 単位の単発スレッドとして扱う。
 * ブラインド比較（匿名比較）中のエージェント名秘匿は表示層側で制御する。
 */

/** ユーザーの1回の送信に対応する提案タスク群（複数エージェント比較時は送信時に決定された並び順、匿名比較時はシャッフル順）。 */
export interface Turn {
  id: string;
  list: AgentTaskView[];
  /** ターンの送信時刻（グループ内で最も早い作成時刻）。 */
  created: string;
  /** ターンの最終更新時刻（ストリーミング断片の到着ごとに更新される最新時刻）。 */
  updated: string;
}

/** 1つの会話スレッド（`turns` は送信順＝古い順）。 */
export interface Thread {
  id: string;
  turns: Turn[];
  /** スレッドの初回送信時刻。 */
  created: string;
  /** スレッド内の最終更新時刻。 */
  updated: string;
}

/** 依頼一覧のセクション区分（3 棚：ピン留め / 進行中 / 解決済み）。 */
export type Section = "pinned" | "active" | "settled";

/** スレッド整理状態マップ（スレッド ID → メタデータ）。 */
export type ThreadMetaMap = Readonly<Record<string, AiThreadMeta>>;

/** スレッド全体の集約ステータス（一覧の2行目サマリー文とステータスドット色の決定に使用）。 */
export type ThreadStatus =
  /** 分割計画の進行ステータス（`phase` は計画段階、`total` は全サブタスク数、`done` は完了サブタスク数）。 */
  | { kind: "plan"; phase: PlanPhase; total: number; done: number }
  | { kind: "waiting"; cases: number }
  | { kind: "review"; cases: number; added: number; removed: number }
  | { kind: "running"; consult: boolean; tools: number }
  | { kind: "adopted" }
  | { kind: "answered"; consult: boolean }
  | { kind: "failed" }
  | { kind: "cancelled" }
  | { kind: "discarded" };

/** タスクが現在実行中（承認待ちを含む）とみなすステータス集合。 */
const ACTIVE = new Set(["preparing", "running", "waiting", "checking"]);
const bySlot = (a: AgentTaskView, b: AgentTaskView) => (a.slot ?? 0) - (b.slot ?? 0) || a.created.localeCompare(b.created) || a.agent.name.localeCompare(b.agent.name);

/**
 * タスク配列からスレッド一覧を構築する（`hidden` は破棄処理中のグループ ID 集合で、サーバーの作業コピー削除完了を待たずに一覧から除外する）。
 * ストリーミング更新のたびに実行中スレッド同士の並び順が入れ替わらないよう、更新時刻ではなく「最終ターンの送信時刻」の降順で並べる。
 */
export function buildThreads(tasks: readonly AgentTaskView[], hidden: ReadonlySet<string> = new Set()): Thread[] {
  const byThread = new Map<string, Map<string, AgentTaskView[]>>();
  for (const t of tasks) {
    if (hidden.has(t.group)) continue;
    const turns = byThread.get(threadOf(t)) ?? new Map<string, AgentTaskView[]>();
    const group = turns.get(t.group);
    if (group) group.push(t);
    else turns.set(t.group, [t]);
    byThread.set(threadOf(t), turns);
  }
  const first = (list: readonly AgentTaskView[]) => list.reduce((m, t) => (m === "" || t.created < m ? t.created : m), "");
  const last = (list: readonly AgentTaskView[]) => list.reduce((m, t) => (t.updated > m ? t.updated : m), "");
  return [...byThread.entries()]
    .map(([id, groups]): Thread => {
      const turns = [...groups.entries()]
        .map(([group, list]): Turn => ({ id: group, list: list.sort(bySlot), created: first(list), updated: last(list) }))
        .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
      return { id, turns, created: turns[0]!.created, updated: turns.reduce((m, t) => (t.updated > m ? t.updated : m), "") };
    })
    .sort((a, b) => b.turns.at(-1)!.created.localeCompare(a.turns.at(-1)!.created) || a.id.localeCompare(b.id));
}

/**
 * サーバーから届く記録は差し替え式。ストリーミング更新で作成日時・所属・順序が
 * 同じなら、変更された会話だけを組み直し、他の会話と DOM の対応を維持する。
 * 一覧の再取得や削除で構造が変わるときは全体を再計算する。
 */
export function createThreadIndex() {
  const empty = new Set<string>();
  let last: readonly AgentTaskView[] = [];
  let filter: ReadonlySet<string> = empty;
  let threads: Thread[] = [];
  return (tasks: readonly AgentTaskView[], hidden: ReadonlySet<string> = empty): Thread[] => {
    let rebuild = hidden !== filter || tasks.length !== last.length;
    const changed = new Set<string>();
    if (!rebuild) for (let i = 0; i < tasks.length; i++) {
      const a = tasks[i]!;
      const b = last[i]!;
      if (a === b) continue;
      if (a.id !== b.id || a.group !== b.group || a.thread !== b.thread || a.created !== b.created) {
        rebuild = true;
        break;
      }
      if (!hidden.has(a.group)) changed.add(threadOf(a));
    }
    last = tasks;
    filter = hidden;
    if (rebuild) threads = buildThreads(tasks, hidden);
    else if (changed.size) {
      const updates = buildThreads(tasks.filter((t) => changed.has(threadOf(t))), hidden);
      const byId = new Map(updates.map((t) => [t.id, t]));
      threads = threads.map((t) => byId.get(t.id) ?? t);
    }
    return threads;
  };
}

/**
 * スレッドの既定タイトルを生成する（初回ターンの依頼文、クイック相談はアクション名＋補足指示、「キャラクターに聞く」は `asking(相手名)`）。
 */
export function defaultThreadTitle(thread: Thread, actions: Readonly<Record<string, string>>, asking: (name: string) => string): string {
  const first = thread.turns[0]!.list[0]!;
  const who = characterOf(first);
  if (who) return asking(who.name ?? who.id);
  // 自動添付されたコンテキストブロック（対象素材・診断問題・コメント本文など）はタイトルから除外する
  return splitContext(isConsult(first) ? consultTitle(first, actions) : first.prompt).text;
}

/**
 * スレッドの一覧タイトルを生成する（カスタムタイトルが設定されていれば優先し、未設定時は既定タイトルを返す）。
 */
export function threadTitle(thread: Thread, actions: Readonly<Record<string, string>>, asking: (name: string) => string, meta?: AiThreadMeta | null): string {
  const custom = meta?.title?.trim();
  return custom ? custom : defaultThreadTitle(thread, actions, asking);
}

/** 「キャラクターに聞く」スレッドの一覧2行目表示用サマリー情報。 */
export interface CharacterThreadInfo {
  /** 対話相手のキャラクター ID。 */
  id: string;
  /** 最新の質問におけるネタバレ知識範囲（`null` なら台詞とメモのみ）。 */
  until: { file: string; line: number } | null;
  /** スレッド内の質問ターン数。 */
  questions: number;
  /** 最新の質問の状態（応答待ち / 失敗・中止 / 回答完了）。 */
  state: "running" | "failed" | "answered";
}

/** スレッドが「キャラクターに聞く」会話であればサマリー情報を返し、通常の依頼・相談スレッドなら `null` を返す。 */
export function characterThread(thread: Thread): CharacterThreadInfo | null {
  const first = characterOf(thread.turns[0]!.list[0]!);
  if (!first) return null;
  const last = thread.turns.at(-1)!.list[0]!;
  const ask = characterOf(last) ?? first;
  const state = ACTIVE.has(last.status) ? "running" : last.status === "ready" || last.status === "adopted" ? "answered" : "failed";
  return { id: first.id, until: ask.until ?? null, questions: thread.turns.length, state };
}

/** ターン見出しに表示するユーザーの依頼テキストを返す（クイック相談はアクション表示名＋追記プロンプト）。 */
export function turnPrompt(turn: Turn, actions: Readonly<Record<string, string>>): string {
  const first = turn.list[0]!;
  return isConsult(first) ? consultTitle(first, actions) : first.prompt;
}

/** スレッド初回ターンの代表ターゲットを返す。 */
export const threadTarget = (thread: Thread): AgentTaskView["target"] | undefined => thread.turns[0]!.list[0]!.target;

/** ユーザーの確認・反映待ち状態にある提案タスクか判定する（完了済みかつ変更ファイルが1件以上残っていること）。 */
export const needsReview = (t: AgentTaskView): boolean => t.status === "ready" && t.changes.length > 0;

/**
 * 中断またはエラー停止したものの、途中までの変更ファイルが作業コピーに残っており確認可能なタスクか判定する
 * （分割計画の親マージタスクは再実行単位が異なるため除外）。
 */
export const interrupted = (t: AgentTaskView): boolean => needsReview(t) && !t.plan && (t.stopped === true || !!t.error);

/**
 * 分割計画スレッドの集約ステータスを算出する。サブタスクに承認待ちがあれば承認待ち、実行中なら完了数進捗、
 * 全サブタスク終了後は親タスクの確認待ち・反映済み・失敗ステータスを返す。
 */
function planStatus(thread: Thread, parent: AgentTaskView): ThreadStatus {
  const plan = parent.plan!;
  const kids = thread.turns.slice(1).flatMap((turn) => turn.list);
  if (kids.some((t) => t.status === "waiting")) return { kind: "waiting", cases: kids.filter((t) => t.status === "waiting").length };
  const done = kids.filter((t) => t.status === "ready" || t.status === "adopted").length;
  switch (plan.phase) {
    case "planning":
    case "review":
    case "running":
    case "merging":
    case "paused":
      return { kind: "plan", phase: plan.phase, total: plan.jobs.length, done };
    case "done":
      if (parent.status === "adopted") return { kind: "adopted" };
      if (needsReview(parent)) return { kind: "review", cases: 1, added: parent.changes.reduce((n, c) => n + c.added, 0), removed: parent.changes.reduce((n, c) => n + c.removed, 0) };
      return { kind: "failed" };
    case "stopped":
      return { kind: "cancelled" };
    default:
      return { kind: "failed" };
  }
}

/** スレッドの現在ステータスを最新ターンのタスク群から決定する（承認待ち → 確認待ち → 作業中 → 終了状態の優先順）。 */
export function statusOf(thread: Thread): ThreadStatus {
  const parent = thread.turns[0]?.list.find((t) => t.plan);
  if (parent) return planStatus(thread, parent);
  const list = thread.turns.at(-1)!.list;
  if (list.some((t) => t.status === "waiting")) return { kind: "waiting", cases: list.length };
  const review = list.filter(needsReview);
  if (review.length > 0) {
    const first = review[0]!;
    return { kind: "review", cases: review.length, added: first.changes.reduce((n, c) => n + c.added, 0), removed: first.changes.reduce((n, c) => n + c.removed, 0) };
  }
  const running = list.filter((t) => ACTIVE.has(t.status));
  if (running.length > 0) return { kind: "running", consult: running.every(isConsult), tools: Math.max(0, ...running.map((t) => t.events.filter((e) => e.type === "tool").length)) };
  if (list.some((t) => t.status === "adopted")) return { kind: "adopted" };
  if (list.some((t) => t.status === "ready")) return { kind: "answered", consult: list.every(isConsult) };
  if (list.some((t) => t.status === "failed")) return { kind: "failed" };
  if (list.some((t) => t.status === "cancelled")) return { kind: "cancelled" };
  return { kind: "discarded" };
}

/** スレッドが現在エージェント実行中（作業中または進行中プラン）かを判定する。 */
export function isRunningStatus(status: ThreadStatus): boolean {
  if (status.kind === "running") return true;
  return status.kind === "plan" && status.phase !== "review" && status.phase !== "paused";
}

/**
 * 提案を「反映（adopted）」または「破棄（discarded）」して作者が決着をつけた状態かを判定する。
 * 相談の回答到着（answered）・失敗（failed）・中止（cancelled）は作者が明示 Settle するまで進行中（active）に残す。
 */
export function isNativeSettled(status: ThreadStatus): boolean {
  return status.kind === "adopted" || status.kind === "discarded";
}

/** スレッドステータスから既定の所属棚（進行中 / 解決済み）を判定する。 */
export function sectionOf(status: ThreadStatus): "active" | "settled" {
  return isNativeSettled(status) ? "settled" : "active";
}

export const isPinned = (meta?: AiThreadMeta | null): boolean => meta?.pinned === true;
export const isUnread = (meta?: AiThreadMeta | null): boolean => meta?.unread === true;

/**
 * スレッドが手動で「解決済み（Settled）」扱いになっているかを判定する。
 * 実行中またはスレッドの最終更新時刻が `settledAt` より新しくなった場合は自動解除扱いとする。
 */
export function isManuallySettled(thread: Thread, status: ThreadStatus, meta?: AiThreadMeta | null): boolean {
  if (isRunningStatus(status) || !meta?.settledAt) return false;
  const settledAt = Date.parse(meta.settledAt);
  const updated = Date.parse(thread.updated);
  return Number.isFinite(settledAt) && (!Number.isFinite(updated) || updated <= settledAt);
}

/**
 * スレッドが「解決済み（Settled）」状態にあるかを判定する。
 * 手動 Settle 中、または提案を反映・破棄済みかつ手動で未解決へ戻されていない場合に true を返す。
 */
export function isSettled(thread: Thread, status: ThreadStatus, meta?: AiThreadMeta | null): boolean {
  if (isRunningStatus(status)) return false;
  if (isManuallySettled(thread, status, meta)) return true;
  return isNativeSettled(status) && meta?.reopened !== true;
}

/** 整理メタデータ（ピン留め・解決済み）を考慮したスレッドの実効セクションを返す。 */
export function effectiveSection(thread: Thread, status: ThreadStatus, meta?: AiThreadMeta | null): Section {
  if (isPinned(meta)) return "pinned";
  return isSettled(thread, status, meta) ? "settled" : "active";
}

/** スレッドの Settle / Unsettle 操作後のメタデータを算出する。 */
export function applySettleMeta(thread: Thread, status: ThreadStatus, settle: boolean, prev?: AiThreadMeta | null, now = Date.now()): AiThreadMeta {
  const { settledAt: _s, reopened: _r, unread: _u, pinned, ...rest } = prev ?? {};
  const native = isNativeSettled(status);
  if (settle) {
    if (native) return rest;
    const updated = Date.parse(thread.updated);
    const stamp = new Date(Number.isFinite(updated) ? Math.max(now, updated) : now).toISOString();
    return { ...rest, settledAt: stamp };
  }
  const base: AiThreadMeta = pinned ? { ...rest, pinned } : rest;
  if (native) return { ...base, reopened: true };
  return base;
}

/** 削除済みスレッドの整理メタデータを取り除く（変化がなければ元の参照をそのまま返す）。 */
export function pruneThreadMeta(meta: ThreadMetaMap, alive: (id: string) => boolean): ThreadMetaMap {
  let changed = false;
  const next: Record<string, AiThreadMeta> = {};
  for (const [id, v] of Object.entries(meta)) {
    if (alive(id)) next[id] = v;
    else changed = true;
  }
  return changed ? next : meta;
}

/** 一覧のステータスドット色種別（`wait`: 承認待ち、`ready`: 確認待ち、`running`: 作業中、`ok`: 完了、`fail`: 失敗、`off`: 中止・破棄）。 */
export type Dot = "wait" | "ready" | "running" | "ok" | "fail" | "off";

export function dotOf(status: ThreadStatus): Dot {
  switch (status.kind) {
    case "plan":
      return status.phase === "review" || status.phase === "paused" ? "ready" : "running";
    case "waiting":
      return "wait";
    case "review":
      return "ready";
    case "running":
      return "running";
    case "adopted":
    case "answered":
      return "ok";
    case "failed":
      return "fail";
    default:
      return "off";
  }
}

const SECTION_ORDER: readonly Section[] = ["pinned", "active", "settled"];

/**
 * スレッド配列を 3 つの整理セクション別にグルーピングして返す。
 * `active` セクション内は承認待ち（`waiting`）を先頭に寄せ、同じ優先度内は元の更新降順を維持する。
 */
export function sections(threads: readonly Thread[], meta?: ThreadMetaMap): { section: Section; items: { thread: Thread; status: ThreadStatus }[] }[] {
  const all = threads.map((thread) => {
    const status = statusOf(thread);
    return { thread, status, section: effectiveSection(thread, status, meta?.[thread.id]) };
  });
  return SECTION_ORDER.map((section) => {
    const items = all.filter((x) => x.section === section).map(({ thread, status }) => ({ thread, status }));
    if (section === "active") {
      items.sort((a, b) => Number(b.status.kind === "waiting") - Number(a.status.kind === "waiting"));
    }
    return { section, items };
  }).filter((s) => s.items.length > 0);
}

/** コンテキストメニューの「コピー」サブメニュー項目種別。 */
export type ThreadCopyKind = "title" | "prompt" | "reply" | "conversation" | "id";

/** タスク単体の応答本文を抽出する（相談は回答・提案テキスト、依頼は最終メッセージ）。 */
function taskReplyText(t: AgentTaskView): string {
  if (t.consult?.result) {
    return [t.consult.result.text.trim(), t.consult.result.lim.trim()].filter(Boolean).join("\n\n");
  }
  const last = t.events.findLast((e) => e.type === "message");
  return last && last.type === "message" ? last.text.trim() : "";
}

/** スレッドからコピー用テキストを整形して返す。 */
export function formatThreadCopy(
  thread: Thread,
  kind: ThreadCopyKind,
  actions: Readonly<Record<string, string>>,
  asking: (name: string) => string,
  meta?: AiThreadMeta | null,
): string {
  if (kind === "id") return thread.id;
  if (kind === "title") return threadTitle(thread, actions, asking, meta);
  const promptOf = (turn: Turn) => splitContext(turnPrompt(turn, actions)).text.trim();
  if (kind === "prompt") {
    return thread.turns.map(promptOf).filter(Boolean).join("\n\n");
  }
  if (kind === "reply") {
    const last = thread.turns.at(-1)!;
    const picked = turnDefault(last);
    return taskReplyText(picked) || last.list.map(taskReplyText).find(Boolean) || "";
  }
  const heading = `# ${threadTitle(thread, actions, asking, meta)}`;
  const body = thread.turns
    .map((turn) => {
      const p = promptOf(turn);
      const replies = turn.list.map(taskReplyText).filter(Boolean);
      return [p ? `## User\n\n${p}` : "", replies.length > 0 ? `## Assistant\n\n${replies.join("\n\n---\n\n")}` : ""].filter(Boolean).join("\n\n");
    })
    .filter(Boolean)
    .join("\n\n");
  return [heading, body].filter(Boolean).join("\n\n");
}

/**
 * 一覧右端の時刻表示モデル。作業中・承認待ちは送信からの経過時間、確認待ちは所要時間、
 * 終了済みは最終更新日時（たった今 / 今日なら時刻 / 昨日 / 1週間以内は曜日 / それ以前は月日）を表す。
 */
export type TimeLabel = { kind: "elapsed"; ms: number } | { kind: "now" } | { kind: "clock"; hour: number; minute: number } | { kind: "yesterday" } | { kind: "weekday"; day: number } | { kind: "date"; month: number; day: number };

export function timeLabel(thread: Thread, status: ThreadStatus, now: number): TimeLabel {
  const turn = thread.turns.at(-1)!;
  // 分割計画の経過時間はサブタスクではなく親ターンの開始時刻から計測する
  if (status.kind === "plan") return { kind: "elapsed", ms: Math.max(0, now - Date.parse(thread.turns[0]!.created)) };
  if (status.kind === "running" || status.kind === "waiting") return { kind: "elapsed", ms: Math.max(0, now - Date.parse(turn.created)) };
  if (status.kind === "review") {
    const t = thread.turns[0]!.list.find((x) => x.plan && needsReview(x)) ?? turn.list.find(needsReview)!;
    return { kind: "elapsed", ms: Math.max(0, Date.parse(t.updated) - Date.parse(t.created)) };
  }
  const at = new Date(thread.updated);
  if (now - at.getTime() < 60_000) return { kind: "now" };
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // 夏時間切替等で1日が厳密に24時間でない日でもずれないようカレンダー日数の差を丸めて算出する
  const days = Math.round((startOf(new Date(now)) - startOf(at)) / 86_400_000);
  if (days <= 0) return { kind: "clock", hour: at.getHours(), minute: at.getMinutes() };
  if (days === 1) return { kind: "yesterday" };
  if (days < 7) return { kind: "weekday", day: at.getDay() };
  return { kind: "date", month: at.getMonth() + 1, day: at.getDate() };
}

/** 全文検索の対象にする応答テキストの最大文字数（長大な出力全体の走査コストを抑える上限）。 */
const SEARCH_TEXT_MAX = 4000;

/** 検索照合用にタスクから応答テキスト群を抽出する（依頼は最終応答、相談は回答本文・提案・プロンプト）。 */
function replyTexts(t: AgentTaskView): string[] {
  const out: string[] = [];
  if (t.consult) {
    out.push(t.consult.message ?? "", t.consult.instruction ?? "", t.consult.result?.text ?? "", t.consult.result?.lim ?? "");
  } else {
    const last = t.events.findLast((e) => e.type === "message");
    if (last && last.type === "message") out.push(last.text);
  }
  return out.map((x) => x.slice(0, SEARCH_TEXT_MAX));
}

/**
 * スレッドが検索クエリに一致するか大文字・小文字を区別せず判定する。
 * タイトル・対象名・全ターンの依頼文・応答文・変更ファイルパス・エラー理由・エージェント名を照合する（匿名比較 `blind` 中はエージェント名を検索対象から外す）。
 */
export function matchThread(thread: Thread, query: string, title: string, blind: boolean): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const target = threadTarget(thread);
  const hay = [
    title,
    target?.file ?? "",
    target?.label ? `#${target.label}` : "",
    // 構造化ターゲット群に含まれるキーワード（シナリオ名・シーン・キャラクター・素材・画面・問題文）
    ...thread.turns.flatMap((turn) => (turn.list[0] ? targetWords(turn.list[0]) : [])),
    ...thread.turns.flatMap((turn) =>
      turn.list.flatMap((t) => [t.prompt, ...replyTexts(t), ...t.changes.map((c) => c.path), t.error ?? "", ...(blind ? [] : [t.agent.name])]),
    ),
  ];
  return hay.some((h) => h.toLowerCase().includes(q));
}

/** ターン内で初期表示する代表タスクを選ぶ（承認待ち → 確認待ち → 作業中 → 先頭案の優先順）。 */
export function turnDefault(turn: Turn): AgentTaskView {
  const list = turn.list;
  return list.find((t) => t.status === "waiting") ?? list.find(needsReview) ?? list.find((t) => ACTIVE.has(t.status)) ?? list[0]!;
}

/** ターン内で指定 ID `id` のタスクを返す（存在しなければそのターンの既定代表タスク）。 */
export function turnCase(turn: Turn, id: string | null): AgentTaskView {
  return (id ? turn.list.find((t) => t.id === id) : undefined) ?? turnDefault(turn);
}

/** スレッドを開いた際に初期選択するタスク（最終ターンの既定代表タスク）を返す。 */
export function defaultCase(thread: Thread): AgentTaskView {
  return turnDefault(thread.turns.at(-1)!);
}

/** 現在選択中のタスク ID がスレッド内に残っていればそれを返し、削除済み等で存在しなければ既定タスクへフォールバックする。 */
export function currentCase(thread: Thread, id: string | null): AgentTaskView {
  if (id) for (const turn of thread.turns) for (const t of turn.list) if (t.id === id) return t;
  return defaultCase(thread);
}

/**
 * 会話画面下部の入力欄モード。
 * 作業コピーが残っている完了済みタスクかつエージェントが `followUp` 対応ならその案への追加指示（`follow-up`）とし、
 * それ以外（実行中・承認待ち・相談・継続非対応エージェント）は同一スレッドに新しいターンを追加する（`new-turn`）。
 */
export type ComposerMode = { kind: "follow-up"; task: AgentTaskView } | { kind: "new-turn" };

export function composerMode(task: AgentTaskView): ComposerMode {
  if (isConsult(task) || ACTIVE.has(task.status)) return { kind: "new-turn" };
  if ((task.status === "ready" || task.status === "cancelled") && task.capabilities?.followUp && task.workcopy) return { kind: "follow-up", task };
  return { kind: "new-turn" };
}

/**
 * 新規ターン作成時に前回ターンのエージェント選択とオプション設定を引き継ぐマップを生成する。
 * 前回承認レベルが未指定（既定の「編集は任せる」で動作）だった依頼は、プロジェクト既定値変更の影響を受けないよう明示的な `APPROVAL_EDITS` を補う。
 */
export function picksOf(turn: Turn): Record<string, Record<string, string>[]> {
  const out: Record<string, Record<string, string>[]> = {};
  for (const t of turn.list) {
    const options = { ...(t.agent.options ?? {}) };
    if (!isConsult(t) && options.approvals === undefined) options.approvals = APPROVAL_EDITS;
    out[t.agent.id] = [...(out[t.agent.id] ?? []), options];
  }
  return out;
}

/** 複数案比較時の案ラベル文字（`0` → `"A"`、`1` → `"B"`…）を返す。 */
export const caseLetter = (index: number): string => String.fromCharCode(65 + Math.max(0, index));

/** タスクイベント履歴内の承認要求イベント型。 */
export type ApprovalAsk = Extract<AgentTaskView["events"][number], { type: "approval" }>;

/**
 * 未回答の承認要求イベント一覧を返す。再接続時にプロトコル上の承認 ID が再利用される場合があるため、
 * ID 単体ではなくイベント配列の順序で追跡し、後続に解決イベントがない要求のみを未回答とする。
 */
export function pendingApprovals(t: Pick<AgentTaskView, "events">): ApprovalAsk[] {
  const open = new Map<string, ApprovalAsk>();
  for (const e of t.events) {
    if (e.type === "approval") {
      open.delete(e.id);
      open.set(e.id, e);
    } else if (e.type === "approval-resolved") open.delete(e.id);
  }
  return [...open.values()];
}

// ---- 承認リクエストのグルーピングとスレッド単位の許可ルール ----

/** 自動許可ルールの対象外とする高リスク承認要求（作業コピー外へのアクセスまたはネットワーク通信）か判定する。 */
export const isFixedAsk = (a: ApprovalAsk): boolean => a.risk?.level === "outside" || a.risk?.level === "network";

/**
 * 未回答の承認要求を表示カード単位にまとめる（`docs/design/ai-mode.md` 第8章）。
 * 同一キーの読み取り要求は1枚のカード（「N 件を許可」）に集約し、編集・コマンド実行・外部アクセス等は1件ずつ個別に並べる。
 */
export function approvalGroups(asks: readonly ApprovalAsk[]): ApprovalAsk[][] {
  const out: ApprovalAsk[][] = [];
  const reads = new Map<string, ApprovalAsk[]>();
  for (const a of asks) {
    if (a.kind !== "read" || isFixedAsk(a)) {
      out.push([a]);
      continue;
    }
    const key = (a.keys ?? []).join("\n");
    const group = reads.get(key);
    if (group) group.push(a);
    else {
      const fresh = [a];
      reads.set(key, fresh);
      out.push(fresh);
    }
  }
  return out;
}

/** スレッド内で設定済みの自動承認ルール一覧（同一種別・キーの重複を除外し、解除操作用に対象タスク参照を添える）を返す。 */
export function threadRules(thread: Thread): { task: AgentTaskView; rule: NonNullable<AgentTaskView["approvalRules"]>[number] }[] {
  const out: { task: AgentTaskView; rule: NonNullable<AgentTaskView["approvalRules"]>[number] }[] = [];
  for (const turn of thread.turns) for (const task of turn.list) for (const rule of task.approvalRules ?? []) if (!out.some((x) => x.rule.kind === rule.kind && x.rule.key === rule.key)) out.push({ task, rule });
  return out;
}

/** 承認対象パスを作業コピーからの相対パスに整形する（作業コピー外のパスはそのまま表示）。 */
export function shownPath(path: string, workcopy: string | null | undefined): string {
  const p = path.replace(/\\/g, "/");
  const w = (workcopy ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (w && p.startsWith(`${w}/`)) return p.slice(w.length + 1);
  // macOS のシンボリックリンク解決パス（/private/var/... 等）にも対応してプレフィックスを除去する
  if (w && p.startsWith(`/private${w}/`)) return p.slice(w.length + 9);
  return p.replace(/^\.\//, "");
}

/** 承認受信箱の1エントリ（承認待ちのタスクと未回答要求グループ）。 */
export interface InboxEntry {
  thread: Thread;
  task: AgentTaskView;
  index: number;
  asks: ApprovalAsk[];
}

/** 全スレッドから承認待ちタスクを抽出し、要求発生が古い順（待機時間が長い順）に並べて返す。 */
export function approvalInbox(threads: readonly Thread[]): InboxEntry[] {
  const out: InboxEntry[] = [];
  for (const thread of threads) {
    for (const turn of thread.turns) {
      turn.list.forEach((task, index) => {
        if (task.status !== "waiting") return;
        const asks = pendingApprovals(task);
        if (asks.length > 0) out.push({ thread, task, index, asks });
      });
    }
  }
  return out.sort((a, b) => a.task.created.localeCompare(b.task.created));
}

/** 承認受信箱内の未回答リクエスト総数を返す（一覧の「要対応」や受信箱ヘッダーに表示）。 */
export const inboxCount = (entries: readonly InboxEntry[]): number => entries.reduce((n, e) => n + e.asks.length, 0);
