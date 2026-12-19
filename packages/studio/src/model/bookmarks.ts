import type { StudioBookmark } from "../protocol.ts";
import { locateReview, reviewLineHash } from "./reviews.ts";

/**
 * ブックマークの永続化と行位置追従モデル（クライアント・サーバー共有、UI 非依存）。
 * 行番号に加えて一覧表示用の行テキスト抜粋（前後空白除去・最大80文字）と行全文のハッシュを `.liminalia/studio.json` の `bookmarks` に保存する。
 * 未オープンファイルが外部変更された際は、ブレークポイント（`model/breakpoints.ts`）と同様に完全一致（複数あれば最近傍）→ 類似行の順で再配置し、
 * 該当行が見つからなければファイル行数内にクランプした元の行番号を維持する。
 */

/** 一覧表示用に保存する行テキスト抜粋の最大文字数。 */
const TEXT_MAX = 80;

/** 行番号と現在の行テキストから保存用の `StudioBookmark` を生成する。 */
export function storeBookmark(line: number, text: string): StudioBookmark {
  const t = text.trim();
  return { line, text: t.slice(0, TEXT_MAX), hash: reviewLineHash(t) };
}

/** ブックマークが現在の行配列の同じ行番号のまま内容一致しているか判定する（ハッシュを持たない旧形式データは抜粋前方一致で判定）。 */
function stays(mark: StudioBookmark, lines: readonly string[]): boolean {
  const at = lines[mark.line - 1];
  if (at === undefined) return false;
  const t = at.trim();
  return mark.hash ? reviewLineHash(t) === mark.hash : t.startsWith(mark.text) && (mark.text !== "" || t === "");
}

/**
 * ファイル内の保存済みブックマーク群を現在の行配列 `lines` に照合して再配置する（昇順ソート・同一行重複の統合を行い、変化有無を `changed` で返す）。
 */
export function placeBookmarks(marks: readonly StudioBookmark[], lines: readonly string[]): { marks: StudioBookmark[]; changed: boolean } {
  const count = Math.max(1, lines.length);
  const used = new Set<number>();
  const out: StudioBookmark[] = [];
  let changed = false;
  for (const m of marks) {
    let line = m.line;
    if (!stays(m, lines)) {
      const found = locateReview({ line: m.line, text: m.text, hash: m.hash ?? reviewLineHash(m.text) }, lines);
      line = found ? found.line : Math.min(Math.max(1, m.line), count);
    }
    if (used.has(line)) {
      changed = true;
      continue;
    }
    used.add(line);
    const next = storeBookmark(line, lines[line - 1] ?? "");
    if (next.line !== m.line || next.text !== m.text || next.hash !== m.hash) changed = true;
    out.push(next);
  }
  out.sort((a, b) => a.line - b.line);
  return { marks: out, changed };
}

/**
 * シーン移動やファイル分割（`server/scene-move.ts`）で行が別ファイルへ移った後に、ファイル別のブックマーク位置を移行先へ追従させる。
 * `before` は移動前の各ファイル本文、`after` の `origin` は移動後の各行が元々どのファイル・行にあったかの対応表を表す。
 */
export function moveBookmarks(
  bookmarks: Readonly<Record<string, readonly StudioBookmark[]>>,
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, { text: string; origin: readonly ({ file: string; line: number } | null)[] }>,
): Record<string, StudioBookmark[]> | null {
  // 書き換え後の全ファイルから「移動元のファイル:行 → 移動後のファイル・行」の逆引きマップを構築する
  const moved = new Map<string, { file: string; line: number }>();
  for (const [file, p] of after) p.origin.forEach((o, i) => o && moved.set(`${o.file}:${o.line}`, { file, line: i + 1 }));
  const out: Record<string, StudioBookmark[]> = {};
  let changed = false;
  const add = (file: string, mark: StudioBookmark) => (out[file] ??= []).push(mark);
  for (const [file, marks] of Object.entries(bookmarks)) {
    const text = before.get(file);
    if (text === undefined || ![...after.values()].some((p) => p.origin.some((o) => o?.file === file))) {
      for (const m of marks) add(file, m);
      continue;
    }
    // 移動前テキストに対して一旦行位置を正規化してから、移動先マップに従って新ファイル・新行番号へ振り分ける
    for (const m of placeBookmarks(marks, text.split("\n")).marks) {
      const to = moved.get(`${file}:${m.line}`);
      if (!to) {
        add(file, m);
        continue;
      }
      if (to.file !== file || to.line !== m.line) changed = true;
      add(to.file, storeBookmark(to.line, after.get(to.file)!.text.split("\n")[to.line - 1] ?? ""));
    }
  }
  if (!changed) return null;
  for (const [file, marks] of Object.entries(out)) out[file] = placeBookmarks(marks, (after.get(file)?.text ?? before.get(file) ?? "").split("\n")).marks;
  return out;
}
