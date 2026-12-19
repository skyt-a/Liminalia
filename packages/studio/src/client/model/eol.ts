/**
 * テキスト編集欄（CSS・HTML テンプレート等）の改行コード保持ヘルパー。
 * CodeMirror は内部で改行を LF（`\n`）に正規化するため、読み込み時に LF へ変換し、保存時に元ファイルの改行コードへ戻す。
 * これにより Windows Git（`core.autocrlf`）環境でチェックアウトされた CRLF ファイルを開いて1文字編集した際に全行差分になったり、
 * 未編集のままダーティ判定されたりするのを防ぐ。
 */

export type Eol = "\r\n" | "\n";

/** 文字列内の CRLF をすべて LF に正規化する。 */
export function toLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/** テキストの改行コードを判定する（すべての改行が CRLF の場合のみ `"\r\n"`、LF のみ・混在・改行なしは `"\n"`）。 */
export function eolOf(text: string): Eol {
  return text.includes("\r\n") && !/(^|[^\r])\n/.test(text) ? "\r\n" : "\n";
}

/**
 * エディタ上の LF テキスト `text` を元ファイル `base` の改行コードへ戻す。
 * LF 正規化後の内容が `base` と完全一致する場合は `base` をそのまま返し、改行混在ファイルでも未編集時の不要な書き換えを防ぐ。
 */
export function toFile(text: string, base: string): string {
  if (text === toLf(base)) return base;
  return eolOf(base) === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
}
