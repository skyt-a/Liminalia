import { createEffect, createSignal, Show } from "solid-js";
import { isConsult } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../protocol.ts";
import { ACTIVE, type AgentsPane } from "./agents-shared.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * 会話カード内の「素材 N 件を確認」導線ボタン（docs/design/ai-mode.md 第 10 章 3）。
 * タスクの作業コピー内に追加・変更されたアセットが存在する場合のみ表示し、クリックすると素材画面のレビュービュー（assets-review.tsx）を開く。
 * シナリオ変更がなくアセットのみを生成・変更したタスクカードにも表示される（分割実行プランでは統合結果を持つ親タスクを渡す）。
 */
export function AssetsEntry(props: { pane: AgentsPane; task: AgentTaskView }) {
  const [count, setCount] = createSignal(0);
  let loading = 0;
  // 作業コピーを持つ依頼タスクが停止状態にあるとき、レコード更新のたびに変更アセット件数を取得する
  createEffect(
    () => {
      const t = props.task;
      return !isConsult(t) && t.workcopy && !ACTIVE.has(t.status) ? `${t.id}:${t.updated}` : "";
    },
    (key) => {
      const mine = ++loading;
      if (key === "") return void setCount(0);
      void props.pane.src.api.agentAssetCount(key.slice(0, key.indexOf(":"))).then(
        (n) => mine === loading && setCount(n),
        // 件数取得に失敗した場合はボタンを表示しない
        () => mine === loading && setCount(0),
      );
    },
  );
  return (
    <Show when={count() > 0 && props.pane.src.openAssets}>
      <button type="button" class="agent-assets-entry" data-act="review-assets" onClick={() => props.pane.reviewAssets(props.task)}>
        <Icon name="folder" />
        {S.agents.assetChanges.entry(count())}
      </button>
    </Show>
  );
}
