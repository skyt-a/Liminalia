import type { RehearsalCast, RehearsalLine } from "@liminalia/editor/agent-types";
import { escapeText, lineKind, speakerOf } from "./lim-lines.ts";

/** 確定済みの行だけを台詞としてパースする。ストリーミング中は末尾の未完了行を保留する。 */
export function rehearsalLines(text: string, cast: readonly RehearsalCast[], complete = true): RehearsalLine[] {
  const ids = new Set(cast.map(({ id }) => id));
  const lines = text.slice(0, 36_000).split(/\r?\n/);
  if (!complete) lines.pop();
  const result: RehearsalLine[] = [];
  for (const line of lines) {
    if (!line.trimStart().startsWith("{")) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (!value || typeof value !== "object" || !("character" in value) || !("text" in value)) continue;
      const { character, text } = value;
      if (typeof character !== "string" || !ids.has(character) || typeof text !== "string") continue;
      const said = text.trim();
      if (!said || said.length > 400 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(said)) continue;
      result.push({ character, text: said });
      if (result.length === 24) break;
    } catch {
      // JSON 以外の行は台詞として扱わない
    }
  }
  return result;
}

/** モデルが出力した台詞を、エンジンが既存の話者・本文として解釈できるシナリオ行に整形する。 */
export function rehearsalScript(lines: readonly RehearsalLine[], cast: readonly RehearsalCast[], speakers: readonly string[], english: boolean): string[] | null {
  if (!lines.length) return null;
  const names = new Map(cast.map(({ id, speaker }) => [id, speaker]));
  const script: string[] = [];
  for (const line of lines) {
    const speaker = names.get(line.character);
    if (!speaker || !speakers.includes(speaker) || !line.text.trim() || /[\r\n\u2028\u2029]/.test(line.text)) return null;
    const said = escapeText(line.text);
    // 保存時の固定行 ID 記法と誤認されないよう、括弧の末尾にのみ閉じ記号を置く
    const rendered = english ? `${speaker} “${said}”` : `${speaker}「${said}」`;
    if (lineKind(rendered, speakers) !== "dialogue" || speakerOf(rendered, speakers) !== speaker) return null;
    script.push(rendered);
  }
  return script;
}
