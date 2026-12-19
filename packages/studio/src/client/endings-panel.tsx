import { For, Show } from "solid-js";
import { endingKindCounts, type EndingItem } from "./model/endings.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * フローチャート画面の「エンディング」一覧パネル内部コンポーネント。終端シーンを一覧表示し、クリックで該当ノードを画面中央へフォーカスする。
 * 表示データはマップ情報（`GET /map`）から事前集計された `EndingItem` 配列（`model/endings.ts`）を受け取る。
 * パネル外枠（`aside.map-endings-panel`）と開閉状態は `map-view.tsx` の `MapFrame` 側が管理する。
 */
export function Endings(props: { items: readonly EndingItem[]; pick(id: string): void; close(): void }) {
  // 全ルートテストを実行済みの場合は、到達種別ごとの集計サマリーも併記する
  const note = () => {
    const covered = props.items.some((x) => x.reach !== "unknown");
    const kinds = covered ? endingKindCounts(props.items) : [];
    return [covered ? S.map.endingsCovered : S.map.endingsNotRun, kinds.length > 0 ? S.map.endingKinds(kinds.map((c) => S.map.endingKindCount(c.kind, c.reached, c.total)).join(S.listSep)) : ""].filter(Boolean).join("\n");
  };
  return (
    <>
      <header class="map-endings-head">
        <h3>{S.map.endings}</h3>
        <button type="button" class="ghost icon-btn" title={S.map.endingsClose} aria-label={S.map.endingsClose} onClick={() => props.close()}>
          <Icon name="close" />
        </button>
      </header>
      <p class="map-endings-note">{note()}</p>
      <div class="map-endings-list">
        <Show when={props.items.length > 0} fallback={<p class="map-endings-empty">{S.map.endingsEmpty}</p>}>
          {/* マップ再取得でアイテム参照が新しくなっても DOM 行を再生成しないよう、シーン ID をキーにして保持する */}
          <For each={props.items} keyed={(item) => item.id}>
            {(item) => <EndingRow item={item()} pick={props.pick} />}
          </For>
        </Show>
      </div>
    </>
  );
}

function EndingRow(props: { item: EndingItem; pick(id: string): void }) {
  return (
    <button type="button" class="map-endings-row" data-id={props.item.id} data-kind={props.item.ending?.kind} onClick={() => props.pick(props.item.id)}>
      <span class="map-endings-name">{props.item.ending ? S.map.endingName(props.item.ending.kind, props.item.ending.title) : S.map.endTag}</span>
      <span class="map-endings-where mono">{props.item.label ? `${props.item.file}.lim #${props.item.label}` : S.map.fileHead(`${props.item.file}.lim`)}</span>
      <span class={["map-endings-reach", `is-${props.item.reach}`]}>{S.map.endingReach[props.item.reach]}</span>
    </button>
  );
}
