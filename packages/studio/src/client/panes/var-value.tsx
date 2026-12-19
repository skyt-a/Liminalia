import { createSignal, flush, Show } from "solid-js";
import type { Value } from "@liminalia/runtime";
import { showValue } from "../dom.ts";
import { formatVarValue, parseVarInput } from "../model/stage-vars.ts";
import { S } from "../strings.ts";
import type { FactsVarEdit } from "../stage-vars-control.ts";
import { Icon } from "../ui/icon.tsx";

/**
 * 変数一覧行の値セル。プレビューのランタイムが稼働中（editable が true）であれば、クリックしてその場で値を書き換えられる（Enter または blur で確定、Escape でキャンセル）。
 * opened / closed で編集開始・終了を親（FactsView）へ通知し、編集中は親側の再描画を保留させる。
 */
export function VarValueCell(props: { path: string; value: Value; edit: FactsVarEdit | null; editable: boolean; opened(): void; closed(): void }) {
  const [editing, setEditing] = createSignal(false);
  let input: HTMLInputElement | undefined;
  let done = false;
  const text = () => showValue(props.value);
  const open = () => {
    done = false;
    props.opened();
    setEditing(true);
    // 入力欄の DOM 表示を flush してからフォーカスと全選択を行う
    flush();
    input?.focus();
    input?.select();
  };
  const finish = (commit: boolean) => {
    if (done || !input) return;
    done = true;
    const typed = input.value;
    // 編集モード解除、値変更、closed 通知を同一バッチで行い、要素アンマウントに伴う後続の blur は done フラグで無視する
    setEditing(false);
    const edit = props.edit;
    if (edit && commit && typed.trim() !== "" && typed !== formatVarValue(props.value)) edit.change(props.path, parseVarInput(typed, props.value), props.value);
    props.closed();
  };
  const keydown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  };
  return (
    <Show when={props.edit && props.editable} fallback={<span class="fact-var-value" title={props.edit ? S.stageVars.stillTitle : text()}>{text()}</span>}>
      <Show
        when={editing()}
        fallback={
          <button type="button" class="fact-var-value is-editable" title={S.stageVars.editTitle} onClick={open}>
            {text()}
          </button>
        }
      >
        <input ref={input} type="text" class="fact-var-input mono" value={formatVarValue(props.value)} aria-label={S.stageVars.input(props.path)} onKeyDown={keydown} onBlur={() => finish(true)} />
      </Show>
    </Show>
  );
}

/** プレビュー上で一時変更中であることを示すバッジ（クリックで変更前の元の値へ戻すリセットボタンを兼ねる）。 */
export function VarChangedMark(props: { path: string; value: Value; was: Value; edit: FactsVarEdit }) {
  return (
    <button type="button" class="fact-var-changed" title={S.stageVars.changedTitle(showValue(props.was))} aria-label={S.stageVars.revert} onClick={() => props.edit.change(props.path, props.was, props.value)}>
      {S.stageVars.changed}
      <Icon name="back" />
    </button>
  );
}
