import { describe, expect, it } from "vitest";
import { CORE_COMMANDS, createRegistry, parse } from "@liminalia/lang";
import { buildStoryMap, promisedTargets } from "../src/server/story-map.ts";
import { clipPath, layoutMap, nodeAt, NODE_H, NODE_W, pathBounds, savedToScreen, screenToSaved } from "../src/client/model/map-layout.ts";
import { fileAt } from "../src/client/map-view.tsx";

const registry = createRegistry(CORE_COMMANDS);
const build = (files: Record<string, string>, hooks = new Map()) =>
  buildStoryMap({
    scripts: new Map(Object.entries(files).map(([f, text]) => [f, { script: parse(text, f, { speakers: ["ユイ"] }), text }])),
    registry,
    entry: "a",
    hooks,
    data: () => undefined,
  });

describe("地図（台本から作る分岐の俯瞰）", () => {
  it("場面はファイルの頭とラベルごと。@jump・選択肢・@if の中の移り方と、次のラベルへの流れを矢印にする", () => {
    const map = build({
      a: ["ユイ「はじまり」", "# ask", "@choice", "  - 行く -> #go", "  - 戻る -> #ask", "@end", "# go", "@if game.x == 1", "@jump b", "@else", "@jump b#end", "@end", "# tail", "おわり"].join("\n"),
      b: ["# start", "　Bの頭", "# end", "@stop"].join("\n"),
    });
    expect(map.nodes.map((n) => n.id)).toEqual(["a", "a#ask", "a#go", "a#tail", "b#start", "b#end"]);
    expect(map.nodes.find((n) => n.id === "a")).toMatchObject({ pages: 1, text: "ユイ「はじまり」", anchor: 1 });
    expect(map.nodes.find((n) => n.id === "a#tail")?.ends).toBe("end");
    expect(map.nodes.find((n) => n.id === "b#end")?.ends).toBe("stop");
    const edges = map.edges.map((e) => `${e.from}>${e.to}:${e.kind}${e.label ? `「${e.label}」` : ""}${e.cond ? `[${e.cond}]` : ""}`);
    expect(edges).toEqual([
      "a>a#ask:next",
      "a#ask>a#go:choice「行く」",
      "a#ask>a#ask:choice「戻る」",
      // 先頭に本文のないファイルへのジャンプ先は、そのファイルの最初のラベルノードに解決される
      "a#go>b#start:jump[game.x == 1]",
      "a#go>b#end:jump[else]",
      // @if ブロックを抜けて後続へフォールスルーするため、次のラベルノードへのエッジも張られる
      "a#go>a#tail:next",
      "b#start>b#end:next",
    ]);
  });

  it("プラグインの命令が教える飛び先も矢印にし、かならず飛ぶ命令のあとは次へ流さず、止まるとも見ない", () => {
    const hooks = new Map([["pick", () => ({ targets: ["#x", "#y"], leaves: true })]]);
    const reg = createRegistry(CORE_COMMANDS, [{ name: "pick", summary: "", positional: [], params: {}, example: "" }]);
    const text = ["# menu", "@pick", "@stop", "# x", "　X", "# y", "　Y"].join("\n");
    const map = buildStoryMap({ scripts: new Map([["a", { script: parse(text, "a"), text }]]), registry: reg, entry: "a", hooks, data: () => undefined });
    expect(map.edges.filter((e) => e.from === "a#menu").map((e) => `${e.to}:${e.kind}:${e.label}`)).toEqual(["a#x:command:pick", "a#y:command:pick"]);
    expect(map.nodes.find((n) => n.id === "a#menu")?.ends).toBeUndefined();
  });

  it("プラグインの飛び先は、数で書いた引数も文字で受け取る（@pick room=3）", () => {
    const hooks = new Map([["pick", (a: Readonly<Record<string, string>>) => ({ targets: [`#r${a.room}`], leaves: true })]]);
    const reg = createRegistry(CORE_COMMANDS, [{ name: "pick", summary: "", positional: [], params: { room: { type: { kind: "number" }, doc: "" } }, example: "" }]);
    const text = ["# menu", "@pick room=3", "# r3", "　R"].join("\n");
    const map = buildStoryMap({ scripts: new Map([["a", { script: parse(text, "a"), text }]]), registry: reg, entry: "a", hooks, data: () => undefined });
    expect(map.edges.filter((e) => e.from === "a#menu").map((e) => `${e.to}:${e.kind}`)).toEqual(["a#r3:command"]);
  });

  it("promisedTargets は命令の行ごとに、教えた行き先をファイル付きで集める（@if の中も）", () => {
    const hooks = new Map([["pick", () => ({ targets: ["#x", "b#y", "#x"], leaves: true })]]);
    const reg = createRegistry(CORE_COMMANDS, [{ name: "pick", summary: "", positional: [], params: {}, example: "" }]);
    const text = ["@pick", "@if game.n == 1", "  @pick", "@end", "# x", "　X"].join("\n");
    const promised = promisedTargets({ scripts: new Map([["a", { script: parse(text, "a"), text }]]), registry: reg, hooks, data: () => undefined });
    expect([...promised]).toEqual([
      ["a:1", ["a#x", "b#y"]],
      ["a:3", ["a#x", "b#y"]],
    ]);
  });

  it("プレイを終える命令（ends）で終わる場面は終わりにし、次のラベルへ流さない", () => {
    const reg = createRegistry(CORE_COMMANDS, [{ name: "title-screen", summary: "", positional: [], params: { ending: { type: { kind: "string" }, doc: "" }, title: { type: { kind: "string" }, doc: "" } }, example: "", ends: true }]);
    const text = ["@choice", "  - 悪い -> #bad", "  - 良い -> #good", "  - 古い -> #old", "@end", "# bad", "　おしまい", '@title-screen ending=bad title="沈黙"', "# good", "　つづく", "@title-screen", "# old", "　前の書き方", '@title-screen ending="通り雨"'].join("\n");
    const map = buildStoryMap({ scripts: new Map([["a", { script: parse(text, "a"), text }]]), registry: reg, entry: "a", hooks: new Map(), data: () => undefined });
    // ending= の種別と title= からエンディング情報が設定され、旧形式の文字列指定は kind: "other" として扱われる
    expect(map.nodes.find((n) => n.id === "a#bad")).toMatchObject({ ends: "exit", endCommand: "title-screen", ending: { kind: "bad", title: "沈黙" } });
    expect(map.nodes.find((n) => n.id === "a#good")?.ending).toBeUndefined();
    expect(map.nodes.find((n) => n.id === "a#old")?.ending).toEqual({ kind: "other", title: "通り雨", legacy: "通り雨" });
    expect(map.edges.map((e) => `${e.from}>${e.to}:${e.kind}`)).toEqual(["a>a#bad:choice", "a>a#good:choice", "a>a#old:choice"]);
  });

  it("並べ方: 先の場面ほど下、戻る矢印は輪として右を回る。ファイルは物語の順に積む", () => {
    const map = build({
      a: ["　頭", "# ask", "@choice", "  - 行く -> b", "  - 調べる -> #look", "@end", "# look", "　調べた", "@jump #ask"].join("\n"),
      b: ["　B"].join("\n"),
    });
    const layout = layoutMap(map);
    const y = (id: string) => layout.nodes.get(id)!.y;
    expect(y("a")).toBeLessThan(y("a#ask"));
    expect(y("a#ask")).toBeLessThan(y("a#look"));
    expect(y("a#look")).toBeLessThan(y("b"));
    // 調査シーンから元の選択肢へ戻るエッジはバックエッジ（back: true）として判定される
    expect(layout.edges.filter((e) => e.back).map((e) => `${e.edge.from}>${e.edge.to}`)).toEqual(["a#look>a#ask"]);
    expect(layout.files.map((f) => f.file)).toEqual(["a", "b"]);
    expect(nodeAt(map, "a", 4)?.id).toBe("a#ask");
  });

  it("次のファイルに続く道を同じ軸に並べ、戻る分岐を脇へ置く", () => {
    const map = build({
      a: ["　頭", "# ask", "@choice", "  - 調べる -> #look", "  - 進む -> #go", "@end", "# look", "@jump #ask", "# go", "@jump b"].join("\n"),
      b: "　次のファイル",
    });
    const layout = layoutMap(map);
    const x = (id: string) => layout.nodes.get(id)!.x;
    expect(x("a")).toBe(x("a#ask"));
    expect(x("a")).toBe(x("a#go"));
    expect(x("a")).toBe(x("b"));
    expect(Math.abs(x("a#look") - x("a#go"))).toBeGreaterThanOrEqual(NODE_W);
    expect(layout.edges.find((e) => e.edge.to === "b")?.continuation).toBe(true);
  });

  it("何十段も飛び越す線はファイルの外側を通り、段の数だけ曲線を作らない", () => {
    const scenes = Array.from({ length: 60 }, (_, i) => `# s${i}\n　場面`);
    const map = build({ a: ["　頭", "@if game.skip", "@jump #last", "@end", ...scenes, "# last", "　最後"].join("\n") });
    const layout = layoutMap(map);
    const edge = layout.edges.find(({ edge }) => edge.from === "a" && edge.to === "a#last")!;
    expect(edge.back).toBe(false);
    expect(pathBounds(edge.d).x1).toBeGreaterThan(Math.max(...[...layout.nodes.values()].map((p) => p.x + NODE_W)));
    expect(edge.d.match(/C/g)!.length).toBeLessThan(12);
  });
});

describe("ファイルをまたぐフローチャート", () => {
  it("長い一本道は先頭から最後まで同じ縦軸を下に進む", () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) files[`f${String(i).padStart(2, "0")}`] = ["　頭", "# s1", "　一", "# s2", "　二", i < 29 ? `@jump f${String(i + 1).padStart(2, "0")}` : "@stop"].join("\n");
    const layout = layoutMap({ ...build(files), entry: "f00" });
    expect(layout.files.map((f) => f.file)).toEqual(Object.keys(files));
    expect(new Set([...layout.nodes.values()].map(({ x }) => x)).size).toBe(1);
    expect(layout.edges).toHaveLength(89);
    for (const { edge, back } of layout.edges) {
      expect(back).toBe(false);
      expect(layout.nodes.get(edge.from)!.y).toBeLessThan(layout.nodes.get(edge.to)!.y);
    }
    const f = layout.files[5]!;
    expect(fileAt(layout, f.y + f.height)).toBe(f.file);
    expect(fileAt(layout, 0)).toBe("f00");
  });

  it("分岐を飛ばして先に到達できる合流先も、両方の分岐より下に置く", () => {
    const map = build({
      a: ["@choice", "  - 近道 -> c", "  - 寄り道 -> b", "@end"].join("\n"),
      b: "@jump c",
      c: "　合流",
      draft: "@jump a",
    });
    const layout = layoutMap(map);
    expect(layout.files.map((f) => f.file)).toEqual(["a", "b", "c", "draft"]);
    expect(layout.edges.filter(({ back }) => back).map(({ edge }) => edge.from)).toEqual(["draft"]);
    // 保存用の旧座標系に換算すると、並び順変更前の順序（合流先ノードが先）の位置関係になる
    const oldC = screenToSaved(layout, "c", layout.nodes.get("c")!).y;
    const oldB = screenToSaved(layout, "b", layout.nodes.get("b")!).y;
    expect(oldC).toBeLessThan(oldB);
  });

  it("ファイルをまたぐ輪は入口から始め、戻りの線をカードの右へ回す", () => {
    const map = build({ a: "@jump b", b: "@jump c", c: "@jump a" });
    const layout = layoutMap(map);
    expect(layout.files.map((f) => f.file)).toEqual(["a", "b", "c"]);
    const back = layout.edges.filter((e) => e.back);
    expect(back.map(({ edge }) => [edge.from, edge.to])).toEqual([["c", "a"]]);
    expect(pathBounds(back[0]!.d).x1).toBeGreaterThan(layout.files[0]!.x + layout.files[0]!.width);
  });
});

describe("動かした位置を保存する座標（前の並べ方の px）と、画面の座標の換算", () => {
  // 分岐、2 段またぎのエッジ、ループバックエッジ、および物語順と幅優先順が異なるファイル構成を含むテストデータ
  const files = {
    a: ["　頭", "# ask", "@choice", "  - 調べる -> #look", "  - 進む -> #go", "  - 急ぐ -> #last", "@end", "# look", "　調べた", "@jump #ask", "# go", "　進んだ", "# mid", "　途中", "# last", "@choice", "  - 寄り道 -> c", "  - まっすぐ -> b", "@end"].join("\n"),
    b: ["　B の頭", "# b2", "@jump c"].join("\n"),
    c: ["　合流", "# c2", "@choice", "  - 右 -> #r", "  - 左 -> #l", "@end", "# r", "@jump #end", "# l", "@jump #end", "# end", "@stop"].join("\n"),
    draft: ["　下書き", "@jump a"].join("\n"),
  };
  // 旧レイアウト定数（カード 184×150、段間隔 210px: main 012366b4 の map-layout.ts）での自動配置を保存座標形式で記録した期待値
  const before: Record<string, { x: number; y: number }> = {
    a: { x: 268, y: 74 }, "a#ask": { x: 268, y: 284 }, "a#look": { x: 48, y: 494 }, "a#go": { x: 268, y: 494 }, "a#mid": { x: 268, y: 704 }, "a#last": { x: 268, y: 914 },
    b: { x: 268, y: 1988 }, "b#b2": { x: 268, y: 2198 },
    c: { x: 268, y: 1136 }, "c#c2": { x: 268, y: 1346 }, "c#r": { x: 268, y: 1556 }, "c#l": { x: 488, y: 1556 }, "c#end": { x: 268, y: 1766 },
    draft: { x: 268, y: 2420 },
  };
  const layout = layoutMap(build(files));
  const fileOf = (id: string) => layout.nodes.get(id)!.node.file;

  it("段の間は 46、列の間は 28（画面案「フローチャート」）", () => {
    const at = (id: string) => layout.nodes.get(id)!;
    expect(at("a#ask").y - at("a").y).toBe(NODE_H + 46);
    expect(at("c#l").x - at("c#r").x).toBe(NODE_W + 28);
  });

  it("前の版が自動で並べた位置を保存した値は、いまの自動の並びに重なる", () => {
    expect([...layout.nodes.keys()].sort()).toEqual(Object.keys(before).sort());
    for (const [id, saved] of Object.entries(before)) {
      const auto = layout.nodes.get(id)!;
      const shown = savedToScreen(layout, fileOf(id), saved);
      expect(Math.abs(shown.x - auto.x), id).toBeLessThanOrEqual(0.1);
      expect(shown.y, id).toBe(auto.y);
      // 現在の自動配置座標を保存座標へ逆変換すると旧バージョンの配置座標と一致する（旧バージョンで開いても同じ位置関係を保つ）
      expect(screenToSaved(layout, fileOf(id), auto), id).toEqual(saved);
    }
  });

  it("保存した値を画面の位置に直し、動かさずに保存する座標へ戻すと、同じ値になる", () => {
    for (const file of ["a", "b", "c", "draft"]) {
      for (let x = -40; x <= 2400; x += 7) {
        for (let y = -300; y <= 4000; y += 13) {
          const back = screenToSaved(layout, file, savedToScreen(layout, file, { x, y }));
          if (back.x !== x || back.y !== y) throw new Error(`${file} (${x}, ${y}) → (${back.x}, ${back.y})`);
        }
      }
    }
  });

  it("保存する座標は整数。画面で落とした所とは、開き直しても 1px も違わない", () => {
    for (const p of [{ x: 0, y: 0 }, { x: 137, y: 911 }, { x: 640, y: 1203 }, { x: 1201, y: 77 }]) {
      const saved = screenToSaved(layout, "c", p);
      expect(Number.isInteger(saved.x) && Number.isInteger(saved.y)).toBe(true);
      const shown = savedToScreen(layout, "c", saved);
      expect(Math.abs(shown.x - p.x)).toBeLessThan(1);
      expect(Math.abs(shown.y - p.y)).toBeLessThan(1);
    }
  });

  it("前の版で一列右、一段下へ動かしたカードは、いまの並びでも一列右、一段下に出る", () => {
    const from = layout.nodes.get("c#c2")!;
    const moved = savedToScreen(layout, "c", { x: before["c#c2"]!.x + 220, y: before["c#c2"]!.y + 210 });
    expect(moved.x - from.x).toBeCloseTo(NODE_W + 28, 1);
    expect(moved.y - from.y).toBe(NODE_H + 46);
    expect(moved.y).toBe(layout.nodes.get("c#l")!.y);
    expect(Math.abs(moved.x - layout.nodes.get("c#l")!.x)).toBeLessThanOrEqual(0.1);
  });
});

describe("pathBounds", () => {
  it("線の座標と制御点をすべて包む", () => {
    expect(pathBounds("M10,20 C10,5.5 300,-40 280,90")).toEqual({ x0: 10, y0: -40, x1: 300, y1: 90 });
  });
});

describe("clipPath", () => {
  const long = "M0,0 C100,0 100,100000 0,100000";
  const view = { x0: 0, y0: 50000, x1: 200, y1: 51000 };
  it("範囲にかかる部分だけを、もとの曲線の上で返す", () => {
    const d = clipPath(long, view)!;
    const pts = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
    expect(d.length).toBeLessThan(400);
    expect(Math.min(...pts.map((p) => p.y))).toBeLessThan(50000);
    expect(Math.max(...pts.map((p) => p.y))).toBeGreaterThan(51000);
    expect(Math.min(...pts.map((p) => p.y))).toBeGreaterThan(48000);
    // ベジェ曲線 y = 3·1e5·t²(1-t) + 1e5·t³ より、中央 t = 0.5 付近で x = 75, y = 50000 を通る
    const first = pts[0]!;
    expect(first.x).toBeGreaterThan(70);
    expect(first.x).toBeLessThan(76);
  });
  it("かからなければ null、ほかの形はそのまま", () => {
    expect(clipPath(long, { x0: 500, y0: 0, x1: 900, y1: 100000 })).toBeNull();
    expect(clipPath("M0,0 L10,10", view)).toBe("M0,0 L10,10");
  });
});
