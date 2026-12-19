import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { gutterLineClass } from "@codemirror/view";
import { buildInactiveSelection, buildSelectedGutter, clampPinnedLines, inactiveSelectionExtensions, selectedLineSpan, setPinnedLines } from "../src/client/editor/inactive-selection.ts";

describe("非フォーカス時のコード選択表示（inactive-selection）", () => {
  const doc = ["line 1", "line 2", "line 3", "line 4", "line 5"].join("\n");

  it("行をまたぐ選択の行範囲を求める（終端が行頭ならその行を含めない）", () => {
    const state = EditorState.create({ doc });
    const l2 = state.doc.line(2);
    const l4 = state.doc.line(4);
    expect(selectedLineSpan(state.doc, EditorSelection.range(l2.from, l4.to))).toEqual({ from: 2, to: 4 });
    // 4 行目の行頭（カラム 0）まで選択した場合は 2〜3 行目として扱う
    expect(selectedLineSpan(state.doc, EditorSelection.range(l2.from, l4.from))).toEqual({ from: 2, to: 3 });
    // 空選択は null
    expect(selectedLineSpan(state.doc, EditorSelection.cursor(l2.from))).toBeNull();
  });

  it("フォーカス中は装飾を出さず、非フォーカス時だけ選択行と選択文字を装飾する", () => {
    const l2 = EditorState.create({ doc }).doc.line(2);
    const l4 = EditorState.create({ doc }).doc.line(4);
    const state = EditorState.create({ doc, selection: EditorSelection.range(l2.from + 2, l4.to - 1) });

    expect(buildInactiveSelection(state, true).size).toBe(0);

    const decos = buildInactiveSelection(state, false);
    const lines: number[] = [];
    const marks: [number, number][] = [];
    decos.between(0, state.doc.length, (from, to, value) => {
      if (value.spec.class === "cm-selected-line") lines.push(state.doc.lineAt(from).number);
      if (value.spec.class === "cm-inactive-selection") marks.push([from, to]);
    });
    expect(lines).toEqual([2, 3, 4]);
    expect(marks).toEqual([[l2.from + 2, l4.to - 1]]);

    const gutterLines: number[] = [];
    buildSelectedGutter(state).between(0, state.doc.length, (from) => {
      gutterLines.push(state.doc.lineAt(from).number);
    });
    expect(gutterLines).toEqual([2, 3, 4]);
  });

  it("固定した参照の行は、別の範囲を選び直しても行番号の印に残る", () => {
    let state = EditorState.create({ doc, extensions: inactiveSelectionExtensions() });
    state = state.update({ effects: setPinnedLines.of([{ from: 1, to: 2 }]) }).state;
    const l4 = state.doc.line(4);
    state = state.update({ selection: EditorSelection.range(l4.from, l4.to) }).state;
    const marked: number[] = [];
    for (const set of state.facet(gutterLineClass)) set.between(0, state.doc.length, (from) => void marked.push(state.doc.lineAt(from).number));
    expect([...new Set(marked)].sort()).toEqual([1, 2, 4]);
  });

  it("固定した参照の行は、文書の外を捨てる", () => {
    const state = EditorState.create({ doc });
    expect(clampPinnedLines(state.doc, [{ from: 4, to: 9 }, { from: 8, to: 9 }])).toEqual([{ from: 4, to: 5 }]);
  });
});
