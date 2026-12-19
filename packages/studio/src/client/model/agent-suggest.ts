/**
 * プロジェクト状態に基づく新規 AI 依頼サジェストのうち、全ルートテストの未到達行と表記ゆれ候補をプロンプト添付用の1行サマリー配列に整形する（UI 非依存）。
 */

/** 行番号配列をソート・重複除外し、連続する行番号を `[開始行, 終了行]` の区間配列にまとめる（例: `[40, 41, 42, 50]` → `[[40, 42], [50, 50]]`）。 */
function ranges(lines: readonly number[]): [number, number][] {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const n of sorted) {
    const last = out.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
}

/** ファイル別の未到達行リストから総未到達行数 `count` と最大 `max` 件までの区間表記文字列（`ファイル.lim:行` または `行〜行`）を生成する。 */
export function unreachedItems(files: readonly { file: string; unreached: readonly number[] }[], max: number): { count: number; items: string[] } {
  let count = 0;
  const items: string[] = [];
  for (const f of files) {
    const lines = new Set(f.unreached);
    count += lines.size;
    for (const [from, to] of ranges([...lines])) items.push(from === to ? `${f.file}.lim:${from}` : `${f.file}.lim:${from}〜${to}`);
  }
  return { count, items: items.slice(0, max) };
}

/** 表記ゆれグループ一覧から、各表記形と出現回数を並べたサマリー行を最大 `max` 件まで生成する。 */
export function variantItems(groups: readonly { label: string; forms: readonly { label: string; count: number }[] }[], max: number): string[] {
  return groups.slice(0, max).map((g) => g.forms.map((f) => `「${f.label}」${f.count}`).join("、"));
}
