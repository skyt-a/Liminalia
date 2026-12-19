import { For, Show, untrack, type Accessor } from "solid-js";
import { threadOf } from "@liminalia/editor/agent-types";
import { NewComposer, ThreadComposer } from "./agents-composer.tsx";
import { AiHomeCards } from "./agents-home.tsx";
import { CharacterThread } from "./agent-character-view.tsx";
import { RehearsalThread } from "./agent-rehearsal-view.tsx";
import { CommentAskPanel } from "./agents-comments.tsx";
import { planStoppable, PlanStart, PlanView } from "./agents-plan.tsx";
import { errorText } from "./errors.ts";
import { PickedSituation } from "./agents-picked.tsx";
import { Suggestions } from "./agents-suggest.tsx";
import { isHidden } from "./agents-shared.ts";
import type { AgentsSession } from "./agents-session.tsx";
import { ThreadView } from "./agents-thread.tsx";
import { composerMode, type Thread } from "./model/agent-threads.ts";
import { S } from "./strings.ts";

/**
 * AI 会話ビューの共通ボディ。「AI」タブ（agents-view.tsx）と右サイドバーの AI ペイン（ai-column.tsx）で同一コンポーネントを共有する。
 * - AiHome: 新規依頼画面（入力欄、計画・分割実行、プレビューで選択中の要素カード、状況に応じた提案）
 * - AiThread: 選択中スレッドの会話タイムラインと下部の追加入力欄
 * 状態はすべてセッションストア（agents-session.tsx）が保持するため、表示レイアウトを切り替えても選択中スレッドや対象スコープ、入力途中のテキストがそのまま維持される。
 */

/**
 * 新規依頼画面の本体（ヘッダーは親レイアウト側が描画）。compact が true の場合は右サイドバー向けの簡潔表示（入力欄とプレビュー選択要素のみ）。
 * 「AI」タブのフル表示では、入力欄の下に要対応・実行中カード（agents-home.tsx）、計画・分割実行、プロジェクト状態に応じた提案を並べる。
 */
export function AiHome(props: { ses: AgentsSession; compact?: boolean }) {
  const ses = props.ses;
  const { state, agents, threads, pane, draft, pickedInfo, setPickedInfo, pickedShot, setPickedShot, setSelThread, setSelCase } = ses;
  return (
    <>
      <NewComposer variant="home" draft={draft} pane={pane} agents={agents()} />
      <Show when={pickedInfo()}>{(p) => <PickedSituation picked={p()} pane={pane} scenario={state()?.scenario ?? "scenario"} attachShot={pickedShot()} setAttachShot={setPickedShot} />}</Show>
      <Show when={!props.compact}>
        {/* レビューコメント起点の依頼における対象コメント一覧（右サイドバー表示時は ai-column.tsx 側のリスト領域に表示する） */}
        <Show when={ses.commentAsk()}>
          <CommentAskPanel ses={ses} />
        </Show>
        <AiHomeCards ses={ses} />
        <PlanStart
          pane={pane}
          draft={draft}
          started={(t) => {
            setPickedInfo(null);
            setSelThread(threadOf(t));
            setSelCase(null);
          }}
        />
        <Suggestions pane={pane} draft={draft} />
        <Show when={threads().length === 0}>
          <p class="agents-empty">{S.agents.empty}</p>
        </Show>
      </Show>
    </>
  );
}

/** 選択中の依頼スレッドの会話タイムラインと下部入力欄。 */
export function AiThread(props: { ses: AgentsSession; visible?: Accessor<boolean> }) {
  const ses = props.ses;
  const thread = ses.thread;
  return (
    // 未送信の「キャラクターに聞く」下書き状態（キャラクター画面の「○○に聞く」やインライン入力の「右ペインで開く」直後）
    <Show
      when={ses.character.pending()}
      keyed
      fallback={
        <For each={thread() ? [thread()!] : []} keyed={(th) => th.id}>
          {(th) => {
            if (untrack(th).turns[0]?.list[0]?.consult?.rehearsal) return <RehearsalThread ses={ses} thread={th()} />;
            // 「キャラクターに聞く」スレッドはキャラクターが台詞形式で応答する専用チャット画面を描画する
            const conv = ses.character.convOf(untrack(th));
            if (conv) return <CharacterThread ses={ses} conv={conv} thread={th()} />;
            return <RequestThread ses={ses} th={th} visible={props.visible} />;
          }}
        </For>
      }
    >
      {(conv) => <CharacterThread ses={ses} conv={conv} thread={null} />}
    </Show>
  );
}

/** 通常の依頼・相談スレッド（会話タイムラインまたは分割実行プランと、下部の追加入力欄）。 */
function RequestThread(props: { ses: AgentsSession; th: Accessor<Thread>; visible?: Accessor<boolean> | undefined }) {
  const ses = props.ses;
  const { agents, current, planOf, revealed, pane, act, askAbout, canAsk, auditTask, canAudit, consultHost, retryTask, clear, peek, setComparing, indexIn } = ses;
  const th = props.th;
  // このスレッドへの追加入力用ドラフト（セッションストア側で保持するためペインを切り替えても入力途中の内容が残る）
  const turn = ses.turnDraftOf(untrack(th));
  const locked = () => ses.lockedOf(th());
  /** 分割実行プランが進行中の間、入力欄の送信ボタン横に配置する「全体を中止」アクション。 */
  const stop = () => {
    const parent = planOf();
    return parent && planStoppable(parent)
      ? {
          label: S.agents.plan.stop,
          run: () =>
            void pane.src.api
              .stopPlan(parent.id)
              .catch((e: unknown) => pane.src.notify(S.agents.plan.stopFailed(errorText(e))))
              .then(() => pane.reload()),
        }
      : undefined;
  };
  return (
    <>
      {/* 分割実行プラン（親子タスク構成）の場合はサブタスク一覧ビューを表示し、それ以外は通常の会話タイムラインを表示する */}
      <Show when={planOf()} fallback={<ThreadView pane={pane} thread={th()} act={act} consultHost={consultHost} code={peek.code} visible={props.visible} clear={(x) => void clear(x)} compare={(t) => setComparing(t.id)} retry={(t) => void retryTask(t)} audit={(t) => (canAudit(t) ? () => void auditTask(t) : undefined)} />}>
        {(parent) => <PlanView pane={pane} thread={th()} parent={parent()} act={act} />}
      </Show>
      <div class="agents-cmp-wrap">
        <Show when={current()}>
          {(task) => (
            <Show
              when={composerMode(task()).kind === "follow-up" && !turn.about()}
              fallback={
                <NewComposer
                  variant="thread"
                  draft={turn}
                  pane={pane}
                  agents={agents()}
                  locked={locked()}
                  stop={stop()}
                  ask={canAsk(task()) ? () => void askAbout(task()) : undefined}
                />
              }
            >
              <ThreadComposer task={task()} hidden={isHidden(task(), revealed())} index={indexIn(task())} draft={ses.followDraftOf(th())} pane={pane} agents={agents()} stop={stop()} send={async (text, targets, attachments, agent) => { await act(task(), "follow-up", { text, ...(targets.length > 0 ? { targets } : {}), ...(attachments.length > 0 ? { attachments } : {}), ...(agent ? { agent } : {}) }); }} ask={canAsk(task()) ? () => void askAbout(task()) : undefined} />
            </Show>
          )}
        </Show>
      </div>
    </>
  );
}
