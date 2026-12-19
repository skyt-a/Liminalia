import { isSuggestion, type Diagnostic } from "@liminalia/lang";

/**
 * チェックパネルの「問題」一覧と上部タブ「チェック」のバッジ件数の集計ロジック（双方で同一の集計基準を共有する）。
 * 静的構文チェックの結果に、全ルートテスト・ページ溢れチェックの検出結果とテストプレイ時のランタイム診断を統合する。
 */

/** 全ルートテストおよびページ溢れチェックの診断のうち、静的構文チェックと同一行で重複しないものを抽出する（ページ溢れ text-overflow は同一行でも別件として残す）。 */
export function runtimeProblems(check: readonly Diagnostic[], runtime: readonly Diagnostic[]): Diagnostic[] {
  const checked = new Set(check.map((d) => `${d.file}:${d.line}`));
  return runtime.filter((d) => !checked.has(`${d.file}:${d.line}`) || d.code === "text-overflow");
}

/** 集計対象の全診断を返す。同一の「ファイル・行・診断コード」は 1 件に重複排除する（複数ルート通過による同一エラーの重複カウントを防ぐ）。 */
export function countedProblems(s: { check: readonly Diagnostic[]; runtime: readonly Diagnostic[]; testPlay: readonly Diagnostic[] }): Diagnostic[] {
  const seen = new Set<string>();
  const out: Diagnostic[] = [];
  for (const d of [...s.check, ...runtimeProblems(s.check, s.runtime), ...s.testPlay]) {
    const key = `${d.file}\n${d.line}\n${d.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/** 重要度別の件数を集計する。書き方の提案（SUGGESTION_CODES、エラー昇格分を除く）は警告や情報から分離して suggestions に計上する。 */
export function problemCounts(list: readonly Diagnostic[]): { errors: number; warnings: number; suggestions: number; infos: number } {
  const out = { errors: 0, warnings: 0, suggestions: 0, infos: 0 };
  for (const d of list) {
    if (d.severity === "error") out.errors++;
    else if (isSuggestion(d)) out.suggestions++;
    else if (d.severity === "warning") out.warnings++;
    else out.infos++;
  }
  return out;
}

/** 「チェック」タブのバッジ情報を返す。件数はエラー＋警告の合計（提案と情報は除外）とし、エラーがあれば "error"、警告のみなら "warning"、0 件なら null。 */
export function checkBadge(list: readonly Diagnostic[]): { count: number; level: "error" | "warning" } | null {
  const n = problemCounts(list);
  const count = n.errors + n.warnings;
  return count === 0 ? null : { count, level: n.errors > 0 ? "error" : "warning" };
}
