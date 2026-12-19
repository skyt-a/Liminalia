import { describe, expect, it } from "vitest";
import { fixLabel } from "../src/client/editor/lint.tsx";

describe("直し方のボタンの名前", () => {
  it("置き換える先が空なら外すものを名前にし、「」に置き換え、と出さない", () => {
    expect(fixLabel({ kind: "replace", find: " 300ms", with: "" })).toBe("「300ms」を削除");
    expect(fixLabel({ kind: "replace", find: "fade=1s", with: "time=1s" })).toBe("「time=1s」に置き換え");
    expect(fixLabel({ kind: "delete-line", text: "@wait 1s" })).toBe("この行を削除");
  });
});
