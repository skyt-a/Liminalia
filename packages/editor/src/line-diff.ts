/**
 * 行単位の差分計算。双方に 1 回ずつしか出現しない一意行をアンカーとして整列し（Patience Diff）、アンカー間の狭い区間は LCS（動的計画法）で厳密に比較する。
 * 3-way マージのほか、ディスク上の変更をエディタへ反映する際（カーソル位置を保つため変更行のみを置換する）に使用する。
 */

/** 変更ハンク。a の行範囲 `[aStart, aEnd)` が b の `[bStart, bEnd)` に置き換わったことを表す。 */
export interface Hunk {
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

/** LCS の DP テーブルを構築するサイズ上限（行数の積）。これを超えるアンカーなし区間は区間全体の置換とみなす。 */
const DP_LIMIT = 250_000;

/** 一致する行インデックスの組 `[aIndex, bIndex]` を単調増加順で返す。 */
export function matchLines(a: readonly string[], b: readonly string[]): [number, number][] {
  const out: [number, number][] = [];
  match(a, 0, a.length, b, 0, b.length, out);
  return out;
}

function match(a: readonly string[], a0: number, a1: number, b: readonly string[], b0: number, b1: number, out: [number, number][]): void {
  // 区間の先頭と末尾で一致している共通行を先に確定する
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push([a0++, b0++]);
  const tail: [number, number][] = [];
  while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) tail.push([--a1, --b1]);
  if (a0 < a1 && b0 < b1) {
    const anchors = uniqueAnchors(a, a0, a1, b, b0, b1);
    if (anchors.length > 0) {
      let pa = a0;
      let pb = b0;
      for (const [i, j] of anchors) {
        match(a, pa, i, b, pb, j, out);
        out.push([i, j]);
        pa = i + 1;
        pb = j + 1;
      }
      match(a, pa, a1, b, pb, b1, out);
    } else if ((a1 - a0) * (b1 - b0) <= DP_LIMIT) {
      lcs(a, a0, a1, b, b0, b1, out);
    }
  }
  for (let k = tail.length - 1; k >= 0; k--) out.push(tail[k]!);
}

/** 指定区間内で a・b の双方に 1 回だけ出現する行を抽出し、順序を保つ最長増加部分列（LIS）のアンカー列として返す。 */
function uniqueAnchors(a: readonly string[], a0: number, a1: number, b: readonly string[], b0: number, b1: number): [number, number][] {
  const count = new Map<string, { a: number; b: number; ai: number; bi: number }>();
  for (let i = a0; i < a1; i++) {
    const c = count.get(a[i]!) ?? { a: 0, b: 0, ai: -1, bi: -1 };
    c.a++;
    c.ai = i;
    count.set(a[i]!, c);
  }
  for (let j = b0; j < b1; j++) {
    const c = count.get(b[j]!);
    if (!c) continue;
    c.b++;
    c.bi = j;
  }
  const pairs: [number, number][] = [];
  for (const c of count.values()) if (c.a === 1 && c.b === 1) pairs.push([c.ai, c.bi]);
  pairs.sort((x, y) => x[0] - y[0]);
  // b 側インデックスに対する最長増加部分列（LIS）を求める
  const tails: number[] = [];
  const prev: number[] = new Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![1] < pairs[k]![1]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1]!;
    tails[lo] = k;
  }
  const seq: [number, number][] = [];
  for (let k = tails.length > 0 ? tails.at(-1)! : -1; k >= 0; k = prev[k]!) seq.push(pairs[k]!);
  return seq.reverse();
}

function lcs(a: readonly string[], a0: number, a1: number, b: readonly string[], b0: number, b1: number, out: [number, number][]): void {
  const n = a1 - a0;
  const m = b1 - b0;
  const t = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * (m + 1) + j] = a[a0 + i] === b[b0 + j] ? t[(i + 1) * (m + 1) + j + 1]! + 1 : Math.max(t[(i + 1) * (m + 1) + j]!, t[i * (m + 1) + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[a0 + i] === b[b0 + j]) {
      out.push([a0 + i, b0 + j]);
      i++;
      j++;
    } else if (t[(i + 1) * (m + 1) + j]! >= t[i * (m + 1) + j + 1]!) i++;
    else j++;
  }
}

/** 一致行ペアの列から変更区間（Hunk）の配列を生成する。 */
export function hunks(a: readonly string[], b: readonly string[]): Hunk[] {
  const out: Hunk[] = [];
  let pa = 0;
  let pb = 0;
  for (const [i, j] of [...matchLines(a, b), [a.length, b.length] as [number, number]]) {
    if (i > pa || j > pb) out.push({ aStart: pa, aEnd: i, bStart: pb, bEnd: j });
    pa = i + 1;
    pb = j + 1;
  }
  return out;
}

/** 文字列 a を b に更新するための最小限の文字オフセット差分を生成する（CodeMirror エディタへの差分適用用）。 */
export function textChanges(a: string, b: string): { from: number; to: number; insert: string }[] {
  if (a === b) return [];
  const al = a.split("\n");
  const bl = b.split("\n");
  // 各行の先頭文字オフセットを計算する
  const starts = new Array<number>(al.length + 1);
  starts[0] = 0;
  for (let i = 0; i < al.length; i++) starts[i + 1] = starts[i]! + al[i]!.length + 1;
  const out: { from: number; to: number; insert: string }[] = [];
  for (const h of hunks(al, bl)) {
    const inserted = bl.slice(h.bStart, h.bEnd);
    if (h.aStart === h.aEnd) {
      // 純粋な行挿入: 対象行の先頭に「行＋改行」を挿入する（末尾への追加時は「改行＋行」）
      if (h.aStart < al.length) out.push({ from: starts[h.aStart]!, to: starts[h.aStart]!, insert: inserted.map((l) => `${l}\n`).join("") });
      else out.push({ from: a.length, to: a.length, insert: inserted.map((l) => `\n${l}`).join("") });
    } else if (h.bStart === h.bEnd) {
      // 純粋な行削除
      if (h.aEnd < al.length) out.push({ from: starts[h.aStart]!, to: starts[h.aEnd]!, insert: "" });
      else out.push({ from: Math.max(0, starts[h.aStart]! - 1), to: a.length, insert: "" });
    } else {
      out.push({ from: starts[h.aStart]!, to: starts[h.aEnd]! - 1, insert: inserted.join("\n") });
    }
  }
  return out;
}
