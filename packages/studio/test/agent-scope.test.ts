import { describe, expect, it } from "vitest";
import { AROUND_CHOICES, DEFAULT_SCOPE, passedRefs, scopeFields, type ReadScope } from "../src/client/model/agent-scope.ts";

/** AI 相談のコンテキスト範囲設定（前後行数・未保存テキスト使用・参照資料の個別 ON/OFF）の単体テスト（UI 非依存）。 */
const scope = (over: Partial<ReadScope> = {}): ReadScope => ({ ...DEFAULT_SCOPE, ...over });
const refs = ["docs/a.md", "docs/b.md"];

describe("相談で渡す範囲", () => {
  it("何も切り替えていなければ、頼みに何も添えない（これまでどおり）", () => {
    expect(scopeFields(scope(), refs)).toEqual({});
    expect(scopeFields(scope(), [])).toEqual({});
  });

  it("周りの行は、行数を選べば前後のその行数、切れば 0（周りを渡さない）", () => {
    expect(scopeFields(scope({ around: 10 }), refs)).toEqual({ around: 10 });
    expect(scopeFields(scope({ aroundOn: false, around: 10 }), refs)).toEqual({ around: 0 });
    expect(scopeFields(scope({ aroundOn: false }), refs)).toEqual({ around: 0 });
    expect(AROUND_CHOICES).toEqual([5, 10, 20, 50]);
  });

  it("資料は、外したものがあるときだけ、渡す資料の選びを添える（全部外せば空）", () => {
    expect(scopeFields(scope({ refsOff: ["docs/a.md"] }), refs)).toEqual({ references: ["docs/b.md"] });
    expect(scopeFields(scope({ refsOff: ["docs/a.md", "docs/b.md"] }), refs)).toEqual({ references: [] });
    // 登録済み参照資料リストから削除されたパスの OFF 指定は無視されることを確認
    expect(scopeFields(scope({ refsOff: ["docs/gone.md"] }), refs)).toEqual({});
  });

  it("渡す資料の数と一覧", () => {
    expect(passedRefs(scope(), refs)).toEqual(refs);
    expect(passedRefs(scope({ refsOff: ["docs/b.md"] }), refs)).toEqual(["docs/a.md"]);
  });
});
