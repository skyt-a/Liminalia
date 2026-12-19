import { parseInline, printInline, translationKey, type Diagnostic, type Expr, type Inline, type Script, type Statement, type TranslationFile } from "@liminalia/lang";
import type { MeasurePage } from "../../protocol.ts";

/**
 * メッセージウィンドウからはみ出す（溢れる）ページの検出モデル（UI 非依存）。シナリオの本文行をランタイムと同じ描画トークン配列
 * （テキスト、ルビ、改行、太字・文字サイズ等の装飾）に変換し、プレビュー用プレイヤーに実寸計測させる（stage-measure）。
 * 計測対象は原文および各翻訳言語（lang/<言語>.json の翻訳が存在する行のみ。未翻訳行は原文フォールバックのため省略）。
 * 式埋め込み（`{= …}`）は文字列リテラルまたは文字列初期値（liminalia.json の variables）が判明すればその文字列、不明なら全角 4 文字で概算する。
 * インライン画像は指定高（未指定時はフォントサイズ）の正方形 1 文字で概算し、インラインコマンドやクリック待ちは文字幅に含めない
 * （クリック待ちは改ページせず同一ウィンドウ内に追記されるため、1 行全体を 1 ページとして計測する）。
 */

export interface PageToMeasure extends MeasurePage {
  file: string;
  line: number;
}

/** 計測対象の言語コードと本文抜粋を保持し、診断結果から該当言語のプレビューを直接開けるようにする。 */
export interface OverflowDiagnostic extends Diagnostic {
  previewLanguage: string;
  excerpt: string;
}

type Style = Extract<MeasurePage["parts"][number], { text: string }>["style"];
const BASE: Style = { bold: false, italic: false, color: null, perChar: null, size: null, mark: null };
/** 式埋め込みの値が静的に確定しない場合に使用するダミー文字列（全角 4 文字）。 */
export const VALUE_STAND_IN = "＊＊＊＊";
/** インライン画像の幅・高さ計測用に使用するプレースホルダ文字。 */
export const IMAGE_STAND_IN = "■";

/** ページ描画トークン生成時のオプション。value は式埋め込みの推定文字列を返す関数（不明時は null で VALUE_STAND_IN にフォールバック）。 */
export interface PageOptions {
  value?: (expr: Expr) => string | null;
}

function partsOf(content: readonly Inline[], options: PageOptions): MeasurePage["parts"] {
  const parts: MeasurePage["parts"] = [];
  const walk = (nodes: readonly Inline[], style: Style) => {
    for (const n of nodes) {
      switch (n.kind) {
        case "text":
          parts.push({ text: n.text, ruby: null, style });
          break;
        case "ruby":
          parts.push({ text: n.base, ruby: n.reading, style });
          break;
        case "value":
          parts.push({ text: options.value?.(n.expr) ?? VALUE_STAND_IN, ruby: null, style });
          break;
        case "image":
          parts.push({ text: IMAGE_STAND_IN, ruby: null, style: n.height ? { ...style, size: n.height } : style });
          break;
        case "br":
          parts.push({ br: true });
          break;
        case "style":
          walk(n.children, { ...style, [n.style]: true });
          break;
        case "color":
          walk(n.children, { ...style, color: n.color });
          break;
        case "speed":
          walk(n.children, { ...style, perChar: n.perChar });
          break;
        case "size":
          walk(n.children, { ...style, size: n.size });
          break;
        case "mark":
          walk(n.children, { ...style, mark: n.color });
          break;
        case "emphasis":
          walk(n.children, { ...style, emphasis: true });
          break;
        case "fx":
          walk(n.children, style);
          break;
        default:
          break;
      }
    }
  };
  walk(content, BASE);
  return parts;
}

/** 名前欄に表示される話者名を解決する（行内の {name …} 指定があれば優先し、式埋め込みは推定値を使用）。 */
function shownName(s: Extract<Statement, { kind: "say" }>, label: (speaker: string) => string, options: PageOptions): string {
  if (!s.name) return label(s.speaker);
  return s.name.map((n) => (n.kind === "text" ? n.text : n.kind === "ruby" ? n.base : n.kind === "value" ? (options.value?.(n.expr) ?? VALUE_STAND_IN) : "")).join("");
}

/** シナリオ内の全本文ページ（台詞・地の文、@if 分岐内を含む）を計測用データとして抽出する。label は話者 ID から表示名を引く関数。 */
export function pagesOf(script: Script, label: (speaker: string) => string = (s) => s, options: PageOptions = {}): PageToMeasure[] {
  const out: PageToMeasure[] = [];
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      if (s.kind === "say") out.push({ file: script.file, line: s.line, speaker: s.speaker, label: shownName(s, label, options), parts: partsOf(s.content, options) });
      else if (s.kind === "prose") out.push({ file: script.file, line: s.line, speaker: null, parts: partsOf(s.content, options) });
      else if (s.kind === "if") for (const b of s.branches) visit(b.body);
    }
  };
  visit(script.body);
  return out;
}

/**
 * 指定された翻訳データで表示される本文ページ一覧を抽出する（翻訳が存在する台詞・地の文、@if 分岐内を含む）。
 * ランタイムと同様にファイル名と原文から翻訳キーを生成し、シーン（直前ラベル）別の翻訳があれば優先する。
 * 翻訳文に構文エラーがある行はランタイム側で原文フォールバックとなるため除外し、名前欄には翻訳ファイルの speakers 定義を適用する。
 */
export function translatedPages(script: Script, translation: TranslationFile, label: (speaker: string) => string = (s) => s, options: PageOptions = {}): PageToMeasure[] {
  const out: PageToMeasure[] = [];
  let context = "";
  const translated = (content: Inline[]): Inline[] | null => {
    const entry = translation.lines?.[translationKey(script.file, "line", printInline(content))];
    const text = (context ? entry?.contexts?.[context] : undefined) || entry?.text;
    if (!text) return null;
    const r = parseInline(text);
    return r.errors.length > 0 ? null : r.content;
  };
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      if (s.kind === "label") context = s.name;
      else if (s.kind === "say" || s.kind === "prose") {
        const content = translated(s.content);
        if (!content) continue;
        if (s.kind === "prose") out.push({ file: script.file, line: s.line, speaker: null, parts: partsOf(content, options) });
        else {
          const shown = shownName(s, label, options);
          out.push({ file: script.file, line: s.line, speaker: s.speaker, label: translation.speakers?.[shown] || shown, parts: partsOf(content, options) });
        }
      } else if (s.kind === "if") for (const b of s.branches) visit(b.body);
    }
  };
  visit(script.body);
  return out;
}

/**
 * 式（Expr）の表示文字列を静的に推定する。文字列リテラル、文字列初期値を持つ変数（initial は "game.x" 形式のキーパスで参照、スコープ省略時は game）、
 * および両分岐が推定可能な三項演算子（より長い方を採用）に対応し、推定不能な場合は null を返す。
 */
export function estimateValue(expr: Expr, initial: (path: string) => unknown): string | null {
  const pathOf = (e: Expr): string | null => (e.kind === "name" ? e.name : e.kind === "member" ? ((p) => (p === null ? null : `${p}.${e.property}`))(pathOf(e.object)) : null);
  switch (expr.kind) {
    case "literal":
      return typeof expr.value === "string" && expr.value !== "" ? expr.value : null;
    case "name":
    case "member": {
      const path = pathOf(expr);
      if (path === null) return null;
      const v = initial(path) ?? (path.includes(".") ? undefined : initial(`game.${path}`));
      return typeof v === "string" && v !== "" ? v : null;
    }
    case "conditional": {
      const a = estimateValue(expr.then, initial);
      const b = estimateValue(expr.otherwise, initial);
      return a === null || b === null ? null : a.length >= b.length ? a : b;
    }
    default:
      return null;
  }
}

/** 溢れが検出されたページからチェックパネル表示用の警告 Diagnostic を生成する。 */
export function overflowDiagnostic(page: PageToMeasure, lines: number, fits: number, message: (lines: number, fits: number) => string, hint: string, previewLanguage = ""): OverflowDiagnostic {
  const excerpt = page.parts.map((p) => "br" in p ? "\n" : p.text).join("");
  return { severity: "warning", code: "text-overflow", message: message(lines, fits), file: page.file, line: page.line, hint, previewLanguage, excerpt };
}
