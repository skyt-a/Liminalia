import { createMemo, createSignal, For, Show } from "solid-js";
import { isConsult } from "@liminalia/editor/agent-types";
import type { ListFilter } from "./agents-session.tsx";
import { ACTIVE, BLIND_HUE, clock, hue, isHidden, stopwatch, type AgentsPane } from "./agents-shared.ts";
import {
  characterThread,
  dotOf,
  isPinned,
  isRunningStatus,
  isSettled,
  isUnread,
  matchThread,
  sections,
  statusOf,
  threadTarget,
  threadTitle,
  timeLabel,
  type Section,
  type Thread,
  type ThreadMetaMap,
  type ThreadStatus,
  type TimeLabel,
} from "./model/agent-threads.ts";
import { CharacterFace, characterMeta } from "./agent-character-view.tsx";
import { targetChips, targetFiles } from "./model/agent-targets.ts";
import { targetsSummary } from "./agents-thing.tsx";
import { isMenuKey, openMenu, type MenuItem } from "./menu.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * AI 依頼スレッドの一覧ビュー（「AI」タブの左ペインおよび右サイドバーの AI ペインで共用）。
 * 「要対応」「作業中」「完了」のセクションに分けて並べ、1 行目に依頼タイトルと時刻（実行中は経過時間）、2 行目に現在のステータスを表示する。
 * 匿名比較（マスク）中のスレッドでは、名前を表示するまでエージェント名と固有テーマ色を伏せる。
 */

/** スレッド一覧の右端に表示する時刻・経過時間ラベルを整形する。 */
export function timeText(l: TimeLabel): string {
  switch (l.kind) {
    case "elapsed":
      return stopwatch(l.ms);
    case "now":
      return S.agents.pane.now;
    case "clock":
      return `${l.hour}:${String(l.minute).padStart(2, "0")}`;
    case "yesterday":
      return S.agents.pane.yesterday;
    case "weekday":
      return S.agents.pane.weekday(l.day);
    case "date":
      return S.agents.pane.date(l.month, l.day);
  }
}

/** スレッド一覧の 2 行目に表示するステータステキストを整形する。 */
export function metaText(s: ThreadStatus): string {
  const m = S.agents.pane.meta;
  switch (s.kind) {
    case "plan":
      return m.plan(s.phase, s.done, s.total);
    case "waiting":
      return m.waiting(s.cases);
    case "review":
      return m.review(s.cases, s.added, s.removed);
    case "running":
      return m.running(s.consult, s.tools);
    case "adopted":
      return m.adopted;
    case "answered":
      return m.answered(s.consult);
    case "failed":
      return m.failed;
    case "cancelled":
      return m.cancelled;
    case "discarded":
      return m.discarded;
  }
}

/** スレッドが一覧フィルタ条件（すべて / 相談 / 依頼 / 現在開いているシナリオ対象）に一致するかを判定する。 */
export function matchFilter(th: Thread, filter: ListFilter, openFile: string | null): boolean {
  if (filter === "all") return true;
  if (filter === "here") return openFile !== null && targetFiles(th.turns[0]!.list[0]!).includes(openFile);
  return isConsult(th.turns[0]!.list[0]!) === (filter === "consult");
}

export function ThreadList(props: {
  /** ヘッダー（「依頼」「新しい依頼」ボタン）および検索欄を省略するか（右サイドバー内に埋め込む場合用）。 */
  bare?: boolean;
  /** 2 行目にモード種別と対象スコープの要約も併記するか（検索結果表示時など）。 */
  detail?: boolean;
  /** 表示対象の絞り込みフィルタ（省略時はすべて表示）。 */
  filter?: ListFilter;
  /** 一致するスレッドが 0 件のときに表示する空状態メッセージ。 */
  empty?: string;
  pane: AgentsPane;
  threads: Thread[];
  selected: string | null;
  query: string;
  setQuery(query: string): void;
  select(id: string): void;
  create(): void;
  inbox: number;
  openInbox(): void;
  /** 一覧先頭に特設表示するセクション条件（ストーリーマップで選択中のシーンに関する依頼など。該当スレッドは通常セクションから除外）。 */
  scene?: { title: string; match(target: ReturnType<typeof threadTarget>): boolean } | null;
  /** 一覧先頭に特設表示する汎用セクション条件（コメント画面の「コメントからの依頼」など。`scene` が指定されている場合は `scene` を優先）。 */
  top?: { title: string; match(thread: Thread): boolean } | null;
  /** 「解決済み」セクションを初期状態で折りたたむか（既定で初期折りたたみ）。 */
  collapseDone?: boolean;
  /** スレッドごとの整理状態（ピン留め・解決済み・未読・カスタムタイトル）。 */
  meta?: ThreadMetaMap;
  /** スレッド行のコンテキストメニュー項目を返す（省略時はメニューなし）。 */
  menu?: (thread: Thread) => MenuItem[];
  /** ホバーの Settle ボタンで解決済み状態を切り替える。 */
  onSettle?: (thread: Thread, settle: boolean) => void;
}) {
  const [settledOpen, setSettledOpen] = createSignal(false);
  const metaOf = (id: string) => props.meta?.[id] ?? props.pane.threadMeta(id);
  /** スレッド内にまだ匿名比較（マスク）が解除されていないタスクが含まれるかを判定する。 */
  const blind = (th: Thread) => th.turns.some((turn) => turn.list.some((t) => isHidden(t, props.pane.revealed())));
  const title = (th: Thread) => threadTitle(th, S.agents.consulting.actions, S.agents.character.title, metaOf(th.id));
  const shown = createMemo(() => props.threads.filter((th) => matchFilter(th, props.filter ?? "all", props.pane.openFile()) && matchThread(th, props.query, title(th), blind(th))));
  /** 先頭の特設セクションに抽出するスレッド一覧。 */
  const inScene = createMemo(() => {
    const sc = props.scene;
    if (sc) return shown().filter((th) => sc.match(threadTarget(th) ?? undefined));
    const top = props.top;
    return top ? shown().filter((th) => top.match(th)) : [];
  });
  const grouped = createMemo(() => {
    const first = inScene();
    const rest = sections(first.length > 0 ? shown().filter((th) => !first.includes(th)) : shown(), props.meta);
    return first.length > 0 ? [{ section: "scene" as const, items: first.map((thread) => ({ thread, status: statusOf(thread) })) }, ...rest] : rest;
  });
  /** コメント起点の依頼に添える件数テキスト（例: 「コメント 2 件」、反映・解決後は「コメント 2 件を解決」）。 */
  const comments = (th: Thread): string[] => {
    const a = props.pane.commentAsk(th.id);
    return a ? [a.resolved ? S.reviews.ask.resolved(a.ids.length) : S.reviews.ask.asked(a.ids.length)] : [];
  };
  const meta = (th: Thread, status: ThreadStatus) => {
    if (!props.detail) return [metaText(status), ...comments(th)].join(S.agents.plan.sep);
    const consult = isConsult(th.turns[0]!.list[0]!);
    // 対象スコープの要約文字列（先頭ターゲット＋残り件数、アセット・キャラクター・画面パーツはその名前）
    const aimed = targetsSummary(targetChips(th.turns[0]!.list[0]!, props.pane.thingAsk(th.id)));
    // 相談のステータステキストは「相談、回答済み」のように先頭に種別名を含むため重複付与しない
    const text = metaText(status);
    const kind = consult ? S.agents.consulting.kindConsult : S.agents.consulting.kindTask;
    return [...(text.startsWith(kind) ? [] : [kind]), text, ...(aimed ? [aimed] : [])].join(S.agents.plan.sep);
  };
  const openThreadMenu = (th: Thread, x: number, y: number) => {
    const items = props.menu?.(th);
    if (items && items.length > 0) openMenu(x, y, items);
  };
  return (
    <aside class="agents-pane list" aria-label={S.agents.pane.list}>
      <div class="agents-phd" hidden={props.bare ?? false}>
        <span class="agents-phd-title">{S.agents.title}</span>
        <span class="spacer" />
        <button type="button" class={["agents-new", props.selected === null ? "soft" : "primary"]} onClick={() => props.create()}>
          <Icon name="plus" />
          {S.agents.pane.newRequest}
        </button>
      </div>
      <div class="agents-search-box" hidden={props.bare ?? false}>
        <Icon name="search" />
        <input type="search" class="agents-list-search" placeholder={S.agents.pane.search} aria-label={S.agents.pane.search} value={props.query} onInput={(e) => props.setQuery(e.currentTarget.value)} />
      </div>
      <div class="agents-list-scroll">
        <For each={grouped()} keyed={(g) => g.section}>
          {(g) => {
            const querying = () => props.query.trim() !== "";
            const collapsible = () => !querying() && g().section === "settled" && props.collapseDone !== false;
            const expanded = () => !collapsible() || settledOpen();
            return (
              <section class={`agents-sec is-${g().section}`}>
                <h2 class="agents-sec-head">
                  <Show
                    when={collapsible()}
                    fallback={
                      <>
                        {g().section === "scene" ? (props.scene?.title ?? props.top?.title ?? "") : S.agents.pane.sections[g().section as Section]}
                        <Show when={g().section !== "scene"}>
                          <span class={["agents-sec-count", { "is-done": g().section === "settled" }]}>{g().items.length}</span>
                        </Show>
                        <Show when={g().section === "active" && props.inbox > 0}>
                          <span class="spacer" />
                          <button type="button" class="ghost agents-sec-inbox" title={S.agents.pane.inbox.openTitle} onClick={() => props.openInbox()}>
                            {S.agents.pane.inbox.open(props.inbox)}
                          </button>
                        </Show>
                      </>
                    }
                  >
                    <button type="button" class="ghost agents-sec-toggle" aria-expanded={settledOpen() ? "true" : "false"} onClick={() => setSettledOpen((v) => !v)}>
                      <Icon name="chevron" />
                      <span>{S.agents.pane.sections[g().section as Section]}</span>
                      <span class="agents-sec-count is-done">{g().items.length}</span>
                    </button>
                  </Show>
                </h2>
                <Show when={expanded()}>
                  <For each={g().items} keyed={(x) => x.thread.id}>
                    {(x) => {
                      const th = () => x().thread;
                      const status = () => statusOf(th());
                      const dot = () => dotOf(status());
                      const itemMeta = () => metaOf(th().id);
                      const pinned = () => isPinned(itemMeta());
                      const unread = () => isUnread(itemMeta());
                      const settled = () => isSettled(th(), status(), itemMeta());
                      const running = () => isRunningStatus(status());
                      /** 実行中タスクのエージェントテーマ色（匿名比較マスク中は中立色 BLIND_HUE に固定）。 */
                      const agentHue = () => {
                        const runner = th().turns.at(-1)!.list.find((t) => ACTIVE.has(t.status));
                        return runner && !blind(th()) ? hue(runner.agent.id) : BLIND_HUE;
                      };
                      const sectionClass = () => {
                        const s = g().section;
                        if (s === "scene") return settled() ? "done" : "active";
                        return s === "settled" ? "done" : "active";
                      };
                      const canSettle = () => !!(props.onSettle && !running());
                      const hasQuick = () => canSettle() || !!props.menu;
                      return (
                        <div class={["agents-item-row", { on: props.selected === th().id, "has-acts": hasQuick(), "has-settle": canSettle() }]}>
                          <button
                            type="button"
                            class={["agents-item", `is-${sectionClass()}`, { on: props.selected === th().id, "is-unread": unread(), "is-pinned": pinned() }]}
                            data-thread={th().id}
                            aria-current={props.selected === th().id ? "true" : "false"}
                            title={title(th())}
                            onClick={() => props.select(th().id)}
                            onContextMenu={(e) => {
                              if (!props.menu) return;
                              e.preventDefault();
                              openThreadMenu(th(), e.clientX, e.clientY);
                            }}
                            onKeyDown={(e) => {
                              if (!props.menu || !isMenuKey(e)) return;
                              e.preventDefault();
                              const r = e.currentTarget.getBoundingClientRect();
                              openThreadMenu(th(), Math.round(r.left + 24), Math.round(r.bottom));
                            }}
                          >
                            {/* 「キャラクターに聞く」スレッドではステータスドットの代わりにキャラクターの顔アイコンを表示する */}
                            <Show when={characterThread(th())} fallback={<i class={`agents-dot is-${dot()}`} style={{ "--agent-hue": String(agentHue()) }} aria-hidden="true" />}>
                              {(c) => <CharacterFace src={props.pane.src} who={c().id} size={14} />}
                            </Show>
                            <span class="agents-item-title">
                              <Show when={unread()}>
                                <i class="agents-unread-dot" aria-label={S.agents.pane.threadMenu.unread} />
                              </Show>
                              {title(th())}
                            </span>
                            <span class="agents-item-time">{timeText(timeLabel(th(), status(), clock()))}</span>
                            <span class="agents-item-meta">{characterMeta(th()) ?? meta(th(), status())}</span>
                          </button>
                          <Show when={hasQuick()}>
                            <div class="agents-item-acts">
                              <Show when={canSettle()}>
                                <button
                                  type="button"
                                  class={["ghost agents-item-act agents-item-act-settle", { "is-on": settled() }]}
                                  title={settled() ? S.agents.pane.threadMenu.unsettle : S.agents.pane.threadMenu.settle}
                                  aria-label={settled() ? S.agents.pane.threadMenu.unsettle : S.agents.pane.threadMenu.settle}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    props.onSettle?.(th(), !settled());
                                  }}
                                >
                                  <Icon name={settled() ? "refresh" : "check"} />
                                  <span>{settled() ? S.agents.pane.threadMenu.unsettleShort : S.agents.pane.threadMenu.settleShort}</span>
                                </button>
                              </Show>
                              <Show when={props.menu}>
                                <button
                                  type="button"
                                  class="ghost icon-btn agents-item-act agents-item-act-more"
                                  title={S.agents.pane.threadMenu.actions}
                                  aria-label={S.agents.pane.threadMenu.actions}
                                  aria-haspopup="menu"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const r = e.currentTarget.getBoundingClientRect();
                                    openThreadMenu(th(), Math.round(r.left), Math.round(r.bottom + 4));
                                  }}
                                >
                                  <Icon name="more" />
                                </button>
                              </Show>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </Show>
              </section>
            );
          }}
        </For>
        <Show when={props.threads.length > 0 && grouped().length === 0}>
          <p class="agents-note agents-list-note">{S.agents.pane.noMatch}</p>
        </Show>
        <Show when={props.threads.length === 0 && props.empty}>
          <p class="agents-note agents-list-note">{props.empty}</p>
        </Show>
      </div>
    </aside>
  );
}
