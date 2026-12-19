import { normalizeBooleanArgs, parseArgs, parseLiteral, type CommandSpec, type Literal, type ParamType } from "@liminalia/lang";

/**
 * ブロック UI のフォーム編集結果をシナリオのコマンド行テキストに反映して書き換えるユーティリティ。
 * デフォルト値と等しいパラメータは省略する。名前なしの位置パラメータは仕様順に先頭へ配置し、
 * 名前付きパラメータ（`key=value`）は既存の並び順を維持したまま新規追加分のみ仕様順で末尾に追加する。
 * コマンド仕様に未定義のパラメータも元の表記を壊さずそのまま保持する。
 */

/** パラメータ名 → 新しい値のリテラル表記（.lim 構文）。null はパラメータ削除を表す。 */
export type ArgEdits = Readonly<Record<string, string | null>>;

/** フォームの入力文字列を .lim 上のリテラル表記に整形する。空欄の場合は null（記述省略）を返す。 */
export function formatValue(type: ParamType, input: string): string | null {
  const v = input.trim();
  if (v === "") return null;
  // 丸括弧で囲まれた式はそのまま返す
  if (v.startsWith("(") && v.endsWith(")")) return v;
  switch (type.kind) {
    case "duration":
      return /^\d+(\.\d+)?$/.test(v) ? `${v}ms` : v;
    case "number":
    case "int":
    case "bool":
    case "color":
      return v;
    default:
      return /[\s"(){}]/.test(v) || (v.startsWith("#") && type.kind !== "target") ? JSON.stringify(v) : v;
  }
}

/** 2 つのリテラル表記が意味的に同値かどうかを判定する（例: "1s" と "1000ms"）。 */
export function sameValue(a: string, b: string): boolean {
  return literalKey(parseLiteral(a)) === literalKey(parseLiteral(b));
}

function literalKey(v: Literal): string {
  switch (v.kind) {
    case "duration":
      return `d:${v.ms}`;
    case "number":
      return `n:${v.value}`;
    case "string":
      return `s:${v.value}`;
    case "bool":
      return `b:${v.value}`;
    case "color":
      return `c:${v.value.toLowerCase()}`;
    case "expr":
      return `e:${v.source}`;
  }
}

interface Token {
  key: string | null;
  text: string;
  value: Literal;
}

/** パラメータ列の文字列を元の表記を保ったままトークン単位に分解する。 */
function tokens(argsText: string, spec: CommandSpec): Token[] {
  const { args } = parseArgs(argsText, 1);
  const normalized = normalizeBooleanArgs(spec, args);
  return args.map((a, i) => {
    const start = a.column - 1;
    const end = i + 1 < args.length ? args[i + 1]!.column - 1 : argsText.length;
    const raw = argsText.slice(start, end).trim();
    const resolved = normalized[i]!;
    // フラグ名のみで書かれた boolean 省略記法（例: wait）は値を "true" とし、位置指定の時間（@mask 600ms）や旧パラメータ名（fade=）は元の表記を維持する
    const shorthand = a.key === null && resolved.key !== null && resolved.value !== a.value;
    return { key: resolved.key, text: shorthand ? "true" : a.key === null ? raw : raw.slice(a.key.length + 1), value: resolved.value };
  });
}

/** コマンド本体（例: `show アカリ smile at=left`）のパラメータを指定された編集内容で書き換える。 */
export function rewriteCommand(source: string, spec: CommandSpec, edits: ArgEdits): string {
  const m = /^@?([a-z][a-z0-9-]*)(?:\s+(.*))?$/s.exec(source.trim());
  if (!m) return source;
  const name = m[1]!;
  const given = tokens(m[2] ?? "", spec);

  // 現在の指定値をパラメータ名ごとに分類する（名前なしの位置パラメータは仕様上のパラメータ名に対応付ける）
  const positional = new Map<string, string>();
  const keyed: { key: string; text: string }[] = [];
  const extraPositional: string[] = [];
  let position = 0;
  for (const t of given) {
    if (t.key === null) {
      const p = spec.positional[position++];
      if (p === undefined) extraPositional.push(t.text);
      else positional.set(p, t.text);
    } else keyed.push({ key: t.key, text: t.text });
  }

  for (const [param, value] of Object.entries(edits)) {
    const isPositional = spec.positional.includes(param);
    const def = spec.params[param]?.default;
    const drop = value === null || (def !== undefined && sameValue(value, def));
    if (isPositional) {
      const at = keyed.findIndex((k) => k.key === param);
      if (at >= 0) keyed.splice(at, 1);
      if (drop && !spec.params[param]?.required) positional.delete(param);
      else if (value !== null) positional.set(param, value);
      continue;
    }
    const at = keyed.findIndex((k) => k.key === param);
    if (drop) {
      if (at >= 0) keyed.splice(at, 1);
    } else if (at >= 0) keyed[at] = { key: param, text: value! };
    else keyed.push({ key: param, text: value! });
  }

  // 新規追加された名前付きパラメータはコマンド仕様の定義順に並べる（既存パラメータの並び順は維持する）
  const original = new Set(given.filter((t) => t.key !== null).map((t) => t.key!));
  const order = Object.keys(spec.params);
  const kept = keyed.filter((k) => original.has(k.key));
  const added = keyed.filter((k) => !original.has(k.key)).sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));

  const parts: string[] = [];
  const deferredKeyed: { key: string; text: string }[] = [];
  let gap = false;
  for (const p of spec.positional) {
    const v = positional.get(p);
    if (v === undefined) {
      gap = true;
      continue;
    }
    if (gap) deferredKeyed.push({ key: p, text: v });
    else parts.push(v);
  }
  parts.push(...extraPositional);
  for (const k of [...kept, ...deferredKeyed, ...added]) parts.push(`${k.key}=${k.text}`);
  return [name, ...parts].join(" ");
}

/** インデントを保持したままシナリオのコマンド行全体を書き換える。 */
export function rewriteCommandLine(line: string, spec: CommandSpec, edits: ArgEdits): string {
  const indent = /^[ \t]*/.exec(line)![0];
  return `${indent}@${rewriteCommand(line.slice(indent.length).replace(/^@/, ""), spec, edits)}`;
}

/** 本文行内のインラインコマンド `{@...}`。from / to は `{` と `}` を含む行内オフセット（0 始まり）、source は `@` 直後の文字列。 */
export interface InlineCommand {
  from: number;
  to: number;
  source: string;
}

/** 本文テキスト内のインラインコマンド `{@...}` を抽出する（`\` エスケープや引用符 `"..."`・丸括弧 `(...)` 内の `}` はスキップする）。 */
export function findInlineCommands(text: string): InlineCommand[] {
  const out: InlineCommand[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c !== "{" || text[i + 1] !== "@") continue;
    let j = i + 2;
    let quoted = false;
    let depth = 0;
    while (j < text.length && (quoted || depth > 0 || text[j] !== "}")) {
      if (quoted && text[j] === "\\") j++;
      else if (text[j] === '"') quoted = !quoted;
      else if (!quoted && text[j] === "(") depth++;
      else if (!quoted && text[j] === ")") depth--;
      j++;
    }
    if (j >= text.length) break;
    out.push({ from: i, to: j + 1, source: text.slice(i + 2, j) });
    i = j;
  }
  return out;
}

/** フォーム表示用に現在の各パラメータ値を抽出する（パラメータ名 → 表示文字列とパース済みリテラル。文字列リテラルは外側の引用符を除く）。 */
export function currentValues(source: string, spec: CommandSpec): Map<string, { text: string; literal: Literal }> {
  const m = /^@?([a-z][a-z0-9-]*)(?:\s+(.*))?$/s.exec(source.trim());
  const out = new Map<string, { text: string; literal: Literal }>();
  if (!m) return out;
  let position = 0;
  for (const t of tokens(m[2] ?? "", spec)) {
    const name = t.key ?? spec.positional[position++];
    if (name === undefined || out.has(name)) continue;
    out.set(name, { text: t.value.kind === "string" ? t.value.value : t.text, literal: t.value });
  }
  return out;
}
