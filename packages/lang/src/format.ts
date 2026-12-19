import { normalizeBooleanArgs, parseArgs, parseLiteral, printLiteral } from "./args.ts";
import type { Argument } from "./ast.ts";
import { opensBody } from "./credits.ts";
import { formatExpr } from "./expr.ts";
import { parse, splitSetOp } from "./parser.ts";
import { splitBom } from "./encoding.ts";
import type { Registry } from "./registry.ts";

export interface FormatOptions {
  /** コマンド定義レジストリ（指定時は名前付きパラメータをコマンド仕様の定義順に並べ替える。未指定時は順序を維持する）。 */
  registry?: Registry;
  speakers?: readonly string[];
  /**
   * 行頭のインデント設定。数値の場合はブロック（@if、@while、@with、@choice、@define）のネスト1段あたりのスペース数、"tab" の場合はタブ1文字とする。
   * 省略時は既存のインデントを変更しない（liminalia.json の fmt.indent に対応）。
   */
  indent?: number | "tab";
  /** false の場合は式内の空白を整形しない（旧 lim fmt 互換動作。liminalia.json の fmt.expressions に対応）。省略時は整形する。 */
  expressions?: boolean;
}

/** 式の空白を整形する関数（整形無効時は入力をそのまま返す）。 */
type ExprFormatter = (src: string) => string;
const keepExpr: ExprFormatter = (src) => src;

/** インデント1段分の文字列を返す（インデント変更なしの場合は null）。 */
export function indentUnit(indent: unknown): string | null {
  if (indent === "tab") return "\t";
  return typeof indent === "number" && Number.isInteger(indent) && indent >= 0 && indent <= 8 ? " ".repeat(indent) : null;
}

/** 内部の行を1段インデントするブロック開始コマンド（@end で閉じる）。 */
const BLOCKS = new Set(["if", "while", "for", "with", "choice", "define"]);

export type FormatResult = { ok: true; text: string; changed: boolean } | { ok: false; reason: string };

/** パラメータ列をトークン単位に分割する（空白区切り。引用符 "…" や括弧 (…) の内部では分割しない。parseArgs と同じ規則）。 */
function tokens(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === " " || text[i] === "\t") {
      i++;
      continue;
    }
    const start = i;
    let quoted = false;
    let depth = 0;
    while (i < text.length && (quoted || depth > 0 || (text[i] !== " " && text[i] !== "\t"))) {
      if (quoted && text[i] === "\\") i++;
      else if (text[i] === '"') quoted = !quoted;
      else if (!quoted && text[i] === "(") depth++;
      else if (!quoted && text[i] === ")") depth--;
      i++;
    }
    out.push(text.slice(start, i));
  }
  return out;
}

const KEY = /^([a-z][a-z0-9-]*)=/;

/** `(式)` または `key=(式)` 形式のパラメータに含まれる式の空白を整形する。 */
function formatExprToken(token: string, fx: ExprFormatter): string {
  const kv = KEY.exec(token);
  const key = kv ? kv[0] : "";
  const value = token.slice(key.length);
  if (!value.startsWith("(") || !value.endsWith(")")) return token;
  return `${key}(${fx(value.slice(1, -1))})`;
}

/** 外しても同じ文字列として解釈される不要な引用符 "…" を除去する（空白、"、\、( を含む値、数値や真偽値と解釈される値、key= に見える値は維持する）。 */
function unquote(token: string): string {
  const kv = KEY.exec(token);
  const key = kv ? kv[0] : "";
  const value = token.slice(key.length);
  if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) return token;
  const literal = parseLiteral(value);
  if (literal.kind !== "string") return token;
  const s = literal.value;
  if (s === "" || /[\s"\\(){}]/.test(s) || s.startsWith("//") || (!kv && KEY.test(s))) return token;
  const parsed = parseArgs(key + s, 1);
  const bare = parsed.args[0];
  const singleArg = parsed.errors.length === 0 && parsed.args.length === 1;
  const sameKey = bare?.key === (kv?.[1] ?? null);
  const sameValue = bare?.value.kind === "string" && bare.value.value === s;
  return singleArg && sameKey && sameValue ? key + s : token;
}

function sameArgument(a: Argument, b: Argument): boolean {
  if (a.key !== b.key || a.value.kind !== b.value.kind) return false;
  if (a.value.kind === "string" && b.value.kind === "string") return a.value.value === b.value.value;
  return printLiteral(a.value) === printLiteral(b.value);
}

/** コマンドのパラメータ列を整形する。区切りを半角スペース1つに統一し、不要な引用符を外した上で、名前付きパラメータを定義順に並べ替える（同名キーが重複している場合は並べ替えない）。 */
function formatArgs(name: string, text: string, registry: Registry | undefined, fx: ExprFormatter): string {
  const spec = registry?.get(name);
  const tokenList = tokens(text);
  const parsed = parseArgs(text, 1);
  const original = parsed.args;
  const aligned = parsed.errors.length === 0 && original.length === tokenList.length && original.every((arg, i) => arg.text === tokenList[i]);
  const normalized = spec ? normalizeBooleanArgs(spec, original) : original;
  const list = tokenList.map((token, i) => {
    const candidate = unquote(token);
    if (!aligned) return formatExprToken(token, fx);
    if (!spec || candidate === token) return formatExprToken(candidate, fx);
    const args = [...original];
    args[i] = parseArgs(candidate, 1).args[0]!;
    const same = normalizeBooleanArgs(spec, args).every((arg, j) => sameArgument(arg, normalized[j]!));
    if (same) original[i] = args[i]!;
    return formatExprToken(same ? candidate : token, fx);
  });
  if (!spec) return list.join(" ");
  const order = Object.keys(spec.params);
  const keyOf = (t: string) => KEY.exec(t)?.[1] ?? null;
  const keys = list.map(keyOf).filter((k): k is string => k !== null);
  if (new Set(keys).size !== keys.length) return list.join(" ");
  const positional = list.filter((t) => keyOf(t) === null);
  const named = list.filter((t) => keyOf(t) !== null);
  const rank = (t: string) => {
    const r = order.indexOf(keyOf(t)!);
    return r < 0 ? order.length : r;
  };
  // 仕様に未定義のパラメータ名は元の相対順序を保ったまま末尾に配置する
  const sorted = named.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i);
  return [...positional, ...sorted.map((x) => x.t)].join(" ");
}

/**
 * .lim シナリオのコマンド行を書式整形する（lim fmt）。地の文や台詞の内容は変更しない（行末空白の除去と、indent 指定時のインデント調整のみ行う）。
 * - コマンド行: コマンド名とパラメータの間やパラメータ間の空白を1つに揃え、不要な引用符を除去し、名前付きパラメータを仕様順に並べる
 * - 式（@if / @elif / @while の条件、@set / @let の右辺、`(式)` パラメータ）: 演算子前後の空白を正規化する（expr.ts の formatExpr）
 * - 選択肢: `-> ` 以降のジャンプ先とパラメータをコマンド行と同様に整形する
 * - ラベル、コメント: 行末の空白を除去する
 * - インデント: indent 指定時はブロックのネスト深さに揃える（未指定時は変更しない）。@script や @html 等の生テキストブロック内部は一切変更しない
 * 構文エラーがあるファイルは誤変換を防ぐため整形せず失敗を返す。整形の前後で AST は一致する。
 */
export function formatLim(source: string, file: string, options: FormatOptions = {}): FormatResult {
  const parsed = parse(source, file, options.speakers ? { speakers: options.speakers } : {});
  const errors = parsed.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) return { ok: false, reason: `構文エラーがあります（${errors[0]!.line} 行目: ${errors[0]!.message}）` };

  // 先頭の UTF-8 BOM は一時的に外して1行目のコマンドも整形対象にし、出力時に先頭へ戻す
  const { bom, text: body } = splitBom(source);
  const newline = body.includes("\r\n") ? "\r\n" : "\n";
  const rows = body.split(/\r?\n/);
  const out: string[] = [];
  const unit = indentUnit(options.indent);
  const fx = options.expressions === false ? keepExpr : formatExpr;
  /** 現在開いているブロック名のスタック（"choice" の内部では選択肢行も対象になる）。 */
  const blocks: string[] = [];
  /** 現在行に適用するインデント文字列を返す（インデント変更なしなら元の文字列）。back=true はブロック終了行や分岐切り替え行（1段浅くする）。 */
  const indentOf = (original: string, back = false) => (unit === null ? original : unit.repeat(Math.max(0, blocks.length - (back ? 1 : 0))));
  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i]!;
    const indent = /^[ \t]*/.exec(raw)![0];
    const line = raw.slice(indent.length).replace(/[ \t]+$/, "");
    if (line === "") {
      out.push("");
      continue;
    }
    if (blocks.at(-1) === "choice" && line !== "@end" && !line.startsWith("//")) {
      out.push(indentOf(indent) + formatOption(line, fx));
      continue;
    }
    if (!line.startsWith("@")) {
      out.push(indentOf(indent) + line);
      continue;
    }
    const m = /^@(\S*)(?:\s+(.*))?$/u.exec(line)!;
    const name = m[1]!;
    const rest = (m[2] ?? "").trim();
    if (name === "script" || opensBody(name, rest)) {
      // 単独の @end 行まで本体テキストをそのままコピーする（@html や @staff-roll の開始行のパラメータのみ整形する）
      const at = indentOf(indent);
      out.push(at + (name === "script" ? "@script" : formatCommand(name, rest, options.registry, fx)));
      let j = i + 1;
      for (; j < rows.length && rows[j]!.trim() !== "@end"; j++) out.push(rows[j]!);
      if (j < rows.length) out.push(unit === null ? rows[j]!.replace(/[ \t]+$/, "") : `${at}@end`);
      i = j;
      continue;
    }
    if (name === "end") {
      out.push(indentOf(indent, true) + "@end");
      blocks.pop();
      continue;
    }
    if (name === "elif" || name === "else") {
      out.push(indentOf(indent, true) + formatCommand(name, rest, options.registry, fx));
      continue;
    }
    out.push(indentOf(indent) + formatCommand(name, rest, options.registry, fx));
    if (BLOCKS.has(name)) blocks.push(name);
  }
  const text = bom + out.join(newline);
  return { ok: true, text, changed: text !== source };
}

function formatCommand(name: string, rest: string, registry: Registry | undefined, fx: ExprFormatter): string {
  if (rest === "") return `@${name}`;
  switch (name) {
    case "if":
    case "elif":
    case "while":
    case "return":
      // 条件式や戻り値式の空白を整形する
      return `@${name} ${fx(rest)}`;
    case "for":
    case "function":
    case "define":
    case "use":
      return `@${name} ${rest}`;
    case "with": {
      // `@with マクロ名 パラメータ…` は該当マクロの呼び出しと同じ規則でパラメータを整形する
      const m = /^(\S+)(?:\s+(.*))?$/.exec(rest)!;
      return m[2] ? `@with ${m[1]} ${formatArgs(m[1]!, m[2], registry, fx)}` : `@with ${m[1]}`;
    }
    case "set": {
      const s = splitSetOp(rest)!;
      return `@set ${fx(s.target)} ${s.op} ${fx(s.value)}`;
    }
    case "let": {
      const l = /^(\S+?)\s*([+\-*/]?=)\s*(.*)$/u.exec(rest)!;
      return `@let ${l[1]} ${l[2]} ${fx(l[3]!)}`;
    }
    case "jump":
    case "call":
      return `@${name} ${tokens(rest).map(unquote).map((t) => formatExprToken(t, fx)).join(" ")}`;
    default:
      return `@${name} ${formatArgs(name, rest, registry, fx)}`;
  }
}

/** 選択肢行 `- 表示テキスト -> ジャンプ先 パラメータ…` を整形する。表示テキスト部分は変更しない。 */
function formatOption(line: string, fx: ExprFormatter): string {
  const arrow = line.lastIndexOf(" -> ");
  if (arrow < 0) return line;
  return `${line.slice(0, arrow)} -> ${tokens(line.slice(arrow + 4)).map(unquote).map((t) => formatExprToken(t, fx)).join(" ")}`;
}
