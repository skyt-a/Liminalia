import { describe, expect, it } from "vitest";
import { eolOf, toFile, toLf } from "../src/client/model/eol.ts";

/** ゲーム設定タブの CSS およびテンプレート編集欄における改行コード変換（読み込み時は LF に正規化し、保存時は元ファイルの改行コードを維持）のテスト。 */
describe("欄の改行", () => {
  it("CRLF だけのファイルは CRLF に戻し、LF と混ざったファイルは LF のまま", () => {
    expect(eolOf("a\r\nb\r\n")).toBe("\r\n");
    expect(eolOf("a\nb\n")).toBe("\n");
    expect(eolOf("a\r\nb\n")).toBe("\n");
    expect(eolOf("")).toBe("\n");
    expect(toFile("a\nB\n", "a\r\nb\r\n")).toBe("a\r\nB\r\n");
    expect(toFile("a\nB\n", "a\nb\n")).toBe("a\nB\n");
  });

  it("見ただけ（欄の中身が読んだものと同じ）なら、読んだファイルをそのまま返す（混ざった改行も書き直さない）", () => {
    const mixed = "a\r\nb\nc\r\n";
    expect(toFile(toLf(mixed), mixed)).toBe(mixed);
    expect(toFile(toLf("x\r\ny\r\n"), "x\r\ny\r\n")).toBe("x\r\ny\r\n");
  });
});
