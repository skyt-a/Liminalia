import { englishDiagnostic, type Diagnostic } from "@liminalia/lang";
import { studioLanguage } from "./strings.ts";

/** 画面表示用の診断メッセージを返す（表示言語が英語なら英語メッセージを返し、内部的なメッセージ比較には元の `d.message` を使う）。 */
export function diagnosticText(d: Diagnostic): { message: string; hint?: string } {
  if (studioLanguage() === "en") return englishDiagnostic(d);
  return { message: d.message, ...(d.hint !== undefined ? { hint: d.hint } : {}) };
}
