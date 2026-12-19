import type { MergeResult } from "./merge3.ts";

/**
 * JSON オブジェクトの 3-way マージ（翻訳ファイル、UI 設定、プロジェクト設定用）。シナリオ行の 3-way マージ（merge3.ts）と同様に、
 * base（読み込み時点の値）から ours（ローカル編集）と theirs（外部での変更）がそれぞれ変化した際、
 * 異なるプロパティの変更は双方を反映し、同一プロパティへの異なる変更はコンフリクト（conflict）として返す。
 * プレーンオブジェクトはキー単位で再帰比較し、配列とプリミティブ値は単一の項目として比較する（未定義キーは undefined）。
 */

export interface JsonConflict {
  /** プロパティへのキーパス配列。 */
  path: string[];
  base: unknown;
  ours: unknown;
  theirs: unknown;
}

export interface JsonMerge {
  /** マージ結果の値（競合箇所は仮で ours が保持され、resolveJson で選択結果を反映する）。 */
  value: unknown;
  conflicts: JsonConflict[];
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 2 つの JSON 値が構造的に等しいか判定する（オブジェクトのキー順序は問わない）。 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!sameJson(a[k], b[k])) return false;
    return true;
  }
  return false;
}

export function mergeJson(base: unknown, ours: unknown, theirs: unknown): JsonMerge {
  const conflicts: JsonConflict[] = [];
  const walk = (b: unknown, o: unknown, t: unknown, path: string[]): unknown => {
    if (sameJson(o, t) || sameJson(t, b)) return o;
    if (sameJson(o, b)) return t;
    if (isObject(o) && isObject(t) && (isObject(b) || b === undefined)) {
      const out: Record<string, unknown> = {};
      const from = isObject(b) ? b : {};
      for (const k of new Set([...Object.keys(o), ...Object.keys(t)])) {
        const v = walk(from[k], o[k], t[k], [...path, k]);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    conflicts.push({ path, base: b, ours: o, theirs: t });
    return o;
  };
  return { value: walk(base, ours, theirs, []), conflicts };
}

/** 各コンフリクトに対して選択された側（picks は conflicts と同じ順序）を適用した JSON 値を返す。 */
export function resolveJson(merge: JsonMerge, picks: readonly ("ours" | "theirs")[]): unknown {
  let value = merge.value;
  merge.conflicts.forEach((c, i) => {
    if (picks[i] === "theirs") value = setAt(value, c.path, c.theirs);
  });
  return value;
}

/** 指定キーパス（path）の値を v に置き換えた新しいオブジェクトを返す（v が undefined なら該当キーを削除する）。 */
function setAt(value: unknown, path: readonly string[], v: unknown): unknown {
  if (path.length === 0) return v;
  const [k, ...rest] = path as [string, ...string[]];
  const out = { ...(isObject(value) ? value : {}) };
  const next = setAt(out[k], rest, v);
  if (next === undefined) delete out[k];
  else out[k] = next;
  return out;
}

/** JSON コンフリクト一覧をマージダイアログ（MergeDialog）表示用のチャンク形式に変換する。describe は項目表示名関数、empty は未定義値の表記。 */
export function jsonConflictChunks(conflicts: readonly JsonConflict[], describe: (path: string[]) => string, empty: string): MergeResult {
  const show = (v: unknown) => (v === undefined ? [empty] : [typeof v === "string" ? v : JSON.stringify(v)]);
  return {
    clean: conflicts.length === 0,
    chunks: conflicts.map((c) => ({ kind: "conflict", base: show(c.base), ours: show(c.ours), theirs: show(c.theirs), label: describe(c.path) })),
  };
}
