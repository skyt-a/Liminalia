import type { EditorState } from "@codemirror/state";

/**
 * 現在の基準カーソル行番号を返す。下方向への範囲選択で選択終端が次行の行頭にある場合（トリプルクリックや行番号クリックでの行選択時）は、
 * 実際に選択されている最終行を返す（終端オフセットの行をそのまま返すと1行先になってしまうため）。
 */
export function caretLine(state: EditorState): number {
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  return sel.head > sel.anchor && sel.head === line.from && line.number > 1 ? line.number - 1 : line.number;
}
