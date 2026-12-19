import { describe, expect, it } from "vitest";
import { textFx } from "../src/dom-host.ts";

describe("本文の文字の動き（{fx}）と画面の揺れ", () => {
  it("画面の揺れを弱めるときは、震える文字だけを外す", () => {
    expect(textFx("shake", true)).toBeUndefined();
    expect(textFx("shake", false)).toBe("shake");
    expect(textFx("wave", true)).toBe("wave");
    expect(textFx(undefined, true)).toBeUndefined();
  });
});
