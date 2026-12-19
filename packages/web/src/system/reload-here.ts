import { printInline, textSimilarity } from "@liminalia/lang";
import type { Program } from "@liminalia/runtime";

const PAGE_TEXT_MATCH_THRESHOLD = 0.6;

/**
 * Studio テストプレイの「この場所から読み直す」（default.ts の reloadHere）において、編集後のシナリオ上で現在ページに対応する行番号を特定する。
 *
 * 通常のロード時（Runtime の relocate）は同一ページキーを探し、見つからなければ元の行番号に最も近い本文ページへフォールバックするが、
 * 現在ページの本文を編集しつつ手前に行を追加・削除した場合は最近傍行が別ページにずれることがある。
 * そこで、前後の未変更ページに挟まれた区間内で話者が一致し原文類似度が閾値以上のページを探索し、見つからなければ前後の未変更ページからの相対ページオフセットで推定する。
 *
 * line には編集前の現在ページ行番号を渡し、特定できない場合は null を返す。
 */
export function relocatedLine(old: Program, next: Program, line: number): number | null {
  const before = [...old.pageKeys].sort((a, b) => a[0] - b[0]);
  const after = [...next.pageKeys].sort((a, b) => a[0] - b[0]);
  const here = before.findIndex(([l]) => l === line);
  if (here < 0 || after.length === 0) return null;
  /** 編集後シナリオ内で一意に存在するページキーの出現インデックスを返す（存在しないか複数存在する場合は -1）。 */
  const counts = new Map<string, number>();
  for (const [, key] of after) counts.set(key, (counts.get(key) ?? 0) + 1);
  const position = (key: string) => (counts.get(key) === 1 ? after.findIndex(([, k]) => k === key) : -1);
  // 現在ページのページキーが編集後も一意に存在すればその行番号をそのまま返す
  const same = position(before[here]![1]);
  if (same >= 0) return after[same]![0];

  let previous: { index: number; position: number } | null = null;
  for (let i = here - 1; i >= 0; i--) {
    const at = position(before[i]![1]);
    if (at >= 0) {
      previous = { index: i, position: at };
      break;
    }
  }
  let following: { index: number; position: number } | null = null;
  for (let i = here + 1; i < before.length; i++) {
    const at = position(before[i]![1]);
    if (at >= 0) {
      following = { index: i, position: at };
      break;
    }
  }

  let start = 0;
  let end = after.length;
  let bounded = false;
  if (previous && following) {
    if (previous.position < following.position) {
      start = previous.position + 1;
      end = following.position;
      bounded = true;
    }
  } else if (previous) {
    start = previous.position + 1;
    bounded = true;
  } else if (following) {
    end = following.position;
    bounded = true;
  }

  const oldText = pageTexts(old).get(line);
  if (bounded && start < end && oldText !== undefined) {
    const nextTexts = pageTexts(next);
    let bestLine: number | null = null;
    let best = PAGE_TEXT_MATCH_THRESHOLD;
    let tied = false;
    for (const [candidateLine] of after.slice(start, end)) {
      const candidate = nextTexts.get(candidateLine);
      if (!candidate || candidate.speaker !== oldText.speaker) continue;
      const score = textSimilarity(oldText.content, candidate.content);
      if (score > best) {
        best = score;
        bestLine = candidateLine;
        tied = false;
      } else if (score === best) tied = true;
    }
    if (bestLine !== null && !tied) return bestLine;
  }

  // テキスト類似度で一致が見つからなければ、直前の未変更ページからの相対ページ数で位置を推定する
  if (previous) {
    const target = previous.position + (here - previous.index);
    return target < after.length ? after[target]![0] : null;
  }
  // 前方に未変更ページが無い場合は、後方の未変更ページからの相対ページ数で位置を推定する
  if (following) {
    const target = following.position - (following.index - here);
    return target >= 0 ? after[target]![0] : null;
  }
  return null;
}

function pageTexts(program: Program): Map<number, { speaker: string | null; content: string }> {
  const out = new Map<number, { speaker: string | null; content: string }>();
  for (const unit of [program.main, ...program.defines.values()]) {
    for (const ins of unit.instructions) {
      if (ins.op === "say") out.set(ins.line, { speaker: ins.speaker ?? null, content: printInline(ins.content) });
    }
  }
  return out;
}
