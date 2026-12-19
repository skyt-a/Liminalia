import { Show } from "solid-js";
import { Icon } from "./ui/icon.tsx";

/** AI 設定画面および入力欄で共用するフォームコンポーネント（トグルスイッチ、チェックボックス、ラジオボタン）。スタイル定義は views-agents.css を参照。 */

/** ON / OFF 切り替え用のトグルスイッチ。 */
export function Toggle(props: { on: boolean; label: string; disabled?: boolean; change(on: boolean): void }) {
  return <button type="button" role="switch" aria-checked={props.on ? "true" : "false"} aria-label={props.label} title={props.label} disabled={props.disabled ?? false} class={["agents-tg", { on: props.on }]} onClick={() => props.change(!props.on)} />;
}

/** 四角形のチェックボックスボタン。 */
export function Check(props: { on: boolean; label: string; disabled?: boolean; change(on: boolean): void }) {
  return (
    <button type="button" role="checkbox" aria-checked={props.on ? "true" : "false"} aria-label={props.label} title={props.label} disabled={props.disabled ?? false} class={["agents-cb", { on: props.on }]} onClick={() => props.change(!props.on)}>
      <Show when={props.on}>
        <Icon name="check" />
      </Show>
    </button>
  );
}

/** 円形のラジオボタン。 */
export function Radio(props: { on: boolean; label: string; change(): void }) {
  return <button type="button" role="radio" aria-checked={props.on ? "true" : "false"} aria-label={props.label} class={["agents-rd", { on: props.on }]} onClick={() => props.change()} />;
}
