/**
 * Studio の表示言語（Studio 本体およびプラグイン UI コンポーネントで共用）。
 */

export type StudioLanguage = "ja" | "en";
const LANGUAGE_KEY = "liminalia.studio.language";

/**
 * 現在の Studio 表示言語を返す。デスクトップ版はアプリ側から `?lang=` で渡され、ブラウザ版では保存済みの選択言語、未選択なら
 * OS/ブラウザ言語が日本語のとき日本語、それ以外は英語とする。ブラウザ外（テストなど Node 実行時）は日本語を返す。
 */
export function studioLanguage(): StudioLanguage {
  if (typeof window === "undefined") return "ja";
  const given = new URLSearchParams(location.search).get("lang");
  if (given === "ja" || given === "en") return given;
  try {
    const v = localStorage.getItem(LANGUAGE_KEY);
    if (v === "ja" || v === "en") return v;
  } catch {
    // localStorage が使えない環境では OS/ブラウザ言語にフォールバックする
  }
  const nav = typeof navigator === "undefined" ? "ja" : navigator.language;
  return nav.toLowerCase().startsWith("ja") ? "ja" : "en";
}

/** 表示言語を保存する（各画面は読み込み時に文言テーブルを確定するため、再読み込み後に反映される）。 */
export function setStudioLanguage(language: StudioLanguage): void {
  try {
    localStorage.setItem(LANGUAGE_KEY, language);
  } catch {
    // localStorage に保存できない環境では無視する
  }
}
