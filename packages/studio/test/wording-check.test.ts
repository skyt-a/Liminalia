import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { S } from "../src/client/strings.ts";

/**
 * docs/design/wording.md の文言規約（中点禁止、過剰な和語言い換えや AI 調表現の禁止）を
 * Studio の日本語 UI 文言（S）とデスクトップ画面 HTML に対して自動検証する。
 */

/** S の全項目を文字列として収集する（関数は代表的な引数で評価する）。 */
function collectStrings(node: unknown, path = "S", out: { path: string; text: string }[] = []): { path: string; text: string }[] {
  if (typeof node === "string") {
    out.push({ path, text: node });
    return out;
  }
  if (typeof node === "function") {
    if (path === "S.check.coverageProgress") {
      for (const phase of ["route", "file"] as const) {
        out.push({ path, text: String((node as (p: { phase: string; done: number; total: number; file: string }) => unknown)({ phase, done: 1, total: 2, file: "start" })) });
      }
      return out;
    }
    const arity = node.length;
    const samples: unknown[][] = [
      Array.from({ length: arity }, () => 1),
      Array.from({ length: arity }, () => 2),
      Array.from({ length: arity }, () => "x"),
      Array.from({ length: arity }, () => true),
      Array.from({ length: arity }, () => false),
    ];
    const seen = new Set<string>();
    for (const args of samples) {
      try {
        const res = (node as (...a: unknown[]) => unknown)(...args);
        if (typeof res === "string" && !seen.has(res)) {
          seen.add(res);
          out.push({ path, text: res });
        }
      } catch {
        // 引数の型が合わない組み合わせはスキップ
      }
    }
    return out;
  }
  if (Array.isArray(node)) {
    node.forEach((item, i) => collectStrings(item, `${path}[${i}]`, out));
    return out;
  }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) collectStrings(v, `${path}.${k}`, out);
  }
  return out;
}

/** 傍点記号の例示など、中点そのものを表示する必要がある許容キー。 */
const ALLOW_MIDDLE_DOT = new Set(["S.game.options.dot"]);

/** docs/design/wording.md で避けるとしている禁止表現と推奨表現の対応。 */
const FORBIDDEN: { pattern: RegExp; note: string }[] = [
  { pattern: /目隠し/, note: "「匿名比較」を使う" },
  { pattern: /明かす/, note: "「名前を表示」を使う" },
  { pattern: /正本の資料/, note: "「参照資料」を使う" },
  { pattern: /つなぎ方/, note: "「プロトコル」を使う" },
  { pattern: /動き方/, note: "「モード」を使う" },
  { pattern: /手元のコマンド/, note: "「ローカルコマンド」を使う" },
  { pattern: /手元の設定/, note: "「ローカル設定」を使う" },
  { pattern: /入れ方を見る/, note: "「インストール方法」を使う" },
  { pattern: /子の仕事/, note: "「サブタスク」を使う" },
  { pattern: /親のエージェント/, note: "「親エージェント」を使う" },
  { pattern: /答えました/, note: "「回答済み」または「回答しました」を使う" },
  { pattern: /止めました/, note: "「中止」を使う" },
  { pattern: /破棄しました/, note: "「破棄済み」を使う" },
  { pattern: /片付ける/, note: "「クリア」を使う" },
  { pattern: /ぶつかった/, note: "「競合」を使う" },
  { pattern: /確認など/, note: "「確認」を使う" },
  { pattern: /決まった操作/, note: "「クイック操作」を使う" },
  { pattern: /編集は任せる/, note: "「編集を自動許可」を使う" },
  { pattern: /毎回尋ねる/, note: "「毎回確認」を使う" },
  { pattern: /すべて任せる/, note: "「すべて自動許可」を使う" },
  { pattern: /段取りを立てて/, note: "「計画中」を使う" },
  { pattern: /押すと/, note: "「クリックで〜」を使う" },
  { pattern: /思わぬ問題/, note: "「予期しないエラー」を使う" },
  { pattern: /うまくいきませんでした/, note: "「失敗しました」を使う" },
  { pattern: /当てはまる/, note: "「該当する」を使う" },
  { pattern: /書式を整える/, note: "「フォーマット」を使う" },
  { pattern: /これでよい/, note: "「確定」を使う" },
  { pattern: /共同作者にも届き/, note: "「プロジェクト内で共有されます」を使う" },
  { pattern: /AI に直させる/, note: "「AI で修正」を使う" },
  { pattern: /AI に確認させる/, note: "「AI で確認」を使う" },
];

describe("UI 文言規約チェック（docs/design/wording.md）", () => {
  const entries = collectStrings(S);

  it("区切りの中点（・ / ·）を UI 文言に使わない", () => {
    const violations = entries
      .filter(({ path, text }) => !ALLOW_MIDDLE_DOT.has(path) && /[・·]/.test(text))
      .map(({ path, text }) => `${path}: ${text}`);
    expect(violations).toEqual([]);
  });

  it("wording.md の禁止表現（過剰な和語言い換え・口語・AI 臭のある表現）を使わない", () => {
    const violations: string[] = [];
    for (const { path, text } of entries) {
      for (const rule of FORBIDDEN) {
        if (rule.pattern.test(text)) violations.push(`${path}: "${text}"（${rule.note}）`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("デスクトップ版の主要 HTML 画面にも禁止表現が入っていない", () => {
    const root = resolve(import.meta.dirname, "../../studio-desktop/src/pages");
    const violations: string[] = [];
    for (const file of ["welcome.html", "export.html"]) {
      const html = readFileSync(resolve(root, file), "utf8");
      // HTML コメントと英語属性を除いた本文テキスト部分を対象にする
      const visible = html.replace(/<!--[\s\S]*?-->/g, "").replace(/data-en(?:-[a-z-]+)?="[^"]*"/g, "");
      for (const rule of FORBIDDEN) {
        if (rule.pattern.test(visible)) violations.push(`${file}: ${rule.pattern}（${rule.note}）`);
      }
    }
    expect(violations).toEqual([]);
  });
});
