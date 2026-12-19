import { onSettled, Show } from "solid-js";
import type { AgentTaskView } from "../protocol.ts";
import { AiHome, AiThread } from "./agents-bodies.tsx";
import { createAiPaneDrop } from "./agents-composer.tsx";
import { ThreadList } from "./agents-list.tsx";
import { CompareView } from "./agents-compare.tsx";
import { InboxView } from "./agents-inbox.tsx";
import { PlanSummary } from "./agents-plan.tsx";
import { SidePane } from "./agents-side.tsx";
import type { AgentsSource, AgentTarget, SideTab } from "./agents-shared.ts";
import { createAgentsSession, type AgentsSession, type ConsultAsk } from "./agents-session.tsx";
import { inboxCount, threadTitle } from "./model/agent-threads.ts";
import { S } from "./strings.ts";

/**
 * 「AI」タブ（ワイド 3 ペイン表示、docs/design/ai-mode.md）のレイアウトコンポーネント群。
 * 独立した別画面ではなくシナリオ画面（app/desk.tsx）のレイアウトモード切り替えとして動作し、左ペインにスレッド一覧、中央ペインに会話・入力欄、
 * 右ペインにシナリオエディタおよびゲームプレビュー（シナリオ画面と同一の実体）を配置する。セッション状態（agents-session.tsx）は右サイドバー AI と共有する。
 * - AiWideList: 左ペインのスレッド一覧
 * - AiWideMain: 中央ペインの会話ビュー（スレッド未選択時は新規依頼ホーム）
 * - AiWideSide: 右ペインのタブヘッダー（シナリオ / プレビュー / 詳細 / 分割実行の「まとめて確認」）と分割実行サマリー本体
 * - AiOverlays: シナリオ画面全体にオーバーレイ表示する並列比較ビュー
 */

export type { AgentsSource, AgentTarget } from "./agents-shared.ts";
export type { ConsultAsk } from "./agents-session.tsx";

export interface Agents {
  /** 右サイドバー AI と「AI」タブで共有する会話セッションストア。 */
  session: AgentsSession;
  /** 開発サーバーからの `agent-task` 更新通知をセッションへ反映する。 */
  taskChanged(task: AgentTaskView): void;
  /**
   * シナリオ等から「AI に相談／依頼」を開始し、対象スコープをセットして新規依頼入力欄へ切り替える（AI ペインの表示自体は呼び出し元が行う）。
   * `ask` を渡すと初期プロンプトやモード種別もセットする（送信はユーザーが行う）。
   */
  consult(target: AgentTarget | null, ask?: ConsultAsk): void;
  /** 指定タスク ID を含むスレッドと提案を開き、AI ペインを前面に表示する。 */
  open(id: string): void;
}

/** AI 会話コントローラを生成する（ルートオーナー配下で 1 度だけ呼び出す）。 */
export function createAgents(src: AgentsSource): Agents {
  const ses = createAgentsSession(src);
  return { session: ses, taskChanged: (task) => ses.taskChanged(task), consult: (target, ask) => ses.consult(target, ask), open: (id) => ses.open(id) };
}

/** ワイド表示の左ペイン（ピン留め・進行中・解決済みのスレッド一覧、検索欄、「新しい依頼」ボタン）。 */
export function AiWideList(props: { ses: AgentsSession }) {
  const ses = props.ses;
  const { threads, thread, pane, query, setQuery, selectThread, newRequest, inbox, setInboxOpen } = ses;
  return (
    <ThreadList
      pane={pane}
      threads={threads()}
      selected={thread()?.id ?? null}
      query={query()}
      setQuery={setQuery}
      select={selectThread}
      create={newRequest}
      inbox={inboxCount(inbox())}
      openInbox={() => setInboxOpen(true)}
      meta={ses.threadMeta()}
      menu={(th) => ses.threadMenu(th)}
      onSettle={(th, on) => ses.settleThread(th, on)}
    />
  );
}

/** ワイド表示の中央ペイン（選択中スレッドの会話、または新規依頼ホーム画面）。 */
export function AiWideMain(props: { ses: AgentsSession }) {
  const ses = props.ses;
  const { src, state, failed, load, peek, pane, act, inbox, inboxOpen, setInboxOpen, openFromInbox } = ses;
  let unmount: (() => void) | undefined;
  onSettled(() => {
    ses.setVisible("tab", true);
    ses.setShown(true);
    // マウントのたびに最新一覧を再取得する（別ペインで送信・削除された履歴を確実に同期するため）
    void load();
    return () => {
      ses.setVisible("tab", false);
      ses.setShown(false);
      unmount?.();
    };
  });
  const paneDrop = createAiPaneDrop(ses, { wide: true });
  return (
    <main
      class={["agents-pane mid agents-view", { "is-drag": paneDrop.dragging() }]}
      aria-label={S.agents.pane.conversation}
      ref={(el) => {
        unmount = ses.mount(el);
      }}
      onDragOver={paneDrop.onDragOver}
      onDragLeave={paneDrop.onDragLeave}
      onDrop={paneDrop.onDrop}
    >
      {peek.panel()}
      <Show when={failed()}>{(f) => <p class="agents-note is-error agents-mid-note">{S.agents.failed(f())}</p>}</Show>
      <Show when={state()?.enabled === false}>
        <p class="agents-note agents-mid-note">{S.agents.disabled}</p>
      </Show>
      <Show when={state()?.enabled}>
        {/* 承認待ち受信箱（「承認待ち N 件」から開いた場合）は中央の会話エリアに表示する */}
        <Show
          when={!inboxOpen()}
          fallback={
            <InboxView
              pane={pane}
              entries={inbox()}
              act={act}
              open={openFromInbox}
              close={() => setInboxOpen(false)}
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
              <div class="agents-thread agents-new-request">
                <h1 class="agents-title">{S.agents.pane.newTitle}</h1>
                <AiHome ses={ses} />
              </div>
            }
          >
            <AiThread ses={ses} />
          </Show>
        </Show>
      </Show>
    </main>
  );
}

/**
 * 「AI」タブの右ペインに並べるタブ一覧を返す（分割実行プラン選択中は先頭に「まとめて確認」を追加）。
 * シナリオ変更の差分確認はシナリオタブ内のインライン差分（agents-inline.tsx）と会話カードで行い、アセット変更は素材画面で確認する。
 */
function wideTabs(ses: AgentsSession, detail = false): SideTab[] {
  return [...(ses.planOf() ? (["plan"] as const) : []), "scenario", "preview", ...(detail ? (["detail"] as const) : [])];
}

/** 「AI」タブ右ペインで現在有効なタブ種別を返す（利用不可のタブが選択されていた場合は `"scenario"` にフォールバック）。 */
export function wideSide(ses: AgentsSession): SideTab {
  const s = ses.side();
  return wideTabs(ses).includes(s) ? s : "scenario";
}

/**
 * ワイド表示の右ペイン枠（シナリオ／プレビュー等のタブ切り替え、表示箇所ラベル、「シナリオタブで開く」導線）。
 * コマンド編集やコメント表示中は `detail` タブも追加する。シナリオとプレビューの実体 DOM は `app/desk.tsx` 側が選択タブに応じて配置し、
 * 分割実行プランの「まとめて確認（plan）」本体のみこのコンポーネント内に描画する。
 */
export function AiWideSide(props: {
  ses: AgentsSession;
  /** コマンド編集やコメントパネルが開いている間、右ペインのタブに「詳細」を含めるかどうか。 */
  detail: boolean;
  tab: SideTab;
  setTab(tab: SideTab): void;
  /** シナリオエディタで現在表示中の位置情報（シーン名およびファイル・行番号）。 */
  where?: { name: string; text: string };
  openScript(): void;
}) {
  const ses = props.ses;
  const { thread, planOf, pane, act } = ses;
  return (
    <SidePane tabs={wideTabs(ses, props.detail)} tab={props.tab} setTab={props.setTab} where={props.where} openEditor={() => props.openScript()} close={() => props.openScript()}>
      <Show when={props.tab === "plan" && planOf()}>{(parent) => <PlanSummary pane={pane} thread={thread()!} parent={parent()} act={act} />}</Show>
    </SidePane>
  );
}

/** 複数案の並列比較オーバーレイ（右サイドバー AI・AI タブの双方から起動され、画面全体に重なって表示される）。 */
export function AiOverlays(props: { ses: AgentsSession }) {
  const { src, state, thread, pane, act, compareTurn, hiddenTurn, continueWith, setComparing } = props.ses;
  return (
    <Show when={compareTurn()}>
      {(turn) => (
        <div class="ai-overlay agents-view is-compare">
          <CompareView
            pane={pane}
            title={threadTitle(thread()!, S.agents.consulting.actions, S.agents.character.title, pane.threadMeta(thread()!.id))}
            tasks={turn().list.filter((t) => t.workcopy && t.changes.length > 0)}
            hidden={hiddenTurn(turn())}
            {...(state()?.entry ? { entry: state()!.entry! } : {})}
            scenario={state()?.scenario ?? "scenario"}
            act={act}
            open={(f, l) => src.open(f, l)}
            next={(t) => continueWith(t)}
            back={() => setComparing(null)}
          />
        </div>
      )}
    </Show>
  );
}
