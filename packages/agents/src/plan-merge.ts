import type { PlanScope } from "@liminalia/editor/agent-types";
import { hunks } from "@liminalia/editor/line-diff";
import { merge3, mergedText } from "@liminalia/editor/merge3";
import { scopeRanges } from "@liminalia/editor/plan";

/**
 * 分割実行したサブタスクの結果を単一の変更セットにマージする（docs/design/ai-mode.md 第 10 章 1）。
 * プロジェクト本体の現在のシナリオを起点に、サブタスクの変更を job 番号順に積み重ねる。
 * 各サブタスクについて、作業コピー作成時のベース（base）からの変更差分のみを 3-way マージで適用する。担当範囲が重ならなければ競合しない。
 * - 1 ファイルでも競合が発生したサブタスクは全ファイルの変更を適用しない（中途半端な反映を防ぎ、ユーザーがサブタスク単位で個別反映できるようにする）。
 * - 同一位置への挿入どうし（隣接する担当範囲の境界に双方が行を追加した場合）は、job 番号順に両方の行を残す。
 * - ファイル削除は自動マージ対象外とし、競合として扱う。
 * - 担当範囲外を変更した行数は集計して通知する（マージ自体は中断しない）。
 */

export interface ChildResult {
  /** サブタスクの番号（マージ適用順）。 */
  job: number;
  scope: PlanScope;
  /** サブタスクの作業コピー作成時点のファイル内容（相対パス → テキスト）。 */
  base: ReadonlyMap<string, string>;
  /** サブタスクの作業コピー内で変更されたファイルの現在内容（相対パス → テキスト。削除されたファイルは null）。 */
  files: ReadonlyMap<string, string | null>;
}

export interface MergeOutcome {
  /** マージ後の変更ファイル一覧（相対パス → テキスト）。 */
  files: Map<string, string>;
  /** マージに成功したサブタスクの job 番号一覧。 */
  merged: number[];
  /** 競合によりマージを見送ったサブタスクの job 番号と対象ファイルパスの一覧。 */
  conflicts: { path: string; job: number }[];
  /** 担当範囲外で変更された行数の一覧（サブタスク番号、ファイルパス、行数）。 */
  outside: { job: number; path: string; lines: number }[];
}

/** 単一ファイルを 3-way マージする（base が null の場合はサブタスクによる新規作成ファイル）。競合時は null を返す。 */
function mergeFile(base: string | null, mine: string | null, theirs: string | null): string | null {
  if (theirs === null) return null;
  if (base === null) return mine === null || mine === theirs ? theirs : null;
  if (mine === null) return null;
  if (mine === base) return theirs;
  if (mine === theirs) return mine;
  const m = merge3(base, mine, theirs);
  if (m.clean) return mergedText(m);
  // 同一位置への挿入どうし（base 側の対応行が空）のみが衝突した場合は、両方の挿入を順番に残す
  if (m.chunks.every((c) => c.kind === "same" || c.base.length === 0)) return mergedText(m, m.chunks.flatMap((c) => (c.kind === "conflict" ? ["both" as const] : [])));
  return null;
}

/** サブタスクが変更した行のうち担当範囲外にある行数を数える。担当外ファイルの場合は変更行すべてをカウントする。 */
function outsideLines(base: string, theirs: string, inScope: [number, number][] | null): number {
  const b = base.split("\n");
  const t = theirs.split("\n");
  let n = 0;
  for (const h of hunks(b, t)) {
    const size = Math.max(h.aEnd - h.aStart, h.bEnd - h.bStart);
    const inside = inScope?.some(([from, to]) => (h.aStart === h.aEnd ? from - 1 <= h.aStart && h.aStart <= to : from - 1 <= h.aStart && h.aEnd <= to));
    if (!inside) n += size;
  }
  return n;
}

/**
 * サブタスクの変更を job 番号順にマージする（先行サブタスクのマージ結果の上に後続サブタスクの変更を重ねる）。
 * current はプロジェクト本体の現在ファイル内容を返す関数（未作成なら null）、scenario はプロジェクトルートからのシナリオディレクトリ相対パス。
 */
export function mergeChildren(current: (path: string) => string | null, children: readonly ChildResult[], scenario: string): MergeOutcome {
  const out: MergeOutcome = { files: new Map(), merged: [], conflicts: [], outside: [] };
  for (const child of [...children].sort((a, b) => a.job - b.job)) {
    const staged = new Map<string, string>();
    let clash = false;
    for (const [path, theirs] of child.files) {
      const base = child.base.get(path) ?? null;
      const mine = out.files.get(path) ?? current(path);
      const merged = mergeFile(base, mine, theirs);
      if (merged === null) {
        out.conflicts.push({ path, job: child.job });
        clash = true;
        continue;
      }
      staged.set(path, merged);
      if (theirs !== null && base !== null) {
        const own = path === `${scenario}/${child.scope.file}.lim`;
        const lines = outsideLines(base, theirs, own ? scopeRanges(base, child.scope) : null);
        if (lines > 0) out.outside.push({ job: child.job, path, lines });
      } else if (theirs !== null && !(path === `${scenario}/${child.scope.file}.lim`)) out.outside.push({ job: child.job, path, lines: theirs.split("\n").length });
    }
    if (clash) continue;
    for (const [path, text] of staged) out.files.set(path, text);
    out.merged.push(child.job);
  }
  return out;
}
