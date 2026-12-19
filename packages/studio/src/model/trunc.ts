/**
 * 狭い表示欄でファイル名や素材名を中略（中央省略）する際の末尾保持位置を計算する（DOM 非依存。dom.ts の middleTruncated が使用）。
 */

/** 中略を行わない最小文字数。 */
const SHORT = 12;
/** 共通接頭辞を持つ兄弟要素がない場合に末尾に残す文字数（拡張子を含む）。 */
const TAIL = 8;
/** 識別用の末尾部分として残す最大文字数（これを超える場合は末尾 TAIL 文字に丸める）。 */
const TAIL_MAX = 16;
/** 接頭辞が揃っているとみなす最小共通文字数。 */
const SHARED_MIN = 3;

/** 文字種（数字・文字・記号その他）を判定する。文字種の境界を単語境界として扱う。 */
const kindOf = (c: string) => (/\d/.test(c) ? "d" : /\p{L}/u.test(c) ? "l" : "o");
const SEPARATOR = /[_\-. /]/;

/** chars の位置 at の直前が単語境界（区切り文字の直後、または文字種の切り替わり）か判定する。 */
function boundary(chars: readonly string[], at: number): boolean {
  if (at <= 0 || at >= chars.length) return true;
  return SEPARATOR.test(chars[at - 1]!) || kindOf(chars[at - 1]!) !== kindOf(chars[at]!);
}

/**
 * name を中略する際に末尾側として残す開始インデックス（文字単位）を返す。短い名前は null（省略しない）。
 * 同じ一覧に並ぶ名前（siblings）に共通接頭辞がある場合（例: chapter1_2.lim と chapter10_1.lim）、共通接頭辞の直後（単語境界まで戻した位置）から残し、
 * 「c…r1_2.lim」のように単語途中で切れて識別箇所が読みづらくなるのを防ぐ。
 * 共通接頭辞がない場合は末尾 TAIL 文字を残す（chapter_001.lim と chapter_002.lim が同じ「chapter_00…」に潰れないようにする）。
 */
export function truncSplit(name: string, siblings: readonly string[] = []): number | null {
  const chars = [...name];
  if (chars.length <= SHORT) return null;
  const fallback = chars.length - TAIL;
  // 兄弟要素ごとに共通接頭辞を単語境界まで戻した長さを求め、最も短い位置（全候補に共通する接頭辞の直後）から末尾を残す
  let shared = Number.POSITIVE_INFINITY;
  for (const s of siblings) {
    if (s === name) continue;
    const other = [...s];
    let n = 0;
    while (n < chars.length - 1 && n < other.length && chars[n] === other[n]) n++;
    while (n > 0 && !boundary(chars, n)) n--;
    if (n >= SHARED_MIN) shared = Math.min(shared, n);
  }
  if (!Number.isFinite(shared) || chars.length - shared > TAIL_MAX) return fallback;
  return shared;
}
