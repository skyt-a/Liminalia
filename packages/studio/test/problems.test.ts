import type { Diagnostic } from "@liminalia/lang";
import { describe, expect, it } from "vitest";
import { checkBadge, countedProblems, problemCounts } from "../src/client/model/problems.ts";

const d = (file: string, line: number, severity: Diagnostic["severity"], code: string): Diagnostic => ({ file, line, severity, code, message: code });

describe("チェックのタブの丸と「問題」の数え方", () => {
  it("全ルートテストを何通りも流して重なった診断は、同じファイル、行、code なら一つに数える", () => {
    const check = [d("a", 3, "warning", "unused-label")];
    const runtime = [d("a", 10, "error", "runtime-error"), d("a", 10, "error", "runtime-error"), d("a", 3, "warning", "unknown-label"), d("b", 4, "warning", "text-overflow")];
    const testPlay = [d("a", 10, "error", "runtime-error")];
    // 静的構文チェックと同一ファイルかつ同一行のランタイム診断は重複計上せず、テキストあふれ警告（text-overflow）は別件として残す
    expect(countedProblems({ check, runtime, testPlay }).map((x) => `${x.file}:${x.line} ${x.code}`)).toEqual(["a:3 unused-label", "a:10 runtime-error", "b:4 text-overflow"]);
  });

  it("書き方の提案（ちらつき、音の抜け）は丸に数えず、内訳に別に数える。エラーにしたものはエラー", () => {
    const list = [d("a", 1, "warning", "long-silence"), d("a", 2, "warning", "chara-reshow"), d("a", 3, "info", "same-as-default"), d("a", 4, "info", "unused-label"), d("a", 5, "error", "chara-hide-per-line")];
    expect(problemCounts(list)).toEqual({ errors: 1, warnings: 0, suggestions: 3, infos: 1 });
  });

  it("丸はエラーがあれば赤、警告だけなら黄。提案と情報だけなら出さない", () => {
    expect(checkBadge([d("a", 1, "warning", "long-silence"), d("a", 2, "info", "unused-label")])).toBeNull();
    expect(checkBadge([d("a", 1, "warning", "unknown-targets"), d("a", 2, "warning", "chara-reshow")])).toEqual({ count: 1, level: "warning" });
    expect(checkBadge([d("a", 1, "warning", "unknown-targets"), d("b", 1, "error", "unknown-label")])).toEqual({ count: 2, level: "error" });
  });
});
