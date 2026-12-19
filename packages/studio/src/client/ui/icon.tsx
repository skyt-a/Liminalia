import { iconGlyph, type IconName } from "../icons.tsx";

/** `icons.tsx` のグリフを描画する Solid コンポーネント（`name` が変化した際は外側 `<svg>` を保ったまま内部パスのみ差し替える）。 */
export function Icon(props: { name: IconName; class?: string }) {
  return (
    <svg
      class={props.class ? `icon icon-${props.name} ${props.class}` : `icon icon-${props.name}`}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {iconGlyph(props.name)}
    </svg>
  );
}
