import { describe, expect, it } from "vitest";
import { endingKindCounts, listEndings } from "../src/client/model/endings.ts";
import type { MapNode, StoryMap } from "../src/protocol.ts";

const node = (id: string, extra: Partial<MapNode> = {}): MapNode => {
  const [file, label] = id.split("#");
  return { id, file: file!, label: label ?? null, line: 1, end: 2, pages: 1, text: "", anchor: 10, ...extra };
};
const map: StoryMap = {
  entry: "start",
  edges: [],
  nodes: [node("start"), node("start#good", { ends: "end" }), node("start#sub", { ends: "return" }), node("start#stop", { ends: "stop", anchor: 20 }), node("bad#x", { ends: "exit", ending: { kind: "bad" }, endCommand: "title-screen", anchor: 30 }), node("bad#y", { ends: "exit", ending: { kind: "bad", title: "沈黙" }, endCommand: "title-screen", anchor: 40 })],
};

describe("エンディングの一覧", () => {
  it("プレイの終わるシーンだけを地図の順に並べる（@return は呼び出し元へ戻るので入れない）", () => {
    expect(listEndings(map, null).map((e) => e.id)).toEqual(["start#good", "start#stop", "bad#x", "bad#y"]);
  });

  it("ending= を持つものはその種類と名前。無ければ null（画面は「終了」と出す）", () => {
    const endings = listEndings(map, null).map((e) => e.ending);
    expect(endings).toEqual([null, null, { kind: "bad" }, { kind: "bad", title: "沈黙" }]);
  });

  it("種類ごとに、到達した数と全部の数を数える（種類の無い終わりは数えない）", () => {
    const unreached = new Map([["bad", new Set([40])]]);
    expect(endingKindCounts(listEndings(map, unreached))).toEqual([{ kind: "bad", reached: 1, total: 2 }]);
  });

  it("全ルートテストを流していなければ unknown", () => {
    expect(new Set(listEndings(map, null).map((e) => e.reach))).toEqual(new Set(["unknown"]));
  });

  it("流していれば、シーンの anchor の行が届かない行にあるかで決める", () => {
    const unreached = new Map([["start", new Set([20])]]);
    expect(listEndings(map, unreached).map((e) => [e.id, e.reach])).toEqual([
      ["start#good", "reached"],
      ["start#stop", "unreached"],
      ["bad#x", "reached"],
      ["bad#y", "reached"],
    ]);
  });
});
