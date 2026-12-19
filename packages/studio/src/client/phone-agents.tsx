import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { isConsult } from "@liminalia/editor/agent-types";
import { phoneActions, planMemberIds } from "../phone-agents.ts";
import type { AgentTaskView } from "../protocol.ts";
import type { Api } from "./api.ts";
import { DiffGroups } from "./agents-diff.tsx";
import { metaText, timeText } from "./agents-list.tsx";
import { GateBadges } from "./agents-review.tsx";
import { ACTIVE, BLIND_HUE, clock, hue, isHidden, keepTicking, statusText, stopwatch, whoOf } from "./agents-shared.ts";
import { targetsSummary } from "./agents-thing.tsx";
import { targetChips } from "./model/agent-targets.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { errorText } from "./errors.ts";
import { diffError, diffFailures, type DiffReport } from "./agents-diff-read.ts";
import { closeOnBack } from "./mobile-back.ts";
import { diffHunks, type DiffHunk } from "./model/agent-diff.ts";
import { agentWatch, type AgentAlert } from "./model/agent-alerts.ts";
import { approvalInbox, createThreadIndex, dotOf, inboxCount, needsReview, pendingApprovals, sections, statusOf, threadTitle, timeLabel, turnCase, turnPrompt, type ApprovalAsk, type Dot, type Thread, type Turn } from "./model/agent-threads.ts";
import { answerText } from "./model/consult.ts";
import { alertHead, approvalChoices, approvalText, lastMessage, mergeTasks, phoneBadgeText, reviewRows, shortPrompt, upsertTask, type ReviewRow } from "./model/phone-agents.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";

/**
 * スマートフォン向けに承認や変更の確認を行う旧ビュー。現在の LAN 接続では通常の AI タブを使う。
 * このビューには新規の依頼や相談の操作を置かない。LAN で使える API の一覧は src/phone-agents.ts を参照。
 * 一覧（要対応・作業中・完了）からスレッドを開くと、会話履歴、タスク状態、承認カード、変更ファイルと差分、操作バーが縦に表示される。
 * コマンド実行等の高リスク承認はボタンを無効化してデスクトップ側での応答を案内し、反映もシナリオ（`.lim`）の追加・変更のみに限定する。
 * 匿名比較（blind）グループはスマートフォン側ではエージェント名を明かさず（`whoOf` のみ使用）、状態更新はサーバー通知（`agent-task`）で同期する。
 */

/** スマートフォン用エージェントビューが Studio 本体から受け取る依存インターフェース。 */
export interface PhoneAgentsSource {
  api: Api;
  /** 画面下部にトースト通知を表示する（`action` 指定時はアクションボタンを添える）。 */
  notify(text: string, action?: { label: string; run(): void }): void;
  /** スマートフォン用エージェントビューをアクティブ表示に切り替える。 */
  show(): void;
  /** 下部ナビゲーションバーの「その他」タブに未処理件数バッジ（承認待ち＋未確認完了数、空文字列で非表示）を設定する。 */
  badge(text: string): void;
  /** 指定シナリオファイルの該当行が属するシーン名を返す（差分ヘッダー表示用。該当なしの場合は `undefined`）。 */
  sceneName(file: string, line: number): string | undefined;
  /** 話者名一覧を返す（台詞行のハイライト判定用）。 */
  speakers(): string[];
  /** 話者ごとの表示色マップを返す（`cast.json` の `color`）。 */
  speakerColors(): Record<string, string>;
}

/** 開発サーバーから取得したスマートフォン向けエージェント状態。 */
interface PhoneState {
  enabled: boolean;
  reason?: string;
  /** シナリオディレクトリのプロジェクト相対パス。 */
  scenario: string;
  tasks: AgentTaskView[];
}

export interface PhoneAgentsView {
  view: BuiltinView;
  /** タスク状態更新のサーバー通知を受け取る。 */
  taskChanged(task: AgentTaskView): void;
  /** タスク一覧を再取得する（WebSocket 再接続時などに画面非表示中でも承認待ちバッジ数を同期する。失敗時も例外を投げない）。 */
  reload(): Promise<void>;
}

/** 匿名比較（blind）グループはスマートフォン側では常にマスク表示とする。 */
const NOT_REVEALED: ReadonlySet<string> = new Set();
const hiddenOf = (t: AgentTaskView): boolean => isHidden(t, NOT_REVEALED);

/** タスク状態に対応するステータスドット種別（承認待ち、レビュー待ち、実行中、完了、失敗、その他）を返す。 */
function dotOfCase(t: AgentTaskView): Dot {
  if (t.status === "waiting") return "wait";
  if (needsReview(t)) return "ready";
  if (ACTIVE.has(t.status)) return "running";
  if (t.status === "ready" || t.status === "adopted") return "ok";
  return t.status === "failed" ? "fail" : "off";
}

/** タスクに対する操作ハンドラ群（承認応答、実行中断、変更反映、破棄）。 */
interface PhoneActs {
  answer(task: AgentTaskView, approval: string, option: string): void;
  cancel(task: AgentTaskView): void;
  adopt(task: AgentTaskView): void;
  discard(task: AgentTaskView): void;
}

export function phoneAgentsView(src: PhoneAgentsSource): PhoneAgentsView {
  const [state, setState] = createSignal<PhoneState | null>(null);
  const [failed, setFailed] = createSignal<string | null>(null);
  /** トースト通知からジャンプする対象タスク（`n` は同一タスクへの再ジャンプ識別用カウンタ）。 */
  const [focus, setFocus] = createSignal<{ id: string; n: number } | null>(null);
  /** 前回状態との差分から新規の承認待ち・完了イベントを検出するウォッチャー（デスクトップ版と共通の `model/agent-alerts.ts`）。 */
  const watch = agentWatch();
  /** このビューが現在表示中か（`show` / `hide` ライフサイクルで更新）。 */
  let onScreen = false;
  /** このビューを表示していない間に完了したタスクグループ ID 集合（ビュー表示時にクリア）。 */
  const unseen = new Set<string>();
  let badgeText = "";
  const updateBadge = () => {
    const text = phoneBadgeText(watch.waiting(), unseen.size, onScreen);
    if (text === badgeText) return;
    badgeText = text;
    src.badge(text);
  };
  /** 通知タップ時にこのビューを開き、該当タスクを含むスレッドを選択表示する（データ未着時は到着後に開く）。 */
  const openTask = (id: string) => {
    src.show();
    setFocus({ id, n: (focus()?.n ?? 0) + 1 });
  };
  /**
   * 画面内トースト通知を表示する（すでにこのビューを表示中の場合は省略）。
   * LAN 接続時は平文 HTTP オリジンで動作し Secure Context 限定の Web Notification API が使えないため、OS 通知は行わない（`docs/design/ai-mode.md` 第 21 章）。
   */
  const alert = (a: AgentAlert) => {
    if (a.kind === "done" && !onScreen) unseen.add(a.group);
    if (onScreen) return;
    const task = a.kind === "approval" ? a.task : a.tasks[0]!;
    const head = alertHead(a, (t) => whoOf(t, hiddenOf(t)).name);
    const asked = a.kind === "approval" ? approvalText(a) : "";
    src.notify(S.agents.alerts.withPrompt(head, asked || shortPrompt(task.prompt)), { label: S.agents.alerts.open, run: () => openTask(task.id) });
  };
  /** タスク状態の更新世代カウンタ（一覧取得リクエスト飛行中に新しいプッシュ通知が届いたかを判定する）。 */
  let replaced = 0;
  const load = async () => {
    const before = replaced;
    try {
      const next = await src.api.phoneAgents();
      // 一覧取得中にプッシュ通知や操作レスポンスで更新されたタスクがある場合、古い取得結果で巻き戻さないようマージする
      const held = state();
      const merged = held && replaced !== before ? { ...next, tasks: mergeTasks(held.tasks, next.tasks) } : next;
      setState(merged);
      watch.seed(merged.tasks, true);
      updateBadge();
      setFailed(null);
    } catch (e) {
      setFailed(errorText(e));
    }
  };
  const apply = (task: AgentTaskView) => {
    const s = state();
    if (!s) return;
    replaced++;
    setState({ ...s, tasks: upsertTask(s.tasks, task) });
  };
  const screen: Screen = {
    component: (p) => (
      <PhoneScreen
        screen={p}
        src={src}
        state={state()}
        failed={failed()}
        load={load}
        apply={apply}
        focus={focus()}
        shown={(on) => {
          onScreen = on;
          if (on) unseen.clear();
          updateBadge();
        }}
      />
    ),
    class: ["agents-phone"],
  };
  const view: BuiltinView = {
    id: "phone-agents",
    title: S.agents.phone.title,
    screen,
  };
  // 接続直後にバックグラウンドで初期取得し、ビューを開く前から下部ナビゲーションのバッジ件数を表示できるようにする
  void load();
  return {
    view,
    taskChanged(task) {
      // ビュー非表示中も承認待ち・完了の通知とバッジ更新を行う
      for (const a of watch.next(task)) alert(a);
      updateBadge();
      apply(task);
    },
    reload: load,
  };
}

function PhoneScreen(props: {
  screen: ScreenProps;
  src: PhoneAgentsSource;
  state: PhoneState | null;
  failed: string | null;
  load(): Promise<void>;
  apply(task: AgentTaskView): void;
  focus: { id: string; n: number } | null;
  shown(on: boolean): void;
}) {
  /** 現在開いているスレッド ID（`null` の場合はスレッド一覧を表示）。 */
  const [selThread, setSelThread] = createSignal<string | null>(null);
  /** 現在選択中の候補タスク ID（最終ターンに複数エージェントの候補がある場合）。 */
  const [selCase, setSelCase] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const groupTasks = createThreadIndex();
  const threads = createMemo(() => groupTasks(props.state?.tasks ?? []));
  const thread = createMemo<Thread | null>(() => {
    const id = selThread();
    return id ? (threads().find((t) => t.id === id) ?? null) : null;
  });
  /** 開いているスレッドの安定した ID（タスク進捗更新では変化せず、遷移時のみ履歴フックを更新する）。 */
  const threadId = createMemo(() => thread()?.id ?? null);
  createEffect(
    () => (props.state?.tasks ?? []).some((t) => ACTIVE.has(t.status)),
    (on) => keepTicking(on),
  );
  // OS・ブラウザの戻る操作（Android の戻るボタンや iOS のエッジスワイプ）で詳細画面から一覧へ戻れるよう履歴を連携する
  createEffect(
    () => threadId(),
    (id) => {
      if (id === null) return;
      return closeOnBack(() => setSelThread(null));
    },
  );
  /** 通知タップで指定されたタスクが属するスレッドを解決する（同一通知で二重遷移しないようカウンタを含める）。 */
  const focusKey = createMemo(() => {
    const f = props.focus;
    if (!f) return null;
    const th = threads().find((t) => t.turns.some((turn) => turn.list.some((x) => x.id === f.id)));
    return th ? `${th.id}\n${f.id}\n${f.n}` : null;
  });
  createEffect(
    () => focusKey(),
    (key) => {
      if (key === null) return;
      const [id, task] = key.split("\n");
      setSelCase(task!);
      setSelThread(id!);
    },
  );
  props.screen.handle({
    show: () => {
      props.shown(true);
      void props.load();
    },
    hide: () => {
      props.shown(false);
      setSelThread(null);
      setSelCase(null);
    },
    refresh: () => void props.load(),
  });

  /** API 操作を直列実行し、返却された最新タスク記録で状態を更新する。エラー時はトースト通知したうえで一覧を再取得する。 */
  const run = async (task: () => Promise<AgentTaskView | null>) => {
    if (busy()) return;
    setBusy(true);
    try {
      const done = await task();
      if (done) props.apply(done);
    } catch (e) {
      props.src.notify(S.agents.failed(errorText(e)));
      void props.load();
    } finally {
      setBusy(false);
    }
  };
  const api = () => props.src.api;
  const acts: PhoneActs = {
    answer: (task, approval, option) => void run(() => api().phoneAgentTask("answer", { id: task.id, approval, option })),
    cancel: (task) => void run(() => api().phoneAgentTask("cancel", { id: task.id })),
    adopt: (task) =>
      void run(async () => {
        const done = await api().phoneAgentTask("adopt", { id: task.id, stamp: task.updated });
        const clash = done?.adopted?.conflicts ?? [];
        // 本体の編集と競合して反映できなかったファイルがあれば通知し、競合がなければ反映完了件数を通知する
        if (clash.length > 0) props.src.notify(S.agents.conflicts(clash.join(S.listSep)));
        else props.src.notify(S.agents.adopted(done?.adopted?.written.length ?? 0));
        return done;
      }),
    discard: (task) =>
      void askConfirm(S.agents.discardConfirm, { ok: S.agents.discard }).then((ok) => {
        if (ok) void run(() => api().phoneAgentTask("discard", { id: task.id }));
      }),
  };

  const open = (id: string) => {
    setSelCase(null);
    setSelThread(id);
  };
  /** 指定タスクが属するスレッド詳細を開き、そのタスクを選択状態にする（承認待ちインボックスからの遷移用）。 */
  const openTask = (id: string) => {
    const th = threads().find((t) => t.turns.some((turn) => turn.list.some((x) => x.id === id)));
    if (!th) return;
    setSelCase(id);
    setSelThread(th.id);
  };
  return (
    <Show when={thread()} fallback={<PhoneList state={props.state} failed={props.failed} threads={threads()} open={open} openTask={openTask} reload={() => void props.load()} />}>
      {(th) => <PhoneDetail thread={th()} scenario={props.state?.scenario ?? "scenario"} src={props.src} selCase={selCase()} setCase={(id) => setSelCase(id)} busy={busy()} back={() => setSelThread(null)} acts={acts} />}
    </Show>
  );
}

/** スレッド一覧画面（進行中・解決済みなどのセクション別表示）。 */
function PhoneList(props: { state: PhoneState | null; failed: string | null; threads: Thread[]; open(id: string): void; openTask(id: string): void; reload(): void }) {
  const grouped = createMemo(() => sections(props.threads));
  const attention = () => grouped().find((g) => g.section === "active")?.items.length ?? 0;
  /** 承認待ちタスク一覧（リクエストの古い順）と保留中の承認件数。 */
  const waiting = createMemo(() => approvalInbox(props.threads));
  const waitingCount = () => inboxCount(waiting());
  const title = (th: Thread) => threadTitle(th, S.agents.consulting.actions, S.agents.character.title);
  return (
    <div class="phag-page">
      <header class="phag-head">
        <h2 class="phag-heading">{S.agents.phone.title}</h2>
        <Show when={attention() > 0}>
          <span class="agents-count phag-attention">{attention()}</span>
        </Show>
        <span class="spacer" />
        <Show when={waitingCount() > 0}>
          <button type="button" class="ghost icon-btn phag-bell" title={S.agents.pane.inbox.open(waitingCount())} aria-label={S.agents.pane.inbox.open(waitingCount())} onClick={() => props.openTask(waiting()[0]!.task.id)}>
            <Icon name="bell" />
            <span class="badge phag-bell-count">{waitingCount()}</span>
          </button>
        </Show>
      </header>
      <div class="phag-scroll">
        <Show when={props.state?.enabled === false}>
          <p class="agents-note phag-note">{S.agents.disabled}</p>
        </Show>
        <Show when={props.failed}>
          {(reason) => (
            <div class="phag-note">
              <p class="agents-note is-error">{S.agents.failed(reason())}</p>
              <button type="button" class="ghost" onClick={() => props.reload()}>
                {S.agents.reload}
              </button>
            </div>
          )}
        </Show>
        <Show when={props.state?.enabled !== false && !props.failed && props.state !== null && props.threads.length === 0}>
          <p class="agents-note phag-note phag-empty">{S.agents.phone.empty}</p>
        </Show>
        <For each={grouped()} keyed={(g) => g.section}>
          {(g) => (
            <section class={`agents-sec is-${g().section}`}>
              <h2 class="agents-sec-head">
                {S.agents.pane.sections[g().section]}
                <Show when={g().section !== "settled"}>
                  <span class="agents-sec-count">{g().items.length}</span>
                </Show>
              </h2>
              <For each={g().items} keyed={(x) => x.thread.id}>
                {(x) => {
                  const th = () => x().thread;
                  const status = () => statusOf(th());
                  /** 実行中エージェントの識別色（匿名比較中は共通の中立色にする）。 */
                  const agentHue = () => {
                    const runner = th().turns.at(-1)!.list.find((t) => ACTIVE.has(t.status));
                    return runner && !hiddenOf(runner) ? hue(runner.agent.id) : BLIND_HUE;
                  };
                  return (
                    <button type="button" class={["agents-item", `is-${g().section}`]} data-thread={th().id} title={title(th())} onClick={() => props.open(th().id)}>
                      <i class={`agents-dot is-${dotOf(status())}`} style={{ "--agent-hue": String(agentHue()) }} aria-hidden="true" />
                      <span class="agents-item-title">{title(th())}</span>
                      <span class="agents-item-time">{timeText(timeLabel(th(), status(), clock()))}</span>
                      <span class="agents-item-meta">{metaText(status())}</span>
                    </button>
                  );
                }}
              </For>
            </section>
          )}
        </For>
      </div>
    </div>
  );
}

/** スレッド詳細画面（会話ターン、タスク状態、承認カード、変更レビュー、操作バー）。 */
function PhoneDetail(props: { thread: Thread; scenario: string; src: PhoneAgentsSource; selCase: string | null; setCase(id: string): void; busy: boolean; back(): void; acts: PhoneActs }) {
  const last = () => props.thread.turns.at(-1)!;
  /** 最終ターンで選択中の候補タスク（未選択時は承認待ち → レビュー待ち → 実行中の優先順で自動選択）。 */
  const current = createMemo(() => turnCase(last(), props.selCase));
  const reading = diffFailures(current);
  // 分割実行（plan）の親タスク・サブタスクは承認応答のみ許可し、停止・反映・破棄ボタンはスマートフォン側に出さない
  const members = createMemo(() => planMemberIds(props.thread.turns.flatMap((t) => t.list)));
  const can = () => phoneActions(current(), props.scenario, members().has(current().id));
  /** 依頼対象の概要文字列（先頭ターゲットと残り件数。アセットやキャラクター指定も含む）。 */
  const target = () => targetsSummary(targetChips(props.thread.turns[0]!.list[0]!));
  return (
    <div class="phag-page phag-detail">
      <header class="phag-bar">
        <button type="button" class="ghost icon-btn phag-back" title={S.agents.phone.toList} aria-label={S.agents.phone.toList} onClick={() => props.back()}>
          <Icon name="back" />
        </button>
        <b class="phag-bar-title">{S.agents.phone.toList}</b>
      </header>
      <div class="phag-scroll">
        <h2 class="agents-title phag-title">{threadTitle(props.thread, S.agents.consulting.actions, S.agents.character.title)}</h2>
        <Show when={target()}>{(t) => <p class="agents-note phag-target">{t()}</p>}</Show>
        <For each={props.thread.turns} keyed={(turn) => turn.id}>
          {(turn) => <TurnBlock report={reading.report} turn={turn()} latest={turn().id === last().id} current={current()} scenario={props.scenario} src={props.src} setCase={props.setCase} busy={props.busy} acts={props.acts} />}
        </For>
      </div>
      <Show when={can().cancel || can().adopt || can().discard}>
        <footer class="phag-actions">
          <Show when={can().adopt}>
            <button type="button" class="primary" disabled={props.busy || reading.failed()} onClick={() => props.acts.adopt(current())}>
              {reviewRows(current().changes, props.scenario).some((r) => !r.phone) ? S.agents.pane.adoptScenarioOnly : S.agents.adopt}
            </button>
          </Show>
          <Show when={can().cancel}>
            <button type="button" disabled={props.busy} onClick={() => props.acts.cancel(current())}>
              {S.agents.cancel}
            </button>
          </Show>
          <Show when={can().discard}>
            <button type="button" class="ghost danger" disabled={props.busy} onClick={() => props.acts.discard(current())}>
              {S.agents.discard}
            </button>
          </Show>
        </footer>
      </Show>
    </div>
  );
}

/** 1 ターン分のプロンプトと候補タスク表示（複数候補時はタブ切り替え。最終ターンのみ承認カードと差分レビューを表示）。 */
function TurnBlock(props: { report: DiffReport; turn: Turn; latest: boolean; current: AgentTaskView; scenario: string; src: PhoneAgentsSource; setCase(id: string): void; busy: boolean; acts: PhoneActs }) {
  /** このターンで表示する候補タスク（最終ターンはユーザー選択、過去ターンは優先順で代表 1 件を表示）。 */
  const shown = () => (props.latest ? props.current : turnCase(props.turn, null));
  const index = () => Math.max(0, props.turn.list.findIndex((t) => t.id === shown().id));
  return (
    <section class="phag-turn">
      <p class="phag-ask">{turnPrompt(props.turn, S.agents.consulting.actions)}</p>
      <Show when={props.latest && props.turn.list.length > 1}>
        <div class="phag-cases" role="group" aria-label={S.agents.pane.casesLabel}>
          <For each={props.turn.list} keyed={(x) => x.id}>
            {(x, n) => (
              <button
                type="button"
                class={["agents-seg phag-seg", { on: x().id === props.current.id }]}
                style={{ "--agent-hue": String(hiddenOf(x()) ? BLIND_HUE : hue(x().agent.id)) }}
                aria-pressed={x().id === props.current.id ? "true" : "false"}
                onClick={() => props.setCase(x().id)}
              >
                <i class={`agents-dot is-${dotOfCase(x())}`} aria-hidden="true" />
                {whoOf(x(), hiddenOf(x()), n()).letter}
              </button>
            )}
          </For>
        </div>
      </Show>
      <CaseState task={shown()} index={index()} />
      <Show when={props.latest}>
        <Show when={shown().status === "waiting"}>
          <For each={pendingApprovals(shown())} keyed={(a) => a.id}>
            {(a) => <ApprovalBox ask={a()} task={shown()} scenario={props.scenario} busy={props.busy} acts={props.acts} />}
          </For>
        </Show>
        <Show when={!isConsult(shown()) && shown().changes.length > 0}>
          <ReviewBox report={props.report} task={shown()} scenario={props.scenario} src={props.src} />
        </Show>
      </Show>
    </section>
  );
}

/** 失敗理由の表示文言を返す（相談モードの定型エラーコードはローカライズ文言に変換し、それ以外は記録されたメッセージを返す）。 */
function failureText(t: AgentTaskView): string {
  const f = t.consult?.failure;
  const say = f ? S.agents.consulting.failure[f.code] : undefined;
  return say ? say(f?.detail ?? "") : (t.error ?? "");
}

/** 候補タスクの実行状態カード（エージェント名、ステータス、経過時間、最終応答、相談回答、エラー理由。エージェント名は `whoOf` でマスク考慮）。 */
function CaseState(props: { task: AgentTaskView; index: number }) {
  const t = () => props.task;
  const who = () => whoOf(t(), hiddenOf(t()), props.index);
  const active = () => ACTIVE.has(t().status);
  const took = () => (active() ? clock() : Date.parse(t().updated)) - Date.parse(t().created);
  const reply = () => lastMessage(t());
  const result = () => t().consult?.result;
  return (
    <div class="phag-case">
      <div class="phag-case-head">
        <i class={`agents-dot is-${dotOfCase(t())}`} style={{ "--agent-hue": String(hiddenOf(t()) ? BLIND_HUE : hue(t().agent.id)) }} aria-hidden="true" />
        <b class="phag-who">{who().name}</b>
        <span class="agents-time phag-state">{`${statusText(t())}${active() ? ` ${stopwatch(took())}` : ""}`}</span>
      </div>
      <Show when={isConsult(t()) && result()} fallback={<Show when={reply()}>{(text) => <p class={["phag-text", { "is-live": active() }]}>{active() ? text().slice(-400) : text()}</p>}</Show>}>
        {(r) => (
          <>
            <Show when={r().text}>
              <p class="phag-text">{answerText(r())}</p>
            </Show>
            <Show when={r().kind === "lim" && r().lim}>
              <p class="agents-note phag-label">{S.agents.pane.proposalLabel}</p>
              <div class="agents-code mono phag-code">{r().lim}</div>
            </Show>
          </>
        )}
      </Show>
      <Show when={t().status === "failed" && failureText(t())}>{(text) => <p class="agent-error phag-text">{text()}</p>}</Show>
    </div>
  );
}

/**
 * 承認リクエストカード。対象が作業コピー内のシナリオ編集（`.lim`）またはファイル読み取りである場合のみ単発許可／拒否を行える。
 * コマンド実行、外部ツール、対象パス不明、作業コピー外参照の承認はボタンを無効化し、デスクトップ側での応答を案内する。
 */
function ApprovalBox(props: { ask: ApprovalAsk; task: AgentTaskView; scenario: string; busy: boolean; acts: PhoneActs }) {
  const choices = () => approvalChoices(props.ask, props.task.workcopy ? { workcopy: props.task.workcopy.path, scenario: props.scenario } : null);
  const kind = () => S.agents.approvalKinds[props.ask.kind ?? "tool"] ?? S.agents.approvalKinds.tool!;
  const command = () => props.ask.kind === "command";
  return (
    <div class="agent-approval agents-appr phag-appr" role="alert" data-kind={props.ask.kind ?? "none"}>
      <div class="agents-appr-head">
        <Icon name={props.ask.kind === "edit" ? "edit" : command() ? "terminal" : "lock"} />
        <b>{S.agents.approvalAsk(kind())}</b>
        <Show when={choices().lines.length > 1}>
          <span class="agents-pill warn">{S.agents.pane.itemCount(choices().lines.length)}</span>
        </Show>
      </div>
      <Show when={command()} fallback={<p class="agent-approval-title">{props.ask.title}</p>}>
        <Show when={props.ask.description?.trim()}>
          <p class="agents-appr-desc">{props.ask.description!.trim()}</p>
        </Show>
        <div class="agents-code mono is-clamped">{props.ask.command ?? props.ask.title}</div>
      </Show>
      <Show when={choices().lines.length > 0}>
        <ul class="agents-paths mono">
          <For each={choices().lines}>{(line) => <li>{line}</li>}</For>
        </ul>
      </Show>
      <Show when={choices().macOnly}>
        <p class="phag-mac">{S.agents.phone.macOnly}</p>
      </Show>
      <div class="agent-approval-actions">
        <button type="button" class="primary phag-allow" disabled={props.busy || !choices().allow} onClick={() => props.acts.answer(props.task, props.ask.id, choices().allow!.id)}>
          {choices().lines.length > 1 ? S.agents.pane.approveN(choices().lines.length) : S.agents.approve}
        </button>
        <button type="button" class="ghost danger phag-reject" disabled={props.busy || !choices().reject} onClick={() => props.acts.answer(props.task, props.ask.id, choices().reject!.id)}>
          {S.agents.reject}
        </button>
      </div>
    </div>
  );
}

/** 変更レビュー枠（品質ゲート結果、変更ファイル一覧と差分、反映状況）。スマートフォンから反映できるのはシナリオの追加・変更のみ。 */
function ReviewBox(props: { report: DiffReport; task: AgentTaskView; scenario: string; src: PhoneAgentsSource }) {
  const rows = () => reviewRows(props.task.changes, props.scenario);
  const added = () => props.task.changes.reduce((n, c) => n + c.added, 0);
  const removed = () => props.task.changes.reduce((n, c) => n + c.removed, 0);
  const rest = () => rows().filter((r) => !r.phone);
  /** 初期状態で差分を展開しておく先頭ファイル（スマートフォン反映対象のシナリオを優先し、なければ先頭ファイル）。 */
  const firstOpen = () => (rows().find((r) => r.phone) ?? rows()[0])?.path;
  const written = () => props.task.adopted?.written ?? [];
  /** 本体側との競合で反映されなかった非コードファイル一覧（JS / TS コードファイルは別枠で案内するため除外）。 */
  const clashed = () => (props.task.adopted?.conflicts ?? []).filter((p) => !/\.(m?[jt]sx?|cjs)$/i.test(p));
  return (
    <section class="phag-review" aria-label={S.agents.pane.tabs.review}>
      <h3 class="agents-sec-head phag-review-head">{S.agents.pane.tabs.review}</h3>
      <Show when={props.task.gate}>{(g) => <GateBadges gate={g()} open={() => undefined} />}</Show>
      <div class="agents-chips">
        <span class="agents-pill">{S.agents.changes(props.task.changes.length, added(), removed())}</span>
        <Show when={(props.task.assetsTouched?.length ?? 0) > 0}>
          <span class="agents-pill warn">{S.agents.pane.assetsPill(props.task.assetsTouched!.length)}</span>
        </Show>
      </div>
      <div class="agents-files phag-files">
        <For each={rows()} keyed={(r) => r.path}>
          {(r) => <FileRow report={props.report} row={r()} siblings={rows().map((x) => x.path)} first={r().path === firstOpen()} task={props.task} scenario={props.scenario} src={props.src} />}
        </For>
      </div>
      <Show when={written().length > 0}>
        <p class="agents-note phag-done">{S.agents.phone.reflectedNote(written().length)}</p>
      </Show>
      <Show when={clashed().length > 0 && props.task.status !== "adopted"}>
        <p class="agents-note is-error">{S.agents.conflicts(clashed().join(S.listSep))}</p>
      </Show>
      <Show when={rest().length > 0}>
        <p class="agents-note phag-rest">{S.agents.phone.restNote(rest().length)}</p>
      </Show>
      <Show when={rows().some((r) => r.code)}>
        <p class="agents-note">{S.agents.codeNotAdopted}</p>
      </Show>
    </section>
  );
}

/** 変更ファイル 1 件の折りたたみ行（タップで差分を展開し、デスクトップ反映専用ファイルには案内バッジを表示）。 */
function FileRow(props: { report: DiffReport; row: ReviewRow; siblings: readonly string[]; /** 初期表示時に差分を展開しておくか。 */ first: boolean; task: AgentTaskView; scenario: string; src: PhoneAgentsSource }) {
  const [open, setOpen] = createSignal(props.first);
  return (
    <div class={["agent-file", { on: open() }]} data-path={props.row.path}>
      <button type="button" class={["agents-frow agent-file-name", { on: open() }]} aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
        <span class={`agents-fk is-${props.row.kind}`}>{S.agents.pane.kindMark[props.row.kind]}</span>
        <span class="mono agents-frow-text" title={props.row.path}>{middleTruncated(props.row.path, props.siblings)}</span>
        <span class="spacer" />
        <Show when={!props.row.phone}>
          <span class="agents-pill phag-mac-pill">{props.row.code ? S.agents.pane.notAdopted : S.agents.phone.macReflect}</span>
        </Show>
        <span class="agents-time">{`+${props.row.added} −${props.row.removed}`}</span>
      </button>
      <Show when={open()}>
        <PhoneDiff report={props.report} task={props.task.id} stamp={props.task.updated} path={props.row.path} scenario={props.scenario} src={props.src} />
      </Show>
    </div>
  );
}

/** 単一ファイルの差分表示（現在のプロジェクト本体と作業コピーの比較。該当タスクの変更に含まれるファイルのみサーバーから取得）。 */
function PhoneDiff(props: { report: DiffReport; task: string; stamp: string; path: string; scenario: string; src: PhoneAgentsSource }) {
  const [groups, setGroups] = createSignal<DiffHunk[] | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  let loading = 0;
  // 追加プロンプト実行後や再チェック後などタスクの更新タイムスタンプが変わったら差分を再取得する
  createEffect(
    () => `${props.task}:${props.path}:${props.stamp}`,
    () => {
      const mine = ++loading;
      setGroups(null);
      setFailure(null);
      const { task, stamp, path } = untrack(() => ({ task: props.task, stamp: props.stamp, path: props.path }));
      untrack(
        () =>
          void props.src.api.phoneAgentDiff(props.task, props.path).then(
            (p) => {
              if (mine !== loading) return;
              setGroups(diffHunks(p.taken ?? p.base ?? "", p.theirs ?? ""));
              props.report(task, stamp, path, false);
            },
            (e: unknown) => {
              if (mine !== loading) return;
              setFailure(diffError(e));
              props.report(task, stamp, path, true);
            },
          ),
      );
    },
  );
  const scenarioFile = () => (props.path.startsWith(`${props.scenario}/`) && props.path.endsWith(".lim") ? props.path.slice(props.scenario.length + 1, -4) : null);
  /** 指定行が属するシーン名を返す（シナリオファイルの場合のみ）。 */
  const sceneName = (line: number) => {
    const f = scenarioFile();
    return f ? props.src.sceneName(f, line) : undefined;
  };
  return (
    <Show when={groups()} fallback={<p class="agents-note agents-side-note" role="status">{failure() ?? "…"}</p>}>
      {(g) => <DiffGroups groups={g()} sceneName={sceneName} speakers={props.src.speakers()} colors={props.src.speakerColors()} empty={S.agents.phone.noDiff} />}
    </Show>
  );
}
