import { describe, expect, it } from "vitest";
import { conflictContext, merge3, mergedText } from "../src/client/model/merge3.ts";

/** 3-way マージの競合解決において、ours / theirs の二者択一だけでなく任意の編集テキスト（両方の変更を取り込む手動マージ）を指定できることのテスト。 */
describe("衝突を手で合わせ直す", () => {
  const base = ["# start", "　一行目。", "　二行目。", "　三行目。", "　四行目。"].join("\n");
  const ours = base.replace("二行目。", "二行目を直した。");
  const theirs = base.replace("二行目。", "二行目を別に直した。");

  it("手で書いた行の並びを、その衝突の中身にする", () => {
    const r = merge3(base, ours, theirs);
    expect(r.clean).toBe(false);
    expect(mergedText(r, [{ manual: ["　二行目を両方から直した。"] }])).toBe(base.replace("二行目。", "二行目を両方から直した。"));
  });

  it("衝突の前後の行と、そこのシーンを添える", () => {
    const r = merge3(base, ours, theirs);
    expect(conflictContext(r, 0)).toEqual({ before: ["# start", "　一行目。"], after: ["　三行目。", "　四行目。"], scene: "start" });
  });
});
