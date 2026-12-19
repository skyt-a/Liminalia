/**
 * 本文中のインラインルビ記法 `｜対象《ルビ》`（半角 `|` も可）を分割するパーサ。
 * TyranoScript の `auto_ruby` プラグインが追加する記法で、`[srb text=ルビ]対象[erb]` 相当に展開される。
 * `\｜` / `\|` / `\《` / `\》` はエスケープされたリテラル文字として扱い、閉じ `》` がない不完全な記法は通常のテキストとして残す。
 */
export type InlineRubyPart = { text: string } | { base: string; reading: string };

export function hasInlineRuby(text: string): boolean {
  return (text.includes("｜") || text.includes("|")) && text.includes("《") && text.includes("》");
}

export function splitInlineRuby(text: string): InlineRubyPart[] {
  if (!hasInlineRuby(text)) return [{ text }];
  const parts: InlineRubyPart[] = [];
  let buf = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if ((ch === "｜" || ch === "|") && text[i - 1] !== "\\") {
      const open = text.indexOf("《", i + 1);
      const close = open >= 0 ? text.indexOf("》", open + 1) : -1;
      if (open > i + 1 && close > open + 1) {
        if (buf) parts.push({ text: buf });
        buf = "";
        parts.push({ base: text.slice(i + 1, open), reading: text.slice(open + 1, close) });
        i = close + 1;
        continue;
      }
    }
    if (ch === "\\" && "｜|《》".includes(text[i + 1] ?? "")) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    buf += ch;
    i++;
  }
  if (buf) parts.push({ text: buf });
  return parts;
}

/** ルビ記法を除いた実際の表示プレーンテキスト（ルビ対象は親文字のみ）を返す。 */
export function inlineRubyPlain(text: string): string {
  return splitInlineRuby(text)
    .map((p) => ("text" in p ? p.text : p.base))
    .join("");
}
