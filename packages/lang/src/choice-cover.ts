import type { Expr } from "./ast.ts";

/** 全探索する変数値の組み合わせ数の上限（これを超える場合は網羅性を証明できないものとして打ち切る）。 */
const MAX_CASES = 4096;

/** 式中のどの比較リテラルとも一致しない「その他の値」を表す番兵シンボル（真偽評価では truthy として扱う）。 */
const OTHER = Symbol("other");
type Atom = string | number | boolean | null | typeof OTHER;

/**
 * 選択肢の条件式（`if=`）群のうち、少なくとも 1 つが常に真になるか（恒真性）を検証する。
 * 変数の真偽評価、リテラル（文字列・数値・真偽値）との `==` / `!=` 比較、および `!` / `&&` / `||` で構成された論理式のみを対象とし、取りうる変数値の全組み合わせを網羅評価する。
 * 真偽値とのみ比較される（または直接真偽評価される）変数は `{true, false}`、それ以外の変数は `{比較対象リテラル…, null（未設定）, OTHER}` をドメインとする。
 * 解析対象外の演算を含む場合や組み合わせ数が `MAX_CASES` を超える場合は `false`（証明不能）を返す。
 */
export function someConditionAlwaysTrue(conditions: readonly Expr[]): boolean {
  const compared = new Map<string, Set<Atom>>();
  for (const c of conditions) if (!collect(c, compared)) return false;
  const paths = [...compared.keys()];
  const domains = paths.map((p) => {
    const values = [...compared.get(p)!];
    if (values.every((v) => typeof v === "boolean")) return [true, false] as Atom[];
    return [...new Set<Atom>([...values, null, OTHER])];
  });
  if (domains.reduce((n, d) => n * d.length, 1) > MAX_CASES) return false;

  const env = new Map<string, Atom>();
  const tryAll = (i: number): boolean => {
    if (i === paths.length) return conditions.some((c) => truthy(evaluate(c, env)));
    for (const v of domains[i]!) {
      env.set(paths[i]!, v);
      if (!tryAll(i + 1)) return false;
    }
    return true;
  };
  return tryAll(0);
}

/** 式から変数パス（`game.a.b` など）を抽出する。変数参照でない場合は `null` を返す。 */
function pathOf(e: Expr): string | null {
  if (e.kind === "name") return e.name;
  if (e.kind === "member") {
    const o = pathOf(e.object);
    return o === null ? null : `${o}.${e.property}`;
  }
  return null;
}

/** 式が網羅判定の対象サブセットに収まっているか検証しつつ、各変数の比較値候補を収集する。 */
function collect(e: Expr, compared: Map<string, Set<Atom>>): boolean {
  const note = (path: string, v?: Atom) => {
    const set = compared.get(path) ?? new Set<Atom>();
    if (v !== undefined) set.add(v);
    compared.set(path, set);
  };
  const path = pathOf(e);
  if (path !== null) {
    // 直接真偽値として評価される変数には true / false のみを候補として登録する
    note(path, true);
    note(path, false);
    return true;
  }
  switch (e.kind) {
    case "literal":
      return true;
    case "unary":
      return e.op === "!" && collect(e.operand, compared);
    case "binary":
      if (e.op === "&&" || e.op === "||") return collect(e.left, compared) && collect(e.right, compared);
      if (e.op === "==" || e.op === "!=") {
        const [p, lit] = pathOf(e.left) !== null ? [pathOf(e.left), e.right] : [pathOf(e.right), e.left];
        if (p === null || lit.kind !== "literal") return false;
        note(p, lit.value);
        return true;
      }
      return false;
    default:
      return false;
  }
}

function evaluate(e: Expr, env: Map<string, Atom>): Atom {
  const path = pathOf(e);
  if (path !== null) return env.get(path) ?? null;
  switch (e.kind) {
    case "literal":
      return e.value;
    case "unary":
      return !truthy(evaluate(e.operand, env));
    case "binary": {
      if (e.op === "&&") {
        const a = evaluate(e.left, env);
        return truthy(a) ? evaluate(e.right, env) : a;
      }
      if (e.op === "||") {
        const a = evaluate(e.left, env);
        return truthy(a) ? a : evaluate(e.right, env);
      }
      const same = evaluate(e.left, env) === evaluate(e.right, env);
      return e.op === "==" ? same : !same;
    }
    default:
      return OTHER;
  }
}

function truthy(v: Atom): boolean {
  return !(v === false || v === null || v === 0 || v === "");
}
