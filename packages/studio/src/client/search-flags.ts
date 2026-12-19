import type { SearchOptions } from "../protocol.ts";

/**
 * 全体検索（panes/toc.tsx）の検索オプション（本文のみ、かな種別区別、大小文字区別、正規表現）。
 * localStorage に永続化し、変更時は同一ページ内の全検索バーへ CustomEvent で同期する。
 */

export type SearchFlags = Omit<SearchOptions, "query" | "scope" | "speaker">;
export const SEARCH_FLAGS = ["body", "kana", "caseSensitive", "regex"] as const;
export type SearchFlag = (typeof SEARCH_FLAGS)[number];

const KEY = "liminalia.studio.searchOptions";
const EVENT = "liminalia-search-flags";

export function loadSearchFlags(): SearchFlags {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(SEARCH_FLAGS.filter((k) => v[k] === true).map((k) => [k, true]));
  } catch {
    // 未保存・破損データ・localStorage 利用不可時はすべてオフ（条件なし）へフォールバックする
    return {};
  }
}

/** 検索オプションを保存し、ページ内の全検索バーへ変更イベントを配信する。 */
export function saveSearchFlags(flags: SearchFlags): void {
  const clean: SearchFlags = Object.fromEntries(SEARCH_FLAGS.filter((k) => flags[k] === true).map((k) => [k, true]));
  try {
    localStorage.setItem(KEY, JSON.stringify(clean));
  } catch {
    // ストレージ書き込み失敗時も検索自体は続行する
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(EVENT, { detail: clean }));
}

/** 検索オプション変更イベントのリスナーを登録し、解除関数を返す。 */
export function onSearchFlags(listener: (flags: SearchFlags) => void): () => void {
  const handler = (e: Event) => listener({ ...((e as CustomEvent<SearchFlags>).detail ?? {}) });
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
