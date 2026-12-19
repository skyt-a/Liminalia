import { hunks, type Hunk } from "./line-diff.ts";

/**
 * 行単位の 3-way マージ。base（編集開始時の共通祖先）に対して ours（ローカルの変更）と theirs（外部・作業コピーの変更）がそれぞれ編集された際、
 * 重複しない変更は双方とも取り込み、同じ箇所で競合した変更は `conflict` チャンクとして返し UI で選択できるようにする（双方が同一変更なら 1 つに統合）。
 */

/** マージ結果の 1 チャンク。label は行単位以外の構造マージ（翻訳や設定 JSON 用の merge-json.ts）で競合項目名を示すのに使う。 */
export type MergeChunk = { kind: "same"; lines: string[] } | { kind: "conflict"; base: string[]; ours: string[]; theirs: string[]; label?: string };

export interface MergeResult {
  /** コンフリクトが 1 件も発生しなかったか。 */
  clean: boolean;
  chunks: MergeChunk[];
}

interface SideHunk extends Hunk {
  side: "ours" | "theirs";
}

/** 2 つの変更ハンクが base 上で重なる（競合する）か判定する。同一位置への挿入どうしも競合とみなす。 */
function overlaps(x: Hunk, y: Hunk): boolean {
  if (x.aStart === y.aStart) return true;
  const xEmpty = x.aStart === x.aEnd;
  const yEmpty = y.aStart === y.aEnd;
  if (xEmpty && !yEmpty) return y.aStart < x.aStart && x.aStart < y.aEnd;
  if (yEmpty && !xEmpty) return x.aStart < y.aStart && y.aStart < x.aEnd;
  return Math.max(x.aStart, y.aStart) < Math.min(x.aEnd, y.aEnd);
}

/** base の区間 `[from, to)` に対して片側（side）の変更ハンク群を適用した結果の行配列を返す。 */
function apply(base: readonly string[], side: readonly string[], list: readonly SideHunk[], from: number, to: number): string[] {
  const out: string[] = [];
  let at = from;
  for (const h of list) {
    out.push(...base.slice(at, h.aStart));
    out.push(...side.slice(h.bStart, h.bEnd));
    at = h.aEnd;
  }
  out.push(...base.slice(at, to));
  return out;
}

/**
 * base から theirs への変更ハンク列（`hunks(base, theirs)` の 0 始まりインデックス）のうち、`take` に含まれるハンクのみを base に適用したテキストを返す。
 * 差分ハンクを選択して部分反映する際に使用する（範囲外のインデックスは無視。全選択なら theirs、空なら base と一致）。
 */
export function applyHunks(base: string, theirs: string, take: Iterable<number>): string {
  const b = base.split("\n");
  const t = theirs.split("\n");
  const want = new Set(take);
  const list = hunks(b, t)
    .filter((_, i) => want.has(i))
    .map((h) => ({ ...h, side: "theirs" as const }));
  return apply(b, t, list, 0, b.length).join("\n");
}

export function merge3(base: string, ours: string, theirs: string): MergeResult {
  const b = base.split("\n");
  const o = ours.split("\n");
  const t = theirs.split("\n");
  const all: SideHunk[] = [...hunks(b, o).map((h) => ({ ...h, side: "ours" as const })), ...hunks(b, t).map((h) => ({ ...h, side: "theirs" as const }))].sort(
    (x, y) => x.aStart - y.aStart || x.aEnd - y.aEnd,
  );

  const chunks: MergeChunk[] = [];
  const pushSame = (lines: string[]) => {
    if (lines.length === 0) return;
    const last = chunks.at(-1);
    if (last?.kind === "same") last.lines.push(...lines);
    else chunks.push({ kind: "same", lines });
  };

  let at = 0;
  let clean = true;
  let k = 0;
  while (k < all.length) {
    // base 上で重なり合う変更ハンクを 1 つの競合グループにまとめる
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
    pushSame(b.slice(at, start));
    const mine = group.filter((g) => g.side === "ours");
    const other = group.filter((g) => g.side === "theirs");
    const oursLines = apply(b, o, mine, start, end);
    const theirsLines = apply(b, t, other, start, end);
    if (mine.length === 0) pushSame(theirsLines);
    else if (other.length === 0) pushSame(oursLines);
    else if (oursLines.join("\n") === theirsLines.join("\n")) pushSame(oursLines);
    else {
      clean = false;
      chunks.push({ kind: "conflict", base: b.slice(start, end), ours: oursLines, theirs: theirsLines });
    }
    at = end;
  }
  pushSame(b.slice(at));
  return { clean, chunks };
}

/** コンフリクトの解決方法。`manual` は手編集で両方の変更を統合した行配列。 */
export type Resolution = "ours" | "theirs" | "both" | { manual: string[] };

/** マージ結果とコンフリクト解決指定から最終テキストを生成する。`resolutions` は conflict チャンク順に対応し、不足分は `"ours"` を採用する。 */
export function mergedText(result: MergeResult, resolutions: readonly Resolution[] = []): string {
  const lines: string[] = [];
  let n = 0;
  for (const c of result.chunks) {
    if (c.kind === "same") {
      lines.push(...c.lines);
      continue;
    }
    const r = resolutions[n++] ?? "ours";
    if (typeof r === "object") lines.push(...r.manual);
    else if (r === "ours") lines.push(...c.ours);
    else if (r === "theirs") lines.push(...c.theirs);
    else lines.push(...c.ours, ...c.theirs);
  }
  return lines.join("\n");
}

/** コンフリクト箇所の前後に表示するコンテキスト行数。 */
const CONTEXT_LINES = 2;

/**
 * `index` 番目のコンフリクト箇所の前後コンテキスト行（未変更チャンクから最大 `CONTEXT_LINES` 行ずつ）と、直前のシーン見出し（`# ラベル`、なければ null）を返す。
 * 手動マージ画面でどのシーンの競合かを把握しやすくするために使用する。
 */
export function conflictContext(result: MergeResult, index: number): { before: string[]; after: string[]; scene: string | null } {
  let n = -1;
  const at = result.chunks.findIndex((c) => c.kind === "conflict" && ++n === index);
  if (at < 0) return { before: [], after: [], scene: null };
  const prev = result.chunks[at - 1];
  const next = result.chunks[at + 1];
  const before = prev?.kind === "same" ? prev.lines.slice(-CONTEXT_LINES) : [];
  const after = next?.kind === "same" ? next.lines.slice(0, CONTEXT_LINES) : [];
  let scene: string | null = null;
  for (const c of result.chunks.slice(0, at)) {
    for (const l of c.kind === "same" ? c.lines : c.ours) {
      const m = /^#\s*([^\s#]\S*)\s*$/.exec(l);
      if (m) scene = m[1]!;
    }
  }
  return { before, after, scene };
}
