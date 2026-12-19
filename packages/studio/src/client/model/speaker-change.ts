import { isSpeechOpener, isSpeechQuote, SPEECH_CLOSE } from "@liminalia/lang";
import { textContent, type LineInfo } from "./lines.ts";

/**
 * 本文行の話者を変更する（コード表示の行番号右クリック「話者を変更」、app/assemble.ts）。speaker が null の場合は地の文へ変換する。
 * - 台詞 → 別の話者: 行頭の話者名のみ置換する（{name …} や本文、引用符前の空白は維持）
 * - 台詞 → 地の文: 話者名と {name …} を除去し、外側の括弧または引用符を外して先頭に proseHead を付与する
 * - 地の文 → 台詞: 先頭空白（全角スペース含む）を除去し、括弧や引用符で始まっていなければ「」（english=true なら ""）で囲む。
 *   引用符始まりの本文には話者名との間に半角スペースを 1 つ挟む（例: `Yui "…"`）
 * 変更不要の場合は null を返す。
 */
export function changeSpeaker(line: string, info: LineInfo, speaker: string | null, proseHead = "", english = false): string | null {
  if (info.kind !== "say" && info.kind !== "prose") return null;
  const indent = /^[ \t]*/.exec(line)![0];
  const { text, offset } = textContent(line, info);
  // 行末の固定行 ID コメント（#line:ID）はそのまま保持する
  const tail = line.slice(offset + text.length).replace(/\r$/, "").replace(/^[ \t]*$/, "");
  if (info.kind === "say") {
    if (speaker === info.name) return null;
    if (speaker !== null) return `${indent}${speaker}${line.slice(indent.length + info.name!.length)}`;
    const close = SPEECH_CLOSE[text.charAt(0)];
    const inner = close && text.endsWith(close) && text.length >= 2 ? text.slice(1, -1) : text;
    return `${indent}${proseHead}${inner}${tail}`;
  }
  if (speaker === null) return null;
  const body = text.replace(/^[\s　]+/, "");
  if (isSpeechQuote(body.charAt(0))) return `${indent}${speaker} ${body}${tail}`;
  return `${indent}${speaker}${isSpeechOpener(body.charAt(0)) ? body : english ? ` "${body}"` : `「${body}」`}${tail}`;
}

/** 地の文の先頭に付与する字下げ文字列を返す（ファイル内の地の文の過半数が全角スペース始まりなら「　」、それ以外は ""）。 */
export function proseHeadOf(lines: readonly string[], table: readonly LineInfo[]): string {
  let prose = 0;
  let spaced = 0;
  table.forEach((info, i) => {
    if (info.kind !== "prose") return;
    prose++;
    if (lines[i]!.replace(/^[ \t]+/, "").startsWith("　")) spaced++;
  });
  return prose > 0 && spaced * 2 >= prose ? "　" : "";
}
