import { createEffect, createMemo, For, Show, useContext } from "solid-js";
import type { LayoutItem } from "../../protocol.ts";
import { valueKeys } from "../model/layout.ts";
import { S } from "../strings.ts";
import { GameContext } from "./context.ts";

/** 同一のレイアウト編集対象か判定する（イベントごとに新しいオブジェクトが届くため、`id` と立ち位置名で比較）。 */
const sameItem = (a: LayoutItem | null, b: LayoutItem | null) => a === b || (!!a && !!b && a.id === b.id && (a.sprite?.at ?? "") === (b.sprite?.at ?? ""));

/**
 * レイアウト編集で選択中の要素の座標・サイズ数値入力バー（X・Y・幅・高さ、および立ち絵の立ち位置切替）。未選択時は非表示。
 * 同一要素を選択している間は入力欄 DOM を再生成せず、数値のみ同期更新する（手入力中の欄は保護）。
 */
export function LayoutFields() {
  const game = useContext(GameContext);
  const item = createMemo(() => game.layout().item, { equals: sameItem });
  return (
    <div
      class="game-layout-fields"
      hidden={!game.layout().on || !game.layout().item}
      role="group"
      data-id={item()?.id}
      data-at={item() ? (item()!.sprite?.at ?? "") : undefined}
      aria-label={item() ? game.layoutLabel(item()!) : undefined}
    >
      <Show when={item()} keyed>
        {(shown) => <LayoutInputs item={shown} />}
      </Show>
    </div>
  );
}

function LayoutInputs(props: { item: LayoutItem }) {
  const game = useContext(GameContext);
  const label = () => game.layoutLabel(props.item);
  return (
    <>
      <span class="game-layout-name">{label()}</span>
      <For each={valueKeys(props.item.kind)}>{(key) => <LayoutNumber item={props.item} key={key} />}</For>
      <Show when={props.item.sprite ? game.spritePositions(props.item) : null}>
        {(names) => (
          <label class="game-inline">
            <span class="game-unit">{S.game.layout.position}</span>
            <select aria-label={`${S.game.layout.sprite(props.item.sprite!.who, props.item.sprite!.at)} ${S.game.layout.position}`} onChange={(e) => game.pickPosition(props.item, e.currentTarget.value)}>
              <For each={names()}>
                {(n) => (
                  <option value={n} selected={n === props.item.sprite!.at}>
                    {n}
                  </option>
                )}
              </For>
            </select>
          </label>
        )}
      </Show>
      <span class="game-layout-outside" role="status">
        {game.layout().outside ? S.game.layout.outside : ""}
      </span>
    </>
  );
}

/** 単一座標・サイズ値の数値入力欄（フォーカスして手入力中でないときだけ effect で外部の最新座標を書き込む）。 */
function LayoutNumber(props: { item: LayoutItem; key: string }) {
  const game = useContext(GameContext);
  const fieldLabel = () => S.game.layout.fields[props.key] ?? props.key;
  let input!: HTMLInputElement;
  createEffect(
    () => Math.round(game.layout().values[props.key] ?? 0),
    (v) => {
      if (input !== document.activeElement) input.value = String(v);
    },
  );
  return (
    <label class="game-inline">
      <span class="game-unit">{fieldLabel()}</span>
      <input
        type="number"
        class="game-number is-short"
        step={1}
        data-key={props.key}
        aria-label={`${game.layoutLabel(props.item)} ${fieldLabel()}`}
        disabled={!!props.item.sprite && !props.item.sprite.movable}
        ref={input}
        onChange={() => game.layoutInput(props.item, props.key, input.value, input)}
      />
    </label>
  );
}
