import { describe, expect, it } from "vitest";
import { changesByScene, sceneIdAt, targetScene, targetsScene } from "../src/client/model/agent-map.ts";

const labels = [
  { name: "start", line: 3 },
  { name: "night", line: 10 },
];

describe("フローチャートに出す案の印", () => {
  it("行を含むシーンの id（最初のラベルより前は、ファイルの頭のシーン）", () => {
    expect(sceneIdAt("a", labels, 1)).toBe("a");
    expect(sceneIdAt("a", labels, 3)).toBe("a#start");
    expect(sceneIdAt("a", labels, 9)).toBe("a#start");
    expect(sceneIdAt("a", labels, 40)).toBe("a#night");
    expect(sceneIdAt("a", [], 5)).toBe("a");
  });

  it("依頼の対象のシーン（ファイル全体は、どのシーンでもない）", () => {
    expect(targetScene({ file: "a", label: "night" }, labels)).toBe("a#night");
    expect(targetScene({ file: "a", line: 4, label: "start" }, labels)).toBe("a#start");
    expect(targetScene({ file: "a" }, labels)).toBeNull();
    expect(targetScene(undefined, labels)).toBeNull();
  });

  it("案の変更を、元の行の位置でシーンごとに数える", () => {
    const base = ["x", "", "# start", "一", "二", "三", "", "", "", "# night", "四"];
    const theirs = ["x", "", "# start", "一（直した）", "二", "三（直した）", "", "", "", "# night", "四", "五"];
    expect([...changesByScene("a", base, theirs, labels)]).toEqual([
      ["a#start", 2],
      ["a#night", 1],
    ]);
    expect(changesByScene("a", base, base, labels).size).toBe(0);
  });

  it("その依頼の対象が、そのシーンか", () => {
    expect(targetsScene({ file: "a", label: "night" }, { file: "a", label: "night" }, labels)).toBe(true);
    expect(targetsScene({ file: "a", line: 12 }, { file: "a", label: "night" }, labels)).toBe(true);
    expect(targetsScene({ file: "a", line: 4 }, { file: "a", label: "night" }, labels)).toBe(false);
    expect(targetsScene({ file: "a", line: 1 }, { file: "a", label: null }, labels)).toBe(true);
    expect(targetsScene({ file: "b", label: "night" }, { file: "a", label: "night" }, labels)).toBe(false);
    expect(targetsScene({ file: "a" }, { file: "a", label: "night" }, labels)).toBe(false);
  });
});
