import { createEffect, createMemo, For, onSettled, Show, untrack, type Accessor } from "solid-js";
import { AiHome, AiThread } from "./agents-bodies.tsx";
import { CommentAskPanel } from "./agents-comments.tsx";
import { createAiPaneDrop } from "./agents-composer.tsx";
import { usable } from "./agents-agent-pick.tsx";
import { InboxView } from "./agents-inbox.tsx";
import { matchFilter, ThreadList } from "./agents-list.tsx";
import type { AgentsSession, ListFilter } from "./agents-session.tsx";
import { hue, isHidden } from "./agents-shared.ts";
import { inboxCount, matchThread, sections, threadTitle, type Thread } from "./model/agent-threads.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * 右サイドバーの AI ペイン（docs/design/ai-mode.md）。「AI」タブ（agents-view.tsx）と同一のセッション状態（agents-session.tsx）を表示し、
 * 単一カラム内でスレッド一覧・個別会話・承認待ち受信箱・検索ビューを切り替える。
 * - 一覧: 要対応・作業中・完了のスレッド一覧と、下部の新規依頼入力欄
 * - 会話: スレッドタイトル、会話タイムライン、下部の追加入力欄（一覧へ戻るボタンは上部タブ行の AiSideTools に配置）
 * - 承認待ち: 全スレッド横断の承認要求一覧
 * - 検索: キーワード検索、フィルタ（すべて / 相談 / 依頼 / 現在のファイル）、検索結果、完了スレッドの一括クリア
 * - 未セットアップ時: 利用可能なエージェントが見つからない場合のインストール・設定案内
 */
export function AiColumn(props: {
  ses: AgentsSession;
  /** マウント領域の識別名（ペイン表示中にトースト通知とバッジ加算を抑止するためセッションストアに登録する）。 */
  where: string;
  /** ペインが現在表示状態にあるか（省略時は常時表示扱い。DOM を保持したまま `hidden` で切り替えるレイアウトで使用）。 */
  visible?: Accessor<boolean>;
}) {
  const ses = props.ses;
  const { state, failed, load, threads, pane, query, setQuery, selectThread, newRequest, inbox, inboxOpen, setInboxOpen, searching, setSearching, filter, setFilter, act, openFromInbox, src } = ses;
  const shown = () => (props.visible ? props.visible() : true);
  let unmount: (() => void) | undefined;
  createEffect(shown, (on) => {
    untrack(() => ses.setVisible(props.where, on));
    // 初回表示時のみ一覧を取得する（以降の更新はサーバーからのイベント通知と共有セッション経由で反映される）
    if (on && !untrack(state)) void load();
  });
  onSettled(() => {
    return () => {
      ses.setVisible(props.where, false);
      unmount?.();
    };
  });
  /** 現在のフィルタ条件と検索キーワードに一致するスレッド一覧。 */
  const found = createMemo(() => {
    const blind = (th: Thread) => th.turns.some((turn) => turn.list.some((t) => isHidden(t, pane.revealed())));
    const meta = ses.threadMeta();
    return threads().filter((th) => matchFilter(th, filter(), pane.openFile()) && matchThread(th, query(), threadTitle(th, S.agents.consulting.actions, S.agents.character.title, meta[th.id]), blind(th)));
  });
  /** 検索結果に含まれる解決済みスレッド一覧（「完了した依頼をクリア」の一括削除対象）。 */
  const done = createMemo(() => sections(found(), ses.threadMeta()).find((g) => g.section === "settled")?.items.map((x) => x.thread) ?? []);
  /** 利用可能なエージェントが 1 つも存在しないか（未インストール時のセットアップ案内表示用）。 */
  const noAgents = () => !(state()?.agents ?? []).some((a) => usable(a, ses.draft.picks()));
  const FILTERS: readonly ListFilter[] = ["all", "consult", "task", "here"];
  /** コメント画面の右サイドバー表示時に一覧先頭へ特設する「コメントからの依頼」セクション条件。 */
  const commentTop = { title: S.reviews.ask.section, match: (th: Thread) => pane.commentAsk(th.id) !== null };
  const paneDrop = createAiPaneDrop(ses);
  return (
    <section
      class={["ai-col", { "is-drag": paneDrop.dragging() }]}
      hidden={!shown()}
      aria-label={S.aiCol.label}
      ref={(el) => {
        unmount = ses.mount(el);
      }}
      onDragOver={paneDrop.onDragOver}
      onDragLeave={paneDrop.onDragLeave}
      onDrop={paneDrop.onDrop}
    >
      {ses.peek.panel()}
      <Show when={failed()}>{(f) => <p class="agents-note is-error">{S.agents.failed(f())}</p>}</Show>
      <Show when={state()?.enabled === false}>
        <p class="agents-note">{S.agents.disabled}</p>
      </Show>
      <Show when={state()?.enabled}>
        <Show
          when={!inboxOpen()}
          fallback={
            <InboxView
              pane={pane}
              entries={inbox()}
              act={act}
              open={openFromInbox}
              close={() => newRequest()}
              openPerms={() => {
                setInboxOpen(false);
                src.openSettings("perms");
              }}
            />
          }
        >
          <Show
            when={ses.inThread()}
            fallback={
              <div class={["ai-col-home", { "is-searching": searching(), "is-comments": !!ses.commentAsk() && !searching() }]}>
                <Show when={searching()}>
                  <div class="ai-col-search">
                    <button type="button" class="ghost icon-btn ai-col-search-back" title={S.aiCol.listTitle} aria-label={S.aiCol.listTitle} onClick={() => setSearching(false)}>
                      <Icon name="back" />
                    </button>
                    <div class="agents-search-box">
                      <Icon name="search" />
                      <input
                        type="search"
                        class="agents-list-search"
                        placeholder={S.agents.pane.search}
                        aria-label={S.agents.pane.search}
                        value={query()}
                        // 検索バー展開直後に検索入力欄へフォーカスを移す
                        ref={(el) => requestAnimationFrame(() => el.isConnected && el.focus())}
                        onInput={(e) => setQuery(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape" && !e.isComposing) setSearching(false);
                        }}
                      />
                    </div>
                  </div>
                  <div class="ai-col-filters" role="group" aria-label={S.aiCol.filters}>
                    <For each={FILTERS}>
                      {(f) => (
                        <button type="button" class={["agents-chip", { on: filter() === f }]} aria-pressed={filter() === f ? "true" : "false"} data-filter={f} onClick={() => setFilter(f)}>
                          {S.aiCol.filter[f]}
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
                {/* レビューコメント起点の依頼作成中は、スレッド一覧領域に対象コメントの選択パネルを表示する */}
                <Show when={ses.commentAsk() && !searching()}>
                  <CommentAskPanel ses={ses} />
                </Show>
                <Show when={noAgents() && !searching() && threads().length === 0} fallback={<ThreadList bare detail={searching()} filter={filter()} collapseDone={!searching()} empty={searching() ? S.agents.pane.noMatch : S.aiCol.empty} pane={pane} threads={threads()} selected={null} query={query()} setQuery={setQuery} select={selectThread} create={newRequest} inbox={inboxCount(inbox())} openInbox={() => setInboxOpen(true)} scene={props.where === "map" && !searching() ? ses.scene() : null} top={props.where === "reviews" && !searching() ? commentTop : null} meta={ses.threadMeta()} menu={(th) => ses.threadMenu(th)} onSettle={(th, on) => ses.settleThread(th, on)} />}>
                  <AgentSetup ses={ses} />
                </Show>
                <Show
                  when={searching()}
                  fallback={
                    <div class="ai-col-new">
                      <AiHome ses={ses} compact />
                    </div>
                  }
                >
                  <div class="ai-col-foot">
                    <span class="agents-note">{S.agents.pane.itemCount(found().length)}</span>
                    <span class="spacer" />
                    <button type="button" class="ghost ai-col-clear-done" disabled={done().length === 0} onClick={() => void ses.clearDone(done())}>
                      {S.aiCol.clearDone}
                    </button>
                  </div>
                </Show>
              </div>
            }
          >
            <div class="ai-col-thread">
              <AiThread ses={ses} visible={shown} />
            </div>
          </Show>
        </Show>
      </Show>
    </section>
  );
}

/**
 * 利用可能なエージェントが未検出の場合に表示するセットアップ案内ビュー。
 * 既知エージェントのインストール手順、再検出ボタン、および設定画面（「エージェント」セクション）への導線を表示する。
 */
function AgentSetup(props: { ses: AgentsSession }) {
  const ses = props.ses;
  /** ローカル環境に未インストールの既知エージェント一覧（ACP Registry エージェントは設定画面側で検索するため除外）。 */
  const missing = () => (ses.state()?.agents ?? []).filter((a) => !a.found && a.source !== "registry");
  return (
    <div class="ai-col-setup">
      <div class="ai-col-setup-head">
        <b>{S.aiCol.setup.title}</b>
        <span class="agents-note">{S.aiCol.setup.note}</span>
      </div>
      <Show when={missing().length > 0}>
        <ul class="agents-tbl">
          <For each={missing()} keyed={(a) => a.id}>
            {(a) => (
              <li class="agents-trow wide" style={{ "--agent-hue": String(hue(a().id)) }} data-agent={a().id}>
                <span class="agents-row">
                  <i class="agents-dot" aria-hidden="true" />
                  <b class="agents-ell">{a().name}</b>
                  <span class="agents-pill">{S.agents.set.agentsPage.notFound}</span>
                </span>
                <Show when={a().homepage}>
                  <a class="agents-sm agents-linkbtn" href={a().homepage} target="_blank" rel="noopener noreferrer">
                    {S.agents.set.agentsPage.howToInstall}
                  </a>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="ai-col-setup-acts">
        <button type="button" class="primary" onClick={() => void ses.load(true)}>
          {S.aiCol.setup.recheck}
        </button>
        <button type="button" onClick={() => ses.src.openSettings("agents")}>
          {S.agents.addLocal}
        </button>
        <span class="spacer" />
        <button type="button" class="ghost" onClick={() => ses.src.openSettings("agents")}>
          {S.aiCol.setup.others}
        </button>
      </div>
    </div>
  );
}

/**
 * 右サイドバー AI ヘッダー用の操作ボタン群（「AI」タブで広く開く、一覧時の検索ボタン、会話時の一覧へ戻るボタン）。
 * `AiSide` および右ペインのタブ切り替えに AI を並べる各画面（素材画面、画面パーツと CSS 画面など）のヘッダーに配置する。
 */
export function AiSideTools(props: { ses: AgentsSession; expand(): void }) {
  const ses = props.ses;
  /** 現在表示中のサブビュー種別（`"list"` または `"thread"`。受信箱と検索はビュー内に専用の戻るボタンを持つため null）。 */
  const view = () => (ses.inboxOpen() ? null : ses.inThread() ? "thread" : ses.searching() ? null : "list");
  return (
    <>
      <button type="button" class="ghost icon-btn ai-side-expand" title={S.aiCol.expand} aria-label={S.aiCol.expand} onClick={() => props.expand()}>
        <Icon name="popout" />
      </button>
      <span class="spacer" />
      <Show when={view() === "list"}>
        <button type="button" class="ghost ai-side-search" onClick={() => ses.setSearching(true)}>
          <Icon name="search" />
          {S.aiCol.search}
        </button>
      </Show>
      <Show when={view() === "thread"}>
        <button type="button" class="ghost ai-side-back" title={S.aiCol.listTitle} onClick={() => ses.newRequest()}>
          <Icon name="back" />
          {S.aiCol.list}
        </button>
      </Show>
    </>
  );
}

/**
 * シナリオ画面以外の画面（コメント画面など）の右側に配置するスタンドアロン AI サイドパネル。
 * ヘッダー（タイトル、「AI」タブ展開、検索／戻る、閉じる）と `AiColumn` 本体を組み合わせ、上部ツールバーの AI トグルボタン（app/layout-actions.ts の toggleAi）で開閉する。
 */
export function AiSide(props: { ses: AgentsSession; where: string; expand(): void; close(): void }) {
  const ses = props.ses;
  const paneDrop = createAiPaneDrop(ses);
  return (
    <aside class="ai-side" aria-label={S.aiCol.label} onDragOver={paneDrop.onDragOver} onDragLeave={paneDrop.onDragLeave} onDrop={paneDrop.onDrop}>
      <div class="ai-side-head">
        <Icon name="spark" />
        <span class="ai-side-title">{S.aiCol.tabAi}</span>
        <AiSideTools ses={ses} expand={props.expand} />
        <button type="button" class="ghost icon-btn ai-side-close" title={S.panelClose(S.aiCol.tabAi)} aria-label={S.panelClose(S.aiCol.tabAi)} onClick={() => props.close()}>
          <Icon name="close" />
        </button>
      </div>
      <AiColumn ses={ses} where={props.where} />
    </aside>
  );
}
