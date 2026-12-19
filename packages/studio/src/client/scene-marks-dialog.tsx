import { createSignal, For } from "solid-js";
import type { JSX } from "@solidjs/web";
import { SCENE_COLORS, SCENE_STATUSES, type SceneColor, type SceneMark, type SceneStatus } from "../protocol.ts";
import { closeOnOutside, openDialog } from "./confirm-dialog.tsx";
import { parseTags } from "./model/scene-marks.ts";
import { S } from "./strings.ts";

/**
 * シーンのタグ・カラー・ステータスを編集するダイアログ（シーン一覧やフローチャートカードのメニューから開く）。
 * 保存時は新しい SceneMark（設定が空なら null）、キャンセル・Esc・外側クリック時は undefined を返す。known は入力補完用の既存タグ一覧。
 */
export function editSceneMark(title: string, current: SceneMark | undefined, known: readonly string[]): Promise<SceneMark | null | undefined> {
  return openDialog<SceneMark | null | undefined>((answer, cancel) => <SceneMarksDialog title={title} current={current} known={known} answer={answer} cancel={cancel} />, {
    fallback: undefined,
    focus: (d) => d.querySelector<HTMLInputElement>(".scene-mark-tags"),
  });
}

export function SceneMarksDialog(props: { title: string; current: SceneMark | undefined; known: readonly string[]; answer(mark: SceneMark | null): void; cancel(): void }) {
  const M = S.sceneMarks;
  const [status, setStatus] = createSignal<SceneStatus | null>(() => props.current?.status ?? null);
  const [color, setColor] = createSignal<SceneColor | null>(() => props.current?.color ?? null);
  const listId = `scene-tags-${Math.random().toString(36).slice(2)}`;
  let tags!: HTMLInputElement;
  const save = () => {
    const list = parseTags(tags.value);
    const s = status();
    const c = color();
    const mark: SceneMark = { ...(s ? { status: s } : {}), ...(c ? { color: c } : {}), ...(list.length > 0 ? { tags: list } : {}) };
    props.answer(mark.status || mark.color || mark.tags ? mark : null);
  };
  const row = (label: string, control: JSX.Element) => (
    <div class="scene-mark-row">
      <span class="scene-mark-label">{label}</span>
      {control}
    </div>
  );
  return (
    <dialog class="dialog scene-marks" aria-label={M.title(props.title)} onMouseDown={closeOnOutside}>
      <h3>{M.title(props.title)}</h3>
      {row(
        M.status,
        <span class="segmented scene-mark-status" role="radiogroup" aria-label={M.status}>
          <For each={[null, ...SCENE_STATUSES]}>
            {(s) => (
              <button type="button" class="seg" role="radio" data-value={s ?? ""} aria-checked={s === status() ? "true" : "false"} onClick={() => void setStatus(s)}>
                {s ? M.statuses[s]! : M.none}
              </button>
            )}
          </For>
        </span>,
      )}
      {row(
        M.color,
        <span class="scene-mark-colors" role="radiogroup" aria-label={M.color}>
          <For each={[null, ...SCENE_COLORS]}>
            {(c) => (
              <button
                type="button"
                class={["scene-swatch", c ? `is-mark-${c}` : "is-none"]}
                role="radio"
                title={c ? M.colors[c]! : M.none}
                aria-label={c ? M.colors[c]! : M.none}
                data-value={c ?? ""}
                aria-checked={c === color() ? "true" : "false"}
                onClick={() => void setColor(c)}
              />
            )}
          </For>
        </span>,
      )}
      {row(
        M.tags,
        // 再描画で入力途中の文字列が巻き戻らないよう、初期値はバインディングではなく ref で一度だけ設定する
        <input
          ref={(el) => {
            tags = el;
            el.value = (props.current?.tags ?? []).join("、");
          }}
          type="text"
          class="scene-mark-tags"
          aria-label={M.tags}
          list={listId}
          spellcheck="false"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              save();
            }
          }}
        />,
      )}
      <datalist id={listId}>
        <For each={props.known}>{(t) => <option value={t} />}</For>
      </datalist>
      <footer>
        <button type="button" class="ghost" onClick={() => props.cancel()}>
          {S.confirm.cancel}
        </button>
        <button type="button" class="primary" onClick={save}>
          {M.save}
        </button>
      </footer>
    </dialog>
  );
}
