import { describe, expect, it } from "vitest";
import { truncSplit } from "../src/client/model/trunc.ts";

/** 狭い一覧幅でファイル名の中央を省略する際、兄弟ファイルと識別できる末尾部分を残す分割位置計算のテスト。 */
describe("ファイル名の切り方", () => {
  const tail = (name: string, siblings: readonly string[] = []) => {
    const at = truncSplit(name, siblings);
    return at === null ? null : [...name].slice(at).join("");
  };
  const episodes = ["chapter1_1.lim", "chapter1_2.lim", "chapter10_1.lim", "chapter2_2.lim", "epilogue.lim", "start.lim"];

  it("頭のそろった名前が並ぶときは、共通の頭の後ろから残す（語の途中で切らない）", () => {
    expect(tail("chapter1_2.lim", episodes)).toBe("1_2.lim");
    expect(tail("chapter10_1.lim", episodes)).toBe("10_1.lim");
    expect(tail("chapter_001.lim", ["chapter_001.lim", "chapter_002.lim"])).toBe("001.lim");
  });

  it("並びに頭のそろった名前が無ければ、後ろの 8 字。短い名前は分けない", () => {
    expect(tail("prologue_part1.lim", ["start.lim"])).toBe("art1.lim");
    expect(tail("start.lim", episodes)).toBeNull();
  });

  it("区別の付く所が長すぎるときは、後ろの 8 字にする", () => {
    expect(tail("episode_the_very_long_ending.lim", ["episode_1.lim"])).toBe("ding.lim");
  });
});
