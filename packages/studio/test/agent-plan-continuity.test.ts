import { describe, expect, it } from "vitest";
import { buildStoryMap, parse } from "@liminalia/lang";
import { checkPlanContinuity } from "../src/server/plan/continuity.ts";

const ws = {
  commands: new Map(),
  readVariables: () => ({ "game.known": 1 }),
  parseText: (file: string, text: string) => parse(text, file),
  storyMapOf(texts: ReadonlyMap<string, string>) {
    const scripts = new Map([...texts].map(([file, text]) => [file, { text, script: parse(text, file) }]));
    return buildStoryMap({ scripts, registry: this.commands, entry: "a", hooks: new Map(), data: () => undefined });
  },
};
const jobs = ["a", "b"].map((file) => ({ title: file, prompt: file, scope: { file } }));
const first = "# enter\n@bg day.png\n@bgm town.wav\n@chara A smile at=left\n@set game.seen = true\n@jump b#next";
const second = "# next\n@if game.seen\n　続き。\n@end\n@jump #end\n# end\n　終わり。";
const base = new Map([["story/a.lim", first], ["story/b.lim", second]]);

describe("計画の統合後のシーン間チェック", () => {
  it("別ファイルに渡す背景、BGM と立ち絵の変更、未設定の変数と存在しないラベルを示す", () => {
    const changes = new Map([
      ["story/a.lim", first.replace("day.png", "night.png").replace("town.wav", "sea.wav").replace("smile", "sad")],
      ["story/b.lim", second.replace("game.seen", "game.sen").replace("@jump #end", "@jump #missing")],
    ]);
    const issues = checkPlanContinuity(ws, "story", base, changes, jobs);
    expect(issues).toContainEqual({ kind: "variable", file: "b", line: 2, name: "game.sen" });
    expect(issues).toContainEqual({ kind: "label", file: "b", line: 5, name: "b#missing" });
    expect(issues.find((i) => i.kind === "stage")).toMatchObject({
      name: "b#next", line: 6, before: expect.stringMatching(/day.png.*town.wav.*smile/), after: expect.stringMatching(/night.png.*sea.wav.*sad/),
    });
  });

  it("初期値、元からの指摘、本文だけの変更は対象外。代入の削除は検出する", () => {
    const before = new Map(base).set("story/b.lim", second + "\n@if game.unknown\n@end");
    expect(checkPlanContinuity(ws, "story", before, new Map([["story/b.lim", second.replace("game.seen", "game.known") + "\n@if game.unknown\n@end"]]), jobs)).toEqual([]);
    expect(checkPlanContinuity(ws, "story", base, new Map([["story/a.lim", first.replace("game.seen", "game.changed")]]), jobs))
      .toEqual([{ kind: "variable", file: "b", line: 2, name: "game.seen" }]);
  });

  it("分岐で別のラベルへ移動したあとの変更を、先に離れたルートに混ぜない", () => {
    const script = "# start\n@bg day.png\n@jump b#next\n# other\n@bg night.png\n@jump b#next";
    const changes = new Map([["story/a.lim", script.replace("night.png", "rain.png")]]);
    const issues = checkPlanContinuity(ws, "story", new Map(base).set("story/a.lim", script), changes, jobs);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "stage", line: 6, name: "b#next" });
  });
});
