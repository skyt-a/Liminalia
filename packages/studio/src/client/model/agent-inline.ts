import { splitLineId } from "@liminalia/lang";
import { hunks, type Hunk } from "./diff.ts";
import { classifyLines, isText } from "./lines.ts";

/**
 * AI 提案の変更差分を、現在エディタで開いているシナリオの行位置へマッピングする（シナリオ内インライン差分）。
 * ベース（作業コピー作成時点、または直近の部分反映時点）と提案の差分を、ベースと現在のエディタ本文の差分と照合して現在行へ投影する。
 * 衝突判定とハンク結合規則はサーバー反映時の3方向マージ（`@liminalia/editor/merge3`）と一致させており、ここで非競合のハンクを選んで反映すれば
 * サーバー側でも競合しないことが保証される（`test/agent-inline.test.ts` で検証）。
 */

/** エディタ上にインライン表示する1箇所分の変更ハンク（行番号は現在のエディタ本文基準・1始まり）。 */
export interface InlineHunk {
  /** 含まれる元ハンクのインデックス配列（`hunks(base, theirs)` の 0始まり番号。競合時は重複した複数ハンクをまとめて保持）。 */
  ids: number[];
  /** 削除される現在行の範囲（両端を含む。純粋な追加時は `null`、競合時は依頼後にユーザー側で編集された現在行範囲）。 */
  del: { from: number; to: number } | null;
  /** 追加行ウィジェットを表示する挿入基準行番号（現在のこの行の直後、`0` はファイル先頭の前）。 */
  after: number;
  /** 提案側で追加される行テキスト配列。 */
  add: string[];
  /** 追加行の提案側における開始行番号（1始まり）。 */
  addFrom: number;
  /** 依頼開始後にユーザー側でも同じ箇所が編集されて3方向マージ競合になっているか。 */
  conflict: boolean;
}

export interface InlineDiff {
  hunks: InlineHunk[];
  /** 現在のエディタ本文にすでに同一内容で反映済みとなっているハンク件数（部分反映後や手動で同じ修正を行った場合）。 */
  same: number;
}

type Side = Hunk & { side: "ours" | "theirs"; id: number };

/** ベーステキスト上で2つのハンクが重なっているか判定する（`merge3` と同一規則、同一位置への両方からの挿入も競合扱い）。 */
function overlaps(x: Hunk, y: Hunk): boolean {
  if (x.aStart === y.aStart) return true;
  const xEmpty = x.aStart === x.aEnd;
  const yEmpty = y.aStart === y.aEnd;
  if (xEmpty && !yEmpty) return y.aStart < x.aStart && x.aStart < y.aEnd;
  if (yEmpty && !xEmpty) return x.aStart < y.aStart && y.aStart < x.aEnd;
  return Math.max(x.aStart, y.aStart) < Math.min(x.aEnd, y.aEnd);
}

/** ベースの `[from, to)` 区間に対し、片側（`side`）の変更ハンク群 `list` を適用した結果の行配列を返す。 */
function applied(base: readonly string[], side: readonly string[], list: readonly Hunk[], from: number, to: number): string[] {
  const out: string[] = [];
  let at = from;
  for (const h of list) {
    out.push(...base.slice(at, h.aStart), ...side.slice(h.bStart, h.bEnd));
    at = h.aEnd;
  }
  out.push(...base.slice(at, to));
  return out;
}

/**
 * ベース行配列 `base`・提案行配列 `theirs`・現在のエディタ行配列 `current` からインライン表示用ハンク一覧を算出する。
 */
export function inlineDiff(base: readonly string[], theirs: readonly string[], current: readonly string[]): InlineDiff {
  const all: Side[] = [...hunks(base, current).map((h) => ({ ...h, side: "ours" as const, id: -1 })), ...hunks(base, theirs).map((h, id) => ({ ...h, side: "theirs" as const, id }))].sort(
    (x, y) => x.aStart - y.aStart || x.aEnd - y.aEnd,
  );
  const out: InlineHunk[] = [];
  let same = 0;
  /** ここまでのユーザー側編集によって現在の行番号がベース行番号からシフトした累積行数。 */
  let shift = 0;
  let k = 0;
  while (k < all.length) {
    const group = [all[k]!];
    let start = all[k]!.aStart;
    let end = all[k]!.aEnd;
    k++;
    while (k < all.length && group.some((g) => overlaps(g, all[k]!))) {
      start = Math.min(start, all[k]!.aStart);
      end = Math.max(end, all[k]!.aEnd);
      group.push(all[k]!);
      k++;
    }
    const mine = group.filter((g) => g.side === "ours");
    const other = group.filter((g) => g.side === "theirs");
    /** このハンクグループに対応する現在のエディタ本文上の開始行インデックス（0始まり）。 */
    const at = start + shift;
    const oursLines = mine.length > 0 ? applied(base, current, mine, start, end) : null;
    if (other.length > 0) {
      const theirsLines = applied(base, theirs, other, start, end);
      const first = other[0]!;
      if (!oursLines) {
        // ユーザー側で未編集の箇所: そのままクリーンに適用できる変更ハンク
        const removed = end - start;
        out.push({ ids: other.map((h) => h.id), del: removed > 0 ? { from: at + 1, to: at + removed } : null, after: at + removed, add: theirs.slice(first.bStart, first.bEnd), addFrom: first.bStart + 1, conflict: false });
      } else if (oursLines.join("\n") === theirsLines.join("\n")) same += other.length;
      else {
        // ユーザー側でも同じ区間が編集されており内容が異なる箇所: 現在の行と提案の行を競合として並べて提示する
        const lead = first.aStart - start;
        out.push({ ids: other.map((h) => h.id), del: oursLines.length > 0 ? { from: at + 1, to: at + oursLines.length } : null, after: at + oursLines.length, add: theirsLines, addFrom: first.bStart - lead + 1, conflict: true });
      }
    }
    if (oursLines) shift += oursLines.length - (end - start);
  }
  return { hunks: out, same };
}

/** 現在の行配列 `current` に対して選択した `InlineHunk` 群を適用した結果の行配列を返す（「案でプレビュー」や競合時の提案採用に使用）。 */
export function applyInline(current: readonly string[], picked: readonly InlineHunk[]): string[] {
  const out: string[] = [];
  let at = 0;
  for (const h of [...picked].sort((x, y) => x.after - y.after)) {
    const from = h.del ? h.del.from - 1 : h.after;
    out.push(...current.slice(at, from), ...h.add);
    at = h.del ? h.del.to : h.after;
  }
  out.push(...current.slice(at));
  return out;
}

/** 行スライスから台詞・地の文の本文テキストのみを抽出する（行末の `#line:ID` は除去）。 */
function extractProseLines(slice: readonly string[], speakers: readonly string[]): string[] {
  if (slice.length === 0) return [];
  const infos = classifyLines(slice, speakers);
  return slice.flatMap((raw, idx) => (isText(infos[idx]) ? [splitLineId(raw.replace(/\r$/, "")).body.trim()] : []));
}

/** スコープ（提案 ID＋ファイル名）ごとのハンク別修正指示メモのマップ型。 */
export type ScopedHunkNotes = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** 指定スコープ・指定ハンクに対する修正指示メモを保存または空文字で削除する（他ファイル・他提案のメモは維持）。 */
export function setScopedHunkNote(notes: ScopedHunkNotes, scope: string, hunkKey: string, text: string): ScopedHunkNotes {
  if (!scope) return notes;
  const trimmed = text.trim();
  const current = notes[scope] ?? {};
  const nextScope: Record<string, string> = { ...current };
  if (trimmed) nextScope[hunkKey] = trimmed;
  else delete nextScope[hunkKey];
  const next: Record<string, Readonly<Record<string, string>>> = { ...notes };
  if (Object.keys(nextScope).length > 0) next[scope] = nextScope;
  else delete next[scope];
  return next;
}

/** 指定スコープの保存済み修正指示メモのみを一括消去する（別ファイルのメモは維持）。 */
export function clearScopedHunkNotes(notes: ScopedHunkNotes, scope: string): ScopedHunkNotes {
  if (!scope || !(scope in notes)) return notes;
  const next: Record<string, Readonly<Record<string, string>>> = { ...notes };
  delete next[scope];
  return next;
}

/** 単一ハンク試遊プレビュー用の適用済み全文テキストと開始行番号を返す（全体のチェック選択状態に関わらず対象ハンク1件のみ適用）。 */
export function previewInlineHunk(current: readonly string[], target: InlineHunk): { text: string; line: number } {
  return {
    text: applyInline(current, [target]).join("\n"),
    line: target.del?.from ?? Math.max(1, target.after),
  };
}

/** 指定ハンクが台詞または地の文を変更しているか判定する（`false` ならコマンドやコメントのみの演出変更）。 */
export function hunkTouchesProse(h: Pick<InlineHunk, "del" | "add">, currentLines: readonly string[], speakers: readonly string[]): boolean {
  const delSlice = h.del ? currentLines.slice(Math.max(0, h.del.from - 1), Math.min(currentLines.length, h.del.to)) : [];
  const before = extractProseLines(delSlice, speakers);
  const after = extractProseLines(h.add, speakers);
  if (before.length !== after.length) return true;
  return before.some((line, idx) => line !== after[idx]);
}
