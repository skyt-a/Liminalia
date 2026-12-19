import { studioLanguage } from "../plugin/language.ts";
import { S_EN } from "./strings-en.ts";
import type { Widen } from "./strings/widen.ts";
import { stringsCommon } from "./strings/common.ts";
import { stringsProject } from "./strings/project.ts";
import { stringsGame } from "./strings/game.ts";
import { stringsAssets } from "./strings/assets.ts";
import { stringsMap } from "./strings/map.ts";
import { stringsStage } from "./strings/stage.ts";
import { stringsAgents } from "./strings/agents.ts";
import { stringsChecks } from "./strings/checks.ts";
import { stringsEditor } from "./strings/editor.ts";

/**
 * Studio の日本語 UI 文言定義。
 * シナリオ執筆者向けに内部実装用語（git・ポート番号・JSON 等）は極力露出させず、エラー時は対処方法を添える。
 * 英語表示（studioLanguage() === "en"）時はモジュール初期化時に strings-en.ts の S_EN を上書き適用する。
 */

export const S = {
  ...stringsCommon,
  ...stringsProject,
  ...stringsGame,
  ...stringsAssets,
  ...stringsMap,
  ...stringsStage,
  ...stringsAgents,
  ...stringsChecks,
  ...stringsEditor,
} as const;

/** S の文字列リテラル型を string に広げた型（英語文言 strings-en.ts の型検査用）。 */
export type StudioStrings = Widen<typeof S>;

/** CodeMirror 標準 UI（検索・置換パネル等）の日本語翻訳テーブル。 */
export const EDITOR_PHRASES: Record<string, string> = {
  Find: "検索",
  Replace: "置換",
  next: "次へ",
  previous: "前へ",
  all: "すべて",
  "match case": "大文字小文字を区別",
  regexp: "正規表現",
  "by word": "単語単位",
  replace: "置換",
  "replace all": "すべて置換",
  close: "閉じる",
  "current match": "現在の一致",
  "replaced $ matches": "$ 件を置換しました",
  "replaced match on line $": "$ 行目を置換しました",
  "on line": "行目",
  "Go to line": "行へ移動",
  go: "移動",
  Diagnostics: "問題",
  "No diagnostics": "問題はありません",
};

// ---- Studio 表示言語（判定ロジックはプラグイン SDK と共有する src/plugin/language.ts） ----

export { setStudioLanguage, studioLanguage, type StudioLanguage } from "../plugin/language.ts";

/** コマンド仕様の要約文を現在の表示言語で返す（英語表示時は summaryEn、未定義なら日本語にフォールバック）。 */
export function specSummary(spec: { summary: string; summaryEn?: string }): string {
  return studioLanguage() === "en" ? (spec.summaryEn ?? spec.summary) : spec.summary;
}

/** パラメータ仕様の説明文を現在の表示言語で返す（英語表示時は docEn、未定義なら日本語にフォールバック）。 */
export function specDoc(p: { doc: string; docEn?: string }): string {
  return studioLanguage() === "en" ? (p.docEn ?? p.doc) : p.doc;
}

/**
 * コマンド要約の先頭フレーズを抽出する（パーツ名や見出し用）。
 * 日本語は最初の句点または括弧までを取り中点を読点へ置換し、英語は最初の文（". "）・括弧・「; 」までを取り末尾ピリオドを除去する。
 */
export function specSummaryHead(spec: { summary: string; summaryEn?: string }): string {
  const text = specSummary(spec);
  if (!/[぀-ヿ㐀-鿿（。]/.test(text)) return text.split(/\. | \(|; /)[0]!.trim().replace(/\.$/, "");
  return text.split(/[。（(]/)[0]!.replace(/[・·]/g, "、").trim();
}

/** オブジェクト to の各プロパティを from の値で再帰的に上書きする。 */
function overlay(to: Record<string, unknown>, from: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(from)) {
    const cur = to[k];
    if (v && typeof v === "object" && cur && typeof cur === "object") overlay(cur as Record<string, unknown>, v as Record<string, unknown>);
    else to[k] = v;
  }
}

// モジュール読み込み時（各画面が文言を参照する前）に英語文言を上書きする。CodeMirror は既定が英語のため翻訳テーブルを空にする
if (studioLanguage() === "en") {
  overlay(S as unknown as Record<string, unknown>, S_EN as unknown as Record<string, unknown>);
  for (const k of Object.keys(EDITOR_PHRASES)) delete EDITOR_PHRASES[k];
  if (typeof document !== "undefined") document.documentElement.lang = "en";
}

/** macOS / iOS 環境か（ショートカット表記に ⌘ を使うか Ctrl を使うかの判定用。非ブラウザ環境では書き換えなしの Mac 扱いとする）。 */
export const isMac = typeof navigator === "undefined" || typeof window === "undefined" || /Mac|iPhone|iPad/.test(navigator.platform);

const plainKey = (s: string): string => s.replace(/⌘⇧/g, "Ctrl+Shift+").replace(/⌘⌥/g, "Ctrl+Alt+").replace(/⌘/g, "Ctrl+").replace(/⌥/g, "Alt");

/** 文言オブジェクト内の Mac 修飾キー表記（⌘⇧ / ⌘⌥ / ⌘ / ⌥）を Windows / Linux 表記（Ctrl+Shift+ 等）へ再帰的に変換する（文字列を返す関数もラップする）。 */
function plainKeys(o: Record<string, unknown> | unknown[]): void {
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === "string") (o as Record<string, unknown>)[k] = plainKey(v);
    else if (typeof v === "function") {
      const f = v as (...a: unknown[]) => unknown;
      (o as Record<string, unknown>)[k] = (...a: unknown[]) => {
        const r = f(...a);
        return typeof r === "string" ? plainKey(r) : r;
      };
    } else if (v && typeof v === "object") plainKeys(v as Record<string, unknown>);
  }
}

// Windows / Linux 環境ではツールチップや案内文の ⌘ 表記を Ctrl 表記へ変換する
if (!isMac) plainKeys(S as unknown as Record<string, unknown>);
