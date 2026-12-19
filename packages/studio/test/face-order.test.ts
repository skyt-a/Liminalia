import { describe, expect, it } from "vitest";
import { variantsByUse } from "../src/client/face-picker.tsx";

describe("顔の一覧の並び", () => {
  it("よく使う差分から並べ、同じ回数と使っていない差分は cast.json の順のまま", () => {
    expect(variantsByUse(["ando", "angry", "normal", "sad", "smile"], { normal: 40, smile: 12, sad: 12 })).toEqual(["normal", "sad", "smile", "ando", "angry"]);
  });

  it("回数が無ければ cast.json の順のまま", () => {
    expect(variantsByUse(["b", "a"], undefined)).toEqual(["b", "a"]);
    expect(variantsByUse(["b", "a"], {})).toEqual(["b", "a"]);
  });
});
