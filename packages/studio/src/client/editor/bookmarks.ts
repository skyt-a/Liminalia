import { RangeSet, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

/**
 * エディタ行のブックマーク管理（一覧からジャンプ可能）。マーカーを行頭オフセットに保持するため、上方で行が挿入・削除されても同じ行に追従する
 * （`breakpoints.tsx` と同じ保持方式）。該当行の左端にカラーバーを表示する。
 */

const toggleBookmark = StateEffect.define<number>();
/** ファイル内のブックマーク行リストを一括置換する `StateEffect`。 */
export const setBookmarks = StateEffect.define<readonly number[]>();

const mark = Decoration.line({ class: "cm-bookmarked" });

const bookmarkField = StateField.define<DecorationSet>({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(toggleBookmark)) {
        let has = false;
        next.between(e.value, e.value, (from) => {
          if (from === e.value) has = true;
        });
        next = has ? next.update({ filter: (from) => from !== e.value }) : next.update({ add: [mark.range(e.value)] });
      } else if (e.is(setBookmarks)) {
        const doc = tr.state.doc;
        const lines = [...new Set(e.value)].filter((l) => l >= 1 && l <= doc.lines).sort((a, b) => a - b);
        next = RangeSet.of(lines.map((l) => mark.range(doc.line(l).from)));
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** 現在設定されているブックマーク行番号の重複なし昇順リストを返す。 */
export function bookmarkLines(state: EditorState): number[] {
  const set = state.field(bookmarkField, false);
  if (!set) return [];
  const out = new Set<number>();
  for (let it = set.iter(); it.value; it.next()) out.add(state.doc.lineAt(it.from).number);
  return [...out].sort((a, b) => a - b);
}

/** 指定行のブックマークをトグルする。 */
export function toggleBookmarkAt(view: EditorView, line: number): void {
  view.dispatch({ effects: toggleBookmark.of(view.state.doc.line(line).from) });
}

/** ブックマーク装飾・ガター拡張と、トグルおよび行移動で一覧が変化した際の `onChange` 通知を構成する。 */
export function bookmarkExtensions(onChange: (lines: number[]) => void): Extension {
  return [
    bookmarkField,
    EditorView.updateListener.of((u) => {
      if (u.state.field(bookmarkField) !== u.startState.field(bookmarkField)) {
        const before = bookmarkLines(u.startState);
        const after = bookmarkLines(u.state);
        if (before.join(",") !== after.join(",")) onChange(after);
      }
    }),
  ];
}

/** `cursor` 行より後ろ（`dir = 1`）または前（`dir = -1`）の次のブックマーク行番号を返す（末尾・先頭で循環し、0件なら `null`）。 */
export function nextBookmark(lines: readonly number[], cursor: number, dir: 1 | -1): number | null {
  if (lines.length === 0) return null;
  if (dir > 0) return lines.find((l) => l > cursor) ?? lines[0]!;
  return [...lines].reverse().find((l) => l < cursor) ?? lines.at(-1)!;
}
