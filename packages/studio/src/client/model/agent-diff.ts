import { hunks } from "./diff.ts";

/**
 * 現行プロジェクトと AI 提案テキストから表示用の差分ハンク群を構築する（差分確認ビューおよび複数案比較で共用）。
 */

/** 差分表示の1行データ（`old` は現行側の行番号、`neu` は提案側の行番号、非該当側は `null`）。 */
export interface DiffRow {
  kind: "same" | "del" | "add";
  text: string;
  old: number | null;
  neu: number | null;
}

/** 前後の未変更コンテキスト行を含む差分ハンクのかたまり。 */
export interface DiffHunk {
  /** 提案側テキストにおける行番号範囲（1始まり）。 */
  from: number;
  to: number;
  added: number;
  removed: number;
  rows: DiffRow[];
  /** この表示グループに含まれる元ハンクのインデックス配列（`hunks(before, after)` の 0始まり番号。部分反映の対象指定に使用）。 */
  ids?: number[];
}

/** 変更箇所の前後それぞれに含める未変更コンテキスト行数。 */
export const CONTEXT = 2;

/**
 * 変更前後のテキストから前後 `CONTEXT` 行付きの差分ハンク配列を生成する。
 * 隣接する変更箇所の間隔が `CONTEXT * 2` 行以内の場合は1つのグループに結合し、コンテキスト行の重複表示を防ぐ。
 */
export function diffHunks(before: string, after: string): DiffHunk[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const raw = hunks(a, b);
  const out: DiffHunk[] = [];
  /** 直前のハンクグループが現行側で消費し終えた排他終端行インデックス（0始まり）。 */
  let taken = 0;
  let k = 0;
  while (k < raw.length) {
    let m = k;
    while (m + 1 < raw.length && raw[m + 1]!.aStart - raw[m]!.aEnd <= 2 * CONTEXT) m++;
    const first = raw[k]!;
    const last = raw[m]!;
    const rows: DiffRow[] = [];
    // 変更箇所より手前のコンテキスト行では、現行側と提案側の行番号差（先行ハンクの増減行数合計）が一定になる
    const lead = first.bStart - first.aStart;
    const from = Math.max(taken, first.aStart - CONTEXT);
    for (let i = from; i < first.aStart; i++) rows.push({ kind: "same", text: a[i]!, old: i + 1, neu: i + lead + 1 });
    let added = 0;
    let removed = 0;
    for (let n = k; n <= m; n++) {
      const h = raw[n]!;
      if (n > k) {
        // 同一グループ内に結合される変更ハンク同士の間の未変更行を追加する
        const shift = raw[n - 1]!.bEnd - raw[n - 1]!.aEnd;
        for (let i = raw[n - 1]!.aEnd; i < h.aStart; i++) rows.push({ kind: "same", text: a[i]!, old: i + 1, neu: i + shift + 1 });
      }
      for (let i = h.aStart; i < h.aEnd; i++) rows.push({ kind: "del", text: a[i]!, old: i + 1, neu: null });
      for (let j = h.bStart; j < h.bEnd; j++) rows.push({ kind: "add", text: b[j]!, old: null, neu: j + 1 });
      added += h.bEnd - h.bStart;
      removed += h.aEnd - h.aStart;
    }
    const trail = last.bEnd - last.aEnd;
    const to = Math.min(a.length, last.aEnd + CONTEXT);
    for (let i = last.aEnd; i < to; i++) rows.push({ kind: "same", text: a[i]!, old: i + 1, neu: i + trail + 1 });
    out.push({ from: from + lead + 1, to: to + trail, added, removed, rows, ids: Array.from({ length: m - k + 1 }, (_, i) => k + i) });
    taken = to;
    k = m + 1;
  }
  return out;
}

/** ハンクグループ群がカバーする現行プロジェクト側の全体の行範囲（1始まり・両端を含む、空なら `null`）を返す。 */
export function oldRange(groups: readonly DiffHunk[]): { from: number; to: number } | null {
  let from = Infinity;
  let to = 0;
  for (const g of groups) {
    for (const r of g.rows) {
      if (r.old === null) continue;
      from = Math.min(from, r.old);
      to = Math.max(to, r.old);
    }
  }
  return to === 0 ? null : { from, to };
}
