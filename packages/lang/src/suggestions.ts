import type { Diagnostic } from "./ast.ts";

/**
 * 記法・演出改善の提案（サジェスチョン）として扱う診断コード一覧（修正しなくてもエラーにならず、意図しない挙動にもならない項目）。
 * 立ち絵のちらつき（chara-reshow, chara-hide-per-line, solo=true に統合可能な chara-solo）、音声チェック（long-silence, redundant-stop, loop-across-files）、
 * デフォルト値と同じ明示指定（same-as-default）、@scene-change への統合候補（scene-change-candidate）、ファイル遷移先シーン先頭の背景未指定（scene-start-no-bg）が含まれる。
 * Studio ではチェックタブのバッジ件数には含めず、チェック画面内で「問題」とは別枠の「提案」として集計する。
 */
export const SUGGESTION_CODES: ReadonlySet<string> = new Set(["chara-reshow", "chara-hide-per-line", "chara-solo", "long-silence", "redundant-stop", "loop-across-files", "same-as-default", "scene-change-candidate", "scene-start-no-bg"]);

/** 診断が提案（サジェスチョン）枠かどうかを判定する（check.severity で error に昇格させた診断は提案から除外する）。 */
export function isSuggestion(d: Pick<Diagnostic, "code" | "severity">): boolean {
  return d.severity !== "error" && SUGGESTION_CODES.has(d.code);
}
