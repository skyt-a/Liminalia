import { normalizeBooleanArgs } from "@liminalia/lang";
import { parseArgs, parseLiteral, parseTargetText, replaceArgumentValue, scanHtml, TARGET_FUNCTIONS, type Argument, type CommandSpec, type Expr, type Inline, type Script, type Statement, type Target } from "@liminalia/lang";
import { findInlineCommands } from "./rewrite.ts";

/**
 * シーン（ラベル）名変更に伴う `.lim` シナリオおよび設定ファイルのテキスト書き換えロジック（UI・ファイル I/O 非依存、開発サーバーの server/labels.ts 等で使用）。
 *
 * 書き換え対象:
 * - ラベル定義行、`@jump` / `@call` / 選択肢のジャンプ先（`#ラベル` および `ファイル#ラベル`）、式ジャンプ内の文字列リテラルと `to=` 候補リスト
 * - `target` 型パラメータ（本文中のインラインコマンド `{@…}` を含む）、`@html` 内の `data-jump` 属性、式中の `visits("#ラベル")` / `read("ファイル#ラベル")`
 * - ジャンプ先変数へ代入する文字列（`@set` / `@let` / 設定ファイルの初期値）: `#ラベル` はジャンプ実行側ファイル基準で解決されるため、プロジェクト内で一意なラベル名の場合のみ書き換える
 * - マクロ（`@define`）の呼び出しパラメータとデフォルト値: パラメータ型情報がないため、ファイル名付きの `ファイル#ラベル` のみ確定書き換えし、`#ラベル` は書き換えない
 *
 * 自動書き換えできない箇所（`@script` 内やプラグインデータなど）は `remainingRefs` と `leftInConfig` で検出しユーザーへ通知する。
 */

export interface LabelTarget {
  file: string;
  from: string;
  to: string;
  /** ラベルを別ファイルへ移動する場合の移動先ファイル名（同一ファイル内のリネームでは省略）。 */
  toFile?: string;
  /** 書き換え結果の行が配置される出力先ファイル名（行を別ファイルへ移動しながら書き換える場合に指定。省略時は元のファイル）。 */
  outFile?: string;
}

/**
 * 自動書き換えできなかった参照の理由コード。
 * - expr: 動的な式で決まるジャンプ先
 * - script: `@script` ブロック内のコード
 * - plugin: プラグインコマンドが参照する遷移先
 * - conflict: 外部で同時変更されたファイル
 * - ambiguous: 変数へ代入される `#ラベル` で他ファイルにも同名ラベルが存在する
 * - macro: マクロ呼び出しパラメータまたはデフォルト値の `#ラベル`
 * - test: シナリオテスト（tests/*.limtest）の式内にあるファイル名省略の `#ラベル`
 * - chapter: 新ラベル名にマッチしなくなる chapters のワイルドカード指定
 */
export type LeftReason = "expr" | "script" | "plugin" | "conflict" | "ambiguous" | "macro" | "test" | "chapter";

export interface LeftRef {
  file: string;
  line: number;
  reason: LeftReason;
  /** liminalia.json 内の該当箇所である場合の設定キーパス（line は 0、例: "variables.game.next"）。 */
  config?: string;
}

/** コマンド名からコマンド仕様を引くリゾルバ（組込コマンド、プラグインコマンド、`@define` マクロを含む）。 */
export type SpecOf = (name: string) => CommandSpec | undefined;

/**
 * ジャンプ先指定文字列 text が inFile 基準で対象ラベルを指していれば、変更後の指定文字列を返す（指していなければ null）。
 * 記述形式（`#ラベル` または `ファイル#ラベル`）は原則維持するが、ラベル移動により配置先ファイルから見て別ファイルとなる場合は `ファイル#ラベル` 形式にする。
 */
export function retarget(text: string, inFile: string, t: LabelTarget): string | null {
  const parsed = parseTargetText(text.trim());
  if (!parsed || parsed.label !== t.from || (parsed.file ?? inFile) !== t.file) return null;
  const dest = t.toFile ?? t.file;
  const qualify = parsed.file !== null || dest !== (t.outFile ?? inFile);
  return `${qualify ? dest : ""}#${t.to}`;
}

/** ジャンプ先指定文字列が対象ラベルを指しているか判定する。 */
const pointsAt = (text: string, inFile: string, t: LabelTarget) => retarget(text, inFile, t) !== null;

function walk(body: readonly Statement[], fn: (s: Statement) => void): void {
  for (const s of body) {
    fn(s);
    if (s.kind === "if") for (const b of s.branches) walk(b.body, fn);
    if (s.kind === "define") walk(s.body, fn);
  }
}

/** 変数参照式（`x` や `game.next`）からドット区切りの変数パスを抽出する。 */
function exprPath(e: Expr): string | null {
  if (e.kind === "name") return e.name;
  if (e.kind === "member") {
    const object = exprPath(e.object);
    return object === null ? null : `${object}.${e.property}`;
  }
  return null;
}

/** 式指定ジャンプ（`@jump (expr)` など）で参照されている変数パスの集合を収集する（該当変数への `@set` / `@let` 文字列代入も書き換え対象にするため）。 */
export function targetVariables(scripts: Iterable<Script>): Set<string> {
  const out = new Set<string>();
  const visit = (e: Expr) => {
    if (e.kind === "conditional") {
      visit(e.then);
      visit(e.otherwise);
      return;
    }
    const path = exprPath(e);
    if (path) out.add(path);
  };
  const target = (t: Target) => {
    if (t.expr) visit(t.expr);
  };
  for (const script of scripts) {
    walk(script.body, (s) => {
      if (s.kind === "jump" || s.kind === "call") target(s.target);
      if (s.kind === "choice") for (const o of s.options) target(o.target);
    });
  }
  return out;
}

/** 行の指定範囲 `[from, to)` 内にある文字列リテラル `"…"` のうち、対象ラベルを指すものを書き換える。 */
function rewriteStrings(line: string, from: number, to: number, inFile: string, t: LabelTarget): string {
  let out = line.slice(0, from);
  let i = from;
  while (i < to) {
    if (line[i] !== '"') {
      out += line[i++];
      continue;
    }
    let j = i + 1;
    while (j < to && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
    const literal = parseLiteral(line.slice(i, j + 1));
    const next = literal.kind === "string" ? retarget(literal.value, inFile, t) : null;
    out += next ? JSON.stringify(next) : line.slice(i, j + 1);
    i = j + 1;
  }
  return out + line.slice(to);
}

/** 式ジャンプの `to=#a,#b` 候補リスト内の対象ラベルを書き換える（元の引用符有無を維持）。 */
function rewriteCandidates(tail: string, inFile: string, t: LabelTarget): string {
  return tail.replace(/(^|\s)to=("?)([^"\s]*)\2/, (_m, head: string, quote: string, list: string) => `${head}to=${quote}${list.split(",").map((c) => retarget(c, inFile, t) ?? c).join(",")}${quote}`);
}

/** 位置 at から始まるジャンプ先（`(式) to=…` または単一のジャンプ先指定、後続パラメータありも可）を書き換える。 */
function rewriteTargetAt(line: string, at: number, target: Target, inFile: string, t: LabelTarget): string {
  if (target.expr) {
    const close = closeParen(line, at);
    if (close < 0) return line;
    const head = rewriteStrings(line.slice(0, close + 1), at, close + 1, inFile, t);
    return head + rewriteCandidates(line.slice(close + 1), inFile, t);
  }
  const m = /^\S+/.exec(line.slice(at));
  const next = m && retarget(m[0], inFile, t);
  return next ? line.slice(0, at) + next + line.slice(at + m[0].length) : line;
}

function closeParen(line: string, at: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = at; i < line.length; i++) {
    const c = line[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === "(") depth++;
    else if (!quoted && c === ")" && --depth === 0) return i;
  }
  return -1;
}

/** パラメータ値の文字列を取得する（`target` 型では `#abc` などがカラーリテラルとして字句解析される場合があるため両方を受け入れる）。 */
function targetValue(a: Argument): string | null {
  return a.value.kind === "string" || a.value.kind === "color" ? a.value.value : null;
}

/** ファイル名まで明示されており、対象ラベルを一意に指していると確定できる指定文字列か判定する。 */
function pointsExactly(value: string, t: LabelTarget): boolean {
  const parsed = parseTargetText(value.trim());
  return parsed !== null && parsed.file === t.file && parsed.label === t.from;
}

/** マクロのパラメータ値のうち対象ラベルを指している可能性があるか判定する（`#ラベル` はマクロ展開先のファイル基準で解決されるため全ファイルで検出対象とする）。 */
function mayPointAt(value: string, t: LabelTarget): boolean {
  const parsed = parseTargetText(value.trim());
  return parsed !== null && parsed.label === t.from && (parsed.file === null || parsed.file === t.file);
}

/** コマンドの `target` 型パラメータを書き換える（マクロ呼び出しでは全パラメータのうち `ファイル#ラベル` で確定できるもののみ）。shift は AST の column に加算するオフセット。 */
function rewriteArgs(text: string, args: readonly Argument[], spec: CommandSpec | undefined, shift: number, inFile: string, t: LabelTarget): string {
  if (!spec) return text;
  const edits: { column: number; next: string }[] = [];
  let position = 0;
  for (const a of normalizeBooleanArgs(spec, args)) {
    if (spec.macro) {
      const value = targetValue(a);
      if (value !== null && pointsExactly(value, t)) edits.push({ column: a.column + shift, next: `${t.toFile ?? t.file}#${t.to}` });
      continue;
    }
    const key = a.key ?? spec.positional[position++];
    if (key === undefined || spec.params[key]?.type.kind !== "target") continue;
    const value = targetValue(a);
    const next = value === null ? null : retarget(value, inFile, t);
    if (next) edits.push({ column: a.column + shift, next });
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.column - a.column)) out = replaceArgumentValue(out, e.column, e.next) ?? out;
  return out;
}

/** 本文中のインラインコマンド `{@…}` に含まれる `target` 型パラメータを書き換える（翻訳テキストの更新にも使用）。 */
export function rewriteInlineTargets(line: string, inFile: string, t: LabelTarget, specOf: SpecOf): string {
  let out = line;
  for (const c of findInlineCommands(line).reverse()) {
    const m = /^([a-z][a-z0-9-]*)(\s+)(.*)$/s.exec(c.source);
    if (!m) continue;
    const base = m[1]!.length + m[2]!.length;
    const { args } = parseArgs(m[3]!, 1);
    const next = rewriteArgs(c.source, args, specOf(m[1]!), base, inFile, t);
    if (next !== c.source) out = `${out.slice(0, c.from)}{@${next}}${out.slice(c.to)}`;
  }
  return out;
}

/** `@html` ブロック内の `data-jump` 属性値を書き換える。 */
function rewriteDataJump(line: string, inFile: string, t: LabelTarget): string {
  return line.replace(/(data-jump\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi, (whole, head: string, raw: string) => {
    const quote = /^["']/.test(raw) ? raw[0]! : "";
    const next = retarget(quote ? raw.slice(1, -1) : raw, inFile, t);
    return next ? `${head}${quote}${next}${quote}` : whole;
  });
}

export interface LabelRewrite {
  text: string;
  /** 書き換えられた行の一覧（全体の行数は変化しない）。 */
  changed: { line: number; before: string; after: string }[];
}

/**
 * 単一シナリオファイルのラベル定義と参照を書き換える（ラベル定義行は対象ファイル一致時のみ更新）。
 * variables には `targetVariables` の結果、unique には変更前のラベル名がプロジェクト全体で一意かどうか（`uniqueLabel`）を渡す。
 */
export function rewriteScript(text: string, script: Script, t: LabelTarget, specOf: SpecOf, variables: ReadonlySet<string>, unique: boolean): LabelRewrite {
  const inFile = script.file;
  const lines = text.split("\n");
  const edit = (n: number, fn: (line: string) => string) => {
    const line = lines[n - 1];
    if (line !== undefined) lines[n - 1] = fn(line);
  };
  /** `@set` / `@let` でジャンプ先変数に文字列リテラルを代入している箇所を書き換える。`#ラベル` はジャンプ実行側ファイルで解決されるため、プロジェクト全体でラベル名が一意な場合のみ対象とする。 */
  const assignment = (n: number, value: Expr, path: string | null) => {
    if (path === null || !variables.has(path) || value.kind !== "literal" || typeof value.value !== "string" || !assignedPoints(value.value, t, unique)) return;
    // 変数に代入される文字列はジャンプ実行側ファイル基準で解決されるため、ラベルが別ファイルへ移動する場合は常に `ファイル#ラベル` 形式にする
    edit(n, (l) => rewriteStrings(l, l.indexOf("=") + 1, l.length, t.file, { ...t, outFile: t.file }));
  };
  walk(script.body, (s) => {
    switch (s.kind) {
      case "label":
        if (inFile === t.file && s.name === t.from) edit(s.line, (l) => l.replace(/^(\s*#\s+)\S+/, `$1${t.to}`));
        break;
      case "jump":
      case "call":
        edit(s.line, (l) => {
          const m = /^\s*@(?:jump|call)\s+/.exec(l);
          return m ? rewriteTargetAt(l, m[0].length, s.target, inFile, t) : l;
        });
        break;
      case "choice":
        for (const o of s.options) {
          edit(o.line, (l) => {
            const arrow = l.lastIndexOf(" -> ");
            if (arrow < 0) return l;
            const after = rewriteTargetAt(l, arrow + 4, o.target, inFile, t);
            return rewriteInlineTargets(after.slice(0, arrow), inFile, t, specOf) + after.slice(arrow);
          });
        }
        break;
      case "command": {
        edit(s.line, (l) => rewriteArgs(l, s.args, specOf(s.name), 0, inFile, t));
        if (s.body) {
          const count = s.body.text.split("\n").length;
          for (let n = s.body.line; n < s.body.line + count; n++) edit(n, (l) => rewriteDataJump(l, inFile, t));
        }
        break;
      }
      case "say":
      case "prose":
        edit(s.line, (l) => rewriteInlineTargets(l, inFile, t, specOf));
        break;
      case "define":
        // デフォルト値もマクロ呼び出しパラメータと同様、型情報に target がないため一意に確定できる `ファイル#ラベル` のみ書き換える
        for (const p of s.params) {
          const value = defaultText(p);
          if (value === null || !pointsExactly(value, t)) continue;
          const pattern = new RegExp(`(\\b${escapeRegExp(p.name)}\\s*:\\s*[\\w-]+\\s*=\\s*)("?)${escapeRegExp(value)}"?`, "i");
          edit(s.line, (l) => l.replace(pattern, (_m, head: string, quote: string) => `${head}${quote}${t.toFile ?? t.file}#${t.to}${quote}`));
        }
        break;
      case "set":
        if (s.op === "=") assignment(s.line, s.value, exprPath(s.target));
        break;
      case "let":
        assignment(s.line, s.value, s.name);
        break;
      default:
        break;
    }
  });
  // 式内のターゲット参照関数（visits("#ラベル"), read("ファイル#ラベル") など）。`#ラベル` は記述されたファイル基準で解決する
  for (const n of expressionLines(script)) {
    edit(n, (l) =>
      l.replace(TARGET_CALL, (whole, head: string, literal: string) => {
        const value = parseLiteral(literal);
        const next = value.kind === "string" ? retarget(value.value, inFile, t) : null;
        return next ? `${head}${JSON.stringify(next)}` : whole;
      }),
    );
  }
  const before = text.split("\n");
  const changed = lines.flatMap((after, i) => (after !== before[i] ? [{ line: i + 1, before: before[i]!, after }] : []));
  return { text: lines.join("\n"), changed };
}

/** 式内でジャンプ先文字列を第 1 引数にとる組込関数呼び出し（`@liminalia/lang` の `TARGET_FUNCTIONS`）にマッチする正規表現。 */
const TARGET_CALL = new RegExp(`(\\b(?:${[...TARGET_FUNCTIONS].join("|")})\\(\\s*)("(?:\\\\.|[^"\\\\])*")`, "g");

/** シナリオ内で式を記述できる行番号の一覧を収集する（`@if` / `@elif`, `@set`, `@let`, `@function`, `@return`, コマンド行, 台詞・地の文・選択肢, `@jump` / `@call`。コメントや `@script` / `@html` 内は除外）。 */
function expressionLines(script: Script): number[] {
  const out = new Set<number>();
  walk(script.body, (s) => {
    if (s.kind === "if") {
      for (const b of s.branches) if (b.condition) out.add(b.line);
    } else if (s.kind === "choice") for (const o of s.options) out.add(o.line);
    else if (s.kind !== "label" && s.kind !== "script" && s.kind !== "define") out.add(s.line);
  });
  return [...out].sort((a, b) => a - b);
}

/** `@define` パラメータ定義のデフォルト値文字列を取得する。 */
function defaultText(p: Extract<Statement, { kind: "define" }>["params"][number]): string | null {
  return p.defaultValue && (p.defaultValue.kind === "string" || p.defaultValue.kind === "color") ? p.defaultValue.value : null;
}

/** 変数へ代入される文字列が対象ラベルを指していると確定できるか判定する（`ファイル#ラベル` は常に確定、`#ラベル` はプロジェクト内でラベル名が一意な場合のみ確定）。 */
function assignedPoints(value: string, t: LabelTarget, unique: boolean): boolean {
  return pointsExactly(value, t) || (unique && retarget(value, t.file, t) !== null);
}

/** 変数へ代入される文字列がファイル名なしの `#ラベル` であり、他ファイルにも同名ラベルが存在するため対象を特定できないか判定する。 */
function assignedAmbiguous(value: string, t: LabelTarget, unique: boolean): boolean {
  const parsed = parseTargetText(value.trim());
  return !unique && parsed !== null && parsed.file === null && parsed.label === t.from;
}

/** 指定したラベル名がプロジェクト内の全シナリオを通して 1 箇所のみに存在するか判定する。 */
export function uniqueLabel(scripts: Iterable<Script>, name: string): boolean {
  let count = 0;
  for (const script of scripts) {
    walk(script.body, (s) => {
      if (s.kind === "label" && s.name === name) count++;
    });
  }
  return count <= 1;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function inlineHasTarget(content: readonly Inline[], inFile: string, t: LabelTarget, specOf: SpecOf): boolean {
  return content.some((n) => {
    if (n.kind === "command") return argsPoint(n.args, specOf(n.name), inFile, t);
    return "children" in n && inlineHasTarget(n.children, inFile, t, specOf);
  });
}

function argsPoint(args: readonly Argument[], spec: CommandSpec | undefined, inFile: string, t: LabelTarget): boolean {
  if (!spec) return false;
  if (spec.macro) {
    return args.some((a) => {
      const value = targetValue(a);
      return value !== null && mayPointAt(value, t);
    });
  }
  let position = 0;
  return normalizeBooleanArgs(spec, args).some((a) => {
    const key = a.key ?? spec.positional[position++];
    if (key === undefined || spec.params[key]?.type.kind !== "target") return false;
    const value = targetValue(a);
    return value !== null && pointsAt(value, inFile, t);
  });
}

/**
 * 書き換え後のシナリオ群を走査し、旧ラベルを指したまま残っている未解決参照を検出する（ユーザーへの手動確認通知用）。
 * candidates には式ジャンプの遷移先候補を推論する関数（`@liminalia/lang` の `targetCandidates`）を渡す。variables と unique は `rewriteScript` と同じ。
 */
export function remainingRefs(scripts: ReadonlyMap<string, Script>, t: LabelTarget, specOf: SpecOf, candidates: (target: Target, file: string) => string[] | null, variables: ReadonlySet<string>, unique: boolean): LeftRef[] {
  const out: LeftRef[] = [];
  for (const [file, script] of scripts) {
    const add = (line: number, reason: LeftReason) => out.push({ file, line, reason });
    const target = (x: Target, line: number) => {
      if (x.expr) {
        if (candidates(x, file)?.some((c) => pointsAt(c, file, t))) add(line, "expr");
      } else if (x.label === t.from && (x.file ?? file) === t.file) add(line, "expr");
    };
    const assigned = (line: number, value: Expr, path: string | null) => {
      if (path !== null && variables.has(path) && value.kind === "literal" && typeof value.value === "string" && assignedAmbiguous(value.value, t, unique)) add(line, "ambiguous");
    };
    walk(script.body, (s) => {
      if (s.kind === "jump" || s.kind === "call") target(s.target, s.line);
      else if (s.kind === "choice") {
        for (const o of s.options) {
          target(o.target, o.line);
          if (inlineHasTarget(o.content, file, t, specOf)) add(o.line, "expr");
        }
      } else if (s.kind === "command") {
        if (argsPoint(s.args, specOf(s.name), file, t)) add(s.line, specOf(s.name)?.macro ? "macro" : "expr");
        if (s.body && s.name === "html") for (const j of scanHtml(s.body.text).jumps) if (pointsAt(j.target, file, t)) add(s.line, "expr");
      } else if ((s.kind === "say" || s.kind === "prose") && inlineHasTarget(s.content, file, t, specOf)) add(s.line, "expr");
      else if (s.kind === "script" && mentionsLabel(s.code, file, t)) add(s.line, "script");
      else if (s.kind === "define") {
        for (const p of s.params) {
          const value = defaultText(p);
          if (value !== null && mayPointAt(value, t)) add(s.line, "macro");
        }
      } else if (s.kind === "set" && s.op === "=") assigned(s.line, s.value, exprPath(s.target));
      else if (s.kind === "let") assigned(s.line, s.value, s.name);
    });
  }
  return out;
}

/** `@script` ブロック内の JavaScript コード文字列に対象ラベルらしき記述が含まれるか検査する（JS コード自体は自動書き換えしない）。 */
function mentionsLabel(code: string, file: string, t: LabelTarget): boolean {
  const name = escapeRegExp(t.from);
  const own = file === t.file ? `(?:${escapeRegExp(t.file)})?` : escapeRegExp(t.file);
  return new RegExp(`["'\`]${own}#${name}["'\`]`, "u").test(code);
}

// ---- 設定ファイルと Studio メタデータ ----

/**
 * `liminalia.json` 内のラベル参照箇所（entry, afterLoad, 回想・チャプター設定, フローチャート見出し, ジャンプ先変数の初期値, scenes キー, check.sound.quiet）を書き換える。
 * unique の意味は `rewriteScript` と同じ。書き換えた設定パスの配列を返す。
 */
export function rewriteConfig(raw: Record<string, unknown>, t: LabelTarget, variables: ReadonlySet<string>, unique: boolean): string[] {
  const where: string[] = [];
  // 設定ファイルのラベル指定は `ファイル` または `ファイル#ラベル` 形式のみ（ファイル名省略の `#ラベル` は不可）
  const next = (v: unknown) => (typeof v === "string" ? retarget(v, "", t) : null);
  for (const key of ["entry", "afterLoad"]) {
    const v = next(raw[key]);
    if (v) {
      raw[key] = v;
      where.push(key);
    }
  }
  const extra = raw.extra as { replay?: { id?: string; target?: unknown }[]; chapters?: { id?: string; target?: unknown }[]; flowchart?: unknown } | undefined;
  for (const [name, list] of [["replay", extra?.replay], ["chapters", extra?.chapters]] as const) {
    for (const item of Array.isArray(list) ? list : []) {
      const v = next(item?.target);
      if (v) {
        item.target = v;
        where.push(`extra.${name}.${item.id ?? ""}`);
      }
    }
  }
  // シーン別設定（`ファイル#ラベル` キー）および意図的に無音扱いとするシーン一覧（check.sound.quiet）
  const scenes = raw.scenes;
  if (scenes && typeof scenes === "object" && !Array.isArray(scenes) && Object.keys(scenes).some((k) => next(k) !== null)) {
    raw.scenes = Object.fromEntries(Object.entries(scenes).map(([k, v]) => [next(k) ?? k, v]));
    where.push("scenes");
  }
  const sound = (raw.check as { sound?: { quiet?: unknown } } | undefined)?.sound;
  if (sound && typeof sound === "object" && Array.isArray(sound.quiet) && sound.quiet.some((q) => next(q) !== null)) {
    sound.quiet = sound.quiet.map((q) => next(q) ?? q);
    where.push("check.sound.quiet");
  }
  const titles = extra?.flowchart && typeof extra.flowchart === "object" ? (extra.flowchart as { titles?: Record<string, string> }).titles : undefined;
  if (titles) {
    const key = `${t.file}#${t.from}`;
    if (Object.hasOwn(titles, key)) {
      (extra!.flowchart as { titles: Record<string, string> }).titles = Object.fromEntries(Object.entries(titles).map(([k, v]) => [k === key ? `${t.toFile ?? t.file}#${t.to}` : k, v]));
      where.push("extra.flowchart.titles");
    }
  }
  const vars = raw.variables as Record<string, unknown> | undefined;
  for (const [path, value] of Object.entries(vars ?? {})) {
    // 変数初期値の `#ラベル` もジャンプ実行側ファイル基準で解決される
    if (!variables.has(path) || typeof value !== "string" || !assignedPoints(value, t, unique)) continue;
    vars![path] = retarget(value, t.file, t)!;
    where.push(`variables.${path}`);
  }
  return where;
}

/** `liminalia.json` のジャンプ先変数の初期値のうち、対象ファイルを一意に特定できず書き換えを見送った参照を検出する。 */
export function leftInConfig(raw: Record<string, unknown>, t: LabelTarget, variables: ReadonlySet<string>, unique: boolean): LeftRef[] {
  const vars = raw.variables as Record<string, unknown> | undefined;
  return Object.entries(vars ?? {}).flatMap(([path, value]) => (variables.has(path) && typeof value === "string" && assignedAmbiguous(value, t, unique) ? [{ file: "liminalia.json", line: 0, reason: "ambiguous" as const, config: `variables.${path}` }] : []));
}

/** Studio のフローチャート座標マップのキー（`ファイル#ラベル`）を新ラベルに付け替える。対象キーが存在しなければ元のオブジェクトをそのまま返す。 */
export function rewriteMapPositions<T>(positions: Record<string, T> | undefined, t: LabelTarget): Record<string, T> | undefined {
  const key = `${t.file}#${t.from}`;
  if (!positions || !Object.hasOwn(positions, key)) return positions;
  return Object.fromEntries(Object.entries(positions).map(([k, v]) => [k === key ? `${t.toFile ?? t.file}#${t.to}` : k, v]));
}
