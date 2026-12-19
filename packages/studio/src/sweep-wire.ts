import { READ_KEY } from "@liminalia/lang";
import type { SaveData, StageState, Value } from "@liminalia/runtime";
import type { AfterState, LineState, Sweep, SweepReach } from "./protocol.ts";

type Resume = Omit<SaveData, "stage" | "game">;
type Common = Omit<Resume, "position">;
type HistoryDelta = [row: number, prefix: number][];
// 小さい辞書では差分の管理と復元が割に合わない。
const MIN_PREFIX = 32;
type CompactPosition = { position: Resume["position"]; common: number };
type Variables = Pick<LineState, "assigned" | "temp"> & { game: SaveData["game"] };
type CompactLine = Omit<LineState, "save" | keyof Variables> & { save: CompactPosition; vars: number; stage: number };
type CompactAfter = Omit<AfterState, "next" | "before" | keyof Variables> & {
  vars: number;
  next?: CompactPosition;
  before?: Omit<NonNullable<AfterState["before"]>, "save"> & { save: CompactPosition; game: SaveData["game"] | number };
};
export type CompactSweep = Omit<Sweep, "lines" | "after"> & {
  common: Common[];
  /** 直前の行から辞書を引き継ぐ行番号と、先頭から残すキーの数。対応を通知したクライアントにのみ送る。 */
  delta?: { visits: HistoryDelta; read: HistoryDelta; game?: HistoryDelta; assigned?: HistoryDelta };
  pageStages: StageState[];
  variables: Variables[];
  lines: Record<number, CompactLine>;
  after: Record<number, CompactAfter>;
};
export type WireReach = Extract<SweepReach, { sweep: null }> | { sweep: Sweep | CompactSweep };

function table<T>(keyOf: (value: T) => string = JSON.stringify) {
  const values: T[] = [];
  const index = new Map<string, number>();
  function put(value: T): number {
    const key = keyOf(value);
    const known = index.get(key);
    if (known !== undefined) return known;
    index.set(key, values.length);
    return values.push(value) - 1;
  }
  return { values, put };
}

/** 同じ辞書を参照する行では繰り返し文字列化しない。比較範囲は 1 回の応答内に限る。 */
function objectIds() {
  const ids = new WeakMap<object, number>();
  let next = 0;
  function id(value: object | undefined) {
    if (!value) return undefined;
    let n = ids.get(value);
    if (n === undefined) ids.set(value, n = next++);
    return n;
  }
  return id;
}

function readOf(row: Common) {
  const read = row.system?.[READ_KEY];
  return read && typeof read === "object" && !Array.isArray(read) ? read : undefined;
}

/** 分岐を戻るとキーが減る。列挙順が一致する先頭区間だけを共有し、値の変更は差分に残す。 */
function changes<T>(before: Record<string, T> | undefined, current: Record<string, T> | undefined, delta: HistoryDelta, row: number): Record<string, T> | null {
  if (!before || !current) return null;
  const keys = Object.keys(before);
  if (keys.length < MIN_PREFIX) return null;
  const names = Object.keys(current);
  let prefix = 0;
  while (prefix < keys.length && keys[prefix] === names[prefix]) prefix++;
  if (prefix < MIN_PREFIX) return null;
  const out: Record<string, T> = Object.create(null);
  for (let i = 0; i < names.length; i++) {
    const key = names[i]!;
    if (i >= prefix || current[key] !== before[key]) out[key] = current[key]!;
  }
  delta.push([row, prefix]);
  return out;
}

function packHistory(rows: Common[], variables: Variables[]): Pick<CompactSweep, "delta"> {
  const delta: NonNullable<CompactSweep["delta"]> = { visits: [], read: [] };
  // 後ろから処理すれば比較元は常に展開済み。各行は pack で新しく作ったオブジェクト。
  for (let i = rows.length - 1; i > 0; i--) {
    const row = rows[i]!;
    const previous = rows[i - 1]!;
    const visits = changes(previous.visits, row.visits, delta.visits, i);
    const read = changes<Value>(readOf(previous), readOf(row), delta.read, i);
    if (visits) row.visits = visits;
    if (read) row.system = { ...row.system, [READ_KEY]: read };
  }
  const game: HistoryDelta = [];
  const assigned: HistoryDelta = [];
  for (let i = variables.length - 1; i > 0; i--) {
    const row = variables[i]!;
    const previous = variables[i - 1]!;
    row.game = changes(previous.game, row.game, game, i) ?? row.game;
    row.assigned = changes(previous.assigned, row.assigned, assigned, i) ?? row.assigned;
  }
  if (game.length) delta.game = game;
  if (assigned.length) delta.assigned = assigned;
  return delta.visits.length || delta.read.length || game.length || assigned.length ? { delta } : {};
}

/** 表示対象の行だけを、最後の完全な辞書と途中の差分から一度で復元する。
 * 各段階の辞書を作ると、数千の変数や既読を全行分メインスレッドで展開することになる。
 */
function dictionary<T>(changes: HistoryDelta | undefined, at: (row: number) => Record<string, T>) {
  if (!changes?.length) return undefined;
  const prefixes = new Map(changes);
  const restore = (row: number) => {
    let base = row;
    while (prefixes.has(base)) base--;
    if (base < 0) throw new Error("Invalid sweep history");
    const original = at(base);
    const keys = Object.keys(original);
    const out: Record<string, T> = {};
    const put = (key: string, value: T) => {
      if (key === "__proto__") Object.defineProperty(out, key, { value, writable: true, enumerable: true, configurable: true });
      else out[key] = value;
    };
    for (const name of keys) put(name, original[name]!);
    for (let i = base + 1; i <= row; i++) {
      const prefix = prefixes.get(i)!;
      if (!Number.isSafeInteger(prefix) || prefix < 0 || prefix > keys.length) throw new Error("Invalid sweep history");
      while (keys.length > prefix) delete out[keys.pop()!];
      const patch = at(i);
      for (const name of Object.keys(patch)) {
        if (!Object.hasOwn(out, name)) keys.push(name);
        put(name, patch[name]!);
      }
    }
    return out;
  };
  return (row: number, target: object, key: string) => {
    if (!prefixes.has(row)) return;
    const replace = (value: Record<string, T>) => {
      Object.defineProperty(target, key, { enumerable: true, configurable: true, writable: true, value });
      return value;
    };
    Object.defineProperty(target, key, { enumerable: true, configurable: true, get: () => replace(restore(row)), set: replace });
  };
}

/** 数百行にわたり重複するプロフィールや既読セットをテーブル参照にまとめ、通常のセーブ互換性を保ったまま通信ペイロードを圧縮する。 */
export function packSweep(sweep: Sweep, history = false): CompactSweep {
  const id = objectIds();
  const common = table<Common>(history ? (row) => JSON.stringify({ ...row, system: id(row.system), visits: id(row.visits) }) : undefined);
  const stages = table<StageState>();
  const variables = table<Variables>(history ? (v) => `${id(v.game)}/${id(v.assigned)}/${id(v.temp)}` : undefined);
  // コマンド実行前の状態が直前の行と同じなら、大きな変数表をもう一度送らない。
  const games = history ? new WeakMap<object, number>() : null;
  const vars = (v: Variables) => {
    const row = variables.put(v);
    games?.set(v.game, row);
    return row;
  };
  const pack = ({ position, ...rest }: Resume): CompactPosition => ({ position, common: common.put(rest) });
  const lines: CompactSweep["lines"] = {};
  for (const [key, { save, temp, assigned, ...row }] of Object.entries(sweep.lines)) {
    const { stage, game, ...resume } = save;
    lines[+key] = { ...row, save: pack(resume), vars: vars({ game, assigned, temp }), stage: stages.put(stage) };
  }
  const after: CompactSweep["after"] = {};
  for (const [key, { before, next, game, assigned, temp, ...row }] of Object.entries(sweep.after)) {
    const out: CompactAfter = { ...row, vars: vars({ game, assigned, temp }) };
    if (next) out.next = pack(next);
    if (before) {
      const { game, ...resume } = before.save;
      out.before = { ...before, save: pack(resume), game: games?.get(game) ?? game };
    }
    after[+key] = out;
  }
  return { ...sweep, common: common.values, ...(history ? packHistory(common.values, variables.values) : {}), variables: variables.values, pageStages: stages.values, lines, after };
}

/** 圧縮形式（`CompactSweep`）を展開して `Sweep` に戻す（旧サーバーやブラウザ版の非圧縮 `Sweep` もそのまま受け付ける）。 */
export function unpackSweep(data: CompactSweep | Sweep): Sweep {
  if (!("common" in data)) return data;
  const { common: rows, delta, pageStages, variables, lines: packedLines, after: packedAfter, ...base } = data;
  const visits = dictionary(delta?.visits, (i) => rows[i]!.visits!);
  const read = dictionary(delta?.read, (i) => readOf(rows[i]!)!);
  const game = dictionary(delta?.game, (i) => variables[i]!.game);
  const assigned = dictionary(delta?.assigned, (i) => variables[i]!.assigned);
  const expand = <T extends object>({ common, position }: CompactPosition, extra: T): Resume & T => {
    const row = rows[common]!;
    const out = { ...row, position, ...extra };
    visits?.(common, out, "visits");
    if (read && row.system) {
      out.system = { ...row.system };
      read(common, out.system, READ_KEY);
    }
    return out;
  };
  const lines: Sweep["lines"] = {};
  for (const [key, { stage, vars, save, ...row }] of Object.entries(packedLines)) {
    const v = variables[vars]!;
    const out = { ...row, assigned: v.assigned, temp: v.temp, save: expand(save, { game: v.game, stage: pageStages[stage]! }) };
    assigned?.(vars, out, "assigned");
    game?.(vars, out.save, "game");
    lines[+key] = out;
  }
  const after: Sweep["after"] = {};
  for (const [key, { next, before, vars, ...row }] of Object.entries(packedAfter)) {
    const out: AfterState = { ...row, ...variables[vars]! };
    assigned?.(vars, out, "assigned");
    game?.(vars, out, "game");
    if (next) out.next = expand(next, {});
    if (before) {
      const { save, game: ref, ...rest } = before;
      out.before = { ...rest, save: expand(save, { game: typeof ref === "number" ? variables[ref]!.game : ref }) };
      if (typeof ref === "number") game?.(ref, out.before.save, "game");
    }
    after[+key] = out;
  }
  return { ...base, lines, after };
}
