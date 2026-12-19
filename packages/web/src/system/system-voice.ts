import { parseExpr, type UiVoiceEntry } from "@liminalia/lang";
import { evaluate, truthy, type Scope } from "@liminalia/runtime";

/**
 * システムボイス候補（ui.systemVoice）から再生する音声ファイルパスを1つ抽選する。
 * - if 条件式（システム変数スコープで評価）が false または構文エラーの候補を除外する
 * - character（設定画面で選択中の担当キャラ。"" は全員対象、"off" は再生しない）と一致しない候補を除外する（character 未指定の候補は常に対象）
 * - 条件を満たした残り候補から random で1件を選択する
 */
export function pickSystemVoice(list: readonly UiVoiceEntry[] | undefined, character: string, system: Scope, random: () => number = Math.random): string | null {
  if (!list?.length || character === "off") return null;
  const ok = list
    .map((e) => (typeof e === "string" ? { file: e } : e))
    .filter((e) => (character === "" || !e.character || e.character === character) && systemCondition(e.if, system));
  if (ok.length === 0) return null;
  return ok[Math.min(ok.length - 1, Math.floor(random() * ok.length))]!.file;
}

/** システム変数（system.*）のみを参照する条件式を評価する。条件未指定時は true、評価エラー時は false を返す。 */
export function systemCondition(condition: string | undefined, system: Scope): boolean {
  if (!condition) return true;
  try {
    return truthy(evaluate(parseExpr(condition), { lookup: (name) => (name === "system" ? system : null), random: Math.random }));
  } catch {
    return false;
  }
}

/** 設定画面の選択肢に並べるシステムボイス担当キャラクター ID 一覧を抽出する（定義への出現順）。 */
export function systemVoiceCharacters(entries: readonly { character?: string }[]): string[] {
  return [...new Set(entries.flatMap((e) => (e.character ? [e.character] : [])))];
}
