import { describe, expect, it } from "vitest";
import { unreachedItems, variantItems } from "../src/client/model/agent-suggest.ts";

/** 新規依頼画面の自動提案（未到達行の範囲集約・表記ゆれ候補の整形）ロジックの単体テスト。 */
describe("未到達の行", () => {
  it("続く行は範囲にまとめ、ファイルごとに行の番号の順に出す。件数は行の数", () => {
    const r = unreachedItems(
      [
        { file: "start", unreached: [50, 40, 41, 42, 7] },
        { file: "epilogue", unreached: [3] },
      ],
      8,
    );
    expect(r.count).toBe(6);
    expect(r.items).toEqual(["start.lim:7", "start.lim:40〜42", "start.lim:50", "epilogue.lim:3"]);
  });

  it("通らない行が無いファイルは出さない。どれも無ければ件数 0", () => {
    expect(unreachedItems([{ file: "start", unreached: [] }], 8)).toEqual({ count: 0, items: [] });
    expect(unreachedItems([], 8)).toEqual({ count: 0, items: [] });
  });

  it("一行ずつの数は上限まで（件数は全部の行の数のまま）", () => {
    const r = unreachedItems([{ file: "start", unreached: [1, 3, 5, 7, 9, 11] }], 3);
    expect(r.items).toEqual(["start.lim:1", "start.lim:3", "start.lim:5"]);
    expect(r.count).toBe(6);
  });
});

describe("表記ゆれの候補", () => {
  it("形を「」でつなぎ、使われた数を添える。多い順のまま", () => {
    expect(
      variantItems(
        [
          { label: "灯り／明かり", forms: [{ label: "灯り", count: 12 }, { label: "明かり", count: 3 }] },
          { label: "…／...", forms: [{ label: "……", count: 40 }, { label: "...", count: 1 }] },
        ],
        8,
      ),
    ).toEqual(["「灯り」12、「明かり」3", "「……」40、「...」1"]);
  });

  it("一行ずつの数は上限まで", () => {
    const groups = [1, 2, 3].map((n) => ({ label: `g${n}`, forms: [{ label: `a${n}`, count: 2 }, { label: `b${n}`, count: 1 }] }));
    expect(variantItems(groups, 2)).toHaveLength(2);
  });
});
