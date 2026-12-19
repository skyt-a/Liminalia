/** CLI コマンドの英語出力（--lang en）で共通利用するフォーマットヘルパー。 */

/** 数値と英単語から単数・複数形を整形する（1 なら単数形、それ以外は複数形。例: "1 file", "2 files"。docs/design/wording.md 準拠）。 */
export const countEn = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
