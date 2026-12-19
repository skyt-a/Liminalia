import { textHash, textSimilarity } from "@liminalia/lang";
import type { ReviewThread } from "../protocol.ts";

/**
 * レビューコメントを現在のシナリオ上の行に対応付けるロジック。
 * コメント作成時の行番号と行テキスト（前後空白除去後）のハッシュを保持し、行移動時は同一ハッシュの行を探索、編集時は類似行を探索する。
 */

/** 編集後の行を同一行とみなす類似度の下限（バイグラム重複率）。 */
export const REVIEW_SIMILARITY = 0.6;

export interface ReviewPlace {
  line: number;
  /** 対象範囲の終了行（単一行コメントの場合は line と同値）。 */
  to: number;
  /** 作成時と同一内容の行に一致したか（false の場合は編集後の類似度マッチ）。 */
  exact: boolean;
}

/** 前後の空白を除いた行テキストのハッシュ値を返す。 */
export function reviewLineHash(text: string): string {
  return textHash(text.trim());
}

/**
 * レビュースレッドの現在の行位置を特定する（見つからない場合は null）。
 * 範囲コメント（end 指定あり）は終了行も同様の規則で探索する（開始行以降に見つからない場合は作成時の行数分だけ後方を範囲とする）。
 */
export function locateReview(thread: Pick<ReviewThread, "line" | "text" | "hash"> & { end?: ReviewThread["end"] }, lines: readonly string[]): ReviewPlace | null {
  const start = locateLine(thread, lines);
  if (!start) return null;
  if (!thread.end) return { ...start, to: start.line };
  const end = locateLine(thread.end, lines);
  const to = end && end.line > start.line ? end.line : Math.min(lines.length, start.line + (thread.end.line - thread.line));
  return { line: start.line, to, exact: start.exact && (end?.exact ?? false) && to === end?.line };
}

function locateLine(thread: Pick<ReviewThread, "line" | "text" | "hash">, lines: readonly string[]): { line: number; exact: boolean } | null {
  const at = thread.line;
  // 空行に付けられたコメントは行番号のみで追跡する
  if (thread.text === "") return at <= lines.length ? { line: at, exact: lines[at - 1]!.trim() === "" } : null;
  if (at <= lines.length && reviewLineHash(lines[at - 1]!) === thread.hash) return { line: at, exact: true };
  const nearest = (candidates: number[]) => candidates.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a));
  const same: number[] = [];
  lines.forEach((l, i) => {
    if (reviewLineHash(l) === thread.hash) same.push(i + 1);
  });
  if (same.length > 0) return { line: nearest(same), exact: true };
  let best = 0;
  let found: number[] = [];
  lines.forEach((l, i) => {
    const t = l.trim();
    if (t === "") return;
    const s = textSimilarity(t, thread.text);
    if (s < REVIEW_SIMILARITY || s < best) return;
    if (s > best) found = [];
    best = s;
    found.push(i + 1);
  });
  return found.length > 0 ? { line: nearest(found), exact: false } : null;
}

/** 指定ファイルのスレッドを行番号ごとに分類する（対応行が見つからないものは lost に入れる）。 */
export function placeReviews(threads: readonly ReviewThread[], file: string, lines: readonly string[]): { byLine: Map<number, ReviewThread[]>; places: Map<string, ReviewPlace>; lost: ReviewThread[] } {
  const byLine = new Map<number, ReviewThread[]>();
  const places = new Map<string, ReviewPlace>();
  const lost: ReviewThread[] = [];
  for (const t of threads) {
    if (t.file !== file) continue;
    const place = locateReview(t, lines);
    if (!place) {
      lost.push(t);
      continue;
    }
    places.set(t.id, place);
    const list = byLine.get(place.line) ?? [];
    list.push(t);
    byLine.set(place.line, list);
  }
  return { byLine, places, lost };
}

/** 未解決スレッドの件数を返す。 */
export function openReviews(threads: readonly ReviewThread[]): number {
  return threads.filter((t) => !t.resolved).length;
}
