import { hunks } from "./diff.ts";

/**
 * 過去世代と現在内容の行単位差分モデル（変更履歴モーダル表示用）。変更箇所の前後コンテキスト行のみを残し、中間の未変更区間は折りたたみ行に集約する。
 */

export type DiffRow =
  /** 変更前後で共通の未変更行。 */
  | { kind: "same"; before: number; after: number; text: string }
  /** 過去世代に存在し、現在は削除された行。 */
  | { kind: "removed"; before: number; text: string }
  /** 現在新しく追加された行。 */
  | { kind: "added"; after: number; text: string }
  /** 折りたたまれた未変更行の省略マーカー（`count` 行分）。 */
  | { kind: "skip"; count: number };

export interface HistoryDiff {
  rows: DiffRow[];
  removed: number;
  added: number;
}

/** `before`（過去世代）から `after`（現在内容）への表示用差分を構築する（`context` は変更箇所の前後に残す未変更行数）。 */
export function historyDiff(before: string, after: string, context = 3): HistoryDiff {
  const a = before.split("\n");
  const b = after.split("\n");
  const rows: DiffRow[] = [];
  let removed = 0;
  let added = 0;
  /** 連続する未変更区間 `[ai, bi)`（長さ `count`）から前後 `context` 行のみを出力し、中間を `skip` にまとめる。 */
  const same = (ai: number, bi: number, count: number, first: boolean, last: boolean) => {
    const head = first ? 0 : Math.min(context, count);
    const tail = last ? 0 : Math.min(context, count - head);
    for (let k = 0; k < head; k++) rows.push({ kind: "same", before: ai + k + 1, after: bi + k + 1, text: a[ai + k]! });
    if (count - head - tail > 0) rows.push({ kind: "skip", count: count - head - tail });
    for (let k = count - tail; k < count; k++) rows.push({ kind: "same", before: ai + k + 1, after: bi + k + 1, text: a[ai + k]! });
  };
  const list = hunks(a, b);
  let pa = 0;
  let pb = 0;
  list.forEach((h, i) => {
    same(pa, pb, h.aStart - pa, i === 0, false);
    for (let k = h.aStart; k < h.aEnd; k++) rows.push({ kind: "removed", before: k + 1, text: a[k]! });
    for (let k = h.bStart; k < h.bEnd; k++) rows.push({ kind: "added", after: k + 1, text: b[k]! });
    removed += h.aEnd - h.aStart;
    added += h.bEnd - h.bStart;
    pa = h.aEnd;
    pb = h.bEnd;
  });
  if (list.length > 0) same(pa, pb, a.length - pa, false, true);
  return { rows, removed, added };
}
