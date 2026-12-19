import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FUNCTION_ARITY } from "@liminalia/lang";
import { scenarioGuide } from "../src/commands/scenario-guide.ts";

/**
 * MCP ツール scenario_guide（AI 向けの .lim 記法ガイド）が、仕様の参照資料である docs/design/format.md と整合していることを検証する。
 * format.md に構文追加や見出し変更があった場合はこのテストで検知し、ガイド側も追従させる。
 */

const FORMAT = readFileSync(resolve(import.meta.dirname, "../../../docs/design/format.md"), "utf8");
const guide = scenarioGuide();

/** format.md の指定見出しから、同等以上の階層の見出しが現れる直前までのセクション本文を抽出する。 */
function section(heading: string): string {
  const lines = FORMAT.split("\n");
  const start = lines.findIndex((l) => l === heading);
  expect(start, `format.md に「${heading}」がありません`).toBeGreaterThanOrEqual(0);
  const depth = heading.indexOf(" ");
  const end = lines.findIndex((l, i) => i > start && /^#+ /.test(l) && l.indexOf(" ") <= depth && !l.startsWith("# north_road"));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

/** Markdown テーブルの col 列目（1 始まり）にあるインラインコード（`…`）を抽出する（エスケープされた \| は | に戻す）。 */
function columnCodes(text: string, col = 1): string[] {
  return text
    .split("\n")
    .filter((l) => l.startsWith("| ") && !l.startsWith("|---"))
    .flatMap((l) => {
      const cell = l.split(/(?<!\\)\|/)[col] ?? "";
      return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.replace(/\\\|/g, "|"));
    });
}

describe("台本の書き方の手引き", () => {
  it("format.md の主な節を扱う", () => {
    // ガイド側の見出し → format.md 側の対応見出し
    const pairs: [string, string][] = [
      ["## 行の種類", "## 2. 行の種類"],
      ["## 台詞", "### 台詞になる条件"],
      ["## ラベルとジャンプ先", "### ラベル"],
      ["## ラベルとジャンプ先", "### ジャンプ先"],
      ["## 本文の中の書き方", "## 3. 本文の中の書き方"],
      ["## 本文の中の書き方", "### ルビ"],
      ["## コマンドの書き方", "## 5. コマンドの書き方"],
      ["## コマンドの書き方", "### 値の型"],
      ["## 立ち絵", "## 6. 立ち絵"],
      ["## ボイス", "## 7. ボイス"],
      ["## 条件分岐（@if）", "## 8. 条件分岐、選択肢、変数"],
      ["## 選択肢（@choice）", "### 選択肢"],
      ["## 変数と式", "### 変数"],
      ["## 変数と式", "### 式"],
      ["## マクロ（@define、@use）", "### マクロ（`@define`）"],
    ];
    for (const [ours, theirs] of pairs) {
      expect(guide.split("\n"), ours).toContain(ours);
      section(theirs);
    }
  });

  it("本文の中の書き方の一覧をすべて載せる", () => {
    const codes = columnCodes(section("### 一覧"), 2);
    expect(codes.length).toBeGreaterThan(10);
    for (const code of codes) expect(guide, code).toContain(code);
  });

  it("行の種類と値の型の表を載せる", () => {
    for (const code of columnCodes(section("## 2. 行の種類"))) expect(guide, code).toContain(code);
    for (const code of columnCodes(section("### 値の型"))) expect(guide, code).toContain(code);
  });

  it("式の関数をすべて載せる（lim reference と同じ表から作る）", () => {
    for (const name of Object.keys(FUNCTION_ARITY)) expect(guide, name).toContain(`\`${name}(`);
  });
});
