import { describe, expect, it } from "vitest";
import { applyFix, check, CORE_COMMANDS, createRegistry, parse } from "../src/index.ts";

/** Quick Fix 適用（fix.ts の applyFix）のテスト。診断の column が指す出現箇所のみを置換し、同一行内の別箇所にある同一文字列は書き換えない。 */

const registry = createRegistry(CORE_COMMANDS);
/** 1 行を静的チェックし、指定 code の各診断の fix を column 順に 1 件ずつ個別適用した結果配列を返す。 */
const fixedEach = (line: string, code: string): string[] =>
  check(parse(line, "a", { speakers: ["アカリ"] }), { registry })
    .filter((d) => d.code === code && d.fix)
    .sort((a, b) => (a.column ?? 0) - (b.column ?? 0))
    .map((d) => {
      const r = applyFix(line, d.fix!, d.column);
      return r && !r.remove ? r.text : "";
    });

describe("applyFix", () => {
  it("頭に空白のある find（\" 1s\"）も、桁の指す引数に当てる。後ろの命令の同じ字面には当てない", () => {
    expect(fixedEach("地の文{@chara-hide アカリ 1s}と{@chara-hide アカリ 1s}です。", "too-many-positional")).toEqual([
      "地の文{@chara-hide アカリ}と{@chara-hide アカリ 1s}です。",
      "地の文{@chara-hide アカリ 1s}と{@chara-hide アカリ}です。",
    ]);
  });

  it("前の名前（fade=）は名前だけを置き換え、値の字面は書いたまま（式の中の空白も）", () => {
    expect(fixedEach("地の文{@chara-hide アカリ fade=( 1000 )}と{@chara-hide アカリ fade=( 1000 )}", "renamed-param")).toEqual([
      "地の文{@chara-hide アカリ time=( 1000 )}と{@chara-hide アカリ fade=( 1000 )}",
      "地の文{@chara-hide アカリ fade=( 1000 )}と{@chara-hide アカリ time=( 1000 )}",
    ]);
  });

  it("台詞と半角の字下げの行の中の {@…} も、行の桁で指す", () => {
    expect(fixedEach("アカリ「声{@chara-hide アカリ fade=1s}と{@chara-hide アカリ fade=1s}」", "renamed-param")[1]).toBe("アカリ「声{@chara-hide アカリ fade=1s}と{@chara-hide アカリ time=1s}」");
    expect(fixedEach("    地の文{@bgg x}と{@bgg x}", "unknown-command")).toEqual(["    地の文{@bg x}と{@bgg x}", "    地の文{@bgg x}と{@bg x}"]);
  });

  it("名前なしの時間と前の名前の値の誤り（bad-value）は、書いた字面に当て、文も書いた名前で言う（L7）", () => {
    expect(fixedEach("@chara-hide-all 300", "bad-value")).toEqual(["@chara-hide-all 300ms"]);
    expect(fixedEach("@chara-hide アカリ fade=300", "bad-value")).toEqual(["@chara-hide アカリ fade=300ms"]);
    const [d] = check(parse("@chara-hide アカリ fade=300", "a"), { registry }).filter((x) => x.code === "bad-value");
    expect(d!.message).toMatch(/^fade: /);
  });

  it("桁の指す所に find が無ければ、行のほかの所へは当てない（書いたあとに変わった行）", () => {
    const fix = { kind: "replace" as const, find: "fade=", with: "time=" };
    expect(applyFix("{@flash fade=1s}と{@bg x time=1s}", fix, 25)).toBeNull();
    // column 未指定の fix は行内の最初の出現箇所に適用される
    expect(applyFix("{@flash fade=1s}と{@bg x fade=1s}", fix)).toMatchObject({ at: 8 });
  });
});
