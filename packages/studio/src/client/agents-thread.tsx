import { createEffect, createMemo, For, onSettled, Show, untrack, type Accessor } from "solid-js";
import { targetsOf } from "@liminalia/editor/agent-targets";
import { followUpAsksOf, isConsult } from "@liminalia/editor/agent-types";
import type { AgentTaskView, AiThingAsk } from "../protocol.ts";
import { AgentText, type CodeRenderer } from "./agent-text.tsx";
import type { TaskActs } from "./agents-actions.ts";
import { ConsultCard, type ConsultCardHost } from "./consult-card.tsx";
import { ACTIVE, BLIND_HUE, clock, clockText, elapsed, hue, isHidden, nameOf, statusText, stopwatch, whoOf, type AgentsPane } from "./agents-shared.ts";
import { ApprovalBox } from "./agents-approval.tsx";
import { AssetsEntry } from "./agents-assets.tsx";
import { ReviewSection } from "./agents-review.tsx";
import { allThoughtsOf, lastThoughtOf, ThoughtBox } from "./agents-thought.tsx";
import { TargetChips } from "./agents-thing.tsx";
import { applyCodeProposal, caretTargetOf, codeProposalRenderer, sameProposalTarget } from "./code-proposal.tsx";
import { proposalTargetOf } from "./model/consult.ts";
import { targetChips } from "./model/agent-targets.ts";
import { splitContext } from "./model/pick-info.ts";
import { approvalGroups, interrupted, needsReview, pendingApprovals, threadTitle, turnCase, turnPrompt, type Thread, type Turn } from "./model/agent-threads.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { middleTruncated } from "./ui/trunc.tsx";
import { recordText } from "./record-text.ts";

/**
 * AI 依頼スレッドの会話タイムラインビュー（3 ペインの中央列）。
 * スレッドヘッダーと、ターンごとのやり取り（ユーザーの依頼プロンプト、並列案の切り替えリスト、選択中の提案カード）を時系列順に表示する。
 * 単一案のターンでは案切り替えリストを省略してカードのみを表示し、ファイル変更を伴う提案カードにはレビューセクション（品質チェック結果・変更ファイル・反映ボタン: agents-review.tsx）を組み込む。
 */

/** タスクの経過時間（完了済みの場合は所要時間）をミリ秒で返す。 */
function tookMs(t: AgentTaskView, now: number): number {
  const since = Date.parse(t.created);
  return ACTIVE.has(t.status) ? now - since : Date.parse(t.updated) - since;
}

/** スレッドごとのスクロール位置メモ（タブ切り替えや `display: none` からの復帰時に先頭へリセットされるのを防ぐ）。 */
interface ThreadScrollMemo {
  turns: number;
  top: number;
  inner: Map<string, number>;
}
const threadScrolls = new Map<string, ThreadScrollMemo>();
const MAX_THREAD_SCROLLS = 50;

function scrollMemoOf(id: string, turns: number): ThreadScrollMemo {
  let memo = threadScrolls.get(id);
  if (!memo) {
    if (threadScrolls.size >= MAX_THREAD_SCROLLS) {
      const oldest = threadScrolls.keys().next().value;
      if (oldest !== undefined) threadScrolls.delete(oldest);
    }
    memo = { turns, top: 0, inner: new Map() };
    threadScrolls.set(id, memo);
  }
  return memo;
}

function restoreInnerScrolls(root: HTMLElement, memo: ThreadScrollMemo): void {
  for (const [cardId, top] of memo.inner) {
    if (top <= 0) continue;
    const box = root.querySelector<HTMLElement>(`[data-id="${CSS.escape(cardId)}"] .agent-text`);
    if (box) box.scrollTop = top;
  }
}

export function ThreadView(props: {
  pane: AgentsPane;
  thread: Thread;
  act: TaskActs;
  consultHost: ConsultCardHost;
  code: CodeRenderer;
  /** ペインが現在表示中かどうか（非表示中は `display: none` で `scrollTop` が 0 になるため、再表示時のスクロール位置復元に使用）。 */
  visible?: Accessor<boolean> | undefined;
  /** このスレッドを一覧から削除（作業コピーも破棄）するコールバック。 */
  clear(thread: Thread): void;
  /** ターン内の複数案を並列比較ビューで開くコールバック。 */
  compare(turn: Turn): void;
  /** 失敗・中止した依頼タスクを同一設定で再実行するコールバック。 */
  retry(task: AgentTaskView): void;
  /** 別エージェントによるセカンドオピニオン監査アクションを返す関数（監査可能な提案のみコールバックを返す）。 */
  audit?: ((task: AgentTaskView) => (() => void) | undefined) | undefined;
}) {
  let scrollEl: HTMLDivElement | undefined;
  const first = () => props.thread.turns[0]!.list[0]!;
  const last = () => props.thread.turns.at(-1)!;
  const consult = () => isConsult(first());
  const hiddenIn = (turn: Turn) => turn.list.some((t) => isHidden(t, props.pane.revealed()));
  const live = createMemo(() => props.thread.turns.some((turn) => turn.list.some((t) => ACTIVE.has(t.status))));
  const comparable = (turn: Turn) => turn.list.some((t) => t.workcopy && t.changes.length > 0);
  const title = () => threadTitle(props.thread, S.agents.consulting.actions, S.agents.character.title, props.pane.threadMeta(props.thread.id));
  // 会話タイムライン本体およびカード内の長文回答ボックス（.agent-text）のスクロール位置を随時記録する（非表示中の 0 リセットは無視）
  onSettled(() => {
    const el = scrollEl;
    if (!el) return;
    const onScroll = (e: Event) => {
      if (!el.offsetParent) return;
      const th = untrack(() => props.thread);
      const memo = scrollMemoOf(th.id, th.turns.length);
      if (e.target === el) {
        memo.top = el.scrollTop;
        return;
      }
      if (e.target instanceof HTMLElement && e.target.classList.contains("agent-text")) {
        const cardId = e.target.closest<HTMLElement>("[data-id]")?.dataset.id;
        if (cardId) memo.inner.set(cardId, e.target.scrollTop);
      }
    };
    el.addEventListener("scroll", onScroll, true);
    return () => el.removeEventListener("scroll", onScroll, true);
  });
  // 初回表示時と新規ターン追加時のみ先頭／最新ターンへスクロールし、同一スレッドの再表示・タブ復帰時は直前のスクロール位置を復元する
  const scrollKey = createMemo(() => `${props.thread.id}:${props.thread.turns.length}:${props.visible ? props.visible() : true}`);
  createEffect(
    scrollKey,
    () => {
      if (props.visible && !untrack(props.visible)) return;
      const el = scrollEl;
      if (!el) return;
      const { id, turns } = untrack(() => ({ id: props.thread.id, turns: props.thread.turns.length }));
      const existing = threadScrolls.get(id);
      if (existing && existing.turns === turns) {
        requestAnimationFrame(() => {
          if (!el.isConnected || !el.offsetParent) return;
          el.scrollTop = existing.top;
          restoreInnerScrolls(el, existing);
        });
        return;
      }
      const memo = scrollMemoOf(id, turns);
      memo.turns = turns;
      requestAnimationFrame(() => {
        if (!el.isConnected || !el.offsetParent) return;
        const list = el.querySelectorAll<HTMLElement>(".agents-turn");
        const latest = list.item(list.length - 1);
        el.scrollTop = list.length < 2 || !latest ? 0 : latest.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 12;
        memo.top = el.scrollTop;
      });
    },
  );
  /** 最新ターンに共通の承認レベル設定（案ごとに異なる場合は null とし、各エージェントバッジ側に個別表示する）。 */
  const level = createMemo(() => {
    const all = new Set(last().list.map((t) => t.agent.options?.approvals ?? ""));
    return all.size === 1 ? [...all][0]! : null;
  });
  /** 実行中・承認待ち・レビュー待ち（追加指示が可能な状態）であれば、スレッド途中からの承認レベル変更を許可する。 */
  const canSwitchApproval = createMemo(() => !props.pane.src.api.phoneLan && !consult() && props.thread.turns.some((turn) => turn.list.some((t) => ACTIVE.has(t.status) || t.status === "ready")));
  /** タイトル下に並べるエージェント名チップ一覧（匿名比較マスク中または 4 構成以上の場合は件数チップのみにする）。 */
  const agentChips = () => {
    const list = last().list;
    if (hiddenIn(last()) || list.length > 3) return [];
    return list;
  };
  return (
    <div class="agents-thread" ref={(el) => (scrollEl = el)}>
      <header class="agents-thread-head">
        <div class="agents-title-row">
          <h1 class="agents-title">{title()}</h1>
          <Show when={!live()}>
            <button type="button" class="ghost agents-clear" title={S.agents.clearTitle} onClick={() => props.clear(props.thread)}>
              {S.agents.clear}
            </button>
          </Show>
        </div>
        <div class="agents-chips">
          {/* 初回ターンで指定された対象スコープ一覧（行範囲、シーン、アセット、キャラクター、コメント、チェック問題） */}
          <TargetChips chips={targetChips(props.thread.turns[0]!.list[0]!, props.pane.thingAsk(props.thread.id))} src={props.pane.src} class="agents-chip on" />
          <span class="agents-chip">{consult() ? S.agents.consulting.kindConsult : S.agents.consulting.kindTask}</span>
          <For each={agentChips()} keyed={(t) => t.id}>
            {(t) => (
              <span class="agents-chip agent" style={{ "--agent-hue": String(hue(t().agent.id)) }}>
                <i class="agents-dot" aria-hidden="true" />
                {nameOf(t())}
              </span>
            )}
          </For>
          <Show when={hiddenIn(last()) || last().list.length > 3}>
            <span class="agents-chip">{S.agents.pane.cases(last().list.length)}</span>
          </Show>
          <Show when={!consult() && level() !== null}>
            <span class="agents-chip">{S.agents.pane.approval(S.agents.approvalLevels[level()!] ?? S.agents.approvalLevels[""]!)}</span>
          </Show>
          {/* 「すべての操作を自動許可」設定時は作業コピー外へもアクセスしうる旨の警告チップを表示する */}
          <Show when={!consult() && level() === "all"}>
            <span class="agents-chip err">{S.agents.pane.approvalAllWarn}</span>
          </Show>
          <Show when={canSwitchApproval() && level() !== "all"}>
            <button
              type="button"
              class="agents-chip dash agents-approval-switch"
              title={S.agents.approvalHints.all}
              onClick={() => void props.act(last().list[0]!, "set-approval", { approvalLevel: "all" })}
            >
              {S.agents.pane.switchApprovalAll}
            </button>
          </Show>
          <Show when={canSwitchApproval() && level() === "all"}>
            <button
              type="button"
              class="agents-chip dash agents-approval-switch"
              title={S.agents.approvalHints[""]}
              onClick={() => void props.act(last().list[0]!, "set-approval", { approvalLevel: "" })}
            >
              {S.agents.pane.resetApprovalEdits}
            </button>
          </Show>
          {/* 行範囲対象の相談のみ自動校閲バッジを表示（行範囲なしの自由相談はテキスト回答のみで置換提案を持たない） */}
          <Show when={consult() && !!first().consult?.source}>
            <span class="agents-chip ok">
              <Icon name="check" />
              {S.agents.pane.reviewedFirst}
            </span>
          </Show>
        </div>
        <Show when={!consult() && level() === "all"}>
          <p class="agents-note">{S.agents.pane.approvalAllNote}</p>
        </Show>
      </header>
      <For each={props.thread.turns} keyed={(turn) => turn.id}>
        {(turn) => <TurnView pane={props.pane} turn={turn()} thing={turn().id === props.thread.turns[0]!.id ? props.pane.thingAsk(props.thread.id) : null} act={props.act} consultHost={props.consultHost} code={props.code} retry={props.retry} audit={props.audit} compare={comparable(turn()) ? () => props.compare(turn()) : undefined} />}
      </For>
    </div>
  );
}

/** 1 ターン分のユーザープロンプトと、それに対する各エージェントの提案一覧および選択中カード。 */
function TurnView(props: { pane: AgentsPane; turn: Turn; /** アセット・キャラクター等を対象とした依頼の初回ターンの場合、その対象情報（チップ表示用）。 */ thing: AiThingAsk | null; act: TaskActs; consultHost: ConsultCardHost; code: CodeRenderer; retry(task: AgentTaskView): void; audit?: ((task: AgentTaskView) => (() => void) | undefined) | undefined; compare: (() => void) | undefined }) {
  const list = () => props.turn.list;
  const hidden = () => list().some((t) => isHidden(t, props.pane.revealed()));
  const live = () => list().some((t) => ACTIVE.has(t.status));
  const focus = createMemo(() => turnCase(props.turn, props.pane.current()?.id ?? null));
  const indexOf = (t: AgentTaskView) => Math.max(0, list().findIndex((x) => x.id === t.id));
  const doneCount = () => list().filter((t) => !ACTIVE.has(t.status)).length;
  /** プロンプトに自動添付された選択行・シーンのシナリオ本文リスト。 */
  const attachedTexts = createMemo(() => targetsOf(list()[0]!).flatMap((t) => ((t.kind === "lines" || t.kind === "scene") && t.text ? [t.text] : [])));
  /** 定型相談アクション（クイック操作）の実行情報。該当時は通常のプロンプト枠ではなくアクション名チップ＋追加指示行としてコンパクトに表示する。 */
  const operation = () => {
    const c = list()[0]!;
    return isConsult(c) && c.consult.mode === "action" && c.consult.action ? { name: S.agents.consulting.actions[c.consult.action]!, instruction: c.consult.instruction ?? "" } : null;
  };
  /** 相談リクエストに添付された参照資料のファイル件数。 */
  const references = () => {
    const c = list()[0]!;
    return isConsult(c) ? (c.consult.references ?? 0) : 0;
  };
  /** ユーザー入力プロンプト本文と、自動添付された補足コンテキスト文字列を分離した結果。 */
  const asked = createMemo(() => splitContext(turnPrompt(props.turn, S.agents.consulting.actions)));
  return (
    <section class="agents-turn" data-turn={props.turn.id}>
      <Show
        when={operation()}
        fallback={
          <div class="agents-me">
            <p class="agents-me-text">{asked().text}</p>
            {/* 自動添付された補足コンテキスト（アセット情報・チェック問題・コメント等）は折りたたみで表示 */}
            <Show when={asked().note}>
              {(note) => (
                <details class="agents-attached" data-attached="context">
                  <summary>{S.agents.pane.attachedNote}</summary>
                  <pre class="agents-attached-text">{note()}</pre>
                </details>
              )}
            </Show>
            {/* 自動添付された対象行範囲・シーンのシナリオ本文 */}
            <For each={attachedTexts()} keyed={false}>
              {(text) => (
                <details class="agents-attached">
                  <summary>{S.agents.pane.attached(text().split("\n").length)}</summary>
                  <pre class="agents-attached-text mono">{text()}</pre>
                </details>
              )}
            </For>
            <div class="agents-me-meta">
              <TargetChips chips={targetChips(list()[0]!, props.thing)} src={props.pane.src} class="agents-chip square" />
              <For each={list()[0]!.attachments ?? []} keyed={false}>
                {(att) => (
                  <span class="agents-chip square agents-file-pill" title={att().name}>
                    <Icon name="paperclip" />
                    <span class="agents-file-pill-name">{middleTruncated(att().name, (list()[0]!.attachments ?? []).map((a) => a.name))}</span>
                  </span>
                )}
              </For>
              <Show when={references() > 0}>
                <span class="agents-chip square">{S.agents.pane.readReferences(references())}</span>
              </Show>
              <span class="spacer" />
              <time class="agents-time" datetime={props.turn.created}>
                {clockText(props.turn.created)}
              </time>
            </div>
          </div>
        }
      >
        {(op) => (
          <Show when={op().instruction}>
            <div class="agents-op-row">
              <span class="agents-chip on">{op().name}</span>
              <span class="agents-note">{op().instruction}</span>
            </div>
          </Show>
        )}
      </Show>
      <Show when={list().length > 1}>
        <div class="agents-cases">
          <div class="agents-cases-head">
            <b title={S.agents.groupProgress(doneCount(), list().length)}>{S.agents.pane.caseCount(list().length)}</b>
            <span class="spacer" />
            <Show when={props.compare}>
              <button type="button" class="ghost agents-compare" onClick={() => props.compare?.()}>
                <Icon name="split" />
                {S.agents.compare}
              </button>
            </Show>
            <Show when={hidden() && !live()}>
              <button type="button" class="ghost agents-reveal" title={S.agents.revealTitle} onClick={() => props.pane.reveal(props.turn.id)}>
                {S.agents.reveal}
              </button>
            </Show>
          </div>
          <div
            class="agents-cases-tabs"
            role="tablist"
            aria-label={S.agents.pane.casesLabel}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              const items = list();
              const cur = items.findIndex((x) => x.id === focus().id);
              if (cur < 0) return;
              e.preventDefault();
              const next = items[(cur + (e.key === "ArrowRight" ? 1 : -1) + items.length) % items.length]!;
              props.pane.selectCase(next.id);
              e.currentTarget.querySelector<HTMLButtonElement>(`[data-case="${CSS.escape(next.id)}"]`)?.focus();
            }}
          >
            <For each={list()} keyed={(t) => t.id}>
              {(t) => {
                const who = () => whoOf(t(), hidden(), indexOf(t()));
                const dot = () => (t().status === "waiting" ? "wait" : t().status === "failed" ? "fail" : t().status === "adopted" ? "ok" : t().status === "cancelled" || t().status === "discarded" ? "off" : needsReview(t()) ? "ready" : "");
                const showStatus = () => t().status === "waiting" || t().status === "failed" || t().status === "adopted" || t().status === "cancelled" || t().status === "discarded";
                return (
                  <button
                    type="button"
                    role="tab"
                    class={["agents-case", `is-${t().status}`, { on: focus().id === t().id }]}
                    data-case={t().id}
                    aria-selected={focus().id === t().id ? "true" : "false"}
                    title={`${who().title} ${statusText(t())} ${stopwatch(tookMs(t(), clock()))}`}
                    style={{ "--agent-hue": String(who().hue) }}
                    onClick={() => props.pane.selectCase(t().id)}
                  >
                    <i class={["agents-dot", dot() ? `is-${dot()}` : ""]} aria-hidden="true" />
                    <span class="agents-case-title">{who().title}</span>
                    <span class="agents-case-state">
                      <Show when={showStatus()} fallback={<span class="agents-time">{stopwatch(tookMs(t(), clock()))}</span>}>
                        <span class="agents-case-status">{statusText(t())}</span>
                      </Show>
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
        </div>
      </Show>
      {/* 選択中の作業コピーに対して送信された追加指示一覧（カード本体の回答はその最新応答を表示） */}
      <For each={isConsult(focus()) ? [] : followUpAsksOf(focus())} keyed={false}>
        {(ask) => {
          // 補足コンテキストはユーザー指示文と分離して折りたたみ表示し、追加ターゲットがあればチップを添える
          const asked = createMemo(() => splitContext(ask().text), { equals: (a, b) => a.text === b.text && a.note === b.note });
          return (
            <div class="agents-me agents-me-follow">
              <p class="agents-me-text">{asked().text}</p>
              <Show when={asked().note}>
                {(note) => (
                  <details class="agents-attached" data-attached="context">
                    <summary>{S.agents.pane.attachedNote}</summary>
                    <pre class="agents-attached-text">{note()}</pre>
                  </details>
                )}
              </Show>
              <Show when={ask().targets.length > 0 || ask().attachments.length > 0 || (!hidden() && !!ask().agent)}>
                <div class="agents-me-meta">
                  <Show when={!hidden() ? ask().agent : undefined}>
                    {(ag) => (
                      <span class="agents-chip square sm agent" style={{ "--agent-hue": String(hue(ag().id)) }}>
                        <i class="agents-dot" aria-hidden="true" />
                        {ag().label ? `${ag().name} ${ag().label}` : ag().name}
                      </span>
                    )}
                  </Show>
                  <TargetChips chips={targetChips({ targets: ask().targets })} src={props.pane.src} class="agents-chip square" />
                  <For each={ask().attachments} keyed={false}>
                    {(att) => (
                      <span class="agents-chip square agents-file-pill" title={att().name}>
                        <Icon name="paperclip" />
                        <span class="agents-file-pill-name">{middleTruncated(att().name, ask().attachments.map((a) => a.name))}</span>
                      </span>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          );
        }}
      </For>
      {/* タスク ID をキーにしてカードをマウントする（ポーリング・イベント更新のたびに DOM が再生成されて承認欄等がちらつくのを防ぐ） */}
      <For each={[focus()]} keyed={(t) => t.id}>
        {(t) => (
          <Show when={isConsult(t())} fallback={<TaskCard task={t()} hidden={hidden()} index={indexOf(t())} pane={props.pane} act={props.act} code={props.code} retry={props.retry} audit={props.audit?.(t())} />}>
            <ConsultCard task={t()} hidden={hidden()} index={indexOf(t())} host={props.consultHost} code={props.code} />
          </Show>
        )}
      </For>
    </section>
  );
}

type TaskEvent = AgentTaskView["events"][number];

/** タスクの最新イベントから現在の実行フェーズ文言を返す（匿名比較マスク中はツール名を伏せる）。 */
export function phaseOf(t: AgentTaskView, blind: boolean): string {
  if (t.status === "waiting") return S.agents.phase.waiting;
  if (t.status === "checking") return S.agents.phase.checking;
  for (let i = t.events.length - 1; i >= 0; i--) {
    const e: TaskEvent = t.events[i]!;
    if (e.type === "tool") return e.status === "done" || e.status === "failed" ? S.agents.phase.thinking : blind ? S.agents.phase.tool : S.agents.phase.using(recordText(e.title));
    if (e.type === "thought") return S.agents.phase.thinking;
    if (e.type === "message") return S.agents.phase.writing;
    if (e.type === "plan") return S.agents.phase.planning;
    // status イベント文字列にはエージェント名・バージョン・モデル名が含まれるため、匿名比較マスク中は汎用文言に置き換える
    if (e.type === "status") return blind ? S.agents.phase.starting : recordText(e.text);
  }
  return S.agents.phase.starting;
}

/** 依頼モードの提案カード（作業コピーを伴うタスク）。進行状況、承認要求、AI の応答レポート、および変更ファイルのレビュー・反映セクションを表示する。 */
export function TaskCard(props: { task: AgentTaskView; hidden: boolean; index: number; pane: AgentsPane; act: TaskActs; code: CodeRenderer; retry(task: AgentTaskView): void; audit?: (() => void) | undefined }) {
  const t = () => props.task;
  const who = () => whoOf(t(), props.hidden, props.index);
  const active = () => ACTIVE.has(t().status);
  const took = () => tookMs(t(), clock());
  const toolCount = () => t().events.filter((e) => e.type === "tool").length;
  const added = () => t().changes.reduce((n, c) => n + c.added, 0);
  const removed = () => t().changes.reduce((n, c) => n + c.removed, 0);
  const approvals = createMemo(() => pendingApprovals(t()));
  const lastMessage = createMemo(() => {
    for (let i = t().events.length - 1; i >= 0; i--) {
      const e = t().events[i]!;
      if (e.type === "message" && e.text.trim()) return e.text.trim();
    }
    return "";
  });
  const lastThought = createMemo(() => lastThoughtOf(t()));
  const allThoughts = createMemo(() => allThoughtsOf(t()));
  const reportOpts = createMemo(() => props.pane.reportProposals(t()));
  const reportShowing = () => props.pane.inlineShowing(t());
  const tools = createMemo(() => t().events.filter((e) => e.type === "tool") as Extract<TaskEvent, { type: "tool" }>[]);
  /** エージェントから報告された最新の実行ステップ計画（plan イベント）。 */
  const plan = createMemo(() => {
    for (let i = t().events.length - 1; i >= 0; i--) {
      const e = t().events[i]!;
      if (e.type === "plan") return e.entries;
    }
    return [];
  });
  const stepClass = (status: string) => (/^(completed|done)$/.test(status) ? "done" : /^(in_progress|running|active)$/.test(status) ? "doing" : "");
  const proposalTarget = createMemo(
    () => (t().changes.length === 0 ? proposalTargetOf(t(), (file, label) => props.pane.src.sceneRange(file, label)) : null),
    { equals: sameProposalTarget },
  );
  const codeBlock = codeProposalRenderer(
    proposalTarget,
    async (target, code, how, undone) => {
      const done = await applyCodeProposal(props.pane.src, target, code, how, undone);
      if (done) props.pane.closeInline(t().id);
      return done;
    },
    (file, line) => props.pane.src.open(file, line),
    () => caretTargetOf(props.pane.src),
  );
  return (
    <article class={["agent-card", `is-${t().status}`, { live: active() }]} style={{ "--agent-hue": String(props.hidden ? BLIND_HUE : hue(t().agent.id)) }} data-id={t().id}>
      <header class="agent-card-head">
        <span class={["agent-orb", `is-${t().status}`, { live: active() }]} aria-hidden="true" />
        <b class="agent-card-name">{active() ? who().letter : t().changes.length > 0 ? S.agents.pane.reviewOf(who().letter) : S.agents.pane.reportOf(who().letter)}</b>
        <Show when={toolCount() > 0}>
          <span class="agent-card-meta">{S.agents.toolCount(toolCount())}</span>
        </Show>
        <span class="spacer" />
        <Show when={active() && t().capabilities?.cancel}>
          <button type="button" class="ghost" onClick={() => void props.act(t(), "cancel")}>
            {S.agents.cancel}
          </button>
        </Show>
        <Show when={!active()}>
          <Show when={t().status !== "ready"}>
            <span class="agent-status">{statusText(t())}</span>
          </Show>
          <Show when={t().changes.length > 0} fallback={<time class="agents-time">{clockText(t().updated)}</time>}>
            <span class="agents-time agent-card-changes">{S.agents.changes(t().changes.length, added(), removed())}</span>
          </Show>
        </Show>
      </header>

      <Show when={active()}>
        <div class="agent-progress" role="status">
          <div class="agent-progress-bar" aria-hidden="true" />
          <div class="agent-progress-row">
            <span class="agent-phase">{phaseOf(t(), props.hidden)}</span>
            <span class="spacer" />
            <span class="agent-progress-meta agent-elapsed">{elapsed(took())}</span>
          </div>
        </div>
      </Show>
      <Show when={active() && !props.hidden && plan().length > 0}>
        <ol class="agent-plan">
          <For each={plan()} keyed={false}>
            {(step) => (
              <li class={stepClass(step().status)}>
                <span class="agent-plan-mark" aria-hidden="true">
                  <Show when={stepClass(step().status) === "done"}>
                    <Icon name="check" />
                  </Show>
                </span>
                {step().text}
              </li>
            )}
          </For>
        </ol>
      </Show>
      <Show when={active() && !props.hidden && lastThought().length > 0}>
        <ThoughtBox text={lastThought()} live={true} />
      </Show>
      <Show when={active() && lastMessage()}>
        <AgentText class="agent-live" text={lastMessage().slice(-600)} />
      </Show>
      <Show when={tools().length > 0 && active() && !props.hidden}>
        <ol class="agent-tools">
          <For each={tools().slice(-4)} keyed={(x) => x.id}>
            {(x) => (
              <li class={`is-${x().status}`} title={x().detail ? `${recordText(x().title)}\n${x().detail}` : recordText(x().title)}>
                <span class="agent-tool-title">{recordText(x().title)}</span>
                <Show when={x().detail}>
                  {(detail) => (
                    <span class="agent-tool-detail mono">
                      {x().kind === "read" || x().kind === "edit" || x().kind === "delete" || x().kind === "move" ? middleTruncated(detail()) : detail()}
                    </span>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ol>
      </Show>

      <For each={approvalGroups(approvals())} keyed={(g) => g[0]!.id}>
        {(g) => <ApprovalBox pane={props.pane} approval={g()[0]!} group={g()} task={t()} act={props.act} />}
      </For>

      <Show when={t().error}>{(e) => <p class="agent-error">{recordText(e())}</p>}</Show>
      {/* 中止またはエラー終了したものの作業コピーに途中までの変更ファイルが残っている場合の案内（ステータス自体は ready で保持される） */}
      <Show when={!active() && interrupted(t())}>
        <p class="agent-stopped-note">{S.agents.pane.stoppedChanges(!t().stopped, t().changes.length, added(), removed())}</p>
      </Show>
      <Show when={t().assetsTouched?.length}>
        <p class="agent-error" title={t().assetsTouched!.join("\n")}>
          {S.agents.assetsTouched(t().assetsTouched!.length)}
        </p>
      </Show>

      <Show when={!active() && !props.hidden && allThoughts().length > 0}>
        <ThoughtBox text={allThoughts()} live={false} />
      </Show>
      <Show when={!active() && t().status !== "failed"}>
        <Show when={lastMessage()}>
          <AgentText class={t().changes.length === 0 ? "agent-answer" : "agent-summary"} text={lastMessage()} code={props.code} codeBlock={codeBlock} />
        </Show>
        <Show when={reportOpts()}>
          {(rp) => (
            <div class="agent-report-options">
              <Show when={rp().options.length > 1}>
                <div class="agents-segd" role="group" aria-label={S.agents.inline.show}>
                  <For each={rp().options}>
                    {(opt) => {
                      const on = () => reportShowing() && props.pane.reportPick(t().id) === opt.index;
                      return (
                        <button type="button" class={["agents-seg", { on: on() }]} aria-pressed={on() ? "true" : "false"} title={opt.title || undefined} onClick={() => props.pane.pickReportOption(t(), opt.index)}>
                          {S.agents.inline.option(opt.index + 1)}
                        </button>
                      );
                    }}
                  </For>
                </div>
              </Show>
              <button
                type="button"
                class={["agent-inline-show", { on: reportShowing() }]}
                aria-pressed={reportShowing() ? "true" : "false"}
                onClick={() => (reportShowing() ? props.pane.closeInline(t().id) : props.pane.showInline(t()))}
              >
                {reportShowing() ? (props.pane.wide() ? S.agents.inline.showingRight : S.agents.inline.showing) : S.agents.inline.show}
              </button>
            </div>
          )}
        </Show>
      </Show>
      {/* ファイル変更がある提案: 品質チェック結果・変更ファイル一覧・反映ボタンを表示（失敗・中止タスクでも途中変更を確認可能） */}
      <Show when={!active() && t().changes.length > 0}>
        <ReviewSection pane={props.pane} task={t()} act={props.act} retry={props.retry} audit={props.audit} />
      </Show>

      {/* ファイル変更が残っていない失敗・中止タスク用のフッター操作（変更が残っている場合は上の ReviewSection 側に表示される） */}
      <Show when={!active() && t().status !== "ready"}>
        <footer class="agent-card-foot">
          <Show when={t().status === "failed" || t().status === "cancelled"}>
            <button type="button" class={t().status === "failed" ? "primary agent-retry" : "agent-retry"} onClick={() => props.retry(t())}>
              {S.agents.retryTask}
            </button>
          </Show>
          {/* 失敗時: エージェントのインストールやログイン状態を設定画面の「エージェント」セクションで確認する導線 */}
          <Show when={t().status === "failed"}>
            <button type="button" class="agent-check" onClick={() => props.pane.src.openSettings("agents")}>
              {S.agents.set.agentsPage.check}
            </button>
          </Show>
          <span class="spacer" />
          <button type="button" class="ghost" onClick={() => void props.act(t(), "remove")}>
            {S.agents.remove}
          </button>
        </footer>
      </Show>
      <Show when={!active() && t().status === "ready" && t().workcopy && t().changes.length === 0}>
        <footer class="agent-card-foot">
          {/* テキストファイルの変更はなくアセットのみを追加・変更したタスク用のフッター */}
          <AssetsEntry pane={props.pane} task={t()} />
          <span class="spacer" />
          <button type="button" class="ghost" onClick={() => void props.act(t(), "discard")}>
            {S.agents.discard}
          </button>
        </footer>
      </Show>
    </article>
  );
}
