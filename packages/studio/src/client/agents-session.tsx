import { createEffect, createMemo, createSignal, getOwner, runWithOwner, untrack } from "solid-js";
import { characterOf, isConsult, threadOf, type ConsultRequestBody } from "@liminalia/editor/agent-types";
import type { AgentTaskView, AiCommentAsk, AiThingAsk, AiThreadMeta, ReviewThread } from "../protocol.ts";
import { mergeTasks } from "./model/phone-agents.ts";
import { askConfirm, askText } from "./confirm-dialog.tsx";
import { errorText } from "./errors.ts";
import { createAssetPeek } from "./asset-peek.tsx";
import { createAssetChanges } from "./agents-assets-state.ts";
import { createCharacterAsk } from "./agent-character-state.ts";
import { createRehearsal } from "./agent-rehearsal-state.ts";
import { taskActs } from "./agents-actions.ts";
import { usable } from "./agents-agent-pick.tsx";
import { askMaterial } from "./agents-ask.ts";
import { createDraft, type Draft } from "./agents-draft.ts";
import { REVEAL_KEY, notifyOff, osNoticeOn, readSet, setAiPrefs, setOsNotice, writeStore } from "./agents-memory.ts";
import { planParent } from "./model/agent-plan.ts";
import type { Picked } from "./model/pick.ts";
import { elementName, pickedContextNote, shotShowAt, situationOf, stateAt } from "./model/pick-info.ts";
import { asksToResolve, commentsNote, commentsScope, pruneAsks, type CommentNoteItem } from "./model/review-marks.ts";
import { problemsNote, problemsRange, problemsScope, uniqueProblems, type ProblemAskItem } from "./model/problem-ask.ts";
import { locateReview } from "./model/reviews.ts";
import type { ThingAskItem } from "./model/thing-ask.ts";
import { placesOf } from "./model/agent-targets.ts";
import { ACTIVE, isHidden, keepTicking, whoOf, type AgentsPane, type AgentsSource, type AgentsState, type AgentTarget, type SideTab } from "./agents-shared.ts";
import { applyCodeProposal, caretTargetOf } from "./code-proposal.tsx";
import { extractReportProposals, resolveReportProposalTarget, type ReportProposalOption } from "./model/report-proposals.ts";
import type { ProposalTarget } from "./model/consult.ts";
import type { ConsultCardHost } from "./consult-card.tsx";
import { appendTailOf, applyEdit, consultRange, consultTitle, partEdit, placeProposal, proposalHunks, restEdit, type ApplyHow, type PartPlace } from "./model/consult.ts";
import { withAttachment } from "./model/agent-attach.ts";
import { agentWatch, approvalSummary, pendingApprovals, type AgentAlert } from "./model/agent-alerts.ts";
import { missedNotices } from "./model/agent-missed.ts";
import { alertWanted } from "./model/agent-notify.ts";
import {
  applySettleMeta,
  approvalInbox,
  createThreadIndex,
  currentCase,
  defaultThreadTitle,
  formatThreadCopy,
  isPinned,
  isSettled,
  isUnread,
  needsReview,
  picksOf,
  pruneThreadMeta,
  statusOf,
  threadTitle,
  type InboxEntry,
  type Thread,
  type ThreadCopyKind,
} from "./model/agent-threads.ts";
import type { MenuItem } from "./menu.tsx";
import { lookingAway, osNotify } from "./os-notice.ts";
import { S } from "./strings.ts";


/**
 * AI 会話全体のセッション状態ストア（docs/design/ai-mode.md）。タスク履歴、選択中のスレッドと提案、新規依頼ドラフト、スレッド別追加入力ドラフト、通知・バッジ状態を管理する。
 * 「AI」タブ（ワイド表示）と右サイドバーの AI ペインはこの単一ストアを共有し、どちらで開始・編集した会話もそのまま引き継がれる
 * （選択中スレッド、対象スコープ、入力途中のテキスト、匿名比較の解除状態はすべて共通）。
 * タスク状態の実体は開発サーバー（server/agents.ts）が保持し、更新のたびに `agent-task` イベント通知で同期する。
 * 承認待ちやタスク完了時は、AI ペイン非表示中ならトースト通知とタブバッジで、Studio ウィンドウが非アクティブなら（OS 通知有効時に）OS デスクトップ通知でも知らせる（model/agent-alerts.ts）。
 */

/** 新規依頼の入力欄へ対象スコープと併せて初期セットするプロンプト本文とモード種別（自動送信はしない）。 */
export interface ConsultAsk {
  prompt?: string;
  kind?: "task" | "consult";
}

/** ストーリーマップで選択中のシーン絞り込み条件（右サイドバーの AI スレッド一覧の先頭に該当シーンのセクションを表示する）。 */
export interface SceneFocus {
  title: string;
  match(target: AgentTarget | undefined): boolean;
}

export interface CommentAskDraft {
  ids: readonly string[];
  off: ReadonlySet<string>;
  shots: boolean;
  resolve: boolean;
}

/** スレッド一覧の絞り込みフィルタ種別（すべて / 相談 / 依頼 / 現在開いているシナリオ対象）。 */
export type ListFilter = "all" | "consult" | "task" | "here";

/** 通知メッセージ用にプロンプト先頭行を短く切り詰める。 */
function shortPrompt(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
}

/** 承認要求アラートに表示する要約テキスト（操作種別・件数・対象）を整形する。 */
function approvalText(a: Extract<AgentAlert, { kind: "approval" }>): string {
  // 要求種別と件数（例: 「素材の読み取り 3 件」、1 件のみの場合は対象パス等を併記）
  const s = approvalSummary(a.task, a.approval);
  return s ? S.agents.approvalAlert(S.agents.approvalKinds[s.kind] ?? S.agents.approvalKinds.tool!, s.count, s.subject) : a.title;
}

/** アラート通知の見出しを生成する（匿名比較マスク中のタスクは解除されるまでエージェント名を伏せる）。 */
function alertHead(a: AgentAlert): string {
  const revealed = readSet(REVEAL_KEY);
  const who = (t: AgentTaskView) => whoOf(t, isHidden(t, revealed)).name;
  if (a.kind === "approval") return S.agents.alerts.approval(who(a.task));
  const failed = a.tasks.filter((t) => t.status === "failed").length;
  if (a.tasks.length > 1) return failed > 0 ? S.agents.alerts.groupFailed(a.tasks.length, failed) : S.agents.alerts.group(a.tasks.length);
  const t = a.tasks[0]!;
  return t.status === "failed" ? S.agents.alerts.failed(who(t)) : t.changes.length > 0 ? S.agents.alerts.ready(who(t)) : S.agents.alerts.answered(who(t));
}

export type AgentsSession = ReturnType<typeof createAgentsSession>;

/** 現在開いているシナリオ上の相談提案におけるハンク処理状況（open は未処理ハンクのインデックス配列、done は適用済み件数、total は総ハンク数）。 */
export interface PartsShown {
  id: string;
  open: readonly number[];
  done: number;
  total: number;
}

/** 却下（「現在の行を残す」）済みハンクが空であることを表す定数セット。 */
const NO_PARTS: ReadonlySet<number> = new Set();

/** AI 会話のセッションストアを生成する（アプリ初期化時にルートオーナー配下で 1 度だけ呼び出す）。 */
export function createAgentsSession(src: AgentsSource) {
  const owner = getOwner();
  const [state, setState] = createSignal<AgentsState | null>(null);
  const [failed, setFailed] = createSignal<string | null>(null);
  /** 通知クリックからジャンプする対象タスク ID と発火カウンタ。 */
  const [focus, setFocus] = createSignal<{ id: string; n: number } | null>(null);
  const watch = agentWatch();
  /** ウィンドウ非アクティブ中に発生した未確認通知キュー（復帰時にまだ有効な通知のみ再表示する）と、その有効性判定用の最新タスクマップ。 */
  const missed = missedNotices();
  const latest = new Map<string, AgentTaskView>();
  const remember = (t: AgentTaskView) => {
    const prev = latest.get(t.id);
    if (!prev || t.updated >= prev.updated) latest.set(t.id, t);
  };
  /** AI 会話 UI を現在表示中のマウント領域名セット（`"tab"` や `"column"` など）。 */
  const visible = new Set<string>();
  let onScreen = false;
  /** AI ペイン非表示中に完了した未読ターンのグループ ID 集合（AI ペインを開いた時点でクリアする）。 */
  const unseen = new Set<string>();
  const osOn = osNoticeOn;
  // AI 設定の初期値（デフォルト選択エージェント、承認レベル、通知設定等）を読み込む（取得失敗時はデフォルト値のまま動作）
  void src.prefs().then(setAiPrefs, () => undefined);
  let badgeText = "";
  const updateBadge = () => {
    // 通知設定で承認待ち通知がオフの場合は承認待ち件数をバッジに含めない
    const n = (notifyOff().approval === false ? 0 : watch.waiting()) + unseen.size;
    const text = onScreen || n === 0 ? "" : String(n);
    if (text === badgeText) return;
    badgeText = text;
    src.badge(text);
  };
  /** 通知から該当タスクを開く（AI ペインを表示して対象スレッド・提案を選択し、カードへスクロールする）。 */
  const openTask = (id: string) => {
    src.show();
    setFocus({ id, n: (focus()?.n ?? 0) + 1 });
  };
  /** 離席中に記録された通知が現時点でも有効か（承認が未応答のままか、または完了結果が未読のままか）を判定する。 */
  const stillWanted = (a: AgentAlert): boolean => {
    if (a.kind === "done") return unseen.has(a.group);
    return pendingApprovals(latest.get(a.task.id) ?? a.task).some((x) => x.id === a.approval);
  };
  /** ウィンドウにフォーカスが戻った際、AI ペインが非表示であれば離席中の未対応通知を再表示する。 */
  const comeBack = () => {
    if (lookingAway()) return;
    if (onScreen) return missed.clear();
    for (const m of missed.comeBack()) m.show();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("focus", comeBack);
    document.addEventListener("visibilitychange", comeBack);
  }
  const alert = (a: AgentAlert) => {
    // 通知設定でオフにされているイベント種別（承認待ち・完了・失敗）は通知もバッジ加算も行わない
    if (!alertWanted(a, notifyOff())) return;
    const away = lookingAway();
    const task = a.kind === "approval" ? a.task : a.tasks[0]!;
    // ユーザーが現在見ているエディタ行などでインライン進行中のタスクはトースト通知を省略する
    const quiet = !away && !!src.quiet?.(task);
    if (a.kind === "done" && !onScreen && !quiet) unseen.add(a.group);
    if ((onScreen && !away) || quiet) return;
    const head = alertHead(a);
    // 定型相談アクションは内部プロンプト文字列ではなく UI 上のアクション表示名を使う
    const prompt = shortPrompt(consultTitle(task, S.agents.consulting.actions));
    // 承認要求通知では要求内容（実行コマンドや対象ファイル）を先頭に出し、依頼プロンプトは後ろに添える
    const asked = a.kind === "approval" ? approvalText(a) : "";
    if (!onScreen) {
      const text = S.agents.alerts.withPrompt(head, asked || prompt);
      const button = { label: S.agents.alerts.open, run: () => openTask(task.id) };
      src.notify(text, button);
      // ウィンドウから離れている間はトーストが自動消滅しても気づけないため、復帰時に再掲できるようキューに記録する
      if (away) missed.add({ valid: () => stillWanted(a), show: () => src.notify(text, button) });
    }
    if (away && osOn()) osNotify(head, asked ? `${asked}\n${prompt}` : prompt, "agents", () => openTask(task.id));
  };
  let loadVersion = 0;
  const load = async (refresh = false) => {
    const version = ++loadVersion;
    // 一覧取得リクエスト中に到着したイベント更新のみをマージし、取得開始前に削除されたタスクが復活しないようにする
    const before = new Map(latest);
    try {
      const next = await src.api.agents(refresh, true);
      if (version !== loadVersion) return;
      const received = [...latest.values()].filter((t) => t !== before.get(t.id));
      if (received.length) next.tasks = mergeTasks(received, next.tasks);
      // 一覧から消えたタスクの応答全文を保持し続けない。取得中の新着は上でマージ済み。
      const live = new Set(next.tasks.map((t) => t.id));
      for (const id of latest.keys()) if (!live.has(id)) latest.delete(id);
      for (const t of next.tasks) remember(t);
      setState(next);
      settleAsks(next.tasks);
      pruneThings(next.tasks);
      pruneMeta(next.tasks);
      // 初回取得（またはリロード）時点で既に存在する承認待ちタスクを監視対象に登録する
      watch.seed(next.tasks.map((t) => latest.get(t.id) ?? t), true);
      updateBadge();
      setFailed(null);
      if (next.catalogPending) {
        const agents = await src.api.agentCatalog();
        if (version === loadVersion) setState(current => current && { ...current, agents });
      }
    } catch (e) {
      if (version === loadVersion) setFailed(errorText(e));
    }
  };
  /** 新規作成直後のタスク配列を一覧の先頭へ即時追加する（既に WebSocket 通知等で到着済みのレコードはそちらが新しい可能性があるため上書きしない）。 */
  const merge = (made: readonly AgentTaskView[]) => {
    const s = state();
    if (!s) return;
    const have = new Set(s.tasks.map((t) => t.id));
    const fresh = made.filter((t) => !have.has(t.id));
    if (fresh.length > 0) setState({ ...s, tasks: [...fresh, ...s.tasks] });
  };
  /** 会話 UI がマウントされているルート DOM 要素集合（「AI」タブと右サイドバーのうち現在表示されている側の要素を検索するために使用）。 */
  const roots = new Set<HTMLElement>();
  const q = <T extends HTMLElement>(sel: string): T | null => {
    for (const root of roots) for (const el of root.querySelectorAll<T>(sel)) if (el.offsetParent) return el;
    return null;
  };
  /** 会話 UI の表示領域（where）の表示／非表示を更新する。いずれかが表示されている間はトースト通知とバッジ表示を抑止する。 */
  const setVisible = (where: string, on: boolean): void => {
    if (on) visible.add(where);
    else visible.delete(where);
    if (where === "tab") setWide(on);
    onScreen = visible.size > 0;
    if (onScreen) unseen.clear();
    updateBadge();
  };

  /** 現在選択中のスレッド ID。null は新規依頼ホーム画面を表す。 */
  const [selThread, setSelThread] = createSignal<string | null>(null);
  /** 現在選択中の提案（タスク）ID。null の場合はスレッド内のデフォルト提案が選択される。 */
  const [selCase, setSelCase] = createSignal<string | null>(null);
  const [side, setSide] = createSignal<SideTab>("scenario");
  /** プロジェクトファイルが更新されるたびにインクリメントされるリビジョン番号（右ペインのシナリオ再読み込みトリガー用）。 */
  const [version, setVersion] = createSignal(0);
  /** 「AI」タブが現在アクティブ表示されているか（右ペインのゲームプレビューをアクティブ時のみ動作させる判定用）。 */
  const [shown, setShown] = createSignal(false);
  /** 狭い画面幅で右ペインやスレッド一覧をドロワーとして展開しているかどうか（広い画面幅では常時表示）。 */
  const [sideOpen, setSideOpen] = createSignal(false);
  const [listOpen, setListOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  /** 右サイドバーでのスレッド検索バー展開状態と、一覧の絞り込みフィルタ（すべて / 相談 / 依頼 / 現在のファイル）。 */
  const [searching, setSearchingNow] = createSignal(false);
  const [filter, setFilter] = createSignal<ListFilter>("all");
  const setSearching = (on: boolean) => {
    setSearchingNow(on);
    if (!on) {
      setQuery("");
      setFilter("all");
    }
  };
  /** 承認待ち受信箱ビューを開いているかどうか。 */
  const [inboxOpen, setInboxOpen] = createSignal(false);
  /** 並列比較ビューで比較中のターン ID（非表示時は null）。 */
  const [comparing, setComparing] = createSignal<string | null>(null);
  /** 匿名比較（マスク）を解除してエージェント名を表示済みのターン ID 集合。 */
  const [revealed, setRevealed] = createSignal<ReadonlySet<string>>(readSet(REVEAL_KEY));
  /** 削除処理中のターン ID 集合（サーバー側の作業コピー削除完了を待たず UI 一覧から即時非表示にする）。 */
  const [clearing, setClearing] = createSignal<ReadonlySet<string>>(new Set());

  /** 「案を閉じる」でエディタ上のインライン差分表示を閉じたタスク ID 集合（含まれないレビュー待ちタスクは agents-inline.tsx で該当行にインライン表示される）。 */
  const [inlineClosed, setInlineClosed] = createSignal<ReadonlySet<string>>(new Set());
  /** レポート・自由相談の複数案コードブロックで現在選択中の案インデックス（タスク ID → 0 始まりインデックス）。 */
  const [reportPicks, setReportPicks] = createSignal<Readonly<Record<string, number>>>({});

  const agents = createMemo(() => state()?.agents ?? []);
  const groupTasks = createThreadIndex();
  const threads = createMemo(() => groupTasks(state()?.tasks ?? [], clearing()));
  const inbox = createMemo(() => approvalInbox(threads()));
  const thread = createMemo<Thread | null>(() => {
    const id = selThread();
    return id ? (threads().find((t) => t.id === id) ?? null) : null;
  });
  const current = createMemo<AgentTaskView | null>(() => {
    const th = thread();
    return th ? currentCase(th, selCase()) : null;
  });
  /** 現在選択中の提案が属するターン。 */
  const currentTurn = createMemo(() => {
    const c = current();
    return c ? (thread()?.turns.find((turn) => turn.list.some((t) => t.id === c.id)) ?? null) : null;
  });
  /** 選択中スレッドが分割実行プラン（親子タスク構成）の場合、その親タスク記録を返す。 */
  const planOf = createMemo(() => {
    const th = thread();
    return th ? planParent(th) : null;
  });
  // スレッドを切り替えた際、分割実行プランなら「まとめて確認」ペイン、通常スレッドなら「シナリオ」ペインを初期表示にする
  createEffect(
    () => thread()?.id ?? "",
    () => void setSide(untrack(planOf) ? "plan" : "scenario"),
  );
  // レビュー待ちの提案を選択した際（または実行完了してレビュー待ちに移行した際）はインライン差分が見えるシナリオペインへ切り替える
  createEffect(
    () => {
      const c = current();
      return c ? `${c.id}:${needsReview(c)}` : "";
    },
    (key) => {
      // 分割実行プランでは各サブタスクが完了するたびにペインを強制切り替えしない（「まとめて確認」ペインを維持）
      if (key.endsWith(":true") && !untrack(planOf)) setSide("scenario");
    },
  );
  // ---- アセット変更のレビュー連携（素材画面内で確認・反映） ----
  /** 素材画面でアセット変更をレビュー中のタスク ID（未表示時は null、分割実行プランでは統合結果を持つ親タスク ID）。 */
  const [assetReview, setAssetReview] = createSignal<string | null>(null);
  /** アセット変更一覧と反映対象選択を管理するストア。 */
  const assetState = createAssetChanges({ api: src.api, notify: (text, action) => src.notify(text, action), undo: (id, undo) => void undoAdoptById(id, undo) });
  const assetTask = createMemo<AgentTaskView | null>(() => {
    const id = assetReview();
    return id ? (state()?.tasks.find((t) => t.id === id) ?? null) : null;
  });
  // 作業コピーを持つタスクが停止状態にあるとき、レコード更新のたびにアセット変更一覧を再取得する（実行中は直前の一覧を維持）
  createEffect(
    () => {
      const t = assetTask();
      return t && t.workcopy && !ACTIVE.has(t.status) ? `${t.id}:${t.updated}` : "";
    },
    (key) => {
      if (key !== "") void assetState.load(key.slice(0, key.indexOf(":")));
    },
  );
  /** 素材画面のアセット変更レビューを閉じる。 */
  const closeAssetReview = (): void => {
    setAssetReview(null);
    assetState.clear();
  };
  // 対象タスクが削除・破棄されて作業コピーが消滅したらアセット変更レビューを自動で閉じる
  createEffect(
    () => !!assetReview() && !!state() && !assetTask()?.workcopy,
    (gone) => {
      if (gone) closeAssetReview();
    },
  );
  /** 指定タスクのアセット変更を素材画面のレビュービューで開く。 */
  const reviewAssets = (task: AgentTaskView): void => {
    if (untrack(assetReview) !== task.id) assetState.clear();
    setAssetReview(task.id);
    src.openAssets?.();
  };
  /** タスク ID 指定でアセット反映の取り消し（Undo）を実行する（素材画面の完了トースト用）。 */
  const undoAdoptById = async (id: string, undo: string): Promise<void> => {
    const task = state()?.tasks.find((t) => t.id === id);
    if (task) await undoAdopt(task, undo);
  };
  /** 「AI」タブのワイドレイアウトが現在マウントされているか。 */
  const [wide, setWide] = createSignal(false);
  /** エディタで現在開いているシナリオファイル名。 */
  const openFile = createMemo(() => (src.openFile ? src.openFile() : (src.cursor()?.file ?? null)));
  createEffect(
    () => (state()?.tasks ?? []).some((t) => ACTIVE.has(t.status)),
    (on) => keepTicking(on),
  );

  let navSeq = 0;
  const selectThread = (id: string) => {
    navSeq++;
    setFocus(null);
    setSelThread(id);
    setSelCase(null);
    setComparing(null);
    setListOpen(false);
    setInboxOpen(false);
    // 未読マークが付いているスレッドを開いたら自動で既読に戻す
    if (threadMetaNow[id]?.unread) markUnread(id, false);
  };
  /** 新規依頼のホーム画面へ切り替える（入力途中のドラフト内容は維持される）。 */
  const newRequest = () => {
    navSeq++;
    setFocus(null);
    setSelThread(null);
    setSelCase(null);
    setComparing(null);
    setListOpen(false);
    setInboxOpen(false);
  };
  const reveal = (group: string) => {
    const next = new Set(revealed());
    next.add(group);
    setRevealed(next);
    writeStore(REVEAL_KEY, JSON.stringify([...next].slice(-200)));
  };
  const showSide = (tab: SideTab) => {
    setSide(tab);
    setSideOpen(true);
  };
  const pane: AgentsPane = {
    src: src,
    state: () => state(),
    revealed,
    reveal,
    current,
    selectCase: (id) => setSelCase(id),
    reload: () => load(),
    showSide,
    showInline: (task, file) => showInline(task, file),
    closeInline: (id) => closeInline(id),
    inlineShowing: (task) => inlineShowing(task),
    reportProposals: (task) => reportProposals(task),
    reportPick: (id) => reportPick(id),
    pickReportOption: (task, index) => pickReportOption(task, index),
    wide,
    openFile,
    reviewAssets,
    commentAsk: (id) => asks()[id] ?? null,
    thingAsk: (id) => things()[id] ?? null,
    threadMeta: (id) => threadMeta()[id] ?? null,
  };
  /**
   * プロジェクトへの変更反映を取り消す（完了トーストの「元に戻す」アクション）。
   * サーバー側で反映直前のバックアップ内容へ書き戻し、タスクをレビュー待ち状態に戻す（反映後に手動編集が加わっていた場合はサーバー側が拒否して理由を通知する）。
   * あわせて「反映時にコメントを解決」で自動解決されたレビューコメントがあれば未解決状態へ戻す。
   */
  const undoAdopt = async (task: AgentTaskView, undo: string): Promise<void> => {
    try {
      // サーバー側はディスク上のファイルと比較するため、未保存のエディタ変更を先にフラッシュする
      await src.flush();
      const r = await src.api.undoAgentAdopt(task.id, undo);
      src.notify(S.agents.undoAdopt.done(r.files.length, r.assets.length));
      const ask = threadOf(task);
      // コメントの解決処理が進行中であれば完了を待ってから未解決へ戻す
      await resolving.get(ask);
      const tied = asksNow[ask];
      if (tied?.resolved && r.task.status !== "adopted") {
        // コメントの再オープン API が失敗した場合でも、次回再反映時に再度解決処理が走るよう resolved フラグをリセットする
        await src.reopenReviews?.(tied.ids).catch(() => undefined);
        saveAsks((all) => {
          const now = all[ask];
          if (!now) return all;
          const { resolved: _resolved, ...rest } = now;
          return { ...all, [ask]: rest };
        });
      }
      await load();
    } catch (e) {
      src.notify(S.agents.undoAdopt.failed(errorText(e)));
    }
  };
  const baseAct = taskActs(src, () => load(), { undo: (task, undo) => void undoAdopt(task, undo), scenario: () => state()?.scenario ?? "scenario", sync: (task) => applyTaskChanged(task) });
  const act: typeof baseAct = async (task, action, extra, notice, button) => {
    const ok = await baseAct(task, action, extra, notice, button);
    if (ok && action === "set-approval" && extra?.approvalLevel !== undefined) {
      const existing = turnDrafts.get(threadOf(task));
      if (existing) {
        const lvl = extra.approvalLevel;
        for (const [agentId, list] of Object.entries(existing.picks())) {
          existing.setPick(
            agentId,
            list.map((v) => {
              const { approvals: _prev, ...rest } = v;
              return lvl ? { ...rest, approvals: lvl } : rest;
            }),
          );
        }
      }
    }
    return ok;
  };
  /** タスクが変更した既存シナリオファイル名の一覧を返す（新規追加・削除ファイルはインライン差分表示の対象外のため除外）。 */
  const scenarioChanges = (task: AgentTaskView): string[] => {
    const dir = `${state()?.scenario ?? "scenario"}/`;
    return task.changes.filter((c) => c.kind === "modified" && c.path.startsWith(dir) && c.path.endsWith(".lim")).map((c) => c.path.slice(dir.length, -4));
  };
  /** シナリオの該当行にインライン表示可能な未適用の構造化相談提案（`.lim` コード提案）を持つかを判定する。 */
  const hasProposal = (task: AgentTaskView): boolean => isConsult(task) && !!task.consult.source && !ACTIVE.has(task.status) && task.consult.result?.kind === "lim" && !!task.consult.result.lim && !task.consult.applied;
  /** 作業コピー変更を持たないレポート・自由相談の回答テキストから、適用可能なコードブロック提案（単一または複数案）を抽出する。 */
  const reportProposals = (task: AgentTaskView): { target: ProposalTarget; options: ReportProposalOption[] } | null => {
    // 「キャラクターに聞く」の回答は台詞リスト形式であり、個別行からの提案生成は agent-character-state.ts 側で扱うため除外する
    if (ACTIVE.has(task.status) || task.status === "failed" || characterOf(task)) return null;
    let text = "";
    if (isConsult(task)) {
      if (task.consult.applied || task.consult.result?.kind !== "text") return null;
      text = task.consult.result.text;
    } else {
      if (task.changes.length > 0) return null;
      for (let i = task.events.length - 1; i >= 0; i--) {
        const e = task.events[i]!;
        if (e.type === "message" && e.text.trim()) {
          text = e.text.trim();
          break;
        }
      }
    }
    if (!text) return null;
    const options = extractReportProposals(text);
    if (options.length === 0) return null;
    const target = resolveReportProposalTarget(task, text, (f, label) => src.sceneRange(f, label));
    return target ? { target, options } : null;
  };
  const reportPick = (id: string): number => reportPicks()[id] ?? 0;
  const pickReportOption = (task: AgentTaskView, index: number): void => {
    setReportPicks((m) => ({ ...m, [task.id]: index }));
    showInline(task);
  };
  /**
   * 指定タスクの変更差分または提案をシナリオエディタ上にインライン表示する
   * （該当タスクを選択し、指定ファイルまたは現在開いているファイルに変更がなければ最初の変更シナリオファイルを開く）。
   */
  const showInline = (task: AgentTaskView, file?: string): void => {
    setInlineClosed((closed) => new Set([...closed].filter((id) => id !== task.id)));
    setSelCase(task.id);
    setSide("scenario");
    // 行範囲指定なしの相談（アセットや画面パーツ対象など）でも、抽出された提案に適用先ファイルがあればその箇所を開く
    if (isConsult(task)) {
      if (task.consult.source) return src.open(task.consult.source.file, task.consult.source.from);
      const rp = reportProposals(task);
      return rp ? src.open(rp.target.file, rp.target.from) : undefined;
    }
    const files = scenarioChanges(task);
    if (files.length === 0) {
      const rp = reportProposals(task);
      if (rp) {
        src.open(rp.target.file, rp.target.from);
        src.showScript?.();
      }
      return;
    }
    const open = openFile();
    const want = file && files.includes(file) ? file : open && files.includes(open) ? open : files[0];
    if (want && want !== open) src.open(want);
    // シナリオ画面以外（チェック画面、ストーリーマップ、コメント画面の右サイドバー等）から呼ばれた場合はシナリオ画面へ遷移させる
    else src.showScript?.();
  };
  const closeInline = (id: string): void => void setInlineClosed((closed) => new Set([...closed, id]));
  /** 会話カード内の行番号参照や指摘行からジャンプ指定されたインライン表示位置（n は同一行への再ジャンプ発火用カウンタ）。 */
  const [inlineFocus, setInlineFocus] = createSignal<{ id: string; line: number; n: number } | null>(null);
  /** 指定タスクのインライン差分・提案を有効にし、対象ファイルの指定行をエディタで開いてフォーカスする。 */
  const showInlineAt = (task: AgentTaskView, file: string, line: number): void => {
    setInlineClosed((closed) => new Set([...closed].filter((id) => id !== task.id)));
    setSelCase(task.id);
    if (wide()) showSide("scenario");
    else setSide("scenario");
    setInlineFocus((f) => ({ id: task.id, line, n: (f?.n ?? 0) + 1 }));
    src.open(file, line);
  };
  /** 複数ハンク置換提案のうち「現在の行を残す」で却下されたハンクインデックス集合（タスク ID ごと、セッション中のみ保持）。 */
  const [partsKept, setPartsKept] = createSignal<ReadonlyMap<string, ReadonlySet<number>>>(new Map());
  const keptOf = (id: string): ReadonlySet<number> => partsKept().get(id) ?? NO_PARTS;
  /** 現在開いているシナリオ上の相談提案における未処理ハンク情報（agents-inline.tsx から同期され、会話カード側の差分表示を残りハンクのみに絞る）。 */
  const [partsShown, setPartsShown] = createSignal<PartsShown | null>(null);
  /**
   * 相談提案の指定ハンクを却下（「現在の行を残す」）してインライン表示から除外する。
   * finish はこれで未処理ハンクが 0 件になった場合の最終処理（他ハンクを適用済みなら `"applied"` で適用完了マーク、全件却下なら `"closed"` でインライン非表示）。
   */
  const keepPart = (t: AgentTaskView, index: number, finish: "applied" | "closed" | null): void => {
    setPartsKept((m) => new Map([...m, [t.id, new Set([...(m.get(t.id) ?? []), index])]]));
    if (finish === "applied") void markApplied(t, "replace");
    else if (finish === "closed") closeInline(t.id);
  };
  /** 却下（「現在の行を残す」）したハンクを再び未処理状態に戻す。 */
  const restoreParts = (id: string): void => void setPartsKept((m) => new Map([...m].filter(([k]) => k !== id)));
  /**
   * 相談提案の単一ハンクをエディタ本文へ適用する（last が true なら残りハンクがなくなるためタスクに適用完了マークを付ける）。
   * トーストまたは会話カードから「元に戻す」が実行された場合は適用完了マークを解除し、該当ハンクを再表示させる。
   */
  const applyPart = async (t: AgentTaskView, part: PartPlace, lines: readonly string[], last: boolean): Promise<boolean> => {
    const source = t.consult?.source;
    if (!source) return false;
    let undo: (() => Promise<boolean>) | undefined;
    const done = await src.applyConsult({ file: source.file, ...partEdit(part, lines) }, "replace", () => {
      // 後続ハンクの Undo 登録を上書きしないよう一致時のみクリアし、適用完了マークが付いていれば解除する
      if (undo && undos().get(t.id) === undo) dropUndo(t.id);
      if (state()?.tasks.find((x) => x.id === t.id)?.consult?.applied) void markApplied(t, null);
    });
    if (!done) return false;
    undo = done.undo;
    if (undo) setUndos((m) => new Map([...m, [t.id, undo!]]));
    if (last) await markApplied(t, "replace");
    return true;
  };
  /**
   * 提案の特定ハンクの行範囲を対象スコープにセットして同一スレッドの追加入力欄へフォーカスする。
   * エディタカーソル行が混入しないよう動的ターゲット追従（破線タグ）はオフにする。
   */
  const followUpOn = (t: AgentTaskView, target: AgentTarget): void => {
    const th = thread();
    if (!th || threadOf(t) !== th.id) return;
    const d = turnDraftOf(th);
    d.setAbout(null);
    d.setTarget(target);
    d.setLiveOff(true);
    src.show();
    focusThreadPrompt();
  };
  /** 指定タスクの変更・提案が現在開いているシナリオエディタ上にインライン表示されているかを判定する。 */
  const inlineShowing = (task: AgentTaskView): boolean => {
    if (current()?.id !== task.id || inlineClosed().has(task.id)) return false;
    if (isConsult(task)) {
      if (hasProposal(task)) return task.consult.source?.file === openFile();
      return reportProposals(task)?.target.file === openFile();
    }
    if (needsReview(task) && scenarioChanges(task).includes(openFile() ?? "")) return true;
    return reportProposals(task)?.target.file === openFile();
  };

  /** プレビュー上でクリック選択された画面要素（該当行を対象ピンに設定し、送信時に要素情報・ステージ状態・任意スクリーンショットを添付する）。 */
  const [pickedInfo, setPickedInfo] = createSignal<Picked | null>(null);
  const [pickedShot, setPickedShot] = createSignal(false);
  const buildPickedContext = async (): Promise<string | null> => {
    const p = pickedInfo();
    if (!p) return null;
    const scenario = state()?.scenario ?? "scenario";
    const lines = (await src.scriptLines(p.file)) ?? [];
    const lineText = lines[p.line - 1] ?? "";
    const sweep = await src.api.sweep(p.file, { from: p.line, to: p.line }).catch(() => {
      // 未到達行や一時的なスイープ失敗時はテキスト情報のみで続行する
      return null;
    });
    const stage = sweep ? stateAt(sweep, p.line) : null;
    const situation = stage ? situationOf(stage, lines.slice(Math.max(0, p.line - 11), p.line + 10).join("\n")) : null;
    let shotPath: string | null = null;
    if (pickedShot()) {
      const show = sweep ? shotShowAt(sweep, p.line) : null;
      if (show) {
        try {
          shotPath = (await src.api.shot({ file: p.file, line: p.line, show })).path;
        } catch {
          // スクリーンショット撮影に失敗した場合は通知を出し、テキストコンテキストのみで送信を続行する
          src.notify(S.agents.pointAt.situation.shotFailed);
        }
      } else {
        src.notify(S.agents.pointAt.situation.shotFailed);
      }
    }
    return pickedContextNote({
      kindLabel: S.agents.pointAt.kinds[p.kind] ?? p.kind,
      name: p.name ?? elementName(p.kind, lineText),
      path: `${scenario}/${p.file}.lim`,
      line: p.line,
      lineText,
      situation,
      shotPath,
    });
  };
  // ---- レビューコメント起点の AI 依頼連携 ----
  /** 新規依頼の入力欄上部に表示中の対象コメント下書き状態（非表示時は null）。 */
  const [commentAsk, setCommentAskSignal] = createSignal<CommentAskDraft | null>(null);
  /** Signal 更新直後でも同期参照できる `commentAsk` の最新スナップショット（ターゲット設定直後のタグ順確定で使用）。 */
  let commentAskNow: CommentAskDraft | null = null;
  const setCommentAsk = (next: CommentAskDraft | null) => {
    commentAskNow = next;
    setCommentAskSignal(next);
  };
  /** スレッド ID と対象コメント情報の紐付けマップ（ローカルの Studio 用メタデータに保存。`asksNow` は同期参照用スナップショット）。 */
  const [asks, setAsks] = createSignal<Readonly<Record<string, AiCommentAsk>>>({});
  let asksNow: Readonly<Record<string, AiCommentAsk>> = {};
  let asksLoaded = false;
  const saveAsks = (change: (all: Record<string, AiCommentAsk>) => Record<string, AiCommentAsk>) => {
    asksNow = change({ ...asksNow });
    setAsks(asksNow);
    // 永続化に失敗しても現在のセッション中はメモリ上の紐付けを維持する
    void src.saveCommentAsks(change).catch(() => undefined);
  };
  /** 現在コメント解決 API を実行中のスレッド ID と Promise のマップ（重複リクエスト防止用）。 */
  const resolving = new Map<string, Promise<void>>();
  let pruned = false;
  /**
   * タスク一覧の更新時に、全変更が反映完了（`adopted`）となったスレッドに紐づくコメントを自動解決する
   * （「反映時にコメントを解決」が有効な依頼のみ。カード・インライン差分・スマートフォン経由など反映の入口を問わずタスク状態で判定し、部分反映の段階では解決しない）。
   * あわせて削除済みスレッドの古い紐付けを整理する。
   */
  const settleAsks = (tasks: readonly AgentTaskView[]) => {
    if (!asksLoaded) return;
    const adopted = (ask: string) => tasks.some((t) => threadOf(t) === ask && t.status === "adopted");
    for (const { ask, ids } of asksToResolve(asksNow, adopted)) {
      if (resolving.has(ask)) continue;
      const job = src
        .resolveReviews(ids)
        .then(() => saveAsks((all) => (all[ask] ? { ...all, [ask]: { ...all[ask], resolved: true } } : all)))
        // 解決リクエストに失敗した場合は次回のタスク状態更新時に再試行する
        .catch(() => undefined)
        .finally(() => void resolving.delete(ask));
      resolving.set(ask, job);
    }
    // 削除済みスレッドの紐付け整理は起動後初回のみ実行する（作成直後のスレッドが古い一覧との照合で誤削除されるのを防ぐ）
    if (pruned) return;
    pruned = true;
    const kept = pruneAsks(asksNow, (ask) => tasks.some((t) => threadOf(t) === ask));
    if (kept !== asksNow) saveAsks((all) => pruneAsks(all, (ask) => ask in kept));
  };
  void src.commentAsks().then(
    (all) => {
      asksNow = all;
      asksLoaded = true;
      setAsks(all);
      const s = state();
      if (s) settleAsks(s.tasks);
      // 未解決の自動解決待ちエントリが残っている場合は、AI ペインを開いていなくても起動時にタスク記録を取得して反映状態を確認する
      // （Studio を閉じている間やスマートフォン側から反映された依頼のコメントを起動時に解決するため）
      else if (Object.values(all).some((a) => a.resolve && !a.resolved)) void load();
    },
    // 読み込みに失敗した場合は紐付け情報なしとして開始する
    () => undefined,
  );
  /** 対象コメントのうち現在も未解決のスレッド一覧（他所で解決・削除されたコメントは自動除外）。 */
  const askedReviews = createMemo<ReviewThread[]>(() => {
    const a = commentAsk();
    if (!a) return [];
    const all = src.reviews();
    return a.ids.flatMap((id) => all.find((t) => t.id === id && !t.resolved) ?? []);
  });
  /** 未解決の対象コメントのうちチェックが入っている送信対象コメント一覧。 */
  const pickedReviews = createMemo(() => {
    const off = commentAsk()?.off;
    return askedReviews().filter((t) => !off?.has(t.id));
  });
  /** プロンプトに添付する選択コメント一覧のコンテキスト文字列を構築する（最新のシナリオ本文から現在行番号を再解決）。 */
  const buildCommentsContext = async (): Promise<string | null> => {
    const a = commentAsk();
    const list = pickedReviews();
    if (!a || list.length === 0) return null;
    const scenario = state()?.scenario ?? "scenario";
    const texts = new Map<string, string[]>();
    const filesToRead = new Set<string>();
    for (const t of list) {
      filesToRead.add(t.file);
      if (t.stage?.sourceAt) filesToRead.add(t.stage.sourceAt.file);
    }
    for (const f of filesToRead) texts.set(f, (await src.scriptLines(f)) ?? []);
    const items: CommentNoteItem[] = list.map((t) => {
      const lines = texts.get(t.file) ?? [];
      const line = locateReview(t, lines)?.line ?? t.line;
      const kind = t.stage?.element ? (S.agents.pointAt.kinds[t.stage.element.kind] ?? t.stage.element.kind) : null;
      const box = t.stage?.box;
      const arr = t.stage?.arrow;
      const pct = (n: number) => Math.round(n * 100);
      const area = box ? `左 ${pct(box.x)}% 上 ${pct(box.y)}% 幅 ${pct(box.width)}% 高さ ${pct(box.height)}%` : null;
      const arrow = arr && t.stage ? `(${pct(t.stage.x)}%, ${pct(t.stage.y)}%) → (${pct(arr.toX)}%, ${pct(arr.toY)}%)` : null;
      const srcAt = t.stage?.sourceAt;
      const hasDistinctOrigin = !!srcAt && (srcAt.file !== t.file || srcAt.line !== line);
      const srcLines = hasDistinctOrigin ? (texts.get(srcAt!.file) ?? []) : [];
      const sourceAt = hasDistinctOrigin
        ? { path: `${scenario}/${srcAt!.file}.lim`, line: srcAt!.line, lineText: srcLines[srcAt!.line - 1] ?? "" }
        : null;
      const image = a.shots ? t.comments.find((c) => c.image)?.image : undefined;
      return {
        path: `${scenario}/${t.file}.lim`,
        line,
        lineText: lines[line - 1] ?? t.text,
        element: kind ? (t.stage!.element!.name ? S.agents.pointAt.named(kind, t.stage!.element!.name) : kind) : null,
        sourceAt,
        area,
        arrow,
        body: t.comments[0]?.body ?? "",
        replies: t.comments.slice(1).map((c) => c.body),
        shot: image ? `reviews/${image}` : null,
      };
    });
    return commentsNote(items);
  };
  // ---- ストーリーマップで選択中のシーン連携 ----
  /** スレッド一覧の先頭セクションに抽出表示する選択中シーン条件（未選択時は null）。 */
  const [scene, setScene] = createSignal<SceneFocus | null>(null);
  // ---- チェック問題・定期実行指摘起点の AI 依頼連携 ----
  /** 新規依頼の対象にセットされている問題項目リスト（未設定時は null、送信または全タグ解除でクリア）。 */
  const [problemAsk, setProblemAskSignal] = createSignal<readonly ProblemAskItem[] | null>(null);
  /** Signal 更新直後でも同期参照できる `problemAsk` の最新スナップショット。 */
  let problemAskNow: readonly ProblemAskItem[] | null = null;
  const setProblemAsk = (next: readonly ProblemAskItem[] | null) => {
    problemAskNow = next;
    setProblemAskSignal(next);
  };
  const dropProblem = (key: string) => {
    const rest = (problemAskNow ?? []).filter((p) => p.key !== key);
    setProblemAsk(rest.length > 0 ? rest : null);
  };
  const buildProblemsContext = (): string | null => {
    const list = problemAsk();
    return list && list.length > 0 ? problemsNote(list, state()?.scenario ?? "scenario") : null;
  };
  // ---- シナリオ外ターゲット（アセット・キャラクター・画面パーツ）の選択連携 ----
  /** 動的ターゲット追従から手動で一時除外された項目のキー（別項目を選び直すまで自動追従しない。固定ピンは agents-draft.ts 側で管理）。 */
  const [thingOff, setThingOff] = createSignal<string | null>(null);
  /** 現在アクティブな専門画面で選択されている項目（手動除外されていない場合のみ返す）。 */
  const liveThing = (): ThingAskItem | null => {
    const here = src.thing?.() ?? null;
    return here && here.key !== thingOff() ? here : null;
  };
  /**
   * アセット・キャラクター・画面パーツを対象とした依頼の対象名マップ（スレッド ID → 対象情報、ローカルメタデータ保存）。
   * 現行形式では `TaskRecord.targets` 側に名前が記録されるため新規書き込みは行わず、旧形式タスクの見出し表示互換と削除済みスレッドの整理のみ行う。
   */
  const [things, setThings] = createSignal<Readonly<Record<string, AiThingAsk>>>({});
  let thingsNow: Readonly<Record<string, AiThingAsk>> = {};
  let thingsLoaded = false;
  let thingsPruned = false;
  const saveThings = (change: (all: Record<string, AiThingAsk>) => Record<string, AiThingAsk>) => {
    thingsNow = change({ ...thingsNow });
    setThings(thingsNow);
    // 保存失敗時も現在のセッション中はメモリ上の値を維持する
    void src.saveThingAsks(change).catch(() => undefined);
  };
  /** 削除済みスレッドの旧対象名メタデータを起動後初回のみ整理する。 */
  const pruneThings = (tasks: readonly AgentTaskView[]) => {
    if (!thingsLoaded || thingsPruned) return;
    thingsPruned = true;
    const alive = new Set(tasks.map((t) => threadOf(t)));
    if (Object.keys(thingsNow).some((id) => !alive.has(id))) saveThings((all) => Object.fromEntries(Object.entries(all).filter(([id]) => alive.has(id))));
  };
  void src.thingAsks().then(
    (all) => {
      // 読み込み完了前にメモリ上で更新されたエントリがあればそちらを優先してマージする
      thingsNow = { ...all, ...thingsNow };
      thingsLoaded = true;
      setThings(thingsNow);
      const s = state();
      if (s) pruneThings(s.tasks);
    },
    // 読み込み失敗時は空マップから開始する（現行タスクは TaskRecord.targets から表示可能）
    () => undefined,
  );
  // スレッド整理メタデータ（Pin / Settle / Reopen / Unread / カスタムタイトル、.liminalia/studio.json に保存）
  const [threadMeta, setThreadMeta] = createSignal<Record<string, AiThreadMeta>>({});
  let threadMetaNow: Record<string, AiThreadMeta> = {};
  let threadMetaLoaded = false;
  let threadMetaPruned = false;
  const saveThreadMeta = (change: (all: Record<string, AiThreadMeta>) => Record<string, AiThreadMeta>) => {
    threadMetaNow = change({ ...threadMetaNow });
    setThreadMeta(threadMetaNow);
    // 保存失敗時も現在のセッション中はメモリ上の値を維持する
    void src.saveThreadMeta?.(change).catch(() => undefined);
  };
  const updateThreadMeta = (id: string, edit: (cur: AiThreadMeta | undefined) => AiThreadMeta | null) => {
    saveThreadMeta((all) => {
      const next = edit(all[id]);
      if (next && Object.keys(next).length > 0) all[id] = next;
      else delete all[id];
      return all;
    });
  };
  /** 削除済みスレッドの整理メタデータを起動後初回のみ整理する。 */
  const pruneMeta = (tasks: readonly AgentTaskView[]) => {
    if (!threadMetaLoaded || threadMetaPruned) return;
    threadMetaPruned = true;
    const alive = new Set(tasks.map((t) => threadOf(t)));
    if (Object.keys(threadMetaNow).some((id) => !alive.has(id))) saveThreadMeta((all) => pruneThreadMeta(all, (id) => alive.has(id)));
  };
  if (src.threadMeta) {
    void src.threadMeta().then(
      (all) => {
        threadMetaNow = { ...all, ...threadMetaNow };
        threadMetaLoaded = true;
        setThreadMeta(threadMetaNow);
        const s = state();
        if (s) pruneMeta(s.tasks);
      },
      () => undefined,
    );
  }
  const pinThread = (id: string, on: boolean) => {
    updateThreadMeta(id, (cur) => {
      const next: AiThreadMeta = { ...cur };
      if (on) {
        next.pinned = true;
        delete next.settledAt;
      } else {
        delete next.pinned;
      }
      return next;
    });
  };
  const settleThread = (th: Thread, on: boolean) => {
    const st = statusOf(th);
    updateThreadMeta(th.id, (cur) => applySettleMeta(th, st, on, cur));
  };
  const markUnread = (id: string, on: boolean) => {
    updateThreadMeta(id, (cur) => {
      const next: AiThreadMeta = { ...cur };
      if (on) {
        next.unread = true;
      } else {
        delete next.unread;
      }
      return next;
    });
  };
  const renameThread = async (th: Thread) => {
    const tm = S.agents.pane.threadMenu;
    const current = threadTitle(th, S.agents.consulting.actions, S.agents.character.title, threadMetaNow[th.id]);
    const entered = await askText(tm.renamePrompt, { ok: tm.renameOk, value: current });
    if (entered === null) return;
    const def = defaultThreadTitle(th, S.agents.consulting.actions, S.agents.character.title);
    updateThreadMeta(th.id, (cur) => {
      const next: AiThreadMeta = { ...cur };
      if (entered === def) delete next.title;
      else next.title = entered.slice(0, 120);
      return next;
    });
  };
  const resetThreadTitle = (id: string) => {
    updateThreadMeta(id, (cur) => {
      const next: AiThreadMeta = { ...cur };
      delete next.title;
      return next;
    });
  };
  const copyThread = async (th: Thread, kind: ThreadCopyKind) => {
    const text = formatThreadCopy(th, kind, S.agents.consulting.actions, S.agents.character.title, threadMetaNow[th.id]);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      src.notify(S.agents.pane.threadMenu.copied);
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    }
  };
  const deleteThread = async (th: Thread) => {
    const tasks = th.turns.flatMap((turn) => turn.list);
    const keep = tasks.some(needsReview);
    const msg = keep ? S.agents.clearConfirm : S.agents.pane.threadMenu.deleteConfirm;
    if (!(await askConfirm(msg, { ok: S.agents.pane.threadMenu.deleteOk }))) return;
    const groups = th.turns.map((turn) => turn.id);
    setClearing((s) => new Set([...s, ...groups]));
    try {
      await Promise.all(tasks.map((t) => src.api.agentTask(t.id, "remove")));
      if (threadMetaNow[th.id]) updateThreadMeta(th.id, () => null);
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    } finally {
      await load();
      setClearing((s) => new Set([...s].filter((id) => !groups.includes(id))));
    }
  };
  /** スレッド 1 件に対するコンテキストメニュー項目一覧を組み立てる。 */
  const threadMenu = (th: Thread, lead?: readonly MenuItem[]): MenuItem[] => {
    const tm = S.agents.pane.threadMenu;
    const meta = threadMetaNow[th.id];
    const st = statusOf(th);
    const live = th.turns.some((turn) => turn.list.some((t) => ACTIVE.has(t.status)));
    const pinned = isPinned(meta);
    const settled = isSettled(th, st, meta);
    const unread = isUnread(meta);
    const hasReply = formatThreadCopy(th, "reply", S.agents.consulting.actions, S.agents.character.title, meta).length > 0;
    const copySub: MenuItem[] = [
      { label: tm.copyTitle, run: () => void copyThread(th, "title") },
      { label: tm.copyPrompt, run: () => void copyThread(th, "prompt") },
      { label: tm.copyReply, disabled: !hasReply, run: () => void copyThread(th, "reply") },
      { label: tm.copyConversation, run: () => void copyThread(th, "conversation") },
      null,
      { label: tm.copyId, run: () => void copyThread(th, "id") },
    ];
    return [
      ...(lead && lead.length > 0 ? [...lead, null] : []),
      { label: pinned ? tm.unpin : tm.pin, run: () => pinThread(th.id, !pinned) },
      { label: settled ? tm.unsettle : tm.settle, disabled: live, run: () => settleThread(th, !settled) },
      { label: unread ? tm.markRead : tm.markUnread, run: () => markUnread(th.id, !unread) },
      null,
      { label: tm.rename, run: () => void renameThread(th) },
      { label: tm.resetTitle, disabled: !meta?.title, run: () => resetThreadTitle(th.id) },
      null,
      { label: tm.copy, submenu: copySub },
      null,
      { label: tm.delete, icon: "trash", danger: true, disabled: live, run: () => void deleteThread(th) },
    ];
  };
  const thingInit = {
    live: liveThing,
    off: () => {
      const here = src.thing?.() ?? null;
      if (here) setThingOff(here.key);
    },
  };
  /** チェック問題リストから暗黙の対象スコープを算出する（依頼時は単一シーンまたは単一ファイルに収まる場合のみその範囲、相談時は単一ファイル内の行範囲）。 */
  const problemAim = (forConsult = false): AgentTarget | null => {
    // 問題項目をセットした直後に同期送信されるケースがあるため、非リアクティブな problemAskNow を参照する
    const list = problemAskNow;
    if (!list || list.length === 0) return null;
    if (forConsult) {
      const range = problemsRange(list);
      return range ? { file: range.file, line: range.from, ...(range.to > range.from ? { to: range.to } : {}) } : null;
    }
    const scenes = src.scenes();
    const scope = problemsScope(list, (file, line) => scenes.find((sc) => sc.file === file && sc.from <= line && line <= sc.to)?.label ?? null);
    return scope ? { file: scope.file, ...(scope.label ? { label: scope.label } : {}) } : null;
  };
  /** プレビュー選択要素・レビューコメント・チェック問題の補足コンテキスト文字列を結合して返す（アセット等のメモは Draft 側で付与）。 */
  const buildExtraContext = async (): Promise<string | null> => {
    const parts = [await buildPickedContext(), await buildCommentsContext(), buildProblemsContext()].filter((x): x is string => !!x);
    return parts.length > 0 ? parts.join("\n\n") : null;
  };
  const draft = createDraft(
    src,
    agents,
    () => load(),
    (made) => {
      const first = made[0];
      if (!first) return;
      merge(made);
      // コメント起点の編集依頼が作成された際、スレッド ID と対象コメント群を紐付けて記録する（反映時の自動解決およびコメント画面の「依頼中」表示用）
      const a = commentAsk();
      const ids = pickedReviews().map((t) => t.id);
      if (a && ids.length > 0 && !isConsult(first)) saveAsks((all) => ({ ...all, [threadOf(first)]: { ids, ...(a.resolve ? { resolve: true as const } : {}) } }));
      setCommentAsk(null);
      setProblemAsk(null);
      setPickedInfo(null);
      setPickedShot(false);
      setSelThread(threadOf(first));
      setSelCase(null);
    },
    {
      extraContext: buildExtraContext,
      problems: { list: () => problemAsk() ?? [], has: () => (problemAskNow?.length ?? 0) > 0, drop: dropProblem, clear: () => setProblemAsk(null), aim: problemAim },
      thing: thingInit,
      comments: {
        count: () => (commentAsk() ? pickedReviews().length : null),
        has: () => commentAskNow !== null,
        clear: () => setCommentAsk(null),
        shots: () => (commentAsk()?.shots ? pickedReviews().filter((t) => t.comments.some((c) => c.image)).length : 0),
        items: () => pickedReviews().map((t) => ({ kind: "comment" as const, id: t.id, file: t.file, line: t.line })),
      },
      // プレビューで選択された画面要素があり対象行がピン留めされている間、タスク記録の targets に要素種別情報を付与する
      element: () => {
        const p = pickedInfo();
        return p ? { kind: "element", file: p.file, line: p.line, element: p.kind } : null;
      },
    },
  );
  /** 「キャラクターに聞く」機能のサブストア（専用チャット入力、未送信スレッド、インライン入力、台詞行からの提案生成）。 */
  const character = createCharacterAsk({
    src,
    agents,
    picks: () => draft.picks(),
    ready: () => (state() === null ? load() : Promise.resolve()),
    load: () => load(),
    selected: selThread,
    select: selectThread,
    navSeq: () => navSeq,
    threads,
    tasks: () => state()?.tasks ?? [],
  });
  const rehearsal = createRehearsal({
    src, load: () => load(), select: selectThread, navSeq: () => navSeq,
    tasks: () => state()?.tasks ?? [],
    mark: (task, how) => markApplied(task, how),
  });
  // 該当行の固定ピンが解除・変更されたらプレビュー選択要素のコンテキストもクリアする
  createEffect(
    () => {
      const p = pickedInfo();
      return !!p && !draft.pins().some((x) => x.kind === "place" && x.target.file === p.file && x.target.line === p.line);
    },
    (stale) => {
      if (stale) setPickedInfo(null);
    },
  );
  /**
   * プレビュー上でクリック選択された要素を新規依頼のターゲットに設定する。
   * 該当行をピン留めして要素・ステージ状況カードを入力欄下部に表示し、新規依頼画面へ切り替える（送信自体はユーザーが行う）。
   */
  const pickedTarget = (p: Picked, ask?: ConsultAsk) => {
    if (!draft.pin({ file: p.file, line: p.line })) return;
    if (ask?.prompt) draft.setPrompt(ask.prompt);
    setPickedInfo(p);
    newRequest();
    // シナリオ本文から該当行の抜粋テキストを取得してピン表示に反映する
    void src.scriptLines(p.file).then((lines) => {
      const still = draft.pins().some((x) => x.kind === "place" && x.target.file === p.file && x.target.line === p.line && !x.target.to);
      if (lines && still) draft.pin({ file: p.file, line: p.line, excerpt: (lines[p.line - 1] ?? "").trim().slice(0, 80) });
    });
  };
  /**
   * シナリオ等から「AI に相談／依頼」が呼ばれた際に対象スコープを新規依頼の入力欄へセットする（AI ペインの表示切り替え自体は呼び出し元が行う）。
   * `ask` が渡された場合は初期プロンプトやモード種別も反映する（送信はユーザーが行う）。
   */
  const consult = (t: AgentTarget | null, ask?: ConsultAsk): void => {
    // 現在のエディタ選択と同一箇所であり、かつ他に固定ピンが 1 つもない場合は固定ピン化せず動的ターゲット追従（破線タグ）のままにする。
    // 既に他の固定ピンがある場合は破線タグが表示されないため、明示的に固定ピンへ追加する。
    const here = t ? src.cursor() : null;
    // シーン単位のターゲット（ストーリーマップ選択時など）は行番号を持たないためラベル名も比較する
    const same = !!t && !!here && here.file === t.file && here.line === t.line && (here.to ?? here.line) === (t.to ?? t.line) && (here.label ?? "") === (t.label ?? "");
    if (t && same && draft.pinsNow().length === 0) draft.setLiveOff(false);
    else if (t) draft.pin(t);
    if (ask?.prompt) draft.setPrompt(ask.prompt);
    newRequest();
    // AI ペインの DOM が表示状態になるのを待ってからテキストエリアへフォーカスを移す
    let tries = 0;
    const focusPrompt = () => {
      const el = q<HTMLTextAreaElement>(".agents-prompt");
      if (el) el.focus();
      else if (++tries < 30) requestAnimationFrame(focusPrompt);
    };
    requestAnimationFrame(focusPrompt);
  };
  /**
   * レビューコメントから「AI で修正」が呼ばれた際、対象コメント群を新規依頼（依頼モード）の入力欄へセットする。
   * 入力欄上部に対象コメント一覧を表示し、全コメントが単一シーンまたは単一ファイルに収まる場合はその範囲もターゲットに設定する。
   */
  const askComments = (ids: readonly string[]): void => {
    const all = src.reviews();
    const list = ids.flatMap((id) => all.find((t) => t.id === id && !t.resolved) ?? []);
    if (list.length === 0) return src.notify(S.reviews.ask.none);
    const scenes = src.scenes();
    const scope = commentsScope(list.map((t) => ({ file: t.file, label: scenes.find((sc) => sc.file === t.file && sc.from <= t.line && t.line <= sc.to)?.label ?? null })));
    // 既にコメント依頼の下書きがある場合はそこへ追加マージする（添付・自動解決のスイッチ設定は維持し、新規追加分はチェック ON にする）
    const prev = commentAskNow;
    const added = list.map((t) => t.id);
    const off = new Set([...(prev?.off ?? [])].filter((id) => !added.includes(id)));
    setCommentAsk({ ids: [...new Set([...(prev?.ids ?? []), ...added])], off, shots: prev?.shots ?? true, resolve: prev?.resolve ?? true });
    // コメントタグ→対象箇所ピンの順に登録する（固定対象が存在するためエディタカーソル行の動的タグは混入しない）
    draft.mark("comments");
    consult(scope ? { file: scope.file, ...(scope.label ? { label: scope.label } : {}) } : null, { kind: "task", ...(draft.prompt().trim() ? {} : { prompt: S.reviews.ask.prompt }) });
  };
  /**
   * 新規依頼の入力欄が完全に未入力・未選択の待機状態かどうかを判定する。
   * テストプレイ画面からの外部メッセージによる「AI で修正」は、入力途中のプロンプトや対象スコープを上書きしないよう待機状態のときのみ直接展開する（app/views-wiring.ts の offerReviews）。
   */
  const composerIdle = (): boolean => !commentAsk() && !problemAsk() && !pickedInfo() && draft.prompt().trim() === "" && draft.pins().length === 0 && draft.files().length === 0;
  /**
   * コメント依頼パネルが既に表示されている場合、新規コメントを未チェック状態で一覧末尾に追記する（パネル非表示時は false）。
   * テストプレイ画面から届いたコメントを既存の書きかけ依頼へ安全に追加するために使用し、ユーザーがチェックを入れるまで送信内容は変わらない。
   */
  const listComments = (ids: readonly string[]): boolean => {
    const prev = commentAsk();
    if (!prev) return false;
    const all = src.reviews();
    const add = ids.filter((id) => !prev.ids.includes(id) && all.some((t) => t.id === id && !t.resolved));
    if (add.length > 0) setCommentAsk({ ...prev, ids: [...prev.ids, ...add], off: new Set([...prev.off, ...add]) });
    return true;
  };
  /**
   * チェック画面の問題や定期実行の指摘から「AI で修正」「AI に相談」が呼ばれた際、対象の問題項目を新規依頼の入力欄へセットする。
   * 各問題をタグとして表示し、依頼モードでは単一シーン／ファイルに収まる場合のみスコープを設定、相談モードでは単一ファイルの行範囲に収まる場合のみ対象行を設定する。
   */
  const askProblems = (items: readonly ProblemAskItem[], kind: "task" | "consult", prompt?: string): void => {
    // 既に問題項目がセットされている場合は重複を除いて追記する
    const list = uniqueProblems([...(problemAskNow ?? []), ...items]);
    if (list.length === 0) return;
    setProblemAsk(list);
    // 問題箇所のスコープ解決はタグ表示には出さず送信時に problemAim で解決する。
    // 固定マーカーが存在するため、複数ファイル横断や設定ファイルの問題であってもエディタカーソル行が勝手に混入しない。
    draft.mark("problems");
    const text = prompt ?? (kind === "task" ? S.check.ask.prompt : S.check.ask.consultPrompt);
    // 入力欄が空または前回の定型初期文のままの場合のみデフォルト指示文をセットする（ユーザーの手書き入力は上書きしない）
    const written = draft.prompt().trim();
    const untouched = written === "" || written === S.check.ask.prompt || written === S.check.ask.consultPrompt;
    consult(null, { kind, ...(text && untouched ? { prompt: text } : {}) });
  };
  /** コメント依頼パネルの個別チェック切り替えとオプション（スクリーンショット添付・自動解決）の更新。 */
  const toggleAsked = (id: string, on: boolean) => {
    const a = commentAskNow;
    if (!a) return;
    const off = new Set(a.off);
    if (on) off.delete(id);
    else off.add(id);
    setCommentAsk({ ...a, off });
  };
  const setAskOption = (patch: Partial<Pick<CommentAskDraft, "shots" | "resolve">>) => {
    const a = commentAskNow;
    if (a) setCommentAsk({ ...a, ...patch });
  };
  /** 指定したレビューコメントを対象に含む進行中（作業中・承認待ち・確認待ち）の依頼スレッドを返す（コメント画面の「依頼中」バッジ表示用）。 */
  const askOfReview = (review: string): Thread | null => {
    const all = asks();
    for (const th of threads()) {
      const a = all[th.id];
      if (!a || a.resolved || !a.ids.includes(review)) continue;
      const status = th.turns.at(-1)!.list;
      if (status.some((t) => ACTIVE.has(t.status) || needsReview(t))) return th;
    }
    return null;
  };
  // 通知からのジャンプ処理: 対象スレッドと提案を選択し、カードが描画されるのを待ってから画面内へスクロールする
  createEffect(
    () => {
      // タスク一覧の読み込み完了後に対象タスクが存在することを確認してから発火する
      const f = focus();
      return f && (state()?.tasks.some((t) => t.id === f.id) ?? false) ? f : null;
    },
    (f) => {
      if (!f) return;
      setFocus(null);
      const task = untrack(() => state()?.tasks.find((t) => t.id === f.id));
      if (!task) return;
      selectThread(threadOf(task));
      setSelCase(task.id);
      let tries = 0;
      const scroll = () => {
        const card = q<HTMLElement>(`.agent-card[data-id="${CSS.escape(f.id)}"], .consult-card[data-id="${CSS.escape(f.id)}"]`);
        if (card?.offsetParent) card.scrollIntoView({ block: "nearest" });
        else if (++tries < 30) requestAnimationFrame(scroll);
      };
      requestAnimationFrame(scroll);
    },
  );

  /** 既存の相談記録と同じエージェント・対象行範囲を使って再リクエストを送信する（別案生成や追加相談用）。 */
  const askAgain = async (t: AgentTaskView, what: Pick<ConsultRequestBody, "mode"> & Partial<ConsultRequestBody>): Promise<void> => {
    const source = t.consult!.source;
    try {
      await src.flush();
      await src.api.consult({ ...what, ...(source ? { file: source.file, from: source.from, to: source.to } : {}), agents: [{ id: t.agent.id, ...(t.agent.options ? { options: t.agent.options } : {}) }] });
      await load();
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    }
  };
  /** 相談提案の適用完了フラグをサーバー上のタスク記録に保存する（null で解除。リロード後の二重適用防止用）。 */
  const markApplied = async (t: AgentTaskView, how: ApplyHow | null): Promise<void> => {
    try {
      await src.api.agentTask(t.id, "applied", { how });
      await load();
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    }
  };
  /** スレッド下部の追加入力テキストエリアが描画されるのを待ってフォーカスを移す。 */
  const focusThreadPrompt = () => {
    let tries = 0;
    const focus = () => {
      const el = q<HTMLTextAreaElement>(".agents-cmp-wrap .agents-prompt");
      if (el?.offsetParent) el.focus();
      else if (++tries < 30) requestAnimationFrame(focus);
    };
    requestAnimationFrame(focus);
  };
  /** 指定タスクの担当エージェントとは異なる、相談モード対応の別エージェントを 1 つ選ぶ（セカンドオピニオン監査用、候補なしは null）。 */
  const otherConsultAgentOf = (task: AgentTaskView): { id: string; options?: Record<string, string> } | null => {
    const catalog = agents();
    const picks = draft.picks();
    const candidates = catalog.filter((a) => a.id !== task.agent.id && a.protocol !== "cli" && usable(a, picks));
    if (candidates.length === 0) return null;
    const picked = candidates.find((a) => (picks[a.id]?.length ?? 0) > 0) ?? candidates[0]!;
    const rawOpts = picks[picked.id]?.[0];
    const cleanOpts = rawOpts ? Object.fromEntries(Object.entries(rawOpts).filter(([k, v]) => v !== "" && k !== "approvals")) : undefined;
    return cleanOpts && Object.keys(cleanOpts).length > 0 ? { id: picked.id, options: cleanOpts } : { id: picked.id };
  };
  /**
   * 指定した提案について質問モードを開始する: 提案の変更差分を添付チップとしてセットし、担当エージェントに絞ってスレッド下部の相談入力欄へフォーカスする
   * （担当エージェントが相談非対応の CLI 専用である場合は別の相談対応エージェントへ自動フォールバックし、匿名比較マスク中は実行しない）。
   */
  const askAbout = async (task: AgentTaskView): Promise<void> => {
    const th = thread();
    const d = th ? turnDraftOf(th) : null;
    if (!d) return;
    try {
      const m = await askMaterial(src.api, task, whoOf(task, false, indexIn(task)).letter, state()?.scenario ?? "scenario");
      if (!m.target) return src.notify(S.agents.askAbout.noTarget);
      const ownDef = agents().find((a) => a.id === task.agent.id);
      const fallback = ownDef?.protocol === "cli" ? otherConsultAgentOf(task) : null;
      if (fallback) {
        d.pickOnly(fallback.id, fallback.options ? [fallback.options] : [{}]);
      } else {
        d.pickOnly(task.agent.id, task.agent.options ? [task.agent.options] : [{}]);
      }
      d.setTarget(m.target);
      d.setAbout(m.about);
      focusThreadPrompt();
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    }
  };
  /** 提案について質問可能なタスクか（ファイル変更を持つ依頼タスクかつ匿名比較マスク中でないこと）。 */
  const canAsk = (t: AgentTaskView): boolean => !isConsult(t) && t.changes.length > 0 && !isHidden(t, revealed());
  /** 別エージェントによるセカンドオピニオン監査を実行可能なタスクか（質問可能かつ別の相談対応エージェントが存在すること）。 */
  const canAudit = (t: AgentTaskView): boolean => canAsk(t) && otherConsultAgentOf(t) !== null;
  /** 別エージェントに提案の差分と品質チェック結果を渡して、読み取り専用の監査リクエストを即時送信する。 */
  const auditTask = async (task: AgentTaskView): Promise<void> => {
    const other = otherConsultAgentOf(task);
    if (!other) return;
    try {
      await src.flush();
      const who = whoOf(task, false, indexIn(task)).letter;
      const m = await askMaterial(src.api, task, who, state()?.scenario ?? "scenario");
      const lines = m.target ? consultRange(m.target, (f, label) => src.sceneRange(f, label)) : null;
      if (!lines) return src.notify(S.agents.askAbout.noTarget);
      const g = task.gate;
      const gateLines: string[] = [];
      if (g && !g.error) {
        gateLines.push(`${S.agents.gateErrors(g.check.errors)}、${S.agents.gateWarnings(g.check.warnings)}、${S.agents.gateUnreachable(g.unreachable.length)}`);
        for (const item of g.check.items.slice(0, 6)) {
          gateLines.push(`- ${item.file}.lim:${item.line} [${item.severity}] ${item.message}`);
        }
      }
      const basePrompt = S.agents.askAbout.auditPrompt(who, gateLines.join("\n"));
      const message = m.about.text ? withAttachment(basePrompt, m.about.text) : basePrompt;
      const made = await src.api.consult({
        mode: "chat",
        message,
        ...lines,
        agents: [other],
        thread: threadOf(task),
      });
      await load();
      if (made[0]) setSelCase(null);
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    }
  };
  /** 承認待ち受信箱の項目から該当スレッド・提案を開き、受信箱を閉じる。 */
  const openFromInbox = (entry: InboxEntry) => {
    selectThread(entry.thread.id);
    setSelCase(entry.task.id);
    setInboxOpen(false);
  };
  /** 並列比較ビューを閉じて指定した提案を選択し、追加指示の入力欄へフォーカスする。 */
  const continueWith = (task: AgentTaskView) => {
    setComparing(null);
    setSelCase(task.id);
    let tries = 0;
    const focus = () => {
      const el = q<HTMLTextAreaElement>(".agents-cmp-wrap .agents-prompt");
      if (el?.offsetParent) el.focus();
      else if (++tries < 30) requestAnimationFrame(focus);
    };
    requestAnimationFrame(focus);
  };
  /** 現在のセッション内でエディタ適用した相談提案の Undo 関数マップ（リロード後はクリアされる）。 */
  const [undos, setUndos] = createSignal<ReadonlyMap<string, () => Promise<boolean>>>(new Map());
  const dropUndo = (id: string) => setUndos((m) => new Map([...m].filter(([k]) => k !== id)));
  const consultHost: ConsultCardHost = {
    apply: async (t, how) => {
      // 行範囲を持たない相談は適用先がないため false を返す
      const source = t.consult!.source;
      if (!source) return false;
      const lim = t.consult!.result!.lim;
      let edit = applyEdit(source, lim, how);
      // 複数ハンク置換提案で一部が個別適用・却下済みの場合は、未処理の残りハンクのみを適用する（対象行が編集されて位置合わせ不能な場合はそのまま渡して競合拒否させる）
      if (how === "replace" && appendTailOf(source, lim) === null && proposalHunks(source.expect.split("\n"), lim.split("\n"), source.from).length > 1) {
        const lines = await src.scriptLines(source.file);
        const place = lines ? placeProposal(source.expect.split("\n"), lim.split("\n"), source.from, lines) : null;
        if (place && lines) {
          const rest = restEdit(place, source.from, lines, keptOf(t.id));
          if (!rest) {
            src.notify(S.agents.consulting.noRest);
            return false;
          }
          edit = rest;
        }
      }
      const done = await src.applyConsult({ file: source.file, ...edit }, how, () => {
        dropUndo(t.id);
        void markApplied(t, null);
      });
      if (!done) return false;
      const undo = done.undo;
      if (undo) setUndos((m) => new Map([...m, [t.id, undo]]));
      await markApplied(t, how);
      return true;
    },
    canUndo: (t) => undos().has(t.id),
    undo: (t) => {
      const undo = undos().get(t.id);
      if (!undo) return;
      dropUndo(t.id);
      void undo().then((ok) => (ok ? markApplied(t, null) : undefined));
    },
    remove: (t) => void act(t, "remove"),
    inlineShowing: (t) => inlineShowing(t),
    toggleInline: (t) => (inlineShowing(t) ? closeInline(t.id) : showInline(t)),
    reportProposals: (t) => reportProposals(t),
    reportPick: (id) => reportPick(id),
    pickReportOption: (t, index) => pickReportOption(t, index),
    cancel: (t) => void src.api.agentTask(t.id, "cancel").catch((e: unknown) => src.notify(S.agents.failed(errorText(e)))),
    retry: (t) => {
      const c = t.consult!;
      void askAgain(t, { mode: "action", ...(c.action ? { action: c.action } : {}), ...(c.instruction ? { instruction: c.instruction } : {}) });
    },
    open: (f, line) => src.open(f, line),
    openAt: (t, f, line) => showInlineAt(t, f, line),
    partsShown: (t) => {
      const p = partsShown();
      return p && p.id === t.id ? p : null;
    },
    applyCode: (target, code, how, undone) => applyCodeProposal(src, target, code, how, undone),
    caret: () => caretTargetOf(src),
  };

  /** 失敗または中止された依頼タスクを、同一プロンプト・同一エージェントで同じスレッドの新規タスクとして再実行する。 */
  const retryTask = async (task: AgentTaskView): Promise<void> => {
    try {
      // 複数ターゲットを持つ依頼は同じ targets 配列を再送する（行範囲の抜粋テキストはサーバー側で最新の保存済みシナリオから再取得させる）
      const listed = task.targets?.map((t) => {
        if (t.kind !== "lines") return t;
        const { text, ...rest } = t;
        return text ? { ...rest, attach: true } : rest;
      });
      const one = task.target ? { file: task.target.file, ...(task.target.line ? { line: task.target.line } : {}), ...(task.target.to ? { to: task.target.to } : {}), ...(task.target.label ? { label: task.target.label } : {}), ...(task.target.text && !listed ? { attach: true } : {}) } : undefined;
      const made = await src.api.startAgents(task.prompt, [{ id: task.agent.id, ...(task.agent.options ? { options: task.agent.options } : {}) }], one, false, threadOf(task), listed);
      await load();
      if (made[0]) setSelCase(null);
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    }
  };

  /** スレッドを削除する（未反映の作業コピーもサーバー側で破棄される）。 */
  const clear = async (th: Thread) => {
    const tasks = th.turns.flatMap((turn) => turn.list);
    const keep = tasks.some(needsReview);
    if (keep && !(await askConfirm(S.agents.clearConfirm, { ok: S.agents.clear }))) return;
    // 作業コピーの削除完了を待たず即座に UI 一覧から非表示にし、完了後に再取得して確定させる（失敗したものは再取得で一覧に戻る）
    const groups = th.turns.map((turn) => turn.id);
    setClearing((s) => new Set([...s, ...groups]));
    try {
      await Promise.all(tasks.map((t) => src.api.agentTask(t.id, "remove")));
      if (threadMetaNow[th.id]) updateThreadMeta(th.id, () => null);
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    } finally {
      await load();
      setClearing((s) => new Set([...s].filter((id) => !groups.includes(id))));
    }
  };

  /** 完了セクション内の全スレッドを一括削除する（作業コピーが残っている完了タスクもまとめて破棄する）。 */
  const clearDone = async (list: readonly Thread[]) => {
    if (list.length === 0 || !(await askConfirm(S.agents.pane.clearDoneConfirm(list.length), { ok: S.agents.clear }))) return;
    const groups = list.flatMap((th) => th.turns.map((turn) => turn.id));
    setClearing((s) => new Set([...s, ...groups]));
    try {
      await Promise.all(list.flatMap((th) => th.turns.flatMap((turn) => turn.list.map((t) => src.api.agentTask(t.id, "remove")))));
      const drop = new Set(list.map((th) => th.id));
      if (list.some((th) => threadMetaNow[th.id])) saveThreadMeta((all) => pruneThreadMeta(all, (id) => !drop.has(id)));
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    } finally {
      await load();
      setClearing((s) => new Set([...s].filter((id) => !groups.includes(id))));
    }
  };

  // AI 回答内のアセット名ホバープレビュー・詳細表示ハンドラ
  const peek = createAssetPeek({
    api: src.api,
    assets: () => src.assets(),
    assetUrl: (kind, path) => src.assetUrl(kind, path),
    ...(src.revealAsset ? { reveal: (kind: string, path: string) => src.revealAsset?.(kind, path) } : {}),
  });

  /** 現在並列比較ビューで表示中のターン。 */
  const compareTurn = createMemo(() => thread()?.turns.find((turn) => turn.id === comparing()) ?? null);
  const hiddenTurn = (turn: { list: AgentTaskView[] }) => turn.list.some((t) => isHidden(t, revealed()));
  /** 素材画面でレビュー中のアセット変更タスクの表示メタ情報（スレッド、タイトル、案ラベルとテーマ色、シナリオ変更の有無）。 */
  const assetReviewOf = createMemo(() => {
    const t = assetTask();
    if (!t) return null;
    const th = threads().find((x) => x.turns.some((turn) => turn.list.some((c) => c.id === t.id))) ?? null;
    const turn = th?.turns.find((x) => x.list.some((c) => c.id === t.id));
    const who = whoOf(t, turn ? hiddenTurn(turn) : isHidden(t, revealed()), Math.max(0, turn?.list.findIndex((c) => c.id === t.id) ?? 0));
    return {
      task: t,
      thread: th?.id ?? null,
      title: th ? threadTitle(th, S.agents.consulting.actions, S.agents.character.title, threadMeta()[th.id]) : shortPrompt(t.prompt),
      letter: t.plan ? S.agents.assetChanges.planCase : who.letter,
      hue: who.hue,
      /** エディタ上のインライン差分で確認可能なシナリオ変更を併せ持つか（「シナリオの変更を確認」導線の表示判定用）。 */
      // 分割実行プランの親タスク（統合結果）は個別サブタスク側で確認するためインライン差分の直接対象にはしない
      scenario: !t.plan && needsReview(t) && scenarioChanges(t).length > 0,
    };
  });
  const reviewCount = createMemo(() => currentTurn()?.list.filter(needsReview).length ?? 0);
  const indexIn = (task: AgentTaskView) => Math.max(0, currentTurn()?.list.findIndex((t) => t.id === task.id) ?? 0);

  /** スレッドごとの次ターン追加用ドラフト（直前ターンの対象スコープとエージェント選択を引き継ぎ、レイアウト切り替え後も入力内容を保持する）。 */
  const turnDrafts = new Map<string, Draft>();
  const turnDraftOf = (th: Thread): Draft => {
    const have = turnDrafts.get(th.id);
    if (have) return have;
    const last = th.turns.at(-1)!;
    const made = runWithOwner(owner, () =>
      createDraft(
        src,
        agents,
        () => load(),
        (tasks) => {
          if (tasks[0]) {
            merge(tasks);
            setSelCase(null);
          }
        },
        {
          thread: th.id,
          target: (last.list[0]!.target as AgentTarget | undefined) ?? null,
          // 直前ターンに複数ターゲットが設定されていれば次ターンでも同じ行範囲・シーン一覧を初期ピンとして引き継ぐ
          targets: placesOf(last.list[0]!),
          picks: picksOf(last),
          thing: thingInit,
          // 行範囲を持たない相談（アセットや画面パーツ単体の相談）の継続ターンでは後続も行範囲なしで相談する
          ...(isConsult(last.list[0]!) && !last.list[0]!.consult.source ? { noRange: true } : {}),
        },
      ),
    )!;
    turnDrafts.set(th.id, made);
    return made;
  };
  /**
   * 選択中の作業コピーへ追加指示を送るためのスレッド別ドラフト。
   * 別箇所の閲覧・編集で移動したカーソル行が暗黙に混入しないよう動的追従は無効（`live: false`）とし、`@` で明示追加した対象のみを送信する。
   */
  const followDrafts = new Map<string, Draft>();
  const followDraftOf = (th: Thread): Draft => {
    const have = followDrafts.get(th.id);
    if (have) return have;
    const made = runWithOwner(owner, () => createDraft(src, agents, () => load(), () => undefined, { thread: th.id, thing: thingInit, live: false }))!;
    followDrafts.set(th.id, made);
    return made;
  };
  /** スレッド内に応答待ちの相談タスクが存在するか（応答完了まで同一スレッドでの追加相談をロックする）。 */
  const lockedOf = (th: Thread): boolean => th.turns.some((t) => t.list.some((x) => isConsult(x) && ACTIVE.has(x.status)));

  /** 開発サーバーからの `agent-task` 更新イベント、または操作レスポンスの最新タスクを画面状態へ反映する。 */
  const applyTaskChanged = (task: AgentTaskView): void => {
    const prev = latest.get(task.id);
    if (prev && prev.updated > task.updated) return;
    remember(task);
    const thId = threadOf(task);
    const viewing = onScreen && selThread() === thId && !inboxOpen();
    const wasActive = prev ? ACTIVE.has(prev.status) : false;
    // 現在開いていないスレッドで結果到着・承認待ち・失敗が発生したら自動で未読を付ける
    const arrived = (wasActive && (task.status === "ready" || task.status === "failed")) || (prev?.status !== "waiting" && task.status === "waiting");
    if (arrived && !viewing) markUnread(thId, true);
    // 新しい実行開始時は手動再オープンを解除し、提案を反映・破棄したときは自動で解決済みへ戻せるよう整理フラグをクリアする
    const curMeta = threadMetaNow[thId];
    if (curMeta) {
      if (ACTIVE.has(task.status) && curMeta.reopened) {
        updateThreadMeta(thId, (cur) => {
          const next: AiThreadMeta = { ...cur };
          delete next.reopened;
          return next;
        });
      } else if ((task.status === "adopted" || task.status === "discarded") && (curMeta.reopened || curMeta.unread || curMeta.pinned)) {
        updateThreadMeta(thId, (cur) => {
          const next: AiThreadMeta = { ...cur };
          delete next.reopened;
          delete next.unread;
          delete next.pinned;
          return next;
        });
      }
    }
    // AI ペインをまだ一度も開いていない状態でも通知とバッジ更新を行う
    for (const a of watch.next(task)) alert(a);
    updateBadge();
    const s = state();
    if (!s) return;
    const at = s.tasks.findIndex((t) => t.id === task.id);
    const tasks = at >= 0 ? s.tasks.slice() : [task, ...s.tasks];
    if (at >= 0) tasks[at] = task;
    setState({ ...s, tasks });
    if (task.status === "adopted") settleAsks(tasks);
  };

  return {
    src,
    state,
    failed,
    load,
    /**
     * エージェント一覧とタスク履歴が未取得であれば初回読み込みを実行する。
     * 通常は AI ペイン（「AI」タブまたは右サイドバー）のマウント時に読み込まれるが、ペインを一度も開かずに実行できる入口（行ツールバーのインライン相談・クイック操作、⌘K）では先にこれを await する。
     * （AI 機能を使うまで ACP Registry への外部リクエストを発生させないよう、アプリ起動直後の自動取得は行わない。）
     */
    ready: (): Promise<void> => (state() === null ? load() : Promise.resolve()),
    osOn,
    setOsOn: setOsNotice,
    agents,
    threads,
    inbox,
    thread,
    current,
    currentTurn,
    planOf,
    side,
    setSide,
    version,
    bumpVersion: () => setVersion((v) => v + 1),
    shown,
    setShown,
    sideOpen,
    setSideOpen,
    listOpen,
    setListOpen,
    query,
    setQuery,
    searching,
    setSearching,
    filter,
    setFilter,
    clearDone,
    inboxOpen,
    setInboxOpen,
    comparing,
    setComparing,
    revealed,
    selectThread,
    setSelThread,
    setSelCase,
    newRequest,
    pane,
    act,
    inlineClosed,
    hasProposal,
    /** AI ペインを表示し、スレッド下部の追加入力欄へフォーカスする（インライン提案カードの「追加で相談」用）。 */
    followUp: () => {
      src.show();
      focusThreadPrompt();
    },
    /** 素材画面でレビュー中のタスク情報・アセット変更ストア・クローズ関数。 */
    assetReview: assetReviewOf,
    assetState,
    closeAssetReview,
    scenarioChanges,
    showInline,
    closeInline,
    inlineFocus,
    keptOf,
    keepPart,
    restoreParts,
    applyPart,
    followUpOn,
    setPartsShown,
    reportProposals,
    reportPick,
    pickReportOption,
    pickedInfo,
    setPickedInfo,
    pickedShot,
    setPickedShot,
    draft,
    character,
    rehearsal,
    /** 個別スレッド（通常の依頼・相談スレッドまたは未送信の「キャラクターに聞く」会話）を表示中かどうか。 */
    inThread: (): boolean => thread() !== null || character.pending() !== null,
    turnDraftOf,
    followDraftOf,
    lockedOf,
    pickedTarget,
    askAbout,
    canAsk,
    auditTask,
    canAudit,
    openFromInbox,
    continueWith,
    consultHost,
    retryTask,
    clear,
    threadMeta,
    pinThread,
    settleThread,
    markUnread,
    renameThread,
    resetThreadTitle,
    copyThread,
    deleteThread,
    threadMenu,
    peek,
    compareTurn,
    hiddenTurn,
    reviewCount,
    indexIn,
    /** 会話 UI のルート要素を登録する（返り値のクリーンアップ関数で登録解除）。 */
    mount: (el: HTMLElement) => {
      roots.add(el);
      return () => roots.delete(el);
    },
    setVisible,
    /** 開発サーバーからの `agent-task` 更新イベントを反映する。 */
    taskChanged: applyTaskChanged,
    // シナリオ行やシーンから「AI に相談」が呼ばれた際に対象スコープを追加して新規依頼入力欄を開く
    consult: (t: AgentTarget | null, ask?: ConsultAsk) => consult(t, ask),
    commentAsk,
    askedReviews,
    pickedReviews,
    askComments,
    composerIdle,
    listComments,
    toggleAsked,
    setAskOption,
    askOfReview,
    asks,
    problemAsk,
    askProblems,
    scene,
    setScene: (s: SceneFocus | null) => void setScene(s),
    /**
     * アセット・キャラクター・画面パーツ画面から AI 相談／依頼を開始する。対象項目を固定ピンに追加して新規依頼の入力欄へ切り替える
     * （シナリオ内に使用箇所がない項目は行範囲なしで相談し、送信はユーザーが行う）。
     */
    askThing: (item: ThingAskItem, kind: "task" | "consult" = "task") => {
      if (!draft.pinThing(item)) return;
      setThingOff(null);
      consult(null, { kind });
    },
    /**
     * 外部添付ファイルや対象項目と初期プロンプトをセットして新規「依頼」入力欄を準備する（キャラクター立ち絵の AI 自動登録など）。
     * AI ペインの表示切り替えは呼び出し元が行い、送信はユーザーが行う。
     */
    prepareTask: (input: { thing?: ThingAskItem | null; files?: readonly File[]; prompt?: string }) => {
      if (input.thing) {
        draft.clearPins();
        draft.setTarget(null);
        draft.pinThing(input.thing);
        setThingOff(null);
      }
      if (input.files && input.files.length > 0) {
        draft.clearFiles();
        draft.addFiles(input.files);
      }
      consult(null, { kind: "task", ...(input.prompt ? { prompt: input.prompt } : {}) });
    },
    /** 指定スレッドを選択状態にする（コメント画面の「依頼を開く」用。AI ペイン自体の表示は呼び出し元が行う）。 */
    openThread: (id: string) => selectThread(id),
    /** 指定タスク ID を含むスレッドと提案を開き、AI ペインを前面に表示して該当カードへフォーカスする。 */
    open(id: string): void {
      openTask(id);
    },
  };
}
