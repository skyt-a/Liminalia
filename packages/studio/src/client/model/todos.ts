import type { SearchOptions, SearchResult } from "../../protocol.ts";

/**
 * TODO 等のキーワードで始まるコメント行（`// TODO: …`）の検索モデル（UI 非依存）。
 * 全体検索 API（POST /search）の正規表現モードを利用し、エディタで開いているファイルは未保存の編集中テキストも検索対象に含める。
 * 対象キーワード設定は Studio 用メタデータ（.liminalia/studio.json の todoWords）に保存し、ゲーム本体には含めない。
 */

/** 既定の TODO 検索キーワード一覧。 */
export const DEFAULT_TODO_WORDS: readonly string[] = ["TODO", "FIXME", "XXX"];
/** シナリオ内の未展開ト書き・演出メモとして常に抽出対象に含めるマーカー語句。 */
export const DIRECTION_MEMO_WORDS: readonly string[] = ["@memo", "@dir"];

/** 設定された TODO キーワードに演出メモマーカー（`@memo`、`@dir`）を重複なくマージした配列を返す。 */
export function withDirectionMemoWords(words: readonly string[]): string[] {
  const out = [...words];
  for (const w of DIRECTION_MEMO_WORDS) {
    if (!out.some((x) => x.toLowerCase() === w.toLowerCase())) out.push(w);
  }
  return out;
}
/** 登録可能なキーワードの最大件数と 1 語あたりの最大文字数。 */
export const TODO_WORDS_MAX = 20;
export const TODO_WORD_LENGTH = 30;

/** 入力文字列（読点・カンマ・空白区切り）から重複のない有効キーワード配列を生成する（空の場合は既定キーワードを返す）。 */
export function parseTodoWords(text: string): string[] {
  const out: string[] = [];
  for (const w of text.split(/[、,，\s]+/)) {
    const word = w.trim().slice(0, TODO_WORD_LENGTH);
    if (word !== "" && !out.some((x) => x.toLowerCase() === word.toLowerCase())) out.push(word);
  }
  return out.length > 0 ? out.slice(0, TODO_WORDS_MAX) : [...DEFAULT_TODO_WORDS];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 行頭コメント（`//`＋空白の直後）が対象キーワードで始まる行を検索する SearchOptions を生成する。
 * 英字は大文字・小文字を区別せず、直後に英数字やアンダースコアが続く別単語（例: `TODOS`）は除外する。
 */
export function todoSearch(words: readonly string[]): SearchOptions {
  const alternatives = [...words].sort((a, b) => b.length - a.length).map(escape).join("|");
  return { query: `^[ \\t]*//[ \\t]*(${alternatives})(?![A-Za-z0-9_])`, regex: true };
}

/** 抽出された TODO 項目 1 件（word はマッチしたキーワード原文、text は後続のコロンと空白を除いた本文）。 */
export interface TodoItem {
  file: string;
  line: number;
  word: string;
  text: string;
}

/** 検索結果から TodoItem 一覧を生成し、ファイル名順 → 行番号順でソートして返す。 */
export function todoItems(result: SearchResult): TodoItem[] {
  const out: TodoItem[] = [];
  for (const f of result.files) {
    for (const l of f.lines) {
      const span = l.spans[0];
      if (!span) continue;
      const word = span.groups?.[0] ?? l.text.slice(span.at, span.at + span.length).replace(/^[ \t]*\/\/[ \t]*/, "");
      out.push({ file: f.file, line: l.line, word, text: l.text.slice(span.at + span.length).replace(/^[\s:：、,]+/, "").trim() });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file, "en", { numeric: true }) || a.line - b.line);
}
