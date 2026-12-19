import { describe, expect, it } from "vitest";
import type { Flow, FlowScene } from "@liminalia/lang";
import { sceneProgress } from "../src/system/flowchart.ts";

function scene(id: string, line = 0): FlowScene {
  return { id, title: "", pages: line ? 1 : 0, nodes: [], anchor: line ? { file: "a", line } : null };
}

describe("本文のない場面の到達判定", () => {
  it("連鎖・循環・合流を一度ずつ調べ、未読の本文を越えず、無関係な場面のセーブを読まない", () => {
    const a = scene("a"), b = scene("b"), c = scene("c", 1), d = scene("d", 2), e = scene("e");
    const flow: Flow = {
      entry: "a", pages: {}, scenes: [a, b, c, d, e, scene("unrelated")],
      links: [{ from: "a", to: "b" }, { from: "b", to: "a" }, { from: "a", to: "c" }, { from: "c", to: "d" }, { from: "e", to: "d" }, { from: "e", to: "b" }],
    };
    const reads: string[] = [];
    const r = sceneProgress(flow, [a, e], (id) => (reads.push(id), id === "d"), () => false);
    expect(r.reached).toEqual(new Set(["d", "e"]));
    expect(r.saved).toEqual(new Set(["d"]));
    expect(reads.sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(sceneProgress(flow, [a], () => false, (anchor) => anchor.line === 1).reached).toEqual(new Set(["a", "b", "c"]));
  });

  it("深い連鎖でも各場面の読み込みは一度で終わる", () => {
    const scenes = Array.from({ length: 16000 }, (_, i) => scene(String(i)));
    const flow: Flow = { entry: "0", pages: {}, scenes, links: scenes.slice(1).map(({ id }, i) => ({ from: String(i), to: id })) };
    let count = 0;
    const r = sceneProgress(flow, scenes, (id) => (++count, id === "15999"), () => false);
    expect(count).toBe(scenes.length);
    expect(r.reached.size).toBe(scenes.length);
  });
});
