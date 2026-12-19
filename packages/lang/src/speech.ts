import type { Inline } from "./ast.ts";

/**
 * 台詞行の開始括弧一覧。話者名（および `{name …}`）の直後に日本語括弧（`「`, `『`, `（`, `(`）または英語引用符（`"`, `“`）が続く行を台詞と判定する。
 * 英語引用符のみ話者名との間に半角スペース 1 文字を挟む記法（`Yui "Hello."`）を許容する（スペースは本文に含めず引用符から本文とする）。
 * 括弧や引用符は本文の一部としてそのまま表示され、`ui.text.quotes` が `"strip"` の場合のみ外側の 1 組を除去する。
 */
export const SPEECH_BRACKETS = ["「", "『", "（", "("] as const;
/** 英語台詞の開始引用符一覧。シングルクォート（`'`, `‘`）は単語内のアポストロフィと区別できないため台詞開始記号には含めない。 */
export const SPEECH_QUOTES = ['"', "“"] as const;
/** 台詞の開始記号すべて（日本語括弧と英語引用符）。 */
export const SPEECH_OPENERS: readonly string[] = [...SPEECH_BRACKETS, ...SPEECH_QUOTES];
/** 台詞の開始記号から対応する閉じ記号へのマップ。 */
export const SPEECH_CLOSE: Readonly<Record<string, string>> = { "「": "」", "『": "』", "（": "）", "(": ")", '"': '"', "“": "”" };

/** 台詞の開始記号かどうかを判定する。 */
export function isSpeechOpener(c: string): boolean {
  return SPEECH_OPENERS.includes(c);
}

/** 英語台詞の開始引用符かどうかを判定する。 */
export function isSpeechQuote(c: string): boolean {
  return (SPEECH_QUOTES as readonly string[]).includes(c);
}

/**
 * 話者名（および `{name …}`）の終了位置 at から台詞本文が始まる場合、その本文開始インデックスを返す（英語引用符の直前の半角スペース 1 文字はスキップ）。
 * 台詞として始まらない場合は -1 を返す。
 */
export function speechOpenAt(line: string, at: number): number {
  const c = line.charAt(at);
  if (isSpeechOpener(c)) return at;
  if (c === " " && isSpeechQuote(line.charAt(at + 1))) return at + 1;
  return -1;
}

/** 話者名と台詞本文を 1 行のシナリオテキストに結合する（括弧は直結し、英語引用符の前には半角スペースを挟む: `ユイ「…」`, `Yui "…"`）。 */
export function speechLine(speaker: string, body: string): string {
  return `${speaker}${isSpeechQuote(body.charAt(0)) ? " " : ""}${body}`;
}

/**
 * 台詞本文の外側を囲む鉤括弧・引用符（`「」`, `『』`, `“”`, `""`）の閉じ位置を返す。
 * 先頭の開き記号に対応する閉じ記号が文字列末尾にある場合のみその位置を返し、途中で一度閉じる形（`「あ」「い」` や `"a" and "b"`）は -1 を返す。
 * 丸括弧（`（）`, `()`）は心の声の表現として残すため対象外（-1）。
 */
function outerClose(text: string): number {
  const open = text.charAt(0);
  if (open !== "「" && open !== "『" && open !== "“" && open !== '"') return -1;
  const close = SPEECH_CLOSE[open]!;
  if (text.length < 2 || !text.endsWith(close)) return -1;
  if (open === close) return text.indexOf(close, 1) === text.length - 1 ? text.length - 1 : -1;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i === text.length - 1 ? i : -1;
  }
  return -1;
}

/** 台詞本文の文字列から外側の鉤括弧・引用符（`「」`, `『』`, `“”`, `""`）を 1 組除去する（丸括弧や途中で閉じる場合はそのまま返す）。 */
export function unquoteSpeech(text: string): string {
  return outerClose(text) > 0 ? text.slice(1, -1) : text;
}

/**
 * 台詞本文のインライン AST から外側の鉤括弧・引用符（`「」`, `『』`, `“”`, `""`）を 1 組除去する（`ui.text.quotes` が `"strip"` の場合用）。
 * 先頭文字が開き記号で末尾文字が対応する閉じ記号の場合のみ除去する（ルビ、式展開、インライン画像が端にある場合は除去しない）。
 * インラインコマンドや `{click}`, `{noclick}`, `{br}` は文字位置の判定から除外し、除去できない場合は元の content をそのまま返す。
 */
export function stripSpeechQuotes(content: readonly Inline[]): Inline[] {
  // テキスト葉ノードの収集（ルビ親文字・式展開・画像が端にある場合に誤って括弧を除去しないようダミー文字を挟む）
  const leaves: { node: Inline; text: string }[] = [];
  const walk = (nodes: readonly Inline[]) => {
    for (const n of nodes) {
      if (n.kind === "text") leaves.push({ node: n, text: n.text });
      else if (n.kind === "ruby" || n.kind === "value" || n.kind === "image") leaves.push({ node: n, text: "￼" });
      else if ("children" in n) walk(n.children);
    }
  };
  walk(content);
  const nonEmpty = leaves.filter((l) => l.text !== "");
  const first = nonEmpty[0];
  const last = nonEmpty.at(-1);
  if (!first || !last || first.node.kind !== "text" || last.node.kind !== "text") return [...content];
  if (outerClose(nonEmpty.map((l) => l.text).join("")) <= 0) return [...content];
  const map = (nodes: readonly Inline[]): Inline[] =>
    nodes.flatMap((n): Inline[] => {
      if (n === first.node || n === last.node) {
        let text = (n as Extract<Inline, { kind: "text" }>).text;
        if (n === first.node) text = text.slice(1);
        if (n === last.node) text = text.slice(0, -1);
        return text === "" ? [] : [{ ...n, text } as Inline];
      }
      return "children" in n ? [{ ...n, children: map(n.children) } as Inline] : [n];
    });
  return map(content);
}
