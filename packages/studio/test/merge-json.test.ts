import { describe, expect, it } from "vitest";
import { jsonConflictChunks, mergeJson, resolveJson, sameJson } from "../src/client/model/merge-json.ts";

/** 設定ファイルおよび翻訳 JSON の 3-way マージ処理（行ベースマージと同様の規則をプロパティ単位で適用）のテスト。 */

describe("JSON の三方向の合わせ直し", () => {
  it("違う項目の変更は両方取り込む（足す・外す・入れ子）", () => {
    const base = { text: { color: "#111111", size: 24 }, keys: { save: ["s"] }, menuBar: { position: "bottom" } };
    const ours = { text: { color: "#222222", size: 24 }, keys: { save: ["s"] }, menuBar: { position: "bottom" } };
    const theirs = { text: { color: "#111111", size: 28 }, keys: { save: ["s"], load: ["l"] } };
    const m = mergeJson(base, ours, theirs);
    expect(m.conflicts).toEqual([]);
    expect(m.value).toEqual({ text: { color: "#222222", size: 28 }, keys: { save: ["s"], load: ["l"] } });
  });

  it("同じ項目を違う値にしたら重なりとして返し、選んだ方にする", () => {
    const base = { lines: { a: { source: "あ", text: "" }, b: { source: "い", text: "" } } };
    const ours = { lines: { a: { source: "あ", text: "A" }, b: { source: "い", text: "B" } } };
    const theirs = { lines: { a: { source: "あ", text: "Ah" }, b: { source: "い", text: "" } } };
    const m = mergeJson(base, ours, theirs);
    expect(m.conflicts).toEqual([{ path: ["lines", "a", "text"], base: "", ours: "A", theirs: "Ah" }]);
    expect(resolveJson(m, ["ours"])).toEqual(ours);
    expect(resolveJson(m, ["theirs"])).toEqual({ lines: { a: { source: "あ", text: "Ah" }, b: { source: "い", text: "B" } } });
  });

  it("配列は丸ごと一つの項目。同じ変更は一つにし、外した側を選べば外す", () => {
    expect(mergeJson({ v: [1] }, { v: [1, 2] }, { v: [1, 2] })).toEqual({ value: { v: [1, 2] }, conflicts: [] });
    const m = mergeJson({ v: [1], w: 1 }, { v: [1, 2] }, { v: [3], w: 1 });
    expect(m.conflicts.map((c) => c.path)).toEqual([["v"]]);
    expect(resolveJson(m, ["theirs"])).toEqual({ v: [3] });
    const gone = mergeJson({ x: 1 }, { x: 2 }, {});
    expect(gone.conflicts).toEqual([{ path: ["x"], base: 1, ours: 2, theirs: undefined }]);
    expect(resolveJson(gone, ["theirs"])).toEqual({});
  });

  it("鍵の並びは比べない。重なりは欄に出す形にできる", () => {
    expect(sameJson({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    const m = mergeJson({ x: 1 }, { x: 2 }, {});
    expect(jsonConflictChunks(m.conflicts, (p) => `項目 ${p.join("/")}`, "（削除）")).toEqual({
      clean: false,
      chunks: [{ kind: "conflict", base: ["1"], ours: ["2"], theirs: ["（削除）"], label: "項目 x" }],
    });
  });
});
