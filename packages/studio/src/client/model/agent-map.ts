import { hunks } from "./diff.ts";

/**
 * フローチャート上に表示する AI 提案マーカーの集計モデル（UI 非依存）。確認待ちの変更行数と実行中タスクを現在の各シーンへ割り当てる。
 * シーン ID はストーリーマップ（`GET /map`）と同じ形式（`ファイル#ラベル`、最初のラベルより前は `ファイル` 名のみ）を使う。
 */

/** ファイル内のラベル一覧（各シーンの開始行番号）。 */
export type SceneLabels = readonly { name: string; line: number }[];

/** 指定行が属するシーン ID を返す（その行以前で最も後ろにあるラベル、なければファイル先頭の無名シーン）。 */
export function sceneIdAt(file: string, labels: SceneLabels, line: number): string {
  let at: { name: string; line: number } | null = null;
  for (const l of labels) if (l.line <= line && (!at || l.line > at.line)) at = l;
  return at ? `${file}#${at.name}` : file;
}

/** 依頼ターゲット（シーン指定または行指定）に対応するシーン ID を返す（ファイル全体が対象の場合は特定シーンに絞らず `null`）。 */
export function targetScene(target: { file: string; line?: number; label?: string } | undefined, labels: SceneLabels): string | null {
  if (!target) return null;
  if (target.line) return sceneIdAt(target.file, labels, target.line);
  return target.label ? `${target.file}#${target.label}` : null;
}

/**
 * ベースと提案の差分からシーン別の変更行数を集計する（キーはシーン ID）。
 * 依頼開始時点（`base`）の行位置で現在のシーン境界へ割り当てる（依頼後に大きく行移動された場合の概算バッジ用）。
 */
export function changesByScene(file: string, base: readonly string[], theirs: readonly string[], labels: SceneLabels): Map<string, number> {
  const out = new Map<string, number>();
  for (const h of hunks(base, theirs)) {
    // 純粋な追加ハンク（削除行なし）は挿入位置直前の行が属するシーンに計上する
    const line = Math.max(1, h.aEnd > h.aStart ? h.aStart + 1 : h.aStart);
    const id = sceneIdAt(file, labels, line);
    out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
}

/** 依頼ターゲットが指定シーン（`label === null` はファイル先頭の無名シーン）を指しているか判定する（右 AI パネルの「このシーンの依頼」絞り込み用）。 */
export function targetsScene(target: { file: string; line?: number; label?: string } | undefined, scene: { file: string; label: string | null }, labels: SceneLabels): boolean {
  if (!target || target.file !== scene.file) return false;
  const id = targetScene(target, labels);
  return id !== null && id === (scene.label ? `${scene.file}#${scene.label}` : scene.file);
}
