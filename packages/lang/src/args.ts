import type { Argument, DiagnosticFix, Literal, Target } from "./ast.ts";
import { ExprError, parseExpr } from "./expr.ts";
import type { CommandSpec } from "./registry.ts";
import type { CastEntry } from "./cast.ts";
import { renamedParam } from "./migrate.ts";

/**
 * コマンドのパラメータ配列を仕様に沿った名前付き形式へ正規化する。
 * - 必須の名前なしパラメータを埋めた後、クォートされていない真偽値パラメータ名を `name=true` として解釈する。
 * - 旧バージョンのパラメータ名（`fade=` など）を現在の名前（`time=` など）へ変換する（`migrate.ts` の `RENAMED_PARAMS`。構文チェックでは `renamed-param` を報告する）。
 * - 名前なしパラメータを埋めた後に残ったキーなしの値を `spec.bare` のパラメータとして割り当てる（例: `@mask 600ms` → `time=600ms`）。
 */
export function normalizeBooleanArgs(spec: CommandSpec, args: readonly Argument[]): Argument[] {
  let position = 0;
  // 明示的な time= などが併記されていても 2 つ目として割り当て、構文チェックで duplicate-param として検出させる
  let bare = spec.bare !== undefined && spec.params[spec.bare] !== undefined;
  return args.map((arg) => {
    if (arg.key !== null) {
      const to = renamedParam(spec, arg.key);
      return to === null ? arg : { ...arg, key: to };
    }
    const next = spec.positional[position];
    const param = next === undefined ? undefined : spec.params[next];
    const word = arg.value.kind === "string" && !arg.value.quoted ? arg.value.value : null;
    // 先頭の名前なしパラメータは省略可能でも位置指定として優先する（例: @kanim loop）。既存シナリオとの互換性を維持するため、
    // 他パラメータとの排他指定で無効になる場合（@bg color=… の image など）や、enum 候補に含まれない語だけを真偽値フラグとみなす。
    const free = position === 0 && !!param && (args.some((a) => a.key !== null && spec.params[a.key]?.redundantWith?.includes(next!)) || (param.type.kind === "enum" && !param.type.values.includes(word!)));
    const required = param?.required === true || (position === 0 && next !== undefined && !free);
    if (!required && word !== null && Object.hasOwn(spec.params, word) && spec.params[word]!.type.kind === "bool" && !spec.positional.includes(word)) {
      return { ...arg, key: word, value: { kind: "bool", value: true } };
    }
    if (next === undefined && bare) {
      bare = false;
      return { ...arg, key: spec.bare! };
    }
    position++;
    return arg;
  });
}

/** 真偽値パラメータの省略記法が、未指定の名前なしパラメータの値としても解釈できてしまう曖昧な箇所を検出する。 */
export function booleanShorthandConflicts(spec: CommandSpec, args: readonly Argument[], cast?: Readonly<Record<string, CastEntry>>): { name: string; positional: string; column: number }[] {
  const normalized = normalizeBooleanArgs(spec, args);
  const positionalArgs = normalized.filter((a) => a.key === null);
  const castIndex = spec.positional.findIndex((key) => spec.params[key]?.type.kind === "cast");
  const castValue = castIndex >= 0 ? positionalArgs[castIndex]?.value : undefined;
  const entry = castValue?.kind === "string" ? cast?.[castValue.value] : undefined;
  const conflicts: { name: string; positional: string; column: number }[] = [];
  let position = 0;
  for (let i = 0; i < args.length; i++) {
    const raw = args[i]!;
    const resolved = normalized[i]!;
    if (resolved === raw) {
      if (raw.key === null) position++;
      continue;
    }
    const positional = spec.positional[position];
    // 後続の名前なしパラメータがその位置を埋めている場合は、真偽値フラグとして確定する
    if (!positional || position < positionalArgs.length || raw.value.kind !== "string") continue;
    const name = raw.value.value;
    const type = spec.params[positional]?.type;
    // 省略可能な先頭の名前なしパラメータは、位置指定として解釈できない語だけが省略記法になるため競合しない
    if (!type || (position === 0 && spec.params[positional]?.required !== true)) continue;
    const collides = type.kind === "enum" ? type.values.includes(name)
      : type.kind === "variant" ? !!cast && (!entry || Object.values(entry.appearances).some((a) => name in a.variants))
      : type.kind === "appearance" ? !!cast && (!entry || name in entry.appearances)
      : type.kind === "cast" ? !!cast && name in cast
      : type.kind === "string" || type.kind === "asset" || type.kind === "target" || type.kind === "variable" || type.kind === "position";
    if (collides) conflicts.push({ name, positional, column: raw.column });
  }
  return conflicts;
}

export interface ArgError {
  code: string;
  message: string;
  /** パラメータ文字列の先頭からの文字オフセット（0 始まり）。 */
  offset: number;
  /** 省略時はエラー扱い。解釈は可能だが修正すべき記述（全角の `＝` など）には `"warning"` を指定する。 */
  severity?: "warning";
  /** 行に適用できる自動修正案。 */
  fix?: DiagnosticFix;
}

/**
 * コマンドのパラメータ文字列（例: `akari serious at=left time=300ms`）をパースする。
 * 半角スペースとタブで区切るが、`"…"` と `(…)` の内部では分割しない（フォーマッタ、`lim migrate`、VS Code 拡張と共通仕様）。
 * `column` はパラメータ部分の先頭列番号（1 始まり）で、`Argument.column` の基準となる。
 */
export function parseArgs(text: string, column: number): { args: Argument[]; errors: ArgError[] } {
  const args: Argument[] = [];
  const errors: ArgError[] = [];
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
      else if (!quoted && text[i] === ")") depth = Math.max(0, depth - 1);
      i++;
    }
    const token = text.slice(start, i);
    if (quoted) {
      errors.push({ code: "unclosed-string", message: "文字列が閉じていません", offset: start });
      continue;
    }
    if (depth > 0) {
      errors.push({ code: "unclosed-paren", message: "( が閉じていません", offset: start });
      continue;
    }
    let kv = /^([a-z][a-z0-9-]*)=(.*)$/s.exec(token);
    // 全角の ＝（例: time＝300ms）はキーと値を解釈して処理を続けつつ、半角 = への修正案付き警告を記録する
    const wide = kv ? null : /^([a-z][a-z0-9-]*)＝(.*)$/s.exec(token);
    if (wide) {
      errors.push({ code: "fullwidth-symbol", severity: "warning", message: `${wide[1]}＝ の ＝ が全角です（半角の = で書きます）`, offset: start, fix: { kind: "replace", find: `${wide[1]}＝`, with: `${wide[1]}=` } });
      kv = wide;
    }
    const key = kv ? kv[1]! : null;
    const valueText = kv ? kv[2]! : token;
    const valueOffset = start + (kv ? kv[1]!.length + 1 : 0);
    if (valueText === "") {
      errors.push({ code: "missing-value", message: `${key}= のあとに値がありません`, offset: start });
      continue;
    }
    if (valueText.startsWith("(") && valueText.endsWith(")")) {
      const source = valueText.slice(1, -1);
      try {
        args.push({ key, value: { kind: "expr", expr: parseExpr(source), source: source.trim() }, column: column + start, text: token });
      } catch (e) {
        const offset = valueOffset + 1 + (e instanceof ExprError ? e.offset : 0);
        errors.push({ code: "bad-expression", message: e instanceof Error ? e.message : String(e), offset });
      }
      continue;
    }
    args.push({ key, value: parseLiteral(valueText), column: column + start, text: token });
  }
  return { args, errors };
}

/** パラメータ値のリテラル文字列をパースして型付きの Literal に変換する。 */
export function parseLiteral(text: string): Literal {
  if (text.startsWith('"') && text.length >= 2) {
    let value = "";
    let closedAt = -1;
    for (let i = 1; i < text.length; i++) {
      const c = text[i]!;
      if (c === "\\") {
        if (i + 1 >= text.length) break;
        const next = text[++i]!;
        value += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
      } else if (c === '"') {
        closedAt = i;
        break;
      } else {
        value += c;
      }
    }
    if (closedAt === text.length - 1) {
      return { kind: "string", value, quoted: true };
    }
  }
  const d = /^(-?\d+(?:\.\d+)?)(ms|s)$/.exec(text);
  if (d) return { kind: "duration", ms: Number(d[1]) * (d[2] === "s" ? 1000 : 1), source: text };
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return { kind: "number", value: Number(text) };
  if (text === "true" || text === "false") return { kind: "bool", value: text === "true" };
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(text)) return { kind: "color", value: text.toLowerCase() };
  return { kind: "string", value: text, quoted: false };
}

/** 指定されたリテラルが既定値（.lim 記法の文字列）と同値か判定する。時間はミリ秒換算、色は 6 桁 HEX に正規化して比較し、式は常に false を返す。 */
export function sameLiteral(v: Literal, def: string | undefined): boolean {
  if (def === undefined || v.kind === "expr") return false;
  const d = parseLiteral(def);
  if (v.kind === "duration" && d.kind === "duration") return v.ms === d.ms;
  if (v.kind === "color" && d.kind === "color") return longColor(v.value) === longColor(d.value);
  if (v.kind === "string" && d.kind === "string") return v.value === d.value;
  if ((v.kind === "number" && d.kind === "number") || (v.kind === "bool" && d.kind === "bool")) return v.value === d.value;
  return false;
}

/** 3 桁 HEX カラー（#abc）を小文字の 6 桁表記（#aabbcc）に展開する。 */
function longColor(c: string): string {
  const s = c.toLowerCase();
  return s.length === 4 ? `#${[...s.slice(1)].map((x) => x + x).join("")}` : s;
}

/** Literal を .lim 記法の文字列にシリアライズする。 */
export function printLiteral(v: Literal): string {
  switch (v.kind) {
    case "string":
      return v.quoted ? JSON.stringify(v.value) : v.value;
    case "number":
      return String(v.value);
    case "duration":
      return v.source;
    case "bool":
      return String(v.value);
    case "color":
      return v.value;
    case "expr":
      return `(${v.source})`;
  }
}

/**
 * 行内の `column`（`Argument.column`）から始まるパラメータの値だけを `value` に置換した行文字列を返す（`key=` 部分は維持）。
 * 空白や `"` を含む値、`(` で始まる値、数値や真偽値など文字列以外に解釈される値は `"…"` でクォートする。
 * 対象位置にパラメータが存在しない場合や、現在の値が `expect` と一致しない場合は `null` を返す。
 */
export function replaceArgumentValue(line: string, column: number, value: string, expect?: string): string | null {
  const start = column - 1;
  if (start < 0 || start >= line.length || line[start] === " " || line[start] === "\t") return null;
  let i = start;
  let quoted = false;
  let depth = 0;
  while (i < line.length && (quoted || depth > 0 || (line[i] !== " " && line[i] !== "\t"))) {
    if (quoted && line[i] === "\\") i++;
    else if (line[i] === '"') quoted = !quoted;
    else if (!quoted && line[i] === "(") depth++;
    else if (!quoted && line[i] === ")") depth = Math.max(0, depth - 1);
    i++;
  }
  const token = line.slice(start, i);
  const kv = /^([a-z][a-z0-9-]*)=/.exec(token);
  if (expect !== undefined) {
    const now = parseLiteral(token.slice(kv ? kv[0].length : 0));
    if (now.kind !== "string" || now.value !== expect) return null;
  }
  const plain = parseLiteral(value);
  const printed = plain.kind === "string" && value !== "" && !/[\s"\\]/.test(value) && !value.startsWith("(") ? value : JSON.stringify(value);
  return line.slice(0, start) + (kv ? kv[0] : "") + printed + line.slice(i);
}

/** ジャンプ先文字列（`#ラベル`、`ファイル`、`ファイル#ラベル`）をパースする。形式に合わない場合は null を返す。 */
export function parseTargetText(text: string): Target | null {
  const m = /^([\w./-]*)(?:#([\p{L}\p{N}_-]+))?$/u.exec(text);
  if (!m || (m[1] === "" && m[2] === undefined)) return null;
  return { file: m[1] === "" ? null : m[1]!, label: m[2] ?? null };
}

/** 変数パス（`game.x` / `system.x.y` / `temp.x`）に一致する正規表現。 */
export const VARIABLE_PATH = /^(game|system|temp)(\.[\p{ID_Start}_][\p{ID_Continue}_]*)+$/u;

/** @define のパラメータ名をマクロ内の式で参照するローカル識別子に変換する（`-` を `_` に置換）。 */
export function paramLocalName(name: string): string {
  return name.replace(/-/g, "_");
}
