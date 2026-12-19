import type { Diagnostic } from "./ast.ts";
import { parseLiteral } from "./args.ts";
import type { Script, Statement } from "./ast.ts";
import { defineSpec, hintFrom, typeProblem } from "./check.ts";
import { createRegistry, type CommandSpec, type ParamSpec, type Registry } from "./registry.ts";
import { renamedParam } from "./migrate.ts";
import { markShownCast } from "./macro-shown.ts";

/**
 * プロジェクト単位のコマンドパラメータ既定値（`liminalia.json` の `commandDefaults`）。
 * 「コマンド名 → パラメータ名 → 既定値（`"400ms"`、`"true"`、`"default"` などの `.lim` リテラル表記）」の形式で指定する。
 * シナリオ上で省略されたパラメータに適用され、組み込みコマンド・プラグインコマンド・マクロのいずれにも有効。
 *
 * ```json
 * "commandDefaults": { "chara": { "time": "400ms", "appearance": "default" }, "bg": { "time": "1s" } }
 * ```
 */
export type CommandDefaults = Record<string, Record<string, string | number | boolean>>;

const FILE = "liminalia.json";

/** JSON 上の既定値を文字列に変換する（数値と真偽値は文字列化し、それ以外は `null`）。 */
function valueText(v: unknown): string | null {
  return typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : null;
}

/** パラメータの既定値として有効か検証する（必須パラメータへの指定、式指定、型不一致は不可）。無効な場合はエラー内容を返す。 */
function problemOf(spec: CommandSpec, name: string, raw: unknown, cast?: ReadonlySet<string>): { message: string; hint?: string } | null {
  const p = spec.params[name]!;
  if (p.required) return { message: `@${spec.name} の ${name} は必須のパラメータなので、既定値を決められません` };
  const text = valueText(raw);
  if (text === null || text === "") return { message: `@${spec.name} の ${name} の既定値は、.lim の書き方の文字列で書きます`, hint: '"400ms"' };
  if (text.startsWith("(")) return { message: `@${spec.name} の ${name} の既定値に式は書けません` };
  const literal = parseLiteral(text);
  if (literal.kind === "expr") return { message: `@${spec.name} の ${name} の既定値に式は書けません` };
  const problem = typeProblem(p.type, literal, cast);
  return problem ? { message: `@${spec.name} の ${name}: ${problem.message}`, ...(problem.hint ? { hint: problem.hint } : {}) } : null;
}

/**
 * `commandDefaults` 設定を検証する。構造不正、未知のコマンド・パラメータ、必須パラメータへの設定、型の不一致をエラーとして返す。
 * `cast` 指定時はキャラクター ID 既定値の存在確認も行い、`macros`（`projectMacros`）指定時は `@define` マクロの省略可能パラメータに対する既定値も検証する。
 */
export function checkCommandDefaults(defaults: unknown, registry: Registry, cast?: ReadonlySet<string>, macros?: ReadonlyMap<string, CommandSpec>): Diagnostic[] {
  if (defaults === undefined) return [];
  const out: Diagnostic[] = [];
  const error = (message: string, hint?: string) => out.push({ severity: "error", code: "bad-command-defaults", message, file: FILE, line: 1, ...(hint ? { hint } : {}) });
  if (!defaults || typeof defaults !== "object" || Array.isArray(defaults)) {
    error("commandDefaults はコマンド名 → { パラメータ名: 値 } の形で書きます", '"commandDefaults": { "chara": { "time": "400ms" } }');
    return out;
  }
  for (const [name, params] of Object.entries(defaults as Record<string, unknown>)) {
    const spec = registry.get(name) ?? macros?.get(name);
    if (!spec) {
      error(`commandDefaults のコマンド @${name} はありません`, hintFrom(name, [...registry.keys(), ...(macros?.keys() ?? [])], (n) => n).hint);
      continue;
    }
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      error(`commandDefaults の ${name} はパラメータ名 → 値 の形で書きます`, `"${name}": { "${Object.keys(spec.params).find((k) => !spec.params[k]!.required) ?? "fade"}": "…" }`);
      continue;
    }
    for (const [given, value] of Object.entries(params as Record<string, unknown>)) {
      // 旧バージョンのパラメータ名（"fade" → "time" など）は警告を出したうえで現在のパラメータ名として型検証を続ける
      const renamed = renamedParam(spec, given);
      if (renamed !== null) {
        // 新旧両方のパラメータ名が併記されている場合、旧名の値は無視される（applyCommandDefaults は新名を優先する）
        if (renamed in (params as Record<string, unknown>)) {
          out.push({ severity: "warning", code: "renamed-param", message: `commandDefaults の @${name} の ${given} は使われていません（${renamed} も書いてあり、そちらを使います）`, file: FILE, line: 1, hint: `"${given}" を削除します（lim migrate で外せます）` });
          continue;
        }
        out.push({ severity: "warning", code: "renamed-param", message: `commandDefaults の @${name} の ${given} は ${renamed} という名前になりました`, file: FILE, line: 1, hint: `"${renamed}" と書きます（lim migrate で修正できます）` });
      }
      const param = renamed ?? given;
      if (!(param in spec.params)) {
        error(`commandDefaults の @${name} に ${param} というパラメータはありません`, hintFrom(param, Object.keys(spec.params), (n) => n).hint);
        continue;
      }
      const problem = problemOf(spec, param, value, cast);
      if (problem) error(`commandDefaults の ${problem.message}`, problem.hint);
    }
  }
  return out;
}

/**
 * プロジェクトの `commandDefaults` を反映した `CommandSpec` を返す。上書きされたパラメータは `default` を更新し、`projectDefault` と元の `standardDefault` を保持する。
 * `wait` パラメータの既定値が変更された場合はコマンドの `waits` フラグも連動して更新する。不正な値（`checkCommandDefaults` でエラーになる値）は無視する。
 */
export function applyCommandDefaults(spec: CommandSpec, defaults: CommandDefaults | undefined): CommandSpec {
  const own = defaults?.[spec.name];
  if (!own || typeof own !== "object") return spec;
  const params: Record<string, ParamSpec> = { ...spec.params };
  let waits = spec.waits;
  let changed = false;
  for (const [given, raw] of Object.entries(own)) {
    // 旧バージョンのパラメータ名（"fade" など）は現在の名前（"time" など）へ読み替えて適用する（現在の名前も併記されていればそちらを優先）
    const renamed = renamedParam(spec, given);
    if (renamed !== null && renamed in own) continue;
    const name = renamed ?? given;
    const p = spec.params[name];
    if (!p || problemOf(spec, name, raw)) continue;
    const value = valueText(raw)!;
    const { default: standard, ...rest } = p;
    params[name] = { ...rest, default: value, projectDefault: true, ...(standard !== undefined ? { standardDefault: standard } : {}) };
    if (name === "wait" && p.type.kind === "bool") waits = value === "true";
    changed = true;
  }
  if (!changed) return spec;
  const { waits: _w, ...base } = spec;
  return { ...base, params, ...(waits ? { waits } : {}) };
}

/** プロジェクトの `commandDefaults` を全コマンドに適用したレジストリを返す（設定が空なら元のレジストリをそのまま返す）。 */
export function withCommandDefaults(registry: Registry, defaults: CommandDefaults | undefined): Registry {
  if (!defaults || typeof defaults !== "object" || Object.keys(defaults).length === 0) return registry;
  return createRegistry([...registry.values()].map((spec) => applyCommandDefaults(spec, defaults)));
}

/**
 * プロジェクト内の全 `@define` マクロから `CommandSpec` マップを構築する（同名重複時は先出ファイルを優先）。
 * `commandDefaults` の検証や、`lim backport` で省略パラメータへ既定値を補完する際に使用する。
 * `specOf`（組み込み・プラグインコマンドの解決関数）を渡した場合は、マクロ本体から `cast` 型パラメータが表示中キャラクター対象か（`shown`）も推論する（Studio の補完用、`markShownCast` 参照）。
 */
export function projectMacros(scripts: Iterable<readonly [string, Script]>, specOf?: (name: string) => CommandSpec | undefined): Map<string, CommandSpec> {
  const out = new Map<string, CommandSpec>();
  const defines = new Map<string, Extract<Statement, { kind: "define" }>>();
  for (const [, script] of scripts) {
    for (const s of script.body) {
      if (s.kind !== "define" || s.name === "" || out.has(s.name)) continue;
      out.set(s.name, defineSpec(s)!);
      defines.set(s.name, s);
    }
  }
  if (specOf) markShownCast(defines, out, specOf);
  return out;
}
