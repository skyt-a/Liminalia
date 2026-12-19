import type { Diagnostic, ProjectFix } from "@liminalia/lang";

export type { ProjectFix };

/**
 * シナリオ本文の直接置換（`DiagnosticFix`）以外に、Studio 側でプロジェクトデータを更新して解決するクイックフィックス（`ProjectFix`）。
 * 診断の `fixes` 候補に含まれている場合、エディタの波線ツールチップおよびチェック画面の一覧に「修正」ボタンを表示する。
 * - `add-speaker`: 未登録の話者をキャラクターとして追加する（`cast.json` に立ち絵なしキャストを追加し `speakers` に登録）。
 * - `add-label`: 未定義のジャンプ先シーンラベルを該当ファイル末尾に `# label` として追加する。
 */
export function projectFixOf(d: Pick<Diagnostic, "fix" | "fixes">): ProjectFix | null {
  for (const candidate of [...(d.fixes ?? []), ...(d.fix ? [d.fix] : [])]) {
    const fix = candidate as unknown as Record<string, unknown>;
    if (fix.kind === "add-speaker" && typeof fix.name === "string" && validName(fix.name)) return { kind: "add-speaker", name: fix.name };
    if (fix.kind === "add-label" && typeof fix.label === "string" && typeof fix.file === "string" && /^[\p{L}\p{N}_-]+$/u.test(fix.label)) {
      return { kind: "add-label", label: fix.label, file: fix.file };
    }
  }
  return null;
}

/** キャラクター名・話者名として使用可能な文字列か検証する（キャラクター画面の新規追加と同じ制約）。 */
function validName(name: string): boolean {
  return name !== "" && !/[\s"=()#@]/.test(name);
}

/** ラベル追加先となる拡張子なしファイル名を解決する（`.lim` が付いていれば除去し、空なら診断発生元ファイルを使用）。 */
export function sceneFile(fix: Extract<ProjectFix, { kind: "add-label" }>, d: Pick<Diagnostic, "file">): string {
  return (fix.file || d.file).replace(/\.lim$/, "");
}
