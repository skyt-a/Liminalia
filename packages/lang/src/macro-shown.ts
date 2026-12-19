import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Inline, Statement } from "./ast.ts";
import type { CommandSpec, ParamType } from "./registry.ts";

type Define = Extract<Statement, { kind: "define" }>;

/**
 * マクロ（@define）の cast 型パラメータのうち「現在ステージに表示中のキャラクター」を対象とするもの（`shown: true`）をマクロ本体から推論し specs に反映する（@define の型構文自体は増やさない）。
 * 本体内の記述順で、該当パラメータを単体参照 `(who)` で最初に渡す先が `shown: true` の cast 型パラメータであれば `shown: true` とする。
 * 最初に `@chara` のようなこれから表示するキャラクターを受けるパラメータへ渡すマクロは未表示キャラクターにも使うため、後続で揺れコマンド等に使っていても `shown` にはしない。式の一部（`(who + "2")` 等）として渡す箇所も対象外とする。
 * 条件分岐内やインラインコマンド（`{@…}`）も記述順に走査し、他マクロへの受け渡しは不動点に達するまで反復して解決する。
 * specOf は組み込みおよびプラグインのコマンド定義（同名マクロがある場合はランタイムと同様にマクロを優先）。Studio の入力補完専用で、構文チェックやランタイム実行には影響しない。
 */
export function markShownCast(defines: ReadonlyMap<string, Define>, specs: Map<string, CommandSpec>, specOf: (name: string) => CommandSpec | undefined): void {
  const lookup = (name: string) => specs.get(name) ?? specOf(name);
  // shown フラグは未設定から true への単調増加のみ起こるため、変化がなくなるまで反復すれば必ず収束する
  for (let changed = true; changed; ) {
    changed = false;
    for (const [name, define] of defines) {
      const spec = specs.get(name);
      if (!spec) continue;
      for (const p of define.params) {
        const type = spec.params[p.name]?.type;
        if (type?.kind !== "cast" || type.shown) continue;
        if (firstCastUse(define.body, p.name.replaceAll("-", "_"), lookup)?.shown !== true) continue;
        const now = specs.get(name)!;
        specs.set(name, { ...now, params: { ...now.params, [p.name]: { ...now.params[p.name]!, type: { kind: "cast", shown: true } } } });
        changed = true;
      }
    }
  }
}

/** マクロ本体を記述順に走査し、パラメータ param をそのまま `(param)` で渡している最初の cast 型パラメータ定義を返す（該当なしは null）。 */
function firstCastUse(body: readonly Statement[], param: string, specOf: (name: string) => CommandSpec | undefined): Extract<ParamType, { kind: "cast" }> | null {
  const fromArgs = (name: string, args: readonly Argument[]) => {
    const spec = specOf(name);
    if (!spec) return null;
    let position = 0;
    for (const a of normalizeBooleanArgs(spec, args)) {
      const key = a.key ?? spec.positional[position++];
      const type = key === undefined ? undefined : spec.params[key]?.type;
      if (type?.kind === "cast" && a.value.kind === "expr" && a.value.expr.kind === "name" && a.value.expr.name === param) return type;
    }
    return null;
  };
  const inline = (content: readonly Inline[]): Extract<ParamType, { kind: "cast" }> | null => {
    for (const i of content) {
      const found = i.kind === "command" ? fromArgs(i.name, i.args) : "children" in i ? inline(i.children) : null;
      if (found) return found;
    }
    return null;
  };
  for (const s of body) {
    let found: Extract<ParamType, { kind: "cast" }> | null = null;
    if (s.kind === "command") found = fromArgs(s.name, s.args);
    else if (s.kind === "say" || s.kind === "prose") found = inline(s.content);
    else if (s.kind === "if") {
      if (s.with) found = fromArgs(s.with.name, s.with.args);
      for (const b of s.branches) found ??= firstCastUse(b.body, param, specOf);
    }
    if (found) return found;
  }
  return null;
}
