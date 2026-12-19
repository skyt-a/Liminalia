import { StateField, type EditorState, type Transaction } from "@codemirror/state";

const INPUT_IDLE_MS = 1000;

/** ユーザーの直接編集（キーボード入力・IME・ペースト・削除）によるトランザクションか判定する（診断更新や外部同期は除外）。 */
function isTextInput(tr: Transaction): boolean {
  return tr.docChanged && (tr.isUserEvent("input") || tr.isUserEvent("delete"));
}

export const lastTextInput = StateField.define<number>({
  create: () => 0,
  update: (last, tr) => isTextInput(tr) ? Date.now() : last,
});

/** テキスト入力中、ホバー表示対象が現在のカーソル行と異なる行であればツールチップを閉じ、同一行なら維持する。 */
export function hideOtherLineOnInput(tr: Transaction, pos: number): boolean | null {
  if (!isTextInput(tr)) return null;
  const mapped = tr.changes.mapPos(pos, -1);
  return tr.state.doc.lineAt(mapped).number !== tr.state.doc.lineAt(tr.state.selection.main.head).number;
}

/** 直近のキー入力行と異なる行にマウスカーソルが残っているだけでは、新しくホバーツールチップを開かないようにする。 */
export function allowHoverAt(state: EditorState, pos: number): boolean {
  const last = state.field(lastTextInput, false) ?? 0;
  return Date.now() - last >= INPUT_IDLE_MS || state.doc.lineAt(pos).number === state.doc.lineAt(state.selection.main.head).number;
}
