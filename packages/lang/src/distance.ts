/**
 * UTF-16 コード単位の編集距離。隣接転置を許す場合は Optimal String Alignment。
 * limit を超える場合は Infinity を返す。全行列を作らず、対角線から
 * limit 以内のセルのみ計算する（転置には 2 行前が必要）。
 */
export function editDistance(a: string, b: string, limit: number, transpose = false): number {
  if (Math.abs(a.length - b.length) > limit) return Infinity;
  if (a === b) return 0;
  if (a.length < b.length) [a, b] = [b, a];
  let start = 0;
  let m = a.length;
  let n = b.length;
  while (start < n && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  while (n > start && a.charCodeAt(m - 1) === b.charCodeAt(n - 1)) {
    m--;
    n--;
  }
  m -= start;
  n -= start;
  if (n === 0) return m <= limit ? m : Infinity;
  if (limit === 0) return Infinity;

  const width = n + 1;
  const rows = new Uint32Array(width * (transpose ? 3 : 2));
  let prev = 0;
  let row = width;
  let older = 2 * width;
  for (let j = 0; j <= n; j++) rows[j] = j;
  for (let i = 1; i <= m; i++) {
    const from = Math.max(1, i - limit);
    const to = Math.min(n, i + limit);
    rows[row + from - 1] = from === 1 ? i : limit + 1;
    if (to < n) rows[row + to + 1] = limit + 1;
    const ch = a.charCodeAt(start + i - 1);
    let min = Infinity;
    for (let j = from; j <= to; j++) {
      const other = b.charCodeAt(start + j - 1);
      let d = Math.min(rows[prev + j]! + 1, rows[row + j - 1]! + 1, rows[prev + j - 1]! + (ch === other ? 0 : 1));
      if (transpose && i > 1 && j > 1 && ch === b.charCodeAt(start + j - 2) && other === a.charCodeAt(start + i - 2)) {
        d = Math.min(d, rows[older + j - 2]! + 1);
      }
      rows[row + j] = d;
      if (d < min) min = d;
    }
    if (min > limit) return Infinity;
    const reuse = transpose ? older : prev;
    older = prev;
    prev = row;
    row = reuse;
  }
  return rows[prev + n]! <= limit ? rows[prev + n]! : Infinity;
}

/** 同距離なら先に列挙された候補を優先する。 */
export function nearestName(word: string, candidates: Iterable<string>, limit: number, transpose = false): string | null {
  let best: string | null = null;
  for (const c of candidates) {
    const d = editDistance(word, c, limit, transpose);
    if (d === 0) return c;
    if (d <= limit) {
      best = c;
      limit = d - 1;
    }
  }
  return best;
}
