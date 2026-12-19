/** 原文からのハッシュキー生成と編集前後の類似行マッチングを行うユーティリティ（翻訳キーおよびボイス番号のロック管理で使用）。 */

/** 文字列の FNV-1a 32bit ハッシュを 8 桁の 16 進文字列で返す。 */
export function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** 文字バイグラムに基づく類似度（Dice 係数: 0〜1）を返す。原文編集前後の対応付けに使用する。 */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const ga = grams(a);
  const gb = grams(b);
  let both = 0;
  for (const [g, n] of ga) both += Math.min(n, gb.get(g) ?? 0);
  const total = Math.max(a.length - 1, 0) + Math.max(b.length - 1, 0);
  return total === 0 ? 0 : (2 * both) / total;
}
