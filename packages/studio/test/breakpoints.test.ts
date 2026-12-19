import { describe, expect, it } from "vitest";
import { placeBreakpoints, relinkBreakpoints, storeBreakpoint } from "../src/client/model/breakpoints.ts";

describe("ブレークポイントを行の中身で覚える", () => {
  const doc = ["# a", "@set game.n = 1", "　本文。", "@set game.n = 2"];

  it("行が動いても同じ中身の行を探し、無ければ似ている行、それも無ければ見つからないとする", () => {
    const marks = [storeBreakpoint("a", 2, doc[1]!, "game.x"), storeBreakpoint("a", 4, doc[3]!), storeBreakpoint("a", 3, "まったく別の行")];
    const moved = ["// 足した", ...doc.slice(0, 3), "@set game.n = 22"];
    const r = placeBreakpoints(marks, moved);
    expect(r.placed.map((m) => [m.line, m.cond])).toEqual([
      [3, "game.x"],
      [5, undefined],
    ]);
    expect(r.placed[1]!.text).toBe("@set game.n = 22");
    expect(r.lost.map((m) => m.text)).toEqual(["まったく別の行"]);
  });

  it("付け外しのあとも、同じ中身の行の条件を引き継ぐ", () => {
    const before = [storeBreakpoint("a", 2, doc[1]!, "game.x > 1")];
    const shifted = ["// 足した", ...doc];
    expect(relinkBreakpoints("a", before, [3, 5], shifted).map((m) => [m.line, m.cond])).toEqual([
      [3, "game.x > 1"],
      [5, undefined],
    ]);
  });
});
