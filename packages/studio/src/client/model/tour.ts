/**
 * 初回オンボーディングツアーのステップ順序定義（docs/design/ai-mode.md）。表示文言とターゲット要素は呼び出し側（app/menus.ts）でステップ ID から解決する。
 * 全 8 ステップ: パーツ、シナリオ、プレビュー、プレビューコメント、AI 相談・依頼、エディタ上の提案確認・反映、テストプレイ、アセットドロップ。
 * 「AI を使う」が OFF の場合（または AI 利用不可環境）は AI 関連の 2 ステップ（ask, review）を除いた 6 ステップ構成とする。
 */

/** オンボーディングツアーのステップ識別子。 */
export type TourStepId = "parts" | "script" | "stage" | "comment" | "ask" | "review" | "play" | "drop";

/** AI 機能が有効な場合のみ表示するステップ集合。 */
const AI_STEPS: ReadonlySet<TourStepId> = new Set<TourStepId>(["ask", "review"]);

const ALL_STEPS: readonly TourStepId[] = ["parts", "script", "stage", "comment", "ask", "review", "play", "drop"];

/** 有効なツアー設定に応じたステップ ID 配列を返す（ai=false 時は AI 関連の 2 ステップを除外）。 */
export function tourPlan(opts: { ai: boolean }): TourStepId[] {
  return ALL_STEPS.filter((id) => opts.ai || !AI_STEPS.has(id));
}
