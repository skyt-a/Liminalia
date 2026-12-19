import { arityText, FORBIDDEN_PROPERTIES, FUNCTION_ARITY, functionArity, type BinaryOp, type Expr } from "@liminalia/lang";

/** ランタイム上の値型（セーブデータへそのままシリアライズ可能な JSON 互換値のみ）。 */
export type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
export type Scope = Record<string, Value>;

export class EvalError extends Error {}

export interface EvalEnv {
  /** game / system / temp と局所変数。 */
  lookup(name: string): Value;
  random(): number;
  clock?(): { ms: number; offsetMinutes: number };
  /**
   * ランタイム進行状態を参照する組み込み関数ハンドラ（@liminalia/lang の `STORY_FUNCTIONS`: `visits` / `read` / `chosen` / `lang` / `platform` / `app` / `replaying` / `chapter` / `endings`）。
   * 引数の個数と型を検証済みの状態で呼び出され、未設定時は各関数の初期既定値（`0` / `false` / `""` / `"pc"`）にフォールバックする。
   */
  story?(name: string, args: Value[]): Value;
  /**
   * `@function` で定義されたユーザー定義式関数を解決する（未定義なら undefined）。`file` 指定時はそのファイルのスコープから検索する。
   * 組み込み関数と同名の定義は `lim check` でエラーになるためここでは優先しない。
   */
  fn?(name: string, file?: string): { file: string; params: readonly string[]; body: Expr } | undefined;
  /** `@function` 呼び出しの現在の再帰深さ（評価器内部で自動カウントするため外部からは指定不要）。 */
  depth?: number;
}

/** `@function` の最大呼び出しネスト深さ（無限再帰の防止用）。 */
export const MAX_FUNCTION_DEPTH = 200;

/**
 * 式を評価する。暗黙の型変換はしない。例外は + の文字列連結（片方が文字列なら文字列にする）だけ。
 * 未設定の変数や存在しないメンバーは null になる。__proto__、constructor、prototype のメンバーと添字も null
 * （オブジェクトのプロトタイプを読ませない。代入は実行器がエラーにする）。
 */
export function evaluate(expr: Expr, env: EvalEnv): Value {
  switch (expr.kind) {
    case "literal":
      return expr.value;
    case "array":
      return expr.items.map((e) => evaluate(e, env));
    case "object": {
      const o: { [key: string]: Value } = {};
      // "__proto__" 等の禁止プロパティは静的チェックでエラーにするほか、実行時もプロトタイプ汚染を防ぐため無視する
      for (const e of expr.entries) if (!FORBIDDEN_PROPERTIES.has(e.key)) o[e.key] = evaluate(e.value, env);
      return o;
    }
    case "name":
      return env.lookup(expr.name);
    case "member": {
      const o = evaluate(expr.object, env);
      if (FORBIDDEN_PROPERTIES.has(expr.property)) return null;
      if (o !== null && typeof o === "object" && !Array.isArray(o)) return own(o, expr.property);
      if (Array.isArray(o) && expr.property === "length") return o.length;
      return null;
    }
    case "index": {
      const o = evaluate(expr.object, env);
      const k = evaluate(expr.index, env);
      if (Array.isArray(o) && typeof k === "number") return o[k] ?? null;
      if (o !== null && typeof o === "object" && !Array.isArray(o) && typeof k === "string") return FORBIDDEN_PROPERTIES.has(k) ? null : own(o, k);
      return null;
    }
    case "call":
      return call(expr.callee, expr.args.map((a) => evaluate(a, env)), env);
    case "unary": {
      const v = evaluate(expr.operand, env);
      if (expr.op === "!") return !truthy(v);
      if (typeof v !== "number") throw new EvalError(`- は数値にだけ使えます（${describe(v)}）`);
      return -v;
    }
    case "binary":
      return binary(expr.op, expr.left, expr.right, env);
    case "conditional":
      return truthy(evaluate(expr.test, env)) ? evaluate(expr.then, env) : evaluate(expr.otherwise, env);
  }
}

/** オブジェクト自身のプロパティ値のみを取得する（`toString` 等の継承プロパティは参照せず、未定義時は null を返す）。 */
function own(o: { [key: string]: Value }, key: string): Value {
  return Object.hasOwn(o, key) ? (o[key] ?? null) : null;
}

/** 値の真偽判定（falsy となるのは `false`、`null`、`0`、`""` の 4 つのみ）。 */
export function truthy(v: Value): boolean {
  return !(v === false || v === null || v === 0 || v === "");
}

export function equals(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!equals(a[i] ?? null, b[i] ?? null)) return false;
    }
    return true;
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && equals(a[k]!, b[k]!));
  }
  return false;
}

/** `unique()` の重複候補絞り込み用バケットキー（深いネストは浅い階層までで打ち切り、同一キーの要素間では必ず `equals` で厳密比較する）。 */
function collectionKey(value: Value, depth = 0): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (depth === 3) return `array:${value.length}`;
    return `[${Array.from(value, (item) => collectionKey(item ?? null, depth + 1)).join(",")}]`;
  }
  // equals は辞書の挿入順を区別しない。キーや文字列に区切り文字が入っても引用して扱う。
  const keys = Object.keys(value);
  if (depth === 3) return `object:${keys.length}`;
  return `{${keys.sort().map((key) => `${JSON.stringify(key)}:${collectionKey(value[key]!, depth + 1)}`).join(",")}}`;
}

export function display(v: Value): string {
  if (v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

export function checkedDivision(a: number, b: number, op: "/" | "%"): number {
  if (b === 0) throw new EvalError(`0 で${op === "/" ? "割る" : "割った余りを求める"}ことはできません（${describe(a)} ${op} 0）`);
  return op === "/" ? a / b : a % b;
}

function binary(op: BinaryOp, l: Expr, r: Expr, env: EvalEnv): Value {
  if (op === "&&") {
    const a = evaluate(l, env);
    return truthy(a) ? evaluate(r, env) : a;
  }
  if (op === "||") {
    const a = evaluate(l, env);
    return truthy(a) ? a : evaluate(r, env);
  }
  const a = evaluate(l, env);
  const b = evaluate(r, env);
  switch (op) {
    case "==":
      return equals(a, b);
    case "!=":
      return !equals(a, b);
    case "+":
      if (typeof a === "number" && typeof b === "number") return a + b;
      if (typeof a === "string" || typeof b === "string") return display(a) + display(b);
      throw new EvalError(`+ は数値どうしか文字列にだけ使えます（${describe(a)} + ${describe(b)}）`);
    case "-":
    case "*":
    case "/":
    case "%": {
      if (typeof a !== "number" || typeof b !== "number") throw new EvalError(`${op} は数値にだけ使えます（${describe(a)} ${op} ${describe(b)}）`);
      if (op === "-") return a - b;
      if (op === "*") return a * b;
      return checkedDivision(a, b, op);
    }
    case "<":
    case "<=":
    case ">":
    case ">=": {
      if (!((typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string"))) {
        throw new EvalError(`${op} は同じ型の数値か文字列にだけ使えます（${describe(a)} ${op} ${describe(b)}）`);
      }
      if (op === "<") return a < b;
      if (op === "<=") return a <= b;
      if (op === ">") return a > b;
      return a >= b;
    }
  }
}

type PluginFunctionImpl = (args: Value[], env: { random(): number }) => Value;

/** プラグイン登録のカスタム式関数テーブル（プラグイン名 → 関数名 → 実装関数、`@liminalia/sdk` の `combinePlugins` が登録）。 */
const pluginFunctions = new Map<string, Map<string, PluginFunctionImpl>>();

/**
 * 指定プラグインが提供するカスタム式関数の実装を一括登録・更新する（同プラグインの旧登録分のみ置き換え、他プラグインの関数は維持する。
 * アリティ定義側は @liminalia/lang の `setPluginFunctions` で管理）。
 */
export function setPluginFunctionImpls(plugin: string, impls: Readonly<Record<string, PluginFunctionImpl>>): void {
  pluginFunctions.delete(plugin);
  if (Object.keys(impls).length > 0) pluginFunctions.set(plugin, new Map(Object.entries(impls)));
}

/** 登録済みのプラグイン式関数を名前で検索する（同名関数が複数プラグインにある場合は後勝ち）。 */
function pluginFunction(name: string): PluginFunctionImpl | undefined {
  let found: PluginFunctionImpl | undefined;
  for (const own of pluginFunctions.values()) found = own.get(name) ?? found;
  return found;
}

/** プラグイン式関数を実行し、戻り値が JSON 互換の有効な `Value` であることを検証する（不正な型は `EvalError` を投げる）。 */
function callPlugin(name: string, run: (args: Value[], env: { random(): number }) => Value, args: Value[], env: EvalEnv): Value {
  let v: unknown;
  try {
    v = run(structuredClone(args), { random: () => env.random() });
  } catch (e) {
    throw new EvalError(`${name}() が失敗しました: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (v === undefined) return null;
  if (v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) return v;
  if (typeof v === "object") {
    try {
      return JSON.parse(JSON.stringify(v)) as Value;
    } catch {
      // JSON シリアライズ不能な値（循環参照や BigInt 等）は直後の EvalError へ落とす
    }
  }
  throw new EvalError(`${name}() が値（数、文字、真偽、配列、オブジェクト）でないものを返しました`);
}

function call(name: string, args: Value[], env: EvalEnv): Value {
  if (name === "@each") {
    // `@for` ループの反復対象変換（program.ts の EACH_FUNCTION）: 配列はそのまま、オブジェクトはキー配列に変換する
    const v = args[0] ?? null;
    if (Array.isArray(v)) return v;
    if (v !== null && typeof v === "object") return Object.keys(v);
    throw new EvalError(`@for で回せるのは配列か辞書です（${describe(v)}）`);
  }
  if (!Object.hasOwn(FUNCTION_ARITY, name)) {
    const f = env.fn?.(name);
    if (f) return callUser(name, f, args, env);
  }
  const arity = functionArity(name);
  if (arity && (args.length < arity[0] || args.length > arity[1])) throw new EvalError(`${name}() の引数は ${arityText(arity)}です（${args.length} つ）`);
  const num = (i: number) => {
    const v = args[i];
    if (typeof v !== "number") throw new EvalError(`${name}() の ${i + 1} 番目には数値が必要です（${describe(v ?? null)}）`);
    return v;
  };
  const str = (i: number) => {
    const v = args[i];
    if (typeof v !== "string") throw new EvalError(`${name}() の ${i + 1} 番目には文字列が必要です（${describe(v ?? null)}）`);
    return v;
  };
  const list = (i: number) => {
    const v = args[i];
    if (!Array.isArray(v)) throw new EvalError(`${name}() の ${i + 1} 番目には配列が必要です（${describe(v ?? null)}）`);
    return v;
  };
  const object = (i: number) => {
    const v = args[i];
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new EvalError(`${name}() の ${i + 1} 番目にはオブジェクトが必要です（${describe(v ?? null)}）`);
    return v;
  };
  const clock = () => env.clock?.() ?? { ms: 0, offsetMinutes: 0 };
  const localDate = () => {
    const { ms, offsetMinutes } = clock();
    return new Date(ms - offsetMinutes * 60_000);
  };
  switch (name) {
    case "random":
      // random() は 0 以上 1 未満、random(n) は 0 以上 n 未満の整数。
      return args.length === 0 ? env.random() : Math.floor(env.random() * num(0));
    case "randint": {
      const [a, b] = [Math.ceil(num(0)), Math.floor(num(1))];
      return a + Math.floor(env.random() * (b - a + 1));
    }
    case "pick": {
      const xs = list(0);
      return xs.length === 0 ? null : xs[Math.floor(env.random() * xs.length)]!;
    }
    case "shuffle": {
      const xs = [...list(0)];
      for (let i = xs.length - 1; i > 0; i--) {
        const j = Math.floor(env.random() * (i + 1));
        [xs[i], xs[j]] = [xs[j]!, xs[i]!];
      }
      return xs;
    }
    case "floor":
      return Math.floor(num(0));
    case "ceil":
      return Math.ceil(num(0));
    case "round": {
      if (args.length === 1) return Math.round(num(0));
      const k = 10 ** Math.max(0, Math.floor(num(1)));
      return Math.round(num(0) * k) / k;
    }
    case "abs":
      return Math.abs(num(0));
    case "min":
      return Math.min(...args.map((_, i) => num(i)));
    case "max":
      return Math.max(...args.map((_, i) => num(i)));
    case "clamp":
      return Math.min(num(2), Math.max(num(1), num(0)));
    case "sum":
      return list(0).reduce<number>((t, v) => {
        if (typeof v !== "number") throw new EvalError(`sum() の配列には数値だけを入れます（${describe(v)}）`);
        return t + v;
      }, 0);
    case "len": {
      const v = args[0];
      if (typeof v === "string" || Array.isArray(v)) return v.length;
      throw new EvalError(`len() には文字列か配列が必要です（${describe(v ?? null)}）`);
    }
    case "includes": {
      const [c, x] = args;
      if (typeof c === "string" && typeof x === "string") return c.includes(x);
      if (Array.isArray(c)) return c.some((e) => equals(e, x ?? null));
      throw new EvalError(`includes() の 1 番目には文字列か配列が必要です（${describe(c ?? null)}）`);
    }
    case "index": {
      const [c, x] = args;
      if (typeof c === "string" && typeof x === "string") return c.indexOf(x);
      if (Array.isArray(c)) return c.findIndex((e) => equals(e, x ?? null));
      throw new EvalError(`index() の 1 番目には文字列か配列が必要です（${describe(c ?? null)}）`);
    }
    case "slice": {
      const c = args[0];
      const end = args.length > 2 ? num(2) : undefined;
      if (typeof c === "string") return [...c].slice(num(1), end).join("");
      if (Array.isArray(c)) return c.slice(num(1), end);
      throw new EvalError(`slice() の 1 番目には文字列か配列が必要です（${describe(c ?? null)}）`);
    }
    case "replace":
      return str(0).split(str(1)).join(str(2));
    case "upper":
      return str(0).toUpperCase();
    case "lower":
      return str(0).toLowerCase();
    case "trim":
      return str(0).trim();
    case "split":
      return str(0).split(str(1));
    case "join":
      return list(0).map((v) => display(v)).join(args.length > 1 ? str(1) : "");
    case "pad":
      return display(args[0] ?? null).padStart(Math.max(0, Math.floor(num(1))), args.length > 2 ? str(2) : "0");
    case "str":
      return display(args[0] ?? null);
    case "num": {
      const v = args[0];
      if (typeof v === "number") return v;
      if (typeof v !== "string" || v.trim() === "") return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    case "push":
      return [...list(0), args[1] ?? null];
    case "remove":
      return list(0).filter((e) => !equals(e, args[1] ?? null));
    case "sort":
      return [...list(0)].sort((a, b) => (typeof a === "number" && typeof b === "number" ? a - b : display(a) < display(b) ? -1 : display(a) > display(b) ? 1 : 0));
    case "reverse":
      return [...list(0)].reverse();
    case "unique": {
      // 要素数が少ない配列はハッシュキーを生成するより線形比較の方が高速
      const items = list(0);
      if (items.length < 8) return items.filter((v, i) => items.findIndex((other) => equals(other, v)) === i);
      const primitives = new Set<Value>();
      const objects = new Map<string, Value[]>();
      return items.filter((v) => {
        if (v !== null && typeof v === "object") {
          const key = collectionKey(v);
          const bucket = objects.get(key);
          if (bucket) {
            if (bucket.some((x) => equals(x, v))) return false;
            bucket.push(v);
          } else objects.set(key, [v]);
        } else {
          if (Number.isNaN(v) || primitives.has(v)) return false;
          primitives.add(v);
        }
        return true;
      });
    }
    case "keys":
      return Object.keys(object(0));
    case "has":
      return Object.hasOwn(object(0), str(1));
    case "version_before":
      return compareVersions(versionText(args[0]), versionText(args[1])) < 0;
    case "year":
      return localDate().getUTCFullYear();
    case "month":
      return localDate().getUTCMonth() + 1;
    case "day":
      return localDate().getUTCDate();
    case "hour":
      return localDate().getUTCHours();
    case "minute":
      return localDate().getUTCMinutes();
    case "weekday":
      return localDate().getUTCDay();
    case "now":
      return clock().ms;
    case "visits":
    case "read":
    case "chosen":
      str(0);
      return env.story ? env.story(name, args) : name === "visits" ? 0 : false;
    case "lang":
    case "platform":
    case "app":
    case "replaying":
    case "chapter":
      return env.story ? env.story(name, args) : name === "lang" || name === "chapter" ? "" : name === "platform" ? "pc" : false;
    case "endings":
      // 到達済みエンディング数（全セーブ共通のシステム領域から Runtime が集計して返す）
      return env.story ? env.story(name, args) : 0;
    case "item": {
      // 所持アイテム数を取得する（ユーザー式から直接参照できない内部予約キー `game["@items"]`、@liminalia/lang の ITEMS_KEY）
      const items = (env.lookup("game") as Scope | null)?.["@items"];
      const key = args[0];
      if (typeof key !== "string") throw new EvalError(`item() には持ち物の名前（文字列）が必要です（${describe(key ?? null)}）`);
      const count = items && typeof items === "object" && !Array.isArray(items) && Object.hasOwn(items, key) ? (items as Scope)[key] : 0;
      return typeof count === "number" ? count : 0;
    }
    default: {
      const run = pluginFunction(name);
      if (run) return callPlugin(name, run, args, env);
      throw new EvalError(`関数 ${name}() はありません`);
    }
  }
}

/** @function の関数を呼ぶ。中で読めるのは引数と game・system・temp・save だけ（呼んだ側の @let は見えない）。 */
function callUser(name: string, f: { file: string; params: readonly string[]; body: Expr }, args: Value[], env: EvalEnv): Value {
  if (args.length !== f.params.length) throw new EvalError(`${name}() の引数は ${f.params.length} つです（${args.length} つ）`);
  const depth = (env.depth ?? 0) + 1;
  if (depth > MAX_FUNCTION_DEPTH) throw new EvalError(`${name}() の呼び出しが ${MAX_FUNCTION_DEPTH} 段を超えました（自分を呼び続けていないか確認します）`);
  const local = new Map(f.params.map((p, i) => [p, args[i] ?? null] as const));
  const inner: EvalEnv = {
    ...env,
    depth,
    lookup: (n) => (local.has(n) ? local.get(n)! : n === "game" || n === "system" || n === "temp" || n === "save" ? env.lookup(n) : null),
    ...(env.fn ? { fn: (n: string, file?: string) => env.fn!(n, file ?? f.file) } : {}),
  };
  return evaluate(f.body, inner);
}

function describe(v: Value): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "配列";
  if (typeof v === "object") return "オブジェクト";
  return `${typeof v === "string" ? "文字列" : typeof v === "number" ? "数値" : "真偽値"} ${JSON.stringify(v)}`;
}

/** シード付きの乱数（mulberry32）。状態は数値一つなのでセーブできる。 */
export function nextRandom(seed: number): { value: number; seed: number } {
  let t = (seed + 0x6d2b79f5) | 0;
  const next = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { value: ((t ^ (t >>> 14)) >>> 0) / 4294967296, seed: next };
}

/** `version_before` 等に渡されたバージョン値を文字列へ正規化する（null や空文字列は未設定バージョン `""` として扱う）。 */
function versionText(v: Value | undefined): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v).trim();
  throw new EvalError(`version_before() にはバージョン文字列（"1.2.0" など）が必要です（${describe(v)}）`);
}

/**
 * セマンティックバージョン文字列を比較する（`1.2.10 > 1.2.9`、`1.0.0-beta < 1.0.0`、先頭の `v` は無視、空文字列はあらゆるバージョンより前）。
 * `a < b` なら負、同一なら 0、`a > b` なら正を返す（packages/desktop/update.cjs の `compareVersions` と同一仕様）。
 */
export function compareVersions(a: string, b: string): number {
  if (a === "" || b === "") return a === b ? 0 : a === "" ? -1 : 1;
  const split = (v: string) => {
    const [main = "", pre] = v.replace(/^v/, "").split("-", 2);
    return { nums: main.split(".").map((x) => Number.parseInt(x, 10) || 0), pre: pre ?? null };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  return x.pre.localeCompare(y.pre, "en", { numeric: true }) > 0 ? 1 : -1;
}
