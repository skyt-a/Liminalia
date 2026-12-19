import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { reactionExtensions, reactionMarks, reactionsAt, setReactionMarks, type ReactionMark } from "../src/client/editor/reactions.tsx";

/** AI テストプレイの反応マーカー（コード表示の行番号ガター横に表示されるバッジ、editor/reactions.tsx）の行追従テスト。 */
describe("シナリオの反応の印の欄", () => {
  const doc = ["# a", "　一行目。", "アカリ「二行目」", "　三行目。"].join("\n");
  const mark = (line: number, ids: string[], text = "違"): ReactionMark => ({ line, ids, kinds: ["odd"], text, tone: "warn", title: "違和感 1 件" });
  const create = () => EditorState.create({ doc, extensions: reactionExtensions(() => {}) });
  const wide = (state: EditorState) => state.facet(EditorView.editorAttributes).some((a) => typeof a === "object" && a.class === "cm-has-reactions");

  it("置いた印は、上に行を足すと同じ行に付いたまま動き、その行の反応の鍵を引ける", () => {
    let state = create().update({ effects: setReactionMarks.of([mark(2, ["r1"]), mark(4, ["r2", "r3"], "2")]) }).state;
    expect(reactionMarks(state).map((m) => [m.line, m.ids, m.text])).toEqual([
      [2, ["r1"], "違"],
      [4, ["r2", "r3"], "2"],
    ]);
    expect(reactionsAt(state, 4)).toEqual(["r2", "r3"]);
    expect(reactionsAt(state, 3)).toEqual([]);
    // 2 行目の本文の直前にコマンド行を 1 行挿入すると、マーカー位置も 1 行下へ追従する
    state = state.update({ changes: { from: state.doc.line(2).from, insert: "@bg sky.png\n" } }).state;
    expect(reactionMarks(state).map((m) => m.line)).toEqual([3, 5]);
    expect(reactionsAt(state, 3)).toEqual(["r1"]);
    expect(reactionsAt(state, 2)).toEqual([]);
  });

  it("行の頭で改行しても、行の頭に字を打っても、印はその行の中身の頭に付いたまま", () => {
    let state = create().update({ effects: setReactionMarks.of([mark(3, ["r1"])]) }).state;
    // 3 行目の行頭で改行すると本文が 4 行目へ下がり、マーカーも 4 行目に追従する
    state = state.update({ changes: { from: state.doc.line(3).from, insert: "\n" } }).state;
    expect(reactionMarks(state).map((m) => m.line)).toEqual([4]);
    expect(reactionsAt(state, 4)).toEqual(["r1"]);
    // 行頭に文字を挿入してもマーカーはその行の先頭に留まる
    state = state.update({ changes: { from: state.doc.line(4).from, insert: "ハル" } }).state;
    expect(reactionsAt(state, 4)).toEqual(["r1"]);
    expect(state.doc.line(4).text).toBe("ハルアカリ「二行目」");
  });

  it("反応の行を行ごと消すと印も消え、前の行を消すと印は中身と一緒に上がる", () => {
    let state = create().update({ effects: setReactionMarks.of([mark(2, ["r1"]), mark(3, ["r2"])]) }).state;
    // 2 行目を行ごと削除するとその行のマーカーは消え、後続行のマーカーが繰り上がる
    state = state.update({ changes: { from: state.doc.line(2).from, to: state.doc.line(3).from } }).state;
    expect(reactionMarks(state).map((m) => [m.line, m.ids])).toEqual([[2, ["r2"]]]);
    expect(reactionsAt(state, 2)).toEqual(["r2"]);
  });

  it("行の頭で前の行とつなぐと、印はつないだ行へ。同じ行に二つ残ったときは、まとめずに並べ、その行の鍵は両方", () => {
    let state = create().update({ effects: setReactionMarks.of([mark(2, ["r1"]), mark(3, ["r2"])]) }).state;
    // 3 行目の行頭で直前の改行を削除して 2 行目と結合すると、両方のマーカーが同一行に並び ID も両方返される
    const at = state.doc.line(3).from;
    state = state.update({ changes: { from: at - 1, to: at } }).state;
    expect(reactionMarks(state).map((m) => [m.line, m.ids])).toEqual([
      [2, ["r1"]],
      [2, ["r2"]],
    ]);
    expect(reactionsAt(state, 2)).toEqual(["r1", "r2"]);
  });

  it("置き直すと前の印は消え、文書に無い行の印は置かない。印のある間だけ欄の幅を取る", () => {
    let state = create();
    expect(wide(state)).toBe(false);
    state = state.update({ effects: setReactionMarks.of([mark(2, ["r1"])]) }).state;
    expect(wide(state)).toBe(true);
    state = state.update({ effects: setReactionMarks.of([mark(3, ["r2"]), mark(9, ["r9"]), mark(0, ["r0"])]) }).state;
    expect(reactionMarks(state).map((m) => [m.line, m.ids])).toEqual([[3, ["r2"]]]);
    expect(reactionsAt(state, 2)).toEqual([]);
    expect(reactionsAt(state, 99)).toEqual([]);
    state = state.update({ effects: setReactionMarks.of([]) }).state;
    expect(reactionMarks(state)).toEqual([]);
    expect(wide(state)).toBe(false);
  });
});
