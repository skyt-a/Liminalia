import type { StoredBreakpoint } from "../../protocol.ts";
import { locateReview, reviewLineHash } from "./reviews.ts";

/**
 * ブレークポイントの永続化と行位置追従モデル（UI 非依存）。行番号のみで保存するとシナリオ編集時にずれるため、レビューコメントと同様に
 * 行テキスト（前後空白除去）とそのハッシュを記録し、ファイルオープン時に完全一致（複数あれば元の行番号に最も近い行）→ 類似行の順で再特定する。
 * 保存先はプロジェクトごとの `.liminalia/studio.json` の `breakpoints`（ローカル専用で Git 共有対象外）。
 */

/** 現在の行番号・行テキスト・任意の停止条件式から永続化用の `StoredBreakpoint` を生成する。 */
export function storeBreakpoint(file: string, line: number, text: string, cond?: string): StoredBreakpoint {
  const t = text.trim();
  return { file, line, text: t, hash: reviewLineHash(t), ...(cond ? { cond } : {}) };
}

/** 保存済みブレークポイント群を現在のドキュメント行配列と照合して再配置する（対応行が見つからないものは `lost` に分類）。 */
export function placeBreakpoints(marks: readonly StoredBreakpoint[], lines: readonly string[]): { placed: StoredBreakpoint[]; lost: StoredBreakpoint[] } {
  const placed: StoredBreakpoint[] = [];
  const lost: StoredBreakpoint[] = [];
  const used = new Set<number>();
  for (const m of marks) {
    const at = locateReview(m, lines);
    if (!at || used.has(at.line)) {
      lost.push(m);
      continue;
    }
    used.add(at.line);
    placed.push(storeBreakpoint(m.file, at.line, lines[at.line - 1]!, m.cond));
  }
  return { placed: placed.sort((a, b) => a.line - b.line), lost };
}

/**
 * エディタ上でトグルまたは行移動された後のブレークポイント行番号一覧から保存データを再構築する。
 * 既存ブレークポイントに設定されていた停止条件式は、テキスト一致または最近傍の行へ引き継ぐ。
 */
export function relinkBreakpoints(file: string, before: readonly StoredBreakpoint[], lines: readonly number[], doc: readonly string[]): StoredBreakpoint[] {
  const left = [...before];
  return lines.map((line) => {
    const text = doc[line - 1] ?? "";
    const hash = reviewLineHash(text);
    let i = left.findIndex((m) => m.hash === hash);
    if (i < 0) i = left.findIndex((m) => m.line === line);
    const prev = i >= 0 ? left.splice(i, 1)[0] : undefined;
    return storeBreakpoint(file, line, text, prev?.cond);
  });
}
