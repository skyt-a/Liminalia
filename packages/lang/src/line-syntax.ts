/**
 * 入力途中のシナリオ1行を解析するユーティリティ。通常のパーサ（parse）は完成した行を前提とするため、
 * 入力補完、ホバー説明、定義へ移動などでカーソル位置の構文要素を特定するために使用する（VS Code 拡張および Studio の定義移動 goto.ts で共用）。
 */

import { normalizeBooleanArgs, parseLiteral } from "./args.ts";
import type { Argument } from "./ast.ts";
import { opensBody } from "./credits.ts";
import type { CommandSpec } from "./registry.ts";

/** 対象行が属するブロック種別。choice は @choice 内の選択肢領域、script は @script や @html 等の生テキストブロック内部を表す。 */
export type Block = "root" | "choice" | "script";

const BLOCKS = new Set(["if", "while", "for", "with", "choice", "define"]);

/** 行頭インデントと行末の空白（ASCII スペース、タブ、CR）を除去する。全角スペースは本文の一部になりうるため残す。 */
export function trimIndent(line: string): string {
  return line.replace(/^[ \t]+/, "").replace(/[ \t\r]+$/, "");
}

export function indentOf(line: string): number {
  return /^[ \t]*/.exec(line)![0].length;
}

/** 1 行分だけブロックの入れ子を進める。生テキストと選択肢では @end だけを解釈する。 */
function advanceBlock(stack: string[], line: string): void {
  const t = trimIndent(line);
  if (!t.startsWith("@")) return;
  if (stack.at(-1) === "script" || stack.at(-1) === "choice") {
    if (t === "@end") stack.pop();
    return;
  }
  const m = /^@(\S*)(?:\s+(.*))?$/.exec(t);
  if (!m) return;
  if (m[1] === "script" || opensBody(m[1]!, m[2] ?? "")) stack.push("script");
  else if (BLOCKS.has(m[1]!)) stack.push(m[1]!);
  else if (m[1] === "end") stack.pop();
}

function currentBlock(stack: readonly string[]): Block {
  const top = stack.at(-1);
  return top === "script" || top === "choice" ? top : "root";
}

/** line 行目（0始まり）が属するブロック種別を判定する。 */
export function blockAt(lines: readonly string[], line: number): Block {
  const stack: string[] = [];
  for (let i = 0; i < line && i < lines.length; i++) advanceBlock(stack, lines[i]!);
  return currentBlock(stack);
}

/** 同じ原稿の複数行を調べるための索引。要求された位置まで一度だけ読み、編集時には作り直す。 */
export function blockLookup(lines: readonly string[]): (line: number) => Block {
  const stack: string[] = [];
  const blocks: Block[] = ["root"];
  return (line) => {
    const end = Math.min(lines.length, line);
    while (blocks.length <= end) {
      advanceBlock(stack, lines[blocks.length - 1]!);
      blocks.push(currentBlock(stack));
    }
    return blocks[end] ?? "root";
  };
}

/** パラメータ1つ分のトークン情報（`key=value` または名前なしのパラメータ）。位置は行頭からの0始まりオフセット。 */
export interface Token {
  start: number;
  end: number;
  text: string;
  /** `key=` 付きパラメータのキー名（名前なしのパラメータでは null）。 */
  key: string | null;
  /** 値部分の開始オフセット（`key=` の直後、またはトークン先頭）。 */
  valueStart: number;
}

/**
 * line の範囲 [from, to) をパラメータトークン列に分割する（parseArgs と同じ分割規則。
 * 空白で区切るが、引用符 `"…"` や括弧 `(…)` 内部の空白では分割しない）。
 */
export function tokenize(line: string, from: number, to: number = line.length): Token[] {
  const out: Token[] = [];
  let i = from;
  while (i < to) {
    if (line[i] === " " || line[i] === "\t") {
      i++;
      continue;
    }
    const start = i;
    let quoted = false;
    let depth = 0;
    while (i < to && (quoted || depth > 0 || (line[i] !== " " && line[i] !== "\t"))) {
      if (quoted && line[i] === "\\") i++;
      else if (line[i] === '"') quoted = !quoted;
      else if (!quoted && line[i] === "(") depth++;
      else if (!quoted && line[i] === ")") depth--;
      i++;
    }
    const end = Math.min(i, to);
    const text = line.slice(start, end);
    const kv = /^([a-z][a-z0-9-]*)=/.exec(text);
    out.push({ start, end, text, key: kv ? kv[1]! : null, valueStart: kv ? start + kv[0].length : start });
  }
  return out;
}

/** 行内のコマンド記述位置（行頭コマンド `@名前 …` または本文中のインラインコマンド `{@名前 …}`）。 */
export interface CommandSite {
  name: string;
  /** `@` の文字オフセット。 */
  at: number;
  nameStart: number;
  nameEnd: number;
  /** パラメータ領域の開始および終了オフセット。 */
  argsStart: number;
  end: number;
  args: Token[];
  inline: boolean;
}

function siteFrom(line: string, at: number, end: number, inline: boolean): CommandSite {
  const nameStart = at + 1;
  let nameEnd = nameStart;
  while (nameEnd < end && !/\s/.test(line[nameEnd]!)) nameEnd++;
  const argsStart = Math.min(end, nameEnd + 1);
  return { name: line.slice(nameStart, nameEnd), at, nameStart, nameEnd, argsStart, end, args: tokenize(line, argsStart, end), inline };
}

/** 本文中に含まれるインラインコマンド `{@…}` の一覧を抽出する（未閉鎖の場合は行末までを対象とする）。 */
export function inlineCommands(line: string, from = 0): CommandSite[] {
  const out: CommandSite[] = [];
  for (let i = from; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c !== "{" || line[i + 1] !== "@") continue;
    let j = i + 2;
    let quoted = false;
    let depth = 0;
    while (j < line.length && (quoted || depth > 0 || line[j] !== "}")) {
      if (quoted && line[j] === "\\") j++;
      else if (line[j] === '"') quoted = !quoted;
      else if (!quoted && line[j] === "(") depth++;
      else if (!quoted && line[j] === ")") depth--;
      j++;
    }
    out.push(siteFrom(line, i + 1, Math.min(j, line.length), true));
    i = j;
  }
  return out;
}

/** カーソル位置（offset）にあるコマンド記述（行頭コマンドまたは本文中の `{@…}`）を返す。 */
export function commandSiteAt(line: string, offset: number, block: Block): CommandSite | null {
  if (block === "script") return null;
  const indent = indentOf(line);
  if (block === "root" && line[indent] === "@") {
    const end = line.replace(/[ \t\r]+$/, "").length;
    return offset >= indent ? siteFrom(line, indent, Math.max(end, offset), false) : null;
  }
  if (block === "root" && (line.startsWith("//", indent) || line[indent] === "#")) return null;
  return inlineCommands(line).find((s) => offset > s.at && offset <= s.end) ?? null;
}

/** 選択肢行 `- 表示テキスト -> ジャンプ先 key=value…` のジャンプ先とパラメータ情報。 */
export interface OptionSite {
  /** ` -> ` の開始オフセット。 */
  arrow: number;
  target: Token;
  args: Token[];
}

export function optionSite(line: string): OptionSite | null {
  const indent = indentOf(line);
  if (!line.startsWith("- ", indent) && !(line.slice(indent) === "-")) return null;
  const arrow = line.lastIndexOf(" -> ");
  if (arrow < indent) return null;
  const end = line.replace(/[ \t\r]+$/, "").length;
  let start = arrow + 4;
  while (start < end && line[start] === " ") start++;
  const tokens = tokenize(line, start, end);
  const first = tokens[0];
  const target: Token = first && first.start === start ? { ...first, key: null, valueStart: first.start } : { start, end: start, text: "", key: null, valueStart: start };
  return { arrow, target, args: tokens.slice(target.text === "" ? 0 : 1) };
}

/** カーソル位置（offset）を含むトークンを返す（境界上の位置も含む）。 */
export function tokenAt(tokens: readonly Token[], offset: number): Token | null {
  return tokens.find((t) => offset >= t.start && offset <= t.end) ?? null;
}

/**
 * トークン列を仕様上のパラメータ名に対応付ける（名前なしのパラメータは positional の順に割り当て、値の引用符 `"…"` は除去する）。
 * spec 指定時は構文チェックやランタイムと同じ正規化（normalizeBooleanArgs）を適用する:
 * 旧パラメータ名（fade= → time など）の読み替え、対象を取らないコマンドでの裸の時間指定（`@mask 600ms`）の bare パラメータへの割り当て、真偽値フラグ省略形（`wait`）の解釈を行う。
 */
export function namedArgs(tokens: readonly Token[], positional: readonly string[], spec?: CommandSpec): Map<string, { token: Token; value: string }> {
  const out = new Map<string, { token: Token; value: string }>();
  const names = argNames(tokens, positional, spec);
  tokens.forEach((t, i) => {
    const name = names[i];
    if (name === undefined) return;
    const raw = t.text.slice(t.valueStart - t.start);
    const value = raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2 ? raw.slice(1, -1) : raw;
    out.set(name, { token: t, value });
  });
  return out;
}

/** 各トークンに対応する仕様上のパラメータ名の配列を返す（対応する名前がない箇所は undefined）。 */
export function argNames(tokens: readonly Token[], positional: readonly string[], spec?: CommandSpec): (string | undefined)[] {
  const keys = spec
    ? normalizeBooleanArgs(
        spec,
        tokens.map((t): Argument => ({ key: t.key, value: parseLiteral(t.text.slice(t.valueStart - t.start)), column: t.start + 1 })),
      ).map((a) => a.key)
    : tokens.map((t) => t.key);
  let p = 0;
  return keys.map((key) => key ?? positional[p++]);
}

/** カーソル位置が名前なしのパラメータとして何番目（0始まり）に当たるかを返す。 */
export function positionalIndex(tokens: readonly Token[], token: Token | null, offset: number): number {
  let n = 0;
  for (const t of tokens) {
    if (token ? t === token : t.start >= offset) break;
    if (t.key === null) n++;
  }
  return n;
}
