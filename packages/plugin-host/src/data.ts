import { checkData, checkDataFlags, dataCgImages, dataTranslatables, scriptLabels, type DataDeclaration, type DataText, type DeclaredData, type Diagnostic } from "@liminalia/lang";
import type { CommandPlugin, PluginCheckProject } from "./plugin.ts";

/** データスキーマ宣言ビルダ `d` は @liminalia/sdk から再エクスポートし、本モジュールではエンジン側のデータ検証と集計を担う。 */
export { d } from "@liminalia/sdk";

export function dataDeclarations(plugins: readonly CommandPlugin[]): DataDeclaration[] {
  const byFile = new Map<string, DataDeclaration>();
  for (const p of plugins) for (const decl of p.data ?? []) byFile.set(decl.file, decl);
  return [...byFile.values()];
}

/** プラグイン群のスキーマ宣言のうち、プロジェクト内に実データが存在するものを収集する。 */
export function declaredData(plugins: readonly CommandPlugin[], read: (name: string) => unknown, text?: (name: string) => string | undefined): DeclaredData[] {
  const out: DeclaredData[] = [];
  for (const decl of dataDeclarations(plugins)) {
    const value = read(decl.file);
    if (value === undefined) continue;
    const t = text?.(decl.file);
    out.push({ decl, value, ...(t !== undefined ? { text: t } : {}) });
  }
  return out;
}

/** プロジェクトデータ内の翻訳対象テキスト（スキーマで `translate: true` が指定されたフィールド）を抽出する（`lim i18n` や Studio の翻訳管理画面が `updateTranslation` の `data` に渡す）。 */
export function projectDataTexts(plugins: readonly CommandPlugin[], read: (name: string) => unknown): DataText[] {
  return dataTranslatables(declaredData(plugins, read));
}

/** プラグインのスキーマ宣言を通じてプロジェクトデータからイベント CG として解放される画像パス（`"フォルダ/パス"`）を収集する（`checkExtra` 用）。 */
export function pluginDataCg(plugins: readonly CommandPlugin[], read: (name: string) => unknown): Set<string> {
  return dataCgImages(declaredData(plugins, read));
}

/** スキーマ宣言に基づくデータファイルの構造検証およびシナリオ変数とのフラグ整合性チェックを実行する（`runPluginChecks` から呼ばれる）。 */
export function checkDeclaredData(plugins: readonly CommandPlugin[], project: PluginCheckProject): Diagnostic[] {
  const data = declaredData(plugins, (name) => project.data(name), project.dataText ? (name) => project.dataText!(name) : undefined);
  if (data.length === 0) return [];
  const folder = project.dataFolder ?? "data";
  const fileName = (decl: DataDeclaration) => `${folder}/${decl.file}`;
  const labels = scriptLabels(project.scripts);
  const cast = new Set(Object.keys(project.cast));
  const owner = new Map<string, string>();
  for (const p of plugins) for (const decl of p.data ?? []) owner.set(decl.file, p.name);
  const out: Diagnostic[] = [];
  for (const x of data) {
    const plugin = owner.get(x.decl.file);
    for (const diag of checkData(x.decl, x.value, { fileName: fileName(x.decl), ...(x.text !== undefined ? { text: x.text } : {}), labels, assetExists: project.assetExists, cast })) out.push({ ...diag, ...(plugin ? { plugin } : {}) });
  }
  const variables = (project.config.variables ?? undefined) as Record<string, unknown> | undefined;
  out.push(...checkDataFlags(data, project.scripts, project.registry, { fileName, ...(variables ? { variables } : {}) }));
  return out;
}
