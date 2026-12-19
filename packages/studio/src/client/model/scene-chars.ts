import { countChars, unquoteSpeech } from "@liminalia/lang";
import { parseInline, type InlineToken } from "./inline.ts";
import { textContent, type LineInfo } from "./lines.ts";

/**
 * エディタのシーン見出しに表示する「このシーン N 字」の文字数集計（UI 非依存）。
 * カウント基準は lim stats およびチェック画面の文字数統計（@liminalia/lang の text-stats.ts）と同一とし、
 * 台詞・地の文・選択肢の表示文字のみを数える（ルビは親文字のみ、インラインコマンド・式埋め込み・改行・空白・台詞外側の括弧は除外）。
 */

/** インライントークン列から実際に表示されるプレーン文字列を抽出する（ルビは親文字、装飾タグ内の文字は含める）。 */
function shownText(tokens: readonly InlineToken[]): string {
  let out = "";
  for (const t of tokens) {
    if (t.kind === "text") out += t.text;
    else if (t.kind === "ruby") out += t.base;
    else if (t.kind === "styled") out += shownText(t.children);
  }
  return out;
}

/** 1 行あたりの表示文字数を返す（台詞・地の文・選択肢以外の行は 0）。 */
export function lineChars(src: string, info: LineInfo): number {
  if (info.kind === "say" || info.kind === "prose") {
    const text = shownText(parseInline(textContent(src, info).text));
    return countChars(info.kind === "say" ? unquoteSpeech(text.trim()) : text);
  }
  if (info.kind === "option") {
    const m = /^\s*-\s*(.*?)\s*->/.exec(src);
    return m ? countChars(shownText(parseInline(m[1]!))) : 0;
  }
  return 0;
}

/** 指定行範囲 `[from, to]`（1 始まり、両端含む）の合計表示文字数を返す。 */
export function rangeChars(lines: readonly string[], table: readonly LineInfo[], from: number, to: number): number {
  let n = 0;
  for (let l = Math.max(1, from); l <= Math.min(to, table.length); l++) n += lineChars(lines[l - 1] ?? "", table[l - 1]!);
  return n;
}

/** 指定行を含むシーンの範囲（直前ラベル行〜次ラベル直前行、先頭ラベル以前は 1 行目から）を返す。@define 内のラベルは区切りに含めない。 */
export function sceneAround(table: readonly LineInfo[], line: number): { from: number; to: number; label: string | null } {
  let from = 1;
  let label: string | null = null;
  for (let l = Math.min(line, table.length); l >= 1; l--) {
    const info = table[l - 1]!;
    if (info.kind === "label" && info.name && !info.inDefine) {
      from = l;
      label = info.name;
      break;
    }
  }
  let to = table.length;
  for (let l = Math.max(line, from) + 1; l <= table.length; l++) {
    const info = table[l - 1]!;
    if (info.kind === "label" && info.name && !info.inDefine) {
      to = l - 1;
      break;
    }
  }
  return { from, to, label };
}
