import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, DiagnosticFix, Expr, Inline, Script, Statement } from "./ast.ts";
import type { Registry } from "./registry.ts";
import { typoDistance } from "./check.ts";

/** 変数のスコープ種別。`game` は各セーブデータに保存される変数、`system` は全セーブ共通のグローバル変数、`temp` は現在のプレイ中のみ保持される一時変数。 */
export const VARIABLE_SCOPES = ["game", "system", "temp"] as const;
export type VariableScope = (typeof VARIABLE_SCOPES)[number];

/**
 * シナリオ内での変数参照・代入箇所。`path` は `"game.x"` 形式（ネストされたプロパティは 1 段目まで）。`write` は書き込み箇所を表す。
 * `compound` は `@set 変数 += 式` のように現在値を使って更新する複合代入を表し、書き込み側と読み取り側の両エントリに付与される。
 */
export interface VariableUse {
  path: string;
  line: number;
  write: boolean;
  compound?: true;
  /** 複合代入の右辺が文字列リテラルの場合（`+= "…"` のように文字列連結に用いられる変数）。 */
  text?: true;
}

/** 有効な変数パス形式か判定する（`"game.x"` のようにスコープ名＋ドット＋有効な識別子で構成されているか）。 */
export function isVariablePath(path: string): boolean {
  return /^(game|system|temp)\.[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(path);
}

/** 式中で参照されているスコープ付き変数パス（`game.x`, `system.x`, `temp.x`）をすべて収集する。 */
export function variablePaths(expr: Expr, out: string[] = []): string[] {
  switch (expr.kind) {
    case "member": {
      // ネストされたプロパティアクセス（game.x.y）は 1 段目の変数（game.x）として集計する
      let base: Expr = expr;
      const props: string[] = [];
      while (base.kind === "member") {
        props.unshift(base.property);
        base = base.object;
      }
      if (base.kind === "name" && (VARIABLE_SCOPES as readonly string[]).includes(base.name)) out.push(`${base.name}.${props[0]}`);
      else variablePaths(base, out);
      break;
    }
    case "index":
      variablePaths(expr.object, out);
      variablePaths(expr.index, out);
      break;
    case "call":
      for (const a of expr.args) variablePaths(a, out);
      break;
    case "array":
      for (const a of expr.items) variablePaths(a, out);
      break;
    case "object":
      for (const e of expr.entries) variablePaths(e.value, out);
      break;
    case "unary":
      variablePaths(expr.operand, out);
      break;
    case "binary":
      variablePaths(expr.left, out);
      variablePaths(expr.right, out);
      break;
    case "conditional":
      variablePaths(expr.test, out);
      variablePaths(expr.then, out);
      variablePaths(expr.otherwise, out);
      break;
    case "name":
    case "literal":
      break;
  }
  return out;
}

/**
 * シナリオ AST 内のすべての変数読み書き箇所を収集する。
 * `@set` の左辺およびコマンドの実行結果を受け取る `variable` 型パラメータを書き込みとし、
 * 各式（`@set` の右辺、`@let`、`@if`、本文の `{…}`、コマンドや選択肢の `(…)`）を読み取りとする（`@script` ブロック内は対象外）。
 */
export function variableUses(script: Script, registry: Registry): VariableUse[] {
  const out: VariableUse[] = [];
  const reads = (expr: Expr, line: number) => {
    for (const path of variablePaths(expr)) out.push({ path, line, write: false });
  };
  const args = (list: readonly Argument[], line: number, name: string | null) => {
    const spec = name ? registry.get(name) : undefined;
    let pos = 0;
    for (const a of spec ? normalizeBooleanArgs(spec, list) : list) {
      const key = a.key ?? spec?.positional[pos++];
      if (a.value.kind === "expr") reads(a.value.expr, line);
      else if (key && spec?.params[key]?.type.kind === "variable" && a.value.kind === "string") {
        const [scope, first] = a.value.value.split(".");
        if (scope && first) out.push({ path: `${scope}.${first}`, line, write: true });
      }
    }
  };
  const inline = (content: readonly Inline[], line: number) => {
    for (const c of content) {
      if (c.kind === "value") reads(c.expr, line);
      else if (c.kind === "command") args(c.args, line, c.name);
      else if ("children" in c) inline(c.children, line);
    }
  };
  const visit = (body: readonly Statement[]) => {
    for (const s of body) {
      switch (s.kind) {
        case "say":
          if (s.name) inline(s.name, s.line);
          inline(s.content, s.line);
          break;
        case "prose":
          inline(s.content, s.line);
          break;
        case "set": {
          const [path, ...rest] = variablePaths(s.target);
          const compound = s.op !== "=" ? ({ compound: true, ...(s.value.kind === "literal" && typeof s.value.value === "string" ? { text: true } : {}) } as const) : {};
          if (path) out.push({ path, line: s.line, write: true, ...compound });
          // 複合代入（+= など）は更新前の現在値も読み取る
          if (path && s.op !== "=") out.push({ path, line: s.line, write: false, ...compound });
          // ブラケット添字式の中で参照される変数も読み取りとして記録する（例: @set game.a[game.i] = … の game.i）
          for (const p of rest) out.push({ path: p, line: s.line, write: false });
          reads(s.value, s.line);
          break;
        }
        case "let":
          reads(s.value, s.line);
          break;
        case "command":
          args(s.args, s.line, s.name);
          break;
        case "if":
          if (s.with) args(s.with.args, s.line, s.with.name);
          if (s.each) reads(s.each.list, s.line);
          for (const b of s.branches) {
            if (b.condition) reads(b.condition, b.line);
            visit(b.body);
          }
          break;
        case "jump":
        case "call":
          if (s.target.expr) reads(s.target.expr, s.line);
          break;
        case "return":
          if (s.value) reads(s.value, s.line);
          break;
        case "function":
          reads(s.body, s.line);
          break;
        case "choice":
          // @choice 行自体のパラメータ（timeout=(…) など）に含まれる変数参照も収集する
          args(s.args ?? [], s.line, null);
          for (const o of s.options) {
            inline(o.content, o.line);
            args(o.args, o.line, null);
            if (o.target.expr) reads(o.target.expr, o.line);
          }
          break;
        case "define":
          visit(s.body);
          break;
        default:
          break;
      }
    }
  };
  visit(script.body);
  return out;
}

/** 1 行のテキスト内に含まれる変数名 `from`（例: `"game.x"`）を `to` に置換する（前方・後方一致のみの `game.xy` や `a.game.x` は置換しない）。 */
export function renameVariableInLine(line: string, from: string, to: string): string {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return line.replace(new RegExp(`(?<![\\p{ID_Continue}_.])${esc}(?![\\p{ID_Continue}_])`, "gu"), to);
}

/**
 * エンジン本体が自動的に値を設定する組み込みシステム変数（おまけ解放記録やビルドバージョン情報など）。プロジェクト側で明示的に代入しなくても参照可能。
 */
export const ENGINE_VARIABLES: ReadonlySet<string> = new Set([
  "system.cg_unlocked",
  "system.replay_unlocked",
  "system.bgm_heard",
  "system.achievements",
  "system.achievement_progress",
  "system.movies_seen",
  "system.sprites_seen",
  "system.chapters_unlocked",
  "system.glossary_unlocked",
  "system.archive_unlocked",
  "system.purchases",
  "system.content_filter",
  "system.variant",
]);

export interface VariableCheckOptions {
  registry: Registry;
  /** liminalia.json の `variables` 定義（初期値マップ。ここに登録された変数は初期化済みとして扱う）。 */
  variables?: Readonly<Record<string, unknown>> | undefined;
  /** シナリオの `@set` 以外で値が書き込まれる変数名（プラグインマニフェストの `variables` やデータファイルの set フラグ。末尾 `.*` は配下の全変数を許容）。 */
  written?: Iterable<string> | undefined;
  /** `"declared"` の場合、liminalia.json の `variables` に宣言された変数のみを許可し、未宣言の `game.*` / `system.*` 変数の読み書きをすべて警告する。 */
  mode?: "declared" | undefined;
}

/**
 * `game.*` および `system.*` 変数のタイポ・未宣言・未初期化を一括チェックする。
 * - 参照されているがどこでも値が書き込まれない変数（`@set`、コマンド結果格納先、`variables` 初期値、プラグイン宣言、データフラグ、エンジン組み込み変数のいずれにも該当しないもの）のうち、
 *   書き込み済み変数に編集距離の近い候補があるものをタイポとして警告し、置換の Quick Fix を付与する（`unset-variable`。誤検知を防ぐため類似候補がない場合は警告しない）。
 * - `mode: "declared"` の場合は `variables` に未宣言の変数への読み書きをすべて警告する（`undeclared-variable`）。
 * - 初期値のないまま複合代入や参照が行われる変数（`uninitialized-variable`）も併せて検査する（すべて 1 段目のパス `game.x` 単位で照合）。
 */
export function checkVariableNames(scripts: ReadonlyMap<string, Script>, o: VariableCheckOptions): Diagnostic[] {
  const uses = new Map<string, VariableUse[]>();
  for (const [file, script] of scripts) uses.set(file, variableUses(script, o.registry).filter((u) => u.path.startsWith("game.") || u.path.startsWith("system.")));
  const declared = new Set(Object.keys(o.variables ?? {}).map(firstLevel));
  const written = new Set<string>([...declared, ...ENGINE_VARIABLES]);
  const prefixes: string[] = [];
  for (const w of o.written ?? []) {
    if (w.endsWith(".*")) prefixes.push(w.slice(0, -1));
    else written.add(firstLevel(w));
  }
  for (const list of uses.values()) for (const u of list) if (u.write) written.add(u.path);
  const known = (path: string) => written.has(path) || prefixes.some((p) => `${path}.`.startsWith(p));
  const out: Diagnostic[] = [];
  const near = (path: string, among: Iterable<string>) => {
    const [scope, name] = [path.slice(0, path.indexOf(".")), path.slice(path.indexOf(".") + 1)];
    let best: string | null = null;
    let bestDistance = Infinity;
    for (const w of among) {
      if (!w.startsWith(`${scope}.`)) continue;
      const d = typoDistance(name, w.slice(scope.length + 1));
      if (d < bestDistance) {
        best = w;
        bestDistance = d;
      }
    }
    return best !== null && bestDistance <= Math.max(1, Math.floor(name.length / 4)) ? best : null;
  };
  out.push(...uninitializedVariables(scripts, o, prefixes));
  for (const [file, list] of uses) {
    const seen = new Set<string>();
    for (const u of list) {
      const key = `${u.path}:${u.line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (o.mode === "declared") {
        if (declared.has(u.path) || ENGINE_VARIABLES.has(u.path) || prefixes.some((p) => `${u.path}.`.startsWith(p))) continue;
        const to = near(u.path, declared);
        const fix: DiagnosticFix | undefined = to ? { kind: "replace", find: u.path, with: to } : undefined;
        out.push({
          severity: "warning",
          code: "undeclared-variable",
          message: `変数 ${u.path} は liminalia.json の variables に書いていません`,
          file,
          line: u.line,
          hint: to ? `${to} のことですか？` : `liminalia.json の variables に "${u.path}" と初期値を書きます`,
          ...(fix ? { fix, fixes: [fix] } : {}),
        });
        continue;
      }
      if (u.write || known(u.path)) continue;
      const to = near(u.path, written);
      if (!to) continue;
      const fix: DiagnosticFix = { kind: "replace", find: u.path, with: to };
      out.push({ severity: "warning", code: "unset-variable", message: `変数 ${u.path} には、どこでも値を入れていません`, file, line: u.line, hint: `${to} のことですか？`, fix, fixes: [fix] });
    }
  }
  return out;
}

/**
 * 未初期化のまま参照される変数（`uninitialized-variable`）を検出する。
 * `variables` の初期値も `=` による単純代入も（コマンド結果格納、プラグイン宣言、データフラグ、エンジン組み込み変数も）存在せず、`+=` 等の複合代入のみで更新されている変数が
 * 他の箇所で参照されている場合に警告する（複合代入自体は未定義値を `0` または `""` として扱うが、比較演算 `>=` や算術式では未定義のまま評価され条件式が false になるなどの不具合を招くため）。
 * `temp.*` 変数も対象とする（liminalia.json では宣言できないため、先に `=` で初期値を代入する修正案を提示）。`mode: "declared"` 時は未宣言の `game.*` / `system.*` が `undeclared-variable` で報告されるため `temp.*` のみを検査する。
 */
function uninitializedVariables(scripts: ReadonlyMap<string, Script>, o: VariableCheckOptions, prefixes: readonly string[]): Diagnostic[] {
  const uses = new Map<string, VariableUse[]>();
  for (const [file, script] of scripts) uses.set(file, variableUses(script, o.registry));
  const initialized = new Set<string>([...Object.keys(o.variables ?? {}).map(firstLevel), ...ENGINE_VARIABLES]);
  for (const w of o.written ?? []) if (!w.endsWith(".*")) initialized.add(firstLevel(w));
  /** 複合代入のみで更新されている変数パス → 文字列連結（`+= "…"`）かどうかのマップ。 */
  const compound = new Map<string, boolean>();
  for (const list of uses.values()) {
    for (const u of list) {
      if (!u.write) continue;
      if (!u.compound) initialized.add(u.path);
      else compound.set(u.path, (compound.get(u.path) ?? false) || u.text === true);
    }
  }
  const out: Diagnostic[] = [];
  for (const [file, list] of uses) {
    const seen = new Set<string>();
    for (const u of list) {
      if (u.write || u.compound || !compound.has(u.path) || initialized.has(u.path)) continue;
      if (prefixes.some((p) => `${u.path}.`.startsWith(p))) continue;
      if (o.mode === "declared" && !u.path.startsWith("temp.")) continue;
      const key = `${u.path}:${u.line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const init = compound.get(u.path) ? '""' : "0";
      out.push({
        severity: "warning",
        code: "uninitialized-variable",
        message: `変数 ${u.path} には初期値が無く、+= などで前の値から計算するだけです（その前にここへ来ると、値の無いまま読みます）`,
        file,
        line: u.line,
        hint: u.path.startsWith("temp.") ? `先に @set ${u.path} = ${init} で値を入れます` : `liminalia.json の variables に "${u.path}": ${init} と初期値を書きます`,
      });
    }
  }
  return out;
}

/** 変数パスを 1 段目のプロパティまでに正規化する（例: `"game.x.y"` → `"game.x"`）。 */
function firstLevel(path: string): string {
  const parts = path.split(".");
  return parts.length > 2 ? `${parts[0]}.${parts[1]}` : path;
}
