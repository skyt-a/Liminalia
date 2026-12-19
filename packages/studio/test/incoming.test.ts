import { describe, expect, it } from "vitest";
import { CORE_COMMANDS, createRegistry, parse } from "@liminalia/lang";
import { buildStoryMap } from "../src/server/story-map.ts";
import { incomingLines, sceneId } from "../src/client/model/incoming.ts";

/** 現在のシーンへ遷移してくる参照元行を逆引きする処理（フローチャートのエッジ逆探索）のテスト。 */

const registry = createRegistry(CORE_COMMANDS);
const build = (files: Record<string, string>) =>
  buildStoryMap({
    scripts: new Map(Object.entries(files).map(([f, text]) => [f, { script: parse(text, f, { speakers: ["ユイ"] }), text }])),
    registry,
    entry: "a",
    hooks: new Map(),
    data: () => undefined,
  });

describe("このシーンへ来る行", () => {
  const map = build({
    a: ["ユイ「はじまり」", "# ask", "@choice", "- 行く -> part1/b#end", "- 戻る -> #ask", "@end", "# go", "@if game.x == 1", "@jump part1/b#end", "@end", "@call part1/b#end", "おわり"].join("\n"),
    "part1/b": ["# start", "　Bの頭", "# end", "@jump a#ask"].join("\n"),
  });

  it("ほかのファイル（サブフォルダ）からの @jump・@call・選択肢と、前のシーンから続くものを、ファイルと行の順に", () => {
    const rows = incomingLines(map, sceneId("part1/b", "end"));
    expect(rows).toEqual([
      { file: "a", line: 4, kind: "choice", label: "行く" },
      { file: "a", line: 9, kind: "jump", cond: "game.x == 1" },
      { file: "a", line: 11, kind: "call" },
      { file: "part1/b", line: 2, kind: "next" },
    ]);
  });

  it("同じシーンの中から戻ってくる選択肢も、ほかのファイルからのジャンプも並べる", () => {
    expect(incomingLines(map, sceneId("a", "ask")).map((r) => `${r.file}:${r.line}:${r.kind}`)).toEqual(["a:1:next", "a:5:choice", "part1/b:4:jump"]);
  });

  it("来る行が無ければ空", () => {
    expect(incomingLines(map, sceneId("a", null))).toEqual([]);
    expect(incomingLines(map, "nope")).toEqual([]);
  });
});
