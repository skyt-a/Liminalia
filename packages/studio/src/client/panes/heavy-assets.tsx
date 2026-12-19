import { Show, type Accessor } from "solid-js";
import { HEAVY_LIMITS } from "../model/assets.ts";
import { S } from "../strings.ts";

/*
 * HeavyAssets コンポーネント（チェック画面の「重い素材 N 個」案内行）
 *   props:
 *     - count（Accessor<number | null>）: 容量の大きいアセットの件数（未集計時は null で非表示）
 *     - open(): 容量の大きいアセットで絞り込んだアセット画面を開くコールバック
 *   外枠の <section class="check-info">（未集計時および 0 件時の hidden 制御）は呼び出し元（app/check.tsx の CheckScreen）が配置する。
 */

export interface HeavyAssetsProps {
  /** 容量の大きいアセットの件数（未集計時は null で内容を表示しない）。 */
  count: Accessor<number | null>;
  /** 容量の大きいアセットで絞り込んだアセット画面へ遷移する。 */
  open(): void;
}

export function HeavyAssets(props: HeavyAssetsProps) {
  const T = S.heavyAssets;
  return (
    <Show when={props.count() !== null}>
      <span class="sev-chip is-info">{T.info}</span>
      <button type="button" class="ghost check-info-link" title={T.open} onClick={() => props.open()}>
        {T.count(props.count() ?? 0)}
      </button>
      <span class="check-note">{S.assets.heavyNote(...HEAVY_LIMITS)}</span>
    </Show>
  );
}
