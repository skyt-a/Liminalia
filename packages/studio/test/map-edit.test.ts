import { describe, expect, it } from "vitest";
import { buildStoryMap, createRegistry, CORE_COMMANDS, parse, type MapNode } from "@liminalia/lang";
import { applyLineEdits } from "../src/client/script-writer.ts";
import { planAddScene, planLink, planUnlink } from "../src/client/model/map-edit.ts";
import { folderNames, matchesFilter, NO_FILTER, sceneSpeakers } from "../src/client/model/map-filter.ts";

const registry = createRegistry(CORE_COMMANDS, []);

function setup(text: string, other = "# b1\n") {
  const scripts = new Map([
    ["a", { script: parse(text, "a"), text }],
    ["b", { script: parse(other, "b"), text: other }],
  ]);
  const map = buildStoryMap({ scripts, registry, entry: "a", hooks: new Map(), data: () => undefined, variables: {} } as unknown as Parameters<typeof buildStoryMap>[0]);
  const node = (id: string) => map.nodes.find((n) => n.id === id) as MapNode;
  return { map, node, script: scripts.get("a")!.script };
}
const ends = () => false;

describe("フローチャートで線を引く", () => {
  it("そのまま続くシーンの終わりに @jump を足す（後ろのコメントの前）", () => {
    const text = ["# one", "　一。", "", "// 次の説明", "# two", "　二。"].join("\n");
    const { node, script } = setup(text);
    const plan = planLink(text, script, node("a#one"), node("b#b1"), ends);
    expect(plan.kind).toBe("jump");
    if (plan.kind === "refused") return;
    expect(applyLineEdits(text, plan.edits)!.split("\n")).toEqual(["# one", "　一。", "@jump b#b1", "", "// 次の説明", "# two", "　二。"]);
  });

  it("選択肢で終わるシーンには選択肢を足し、@jump で終わるシーンはジャンプ先を替える", () => {
    const text = ["# one", "@choice", "  - 行く -> #two", "@end", "# two", "@jump #one", "# three", "　三。"].join("\n");
    const { node, script } = setup(text);
    const choice = planLink(text, script, node("a#one"), node("a#three"), ends);
    expect(choice.kind).toBe("choice");
    if (choice.kind !== "refused") expect(applyLineEdits(text, choice.edits)!.split("\n").slice(1, 5)).toEqual(["@choice", "  - 行く -> #two", "  - three -> #three", "@end"]);
    const retarget = planLink(text, script, node("a#two"), node("a#three"), ends);
    expect(retarget.kind).toBe("retarget");
    if (retarget.kind !== "refused") expect(applyLineEdits(text, retarget.edits)!.split("\n")[5]).toBe("@jump #three");
  });

  it("@stop は @jump に替え、@return とプレイを終えるシーンからは引かない", () => {
    const text = ["# one", "@stop", "# two", "@return", "# three", "@title-screen"].join("\n");
    const { node, script } = setup(text);
    const stop = planLink(text, script, node("a#one"), node("a#two"), ends);
    if (stop.kind !== "refused") expect(applyLineEdits(text, stop.edits)!.split("\n")[1]).toBe("@jump #two");
    expect(planLink(text, script, node("a#two"), node("a#one"), ends)).toEqual({ kind: "refused", reason: "return" });
    expect(planLink(text, script, node("a#three"), node("a#one"), (c) => c === "title-screen")).toEqual({ kind: "refused", reason: "ends" });
  });
});

describe("フローチャートで線を消す", () => {
  it("@jump の行・選択肢の行を消し、選択肢が一つなら @choice ごと消す。そのまま続く線は @stop を足す", () => {
    const text = ["# one", "　一。", "@jump #two", "# two", "@choice", "- 戻る -> #one", "- 進む -> #three", "@end", "# three", "@choice", "- だけ -> #one", "@end", "# four", "　四。", "# five"].join("\n");
    const { map, node, script } = setup(text);
    const edge = (from: string, to: string) => map.edges.find((e) => e.from === from && e.to === to)!;
    expect(applyLineEdits(text, planUnlink(text, script, edge("a#one", "a#two"), node("a#one"))!)!.split("\n").slice(0, 3)).toEqual(["# one", "　一。", "# two"]);
    expect(applyLineEdits(text, planUnlink(text, script, edge("a#two", "a#three"), node("a#two"))!)!.split("\n").slice(4, 7)).toEqual(["@choice", "- 戻る -> #one", "@end"]);
    expect(applyLineEdits(text, planUnlink(text, script, edge("a#three", "a#one"), node("a#three"))!)!.split("\n").slice(8, 10)).toEqual(["# three", "# four"]);
    expect(applyLineEdits(text, planUnlink(text, script, edge("a#four", "a#five"), node("a#four"))!)!.split("\n").slice(12, 15)).toEqual(["# four", "　四。", "@stop"]);
  });
});

describe("フローチャートでシーンを足す", () => {
  it("ファイルの終わりに足し、最後のシーンが終わりで止まっていれば @stop を足す。見出しの次に @scene-change を置く", () => {
    expect(applyLineEdits("# one\n　一。\n\n", planAddScene("# one\n　一。\n\n", "two", true))).toBe("# one\n　一。\n@stop\n\n# two\n@scene-change\n");
    expect(applyLineEdits("# one\n@jump #one", planAddScene("# one\n@jump #one", "two", false))).toBe("# one\n@jump #one\n\n# two\n@scene-change\n");
    expect(applyLineEdits("", planAddScene("", "first", false))).toBe("# first\n@scene-change\n");
  });
});

describe("フローチャートの絞り込み", () => {
  it("シーンごとの話者を集め、ファイル（フォルダも）・人物・未到達・エンディングで当てる", () => {
    const text = ["# one", "アカリ「やあ」", "@if game.x", "ソウ「うん」", "@end", "# two", "　地の文。"].join("\n");
    const { map, script } = setup(text);
    const spoken = parse(text, "a", { speakers: ["アカリ", "ソウ"] });
    const cast = sceneSpeakers(map, new Map([["a", spoken]]));
    expect(script.file).toBe("a");
    expect(cast["a#one"]).toEqual(["アカリ", "ソウ"]);
    expect(cast["a#two"]).toBeUndefined();
    const one = map.nodes.find((n) => n.id === "a#one")!;
    const two = map.nodes.find((n) => n.id === "a#two")!;
    expect(matchesFilter(one, { ...NO_FILTER, who: "ソウ" }, cast, null)).toBe(true);
    expect(matchesFilter(two, { ...NO_FILTER, who: "ソウ" }, cast, null)).toBe(false);
    expect(matchesFilter(two, { ...NO_FILTER, endings: true }, cast, null)).toBe(true);
    expect(matchesFilter(one, { ...NO_FILTER, unreached: true }, cast, new Map([["a", new Set([one.anchor])]]))).toBe(true);
    expect(matchesFilter({ ...one, file: "part1/x" }, { ...NO_FILTER, file: "part1" }, cast, null)).toBe(true);
    expect(folderNames(["part1/chapter2/a", "part1/b", "c"])).toEqual(["part1", "part1/chapter2"]);
  });
});
