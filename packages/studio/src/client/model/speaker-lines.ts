import type { SpeakerLine } from "../../protocol.ts";

/** 検索比較用の正規化（英字の小文字化およびカタカナ→ひらがな変換。パーツパネルの検索と共通）。 */
const fold = (text: string) => text.toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** クエリ文字列で台詞一覧を絞り込む（空白区切りの複数語は AND 検索、話者名も検索対象、空クエリは全件返す）。 */
export function filterSpeakerLines(lines: readonly SpeakerLine[], query: string): SpeakerLine[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...lines];
  return lines.filter((l) => {
    const text = fold(`${l.speaker} ${l.text}`);
    return words.every((w) => text.includes(w));
  });
}

/** 台詞一覧をファイル単位にグルーピングする（元の出現順を維持）。 */
export function groupByFile(lines: readonly SpeakerLine[]): { file: string; lines: SpeakerLine[] }[] {
  const out: { file: string; lines: SpeakerLine[] }[] = [];
  for (const l of lines) {
    const last = out.at(-1);
    if (last?.file === l.file) last.lines.push(l);
    else out.push({ file: l.file, lines: [l] });
  }
  return out;
}
