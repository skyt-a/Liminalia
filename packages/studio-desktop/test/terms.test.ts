import { describe, expect, it } from "vitest";
import { hasAcceptedTerms, TERMS_URL, TERMS_VERSION, termsRecord, withAcceptedTerms } from "../src/shared/terms.ts";

/** ライセンス案内への同意状態を記録する userData/terms.json のテスト。バージョンごとに記録し、更新時は再表示する。 */
describe("ライセンスの案内の確認", () => {
  it("記録が無い、壊れている、形が違うときは、確認していないものとして読む", () => {
    expect(hasAcceptedTerms(undefined)).toBe(false);
    expect(hasAcceptedTerms("壊れた")).toBe(false);
    expect(hasAcceptedTerms({ accepted: [TERMS_VERSION] })).toBe(false);
    expect(hasAcceptedTerms({ accepted: { [TERMS_VERSION]: 1 } })).toBe(false);
    expect(termsRecord({ accepted: { a: "x", b: 2 } })).toEqual({ accepted: { a: "x" } });
  });

  it("確認した版だけを確認済みとし、版が上がったらもう一度求める", () => {
    const at = new Date("2026-11-06T01:02:03Z");
    const record = withAcceptedTerms(undefined, at);
    expect(record).toEqual({ accepted: { [TERMS_VERSION]: "2026-11-06T01:02:03.000Z" } });
    expect(hasAcceptedTerms(record)).toBe(true);
    expect(hasAcceptedTerms(record, `${TERMS_VERSION}-next`)).toBe(false);
  });

  it("新しい版を確認しても、前の版の確認は残す", () => {
    const old = withAcceptedTerms(undefined, new Date("2026-01-01T00:00:00Z"), "0");
    const record = withAcceptedTerms(old, new Date("2026-11-06T00:00:00Z"));
    expect(Object.keys(record.accepted).sort()).toEqual(["0", TERMS_VERSION].sort());
    expect(hasAcceptedTerms(record, "0")).toBe(true);
  });

  it("全文はソースと一緒に配る MIT ライセンス", () => {
    expect(TERMS_URL).toBe("https://github.com/skyt-a/Liminalia/blob/main/LICENSE");
  });
});
