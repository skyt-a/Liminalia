import type { Inline, Script, Statement } from "./ast.ts";
import { splitBom, stripBom } from "./encoding.ts";
import { parse } from "./parser.ts";
import { hash } from "./text-hash.ts";

/**
 * 文章校正およびテキスト抽出・書き戻しユーティリティ。
 * - 収録用の台本・校正用テキスト書き出し（lim script-export、Studio のエクスポート機能）: 本文（台詞、地の文、選択肢ラベル）とシーン見出しのみを
 *   ファイル単位でプレーンテキストまたは印刷向け HTML として出力する。台詞には話者名を添え、ルビはテキスト形式では `｜親文字《よみ》`、HTML 形式では `<ruby>` で出力する。
 * - 本文の抽出と書き戻し（lim prose extract / apply）: 本文行のみを行番号・ハッシュ付きで抽出し、校正後のテキストを読み込んで
 *   本文以外の構造（行種別、話者、インラインコマンド・式、選択肢のジャンプ先）が変化していないことを検証したうえで元のシナリオへ反映する。
 * - 青空文庫形式のルビ（`《》`）と Liminalia 形式（`{r 親文字|よみ}`）の相互変換（プレーンテキストからのインポートでも使用）。
 */

/**
 * 青空文庫形式のルビ正規表現（縦線付きの `｜親文字《よみ》`、および縦線なしの `漢字《かなよみ》`）。
 * 縦線なし形式は読みがひらがな・カタカナ・長音のみの場合に限定し、「絵画《星月夜》」のような作品名括弧との誤一致を防ぐ。
 * キャプチャグループ 1 または 2 に親文字、3 または 4 に読みが入る。静的チェックの `aozora-ruby` 診断でも使用する。
 */
export const AOZORA_RUBY = /[｜|]([^｜|《》\s]+)《([^《》]+)》|([\p{sc=Han}々〆ヵヶ]+)《([\p{sc=Hiragana}\p{sc=Katakana}ー]+)》/gu;

/** 本文中の青空文庫形式ルビ（`《》`）を `{r 親文字|よみ}` に変換する（テキストインポートおよび lim prose apply 用）。ルビ構文内で使用できない `{`, `}`, `\\` を含む箇所は変換しない。 */
export function aozoraToRuby(text: string): string {
  return text.replace(AOZORA_RUBY, (all, a?: string, b?: string, c?: string, d?: string) => {
    const base = a ?? c!;
    const reading = b ?? d!;
    return /[{}\\|]/.test(base + reading) ? all : `{r ${base}|${reading}}`;
  });
}

/** .lim 本文行内の `{r 親文字|よみ}` を `｜親文字《よみ》` 形式に変換する（lim prose extract のデフォルト形式）。 */
export function rubyToAozora(text: string): string {
  return text.replace(/\{r ([^|{}\\]+)\|([^{}\\]+)\}/g, (_all, base: string, reading: string) => `｜${base}《${reading}》`);
}

// ---- 校正用テキスト書き出し（lim script-export） ----

export type ScriptExportFormat = "text" | "html";

/** インライン要素列を表示用文字列に整形する（ルビは出力形式に応じて変換、`{br}` は改行、式展開は `{= 式}` のまま残し、インラインコマンドやクリック待ちは出力しない）。 */
function shownText(content: readonly Inline[], style: ScriptExportFormat): string {
  let out = "";
  for (const n of content) {
    switch (n.kind) {
      case "text":
        out += style === "html" ? escapeHtml(n.text) : n.text;
        break;
      case "ruby":
        out += style === "html" ? `<ruby>${escapeHtml(n.base)}<rt>${escapeHtml(n.reading)}</rt></ruby>` : `｜${n.base}《${n.reading}》`;
        break;
      case "value":
        out += style === "html" ? `<code>{= ${escapeHtml(n.source)}}</code>` : `{= ${n.source}}`;
        break;
      case "br":
        out += style === "html" ? "<br>" : "\n";
        break;
      case "image":
        break;
      case "click":
      case "noclick":
      case "command":
        break;
      default:
        if ("children" in n) out += shownText(n.children, style);
    }
  }
  return out;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** 書き出し対象の 1 行分のデータ（line は元 .lim ファイル上の 1 始まり行番号）。 */
export interface ScriptExportLine {
  line: number;
  kind: "label" | "say" | "prose" | "option";
  /** 話者名（say 行のみ。`{name …}` による表示名上書きがある場合はその表示名）。 */
  speaker?: string;
  text: string;
}

/** シナリオ AST から本文行とシーン見出しを記述順に抽出する（`@if` 等の分岐内部も含め、演出コマンド行は除外する）。 */
export function scriptExportLines(script: Script, style: ScriptExportFormat = "text"): ScriptExportLine[] {
  const out: ScriptExportLine[] = [];
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      if (s.kind === "label") out.push({ line: s.line, kind: "label", text: s.name });
      else if (s.kind === "say") out.push({ line: s.line, kind: "say", speaker: s.name ? shownText(s.name, "text") : s.speaker, text: shownText(s.content, style) });
      else if (s.kind === "prose") out.push({ line: s.line, kind: "prose", text: shownText(s.content, style) });
      else if (s.kind === "choice") for (const o of s.options) out.push({ line: o.line, kind: "option", text: shownText(o.content, style) });
      else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(script.body);
  return out;
}

/** 話者名と台詞本文を連結する（欧文クォートで始まる `Yui "…"` 形式の台詞では間に半角スペースを挟む）。 */
const joinSpeaker = (speaker: string, text: string) => `${speaker}${/^["“]/.test(text) ? " " : ""}${text}`;

/** 1 ファイル分のシナリオ本文を校正用プレーンテキストに整形する。o.lines が true の場合は各行の先頭に .lim の行番号とタブを付与する。 */
export function scriptExportText(file: string, script: Script, o: { lines?: boolean; choiceLabel?: string } = {}): string {
  const rows: string[] = [`${file}.lim`, ""];
  const choice = o.choiceLabel ?? "選択肢";
  for (const l of scriptExportLines(script, "text")) {
    if (l.kind === "label") {
      // シーン見出しの直前には空行を 1 行入れる
      if (rows.at(-1) !== "") rows.push("");
      rows.push(`# ${l.text}`);
      continue;
    }
    const body = l.kind === "say" ? joinSpeaker(l.speaker!, l.text) : l.kind === "option" ? `${choice}: ${l.text}` : l.text;
    // 行番号表示時は {br} による折り返し行の先頭にもタブを入れて列位置を揃える
    const text = o.lines ? body.replace(/\n/g, "\n\t") : body;
    rows.push(o.lines ? `${l.line}\t${text}` : text);
  }
  return `${rows.join("\n")}\n`;
}

/** 1 ファイル分のシナリオ本文を校正・印刷用の単一 HTML（外部アセット依存なし）に整形する。 */
export function scriptExportHtml(file: string, script: Script, o: { lang?: string; choiceLabel?: string; title?: string } = {}): string {
  const choice = o.choiceLabel ?? "選択肢";
  const rows: string[] = [];
  for (const l of scriptExportLines(script, "html")) {
    const no = `<span class="no">${l.line}</span>`;
    if (l.kind === "label") rows.push(`<h2 id="${escapeHtml(l.text)}">${no}# ${escapeHtml(l.text)}</h2>`);
    else if (l.kind === "say") rows.push(`<p class="say">${no}<b>${escapeHtml(l.speaker!)}</b>${/^["“]/.test(l.text) ? " " : ""}${l.text}</p>`);
    else if (l.kind === "option") rows.push(`<p class="option">${no}<span class="mark">${escapeHtml(choice)}</span>${l.text}</p>`);
    else rows.push(`<p>${no}${l.text}</p>`);
  }
  const title = escapeHtml(o.title ? `${o.title} ${file}.lim` : `${file}.lim`);
  return `<!doctype html>
<html lang="${escapeHtml(o.lang ?? "ja")}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body { font-family: serif; line-height: 1.9; max-width: 44em; margin: 2em auto; padding: 0 1em; color: #222; background: #fff; }
h1 { font-size: 1.2em; }
h2 { font-size: 1em; margin: 2em 0 0.5em; border-bottom: 0.5px solid #999; }
p { margin: 0.2em 0; padding-left: 3.5em; text-indent: -3.5em; white-space: pre-wrap; }
.no { display: inline-block; width: 3em; margin-right: 0.5em; color: #888; font-family: sans-serif; font-size: 0.8em; text-align: right; text-indent: 0; }
h2 .no { width: auto; }
.say b { margin-right: 0.2em; }
.mark { margin-right: 0.5em; color: #666; font-family: sans-serif; font-size: 0.8em; }
code { font-size: 0.85em; color: #555; }
@media print { body { margin: 0; } }
</style>
</head>
<body>
<h1>${title}</h1>
${rows.join("\n")}
</body>
</html>
`;
}

// ---- 本文の抽出と書き戻し（lim prose） ----

export type ProseRuby = "aozora" | "lim";

/** 抽出された本文 1 行分のエントリ。ファイル名、行番号、および抽出時点の行ハッシュ（書き戻し時の元行変更検知用）を持つ。 */
export interface ProseEntry {
  file: string;
  line: number;
  hash: string;
  /** 校正対象の本文文字列（台詞は話者名から、選択肢は `-` から ` -> ` の手前まで。行頭インデントは含まない）。 */
  text: string;
}

/** 行頭・行末の半角スペースとタブ（および末尾 CR）を除去する（全角スペースは本文の字下げとして意図的に使われるため維持する）。 */
const strip = (row: string) => row.replace(/^[ \t]+|[ \t\r]+$/g, "");

/** インデントと行末空白を除いた行内容の短縮ハッシュ（先頭 6 文字）を計算する。 */
const lineHash = (row: string) => hash(strip(row)).slice(0, 6);

/** 選択肢行を校正対象のラベル部分（`- テキスト`）と末尾のジャンプ先・条件部分（` -> ジャンプ先 …`）に分割する。 */
function splitOption(row: string): { text: string; rest: string } | null {
  const trimmed = strip(row);
  const arrow = trimmed.lastIndexOf(" -> ");
  return trimmed.startsWith("- ") && arrow > 0 ? { text: trimmed.slice(0, arrow), rest: trimmed.slice(arrow) } : null;
}

/** シナリオから本文行（台詞、地の文、選択肢）を抽出する。ruby が `"aozora"` の場合は `{r 親|よみ}` を `｜親《よみ》` に変換する。 */
export function proseEntries(file: string, source: string, speakers: readonly string[] = [], ruby: ProseRuby = "aozora"): ProseEntry[] {
  const rows = stripBom(source).split("\n").map((r) => r.replace(/\r$/, ""));
  const out: ProseEntry[] = [];
  for (const l of scriptExportLines(parse(source, file, { speakers }))) {
    if (l.kind === "label") continue;
    const row = rows[l.line - 1] ?? "";
    const text = l.kind === "option" ? (splitOption(row)?.text ?? null) : strip(row);
    if (text === null) continue;
    out.push({ file, line: l.line, hash: lineHash(row), text: ruby === "aozora" ? rubyToAozora(text) : text });
  }
  return out;
}

/** 抽出テキスト先頭に出力する編集者向けガイドコメント。 */
const HEADER = {
  ja: "// lim prose: 行の頭の [ … ] は変えずに、その後ろの本文だけを直します。行を足したり消したりしません。",
  en: "// lim prose: Edit only the text after the [ … ] at the start of each line. Don't add or delete lines.",
};

/** 抽出した本文エントリ群を単一の校正用テキスト文書にまとめる（先頭にガイドとルビ形式ヘッダーを置き、ファイルごとに `// file:` で区切る）。 */
export function proseDocument(entries: readonly ProseEntry[], ruby: ProseRuby = "aozora", language: "ja" | "en" = "ja"): string {
  const rows = [HEADER[language], `// ruby: ${ruby}`];
  let current = "";
  for (const e of entries) {
    if (e.file !== current) {
      rows.push("", `// file: ${e.file}`);
      current = e.file;
    }
    rows.push(`[${e.file}:${e.line} ${e.hash}] ${e.text}`);
  }
  return `${rows.join("\n")}\n`;
}

/** 校正後のテキスト文書をパースする。`[file:line#hash]` 形式として解釈できない行（コメントと空行を除く）は problems に記録する。 */
export function readProseDocument(text: string): { ruby: ProseRuby; entries: ProseEntry[]; problems: { line: number; text: string }[] } {
  let ruby: ProseRuby = "lim";
  const entries: ProseEntry[] = [];
  const problems: { line: number; text: string }[] = [];
  for (const [i, raw] of stripBom(text).split("\n").entries()) {
    const row = raw.replace(/\r$/, "");
    if (row.trim() === "") continue;
    if (row.startsWith("//")) {
      const m = /^\/\/\s*ruby:\s*(aozora|lim)\s*$/.exec(row);
      if (m) ruby = m[1] as ProseRuby;
      continue;
    }
    const m = /^\[([^\]]+):(\d+) ([0-9a-f]{6})\] ?(.*)$/.exec(row);
    if (!m) {
      problems.push({ line: i + 1, text: row });
      continue;
    }
    entries.push({ file: m[1]!, line: Number(m[2]), hash: m[3]!, text: m[4]! });
  }
  return { ruby, entries, problems };
}

/** ステートメントから本文テキストを除いた構造スケルトン（行種別、話者、表示名有無、インラインコマンドや式の並び）を JSON 文字列化する。校正前後でこれが一致しない行は書き戻しを拒否する。 */
function skeleton(statement: Statement | undefined): string | null {
  if (!statement) return null;
  const inline = (content: readonly Inline[]): unknown[] =>
    content.flatMap((n): unknown[] => {
      if (n.kind === "command") return [{ command: n.name, args: n.args.map((a) => ({ key: a.key, value: a.value.kind === "expr" ? a.value.source : a.value })) }];
      if (n.kind === "value") return [{ value: n.source }];
      if (n.kind === "click" || n.kind === "noclick") return [n.kind];
      return "children" in n ? inline(n.children) : [];
    });
  if (statement.kind === "say") return JSON.stringify({ say: statement.speaker, name: !!statement.name, inline: inline(statement.content) });
  if (statement.kind === "prose") return JSON.stringify({ prose: true, inline: inline(statement.content) });
  if (statement.kind === "choice") {
    const o = statement.options[0];
    return o ? JSON.stringify({ option: true, target: o.target, args: o.args.map((a) => ({ key: a.key, value: a.value.kind === "expr" ? a.value.source : a.value })), inline: inline(o.content) }) : null;
  }
  return null;
}

/** 単一行をパースして構造スケルトンを取得する（選択肢行はダミーの `@choice 〜 @end` で囲んでパースする）。構文エラーがある場合は null を返す。 */
function rowSkeleton(row: string, option: boolean, speakers: readonly string[]): string | null {
  const text = option ? `@choice\n${row}\n@end` : row;
  const script = parse(text, "prose", { speakers });
  if (script.diagnostics.some((d) => d.severity === "error") || script.body.length !== 1) return null;
  return skeleton(script.body[0]);
}

export interface ProseApplyResult {
  /** 書き戻し後のシナリオ全文（適用された変更が 0 件なら元の文字列のまま）。 */
  text: string;
  applied: number;
  unchanged: number;
  /** 書き戻しを拒否した行とその理由（`stale`: 抽出後に元のシナリオ行が変更された、`shape`: 本文以外の構造変更または構文エラー、`missing`: 対象行が存在しない）。 */
  rejected: { line: number; reason: "stale" | "shape" | "missing"; text: string }[];
}

/**
 * 校正後の本文エントリ群を単一シナリオファイルへ書き戻す。
 * 元ファイルの行ハッシュが抽出時と一致し、かつ校正後も本文以外の構造スケルトンが変化していない行のみを反映する。
 * 元のインデントおよび選択肢の ` -> ` 以降はそのまま維持し、ruby が `"aozora"` の場合は青空文庫ルビを `{r 親|よみ}` に戻す。
 */
export function applyProse(source: string, entries: readonly ProseEntry[], speakers: readonly string[] = [], ruby: ProseRuby = "lim"): ProseApplyResult {
  // 先頭 BOM は一旦分離して処理し、書き戻し時に復元する（proseEntries と行分割を一致させるため）
  const { bom, text: body } = splitBom(source);
  const newline = body.includes("\r\n") ? "\r\n" : "\n";
  const rows = body.split(/\r?\n/);
  const out: ProseApplyResult = { text: source, applied: 0, unchanged: 0, rejected: [] };
  for (const e of entries) {
    const row = rows[e.line - 1];
    if (row === undefined) {
      out.rejected.push({ line: e.line, reason: "missing", text: e.text });
      continue;
    }
    if (lineHash(row) !== e.hash) {
      out.rejected.push({ line: e.line, reason: "stale", text: e.text });
      continue;
    }
    const indent = /^[ \t]*/.exec(row)![0];
    const option = splitOption(row);
    const text = ruby === "aozora" ? aozoraToRuby(e.text) : e.text;
    const next = option ? `${indent}${strip(text)}${option.rest}` : `${indent}${strip(text)}`;
    if (next === row) {
      out.unchanged++;
      continue;
    }
    const before = rowSkeleton(strip(row), !!option, speakers);
    const after = rowSkeleton(strip(next), !!option, speakers);
    if (before === null || after === null || before !== after || (option && !strip(text).startsWith("- "))) {
      out.rejected.push({ line: e.line, reason: "shape", text: e.text });
      continue;
    }
    rows[e.line - 1] = next;
    out.applied++;
  }
  if (out.applied > 0) out.text = bom + rows.join(newline);
  return out;
}

/** 行内容から prose 用の 6 文字ハッシュを計算する（テストおよび書き戻し前の事前検証用）。 */
export function proseLineHash(row: string): string {
  return lineHash(row);
}
