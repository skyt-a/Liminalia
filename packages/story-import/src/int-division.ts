import { parseExpr, type Expr } from "@liminalia/lang";

/**
 * Ink の整数除算（`7 / 2` → `3`）を `.lim` の式上で再現する変換パス。
 *
 * `.lim` の `/` 演算子は常に浮動小数点除算となるため、両辺が整数型と推論できる除算を `floor(a / b)` に書き換える。
 * 型の推論は数値リテラル表記（`2` と `2.0` の区別）、`VAR` の初期値、`temp` への代入式、および整数を返す組み込み関数から行う。
 * いずれかの辺が浮動小数点数であれば `/` のまま維持し、型が確定しない除算は `/` のまま残して `unknown` に記録する。
 * なお Ink は 0 方向への切り捨て（`-7 / 2` → `-3`）だが `floor` は負の無限大方向（`-4`）となるため、負数の除算では挙動が異なる。
 */
export type Kind = "int" | "float" | "string" | "bool" | "unknown";

export interface DivisionResult {
  /** 変換後の式文字列（対象の除算が無ければ入力そのまま）。 */
  expr: string;
  /** `floor(...)` に書き換えた整数除算の件数。 */
  truncated: number;
  /** オペランドの型が確定せず通常の `/` のまま残した除算部分式のリスト。 */
  unknown: string[];
}

const FLOAT = "__ink_float";

/** 小数点付きリテラル（`2.0` 等）をマーカー関数 `__ink_float` でラップしてから式 AST にパースする（`.lim` パーサで整数 `2` と区別するため。文字列リテラル内は除外）。パース失敗時は `null`。 */
function parseMarked(src: string): Expr | null {
  const marked = mapOutsideStrings(src, (part) => part.replace(/(?<![\p{L}\p{N}_.])(\d+\.\d+)/gu, `${FLOAT}("$1")`));
  try {
    return parseExpr(marked);
  } catch {
    return null;
  }
}

const nameOf = (e: Expr): string | null => {
  if (e.kind === "name") return e.name;
  if (e.kind !== "member") return null;
  const o = nameOf(e.object);
  return o === null ? null : `${o}.${e.property}`;
};

/** 式 AST ノードの値型を推論する。`kindOf` は変数名（`game.x`、`temp.x`、ローカル変数）の型解決関数。 */
function kindOfTree(e: Expr, kindOf: (name: string) => Kind): Kind {
  const kind = (x: Expr) => kindOfTree(x, kindOf);
  switch (e.kind) {
    case "literal":
      return typeof e.value === "number" ? (Number.isInteger(e.value) ? "int" : "float") : typeof e.value === "string" ? "string" : typeof e.value === "boolean" ? "bool" : "unknown";
    case "name":
    case "member": {
      const n = nameOf(e);
      return n === null ? "unknown" : kindOf(n);
    }
    case "call":
      if (e.callee === FLOAT) return "float";
      if (["floor", "ceil", "len", "randint", "index"].includes(e.callee)) return "int";
      if (e.callee === "round" || e.callee === "random") return e.args.length === 1 ? "int" : "float";
      if (e.callee === "min" || e.callee === "max") return join(e.args.map(kind));
      if (e.callee === "str" || e.callee === "join") return "string";
      return "unknown";
    case "unary":
      return e.op === "!" ? "bool" : kind(e.operand);
    case "binary":
      if (["==", "!=", "<", "<=", ">", ">=", "&&", "||"].includes(e.op)) return "bool";
      if (e.op === "+" && (kind(e.left) === "string" || kind(e.right) === "string")) return "string";
      return join([kind(e.left), kind(e.right)]);
    case "conditional": {
      const a = kind(e.then);
      return a === kind(e.otherwise) ? a : "unknown";
    }
    default:
      return "unknown";
  }
}

/** `.lim` の式文字列から値型を推論する（`temp` 変数への代入時に型を記録するために使用）。 */
export function exprKind(src: string, kindOf: (name: string) => Kind): Kind {
  const tree = parseMarked(src);
  return tree === null ? "unknown" : kindOfTree(tree, kindOf);
}

/** 式中の整数同士の除算を `floor(...)` に書き換える。`kindOf` は変数の型解決関数。 */
export function truncateIntDivision(src: string, kindOf: (name: string) => Kind): DivisionResult {
  if (!src.includes("/")) return { expr: src, truncated: 0, unknown: [] };
  const tree = parseMarked(src);
  if (tree === null) return { expr: src, truncated: 0, unknown: [] };
  let truncated = 0;
  const unknown: string[] = [];
  const kind = (e: Expr) => kindOfTree(e, kindOf);
  const visit = (e: Expr): Expr => {
    switch (e.kind) {
      case "binary": {
        const left = visit(e.left);
        const right = visit(e.right);
        const out: Expr = { ...e, left, right };
        if (e.op !== "/") return out;
        const k = [kind(left), kind(right)];
        if (k[0] === "int" && k[1] === "int") {
          truncated++;
          return { kind: "call", callee: "floor", args: [out] };
        }
        if (!k.includes("float")) unknown.push(printExpr(out));
        return out;
      }
      case "unary":
        return { ...e, operand: visit(e.operand) };
      case "call":
        return { ...e, args: e.args.map(visit) };
      case "array":
        return { ...e, items: e.items.map(visit) };
      case "member":
        return { ...e, object: visit(e.object) };
      case "index":
        return { ...e, object: visit(e.object), index: visit(e.index) };
      case "conditional":
        return { ...e, test: visit(e.test), then: visit(e.then), otherwise: visit(e.otherwise) };
      default:
        return e;
    }
  };
  const out = visit(tree);
  return { expr: truncated > 0 ? printExpr(out) : src, truncated, unknown };
}

function join(kinds: readonly Kind[]): Kind {
  if (kinds.includes("float")) return "float";
  if (kinds.length > 0 && kinds.every((k) => k === "int")) return "int";
  return "unknown";
}

/** 文字列リテラル（`"..."`）の外側の部分文字列にのみ変換関数 `f` を適用する。 */
function mapOutsideStrings(src: string, f: (part: string) => string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const q = src.indexOf('"', i);
    if (q < 0) {
      out += f(src.slice(i));
      break;
    }
    out += f(src.slice(i, q));
    let j = q + 1;
    while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
    out += src.slice(q, j + 1);
    i = j + 1;
  }
  return out;
}

const PREC: Record<string, number> = { "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 4, "<=": 4, ">": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6 };

/** `.lim` の式 AST を文字列にシリアライズする（演算子優先順位に基づき必要な箇所のみ括弧を付与する）。 */
export function printExpr(e: Expr, min = 0): string {
  const wrap = (s: string, p: number) => (p < min ? `(${s})` : s);
  switch (e.kind) {
    case "literal":
      if (typeof e.value === "string") return `"${e.value.replace(/[\\"]/g, (c) => `\\${c}`).replace(/\n/g, "\\n")}"`;
      return String(e.value);
    case "name":
      return e.name;
    case "member":
      return `${printExpr(e.object, 8)}.${e.property}`;
    case "index":
      return `${printExpr(e.object, 8)}[${printExpr(e.index)}]`;
    case "call":
      if (e.callee === FLOAT && e.args[0]?.kind === "literal") return String(e.args[0].value);
      return `${e.callee}(${e.args.map((a) => printExpr(a)).join(", ")})`;
    case "array":
      return `[${e.items.map((a) => printExpr(a)).join(", ")}]`;
    case "object":
      return `{${e.entries.map((x) => `${JSON.stringify(x.key)}: ${printExpr(x.value)}`).join(", ")}}`;
    case "unary":
      return wrap(`${e.op}${printExpr(e.operand, 7)}`, 7);
    case "binary": {
      const p = PREC[e.op]!;
      return wrap(`${printExpr(e.left, p)} ${e.op} ${printExpr(e.right, p + 1)}`, p);
    }
    case "conditional":
      return wrap(`${printExpr(e.test, 1)} ? ${printExpr(e.then)} : ${printExpr(e.otherwise)}`, 0.5);
  }
}
