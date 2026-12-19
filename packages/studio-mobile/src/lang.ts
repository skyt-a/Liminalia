import { createTranslator, type CatalogEntry } from "@liminalia/lang/message-catalog";

/**
 * モバイル / ブラウザ版のエントリ画面および同期シートの表示言語設定。Studio 本体（packages/studio の studioLanguage）と同じ優先順で決定する:
 * URL クエリ ?lang= → Studio で選択した言語（同一オリジンの localStorage） → ブラウザの言語設定（日本語環境なら日本語、それ以外は英語）。
 * Service Worker 側にはリクエストヘッダー（STUDIO_LANGUAGE_HEADER）で選択言語を伝達する。
 */
export const english: boolean = (() => {
  if (typeof location === "undefined" || typeof localStorage === "undefined") return false;
  const given = new URLSearchParams(location.search).get("lang");
  if (given === "ja" || given === "en") return given === "en";
  try {
    const v = localStorage.getItem("liminalia.studio.language");
    if (v === "ja" || v === "en") return v === "en";
  } catch {
    // localStorage にアクセスできない環境ではブラウザの言語設定にフォールバックする
  }
  return !navigator.language.toLowerCase().startsWith("ja");
})();

/** 現在の表示言語に対応する文言を返す。 */
export const tr = (ja: string, en: string): string => (english ? en : ja);

/** 英語の数値＋名詞の単複表記を整形する（1 の場合のみ単数形）。 */
export const pl = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Service Worker（sw/）および shim が返すエラーメッセージの英訳カタログ（未登録の文言は原文のまま返す）。 */
const CATALOG: readonly CatalogEntry[] = [
  ["サーバー側で動くプラグインはブラウザ版では使えません", "Server-side project plugins can't be used in the browser version"],
  ["この操作には対応していません", "This action is not supported"],
  ["別のページからの操作は許可されていません", "Requests from other pages are not allowed"],
  ["フォルダ「{0}」に liminalia.json がありません。プロジェクトフォルダを選択してください", 'The folder "{0}" has no liminalia.json. Choose a project folder'],
  ["{0} を読み込めません", "Can't load {0}"],
  ["{0} が書き出し中に変わりました。もう一度書き出してください", "{0} changed during export. Export again"],
  ["{0} の元のファイルが見つかりません", "The original file of {0} wasn't found"],
  ["フォルダが選択されていません", "No folder is selected"],
  ["フォルダへの権限がありません", "No permission to use the folder"],
  ["フォルダを開いています", "Opening the folder"],
  ["プロジェクトを開いていません", "No project is open"],
  ["フォントのスタイルシートが見つかりませんでした", "Font stylesheet not found"],
  ["Studio 専用プラグインの選択内容が正しくありません", "Invalid Studio-only plugin selection"],
  ["ブラウザ版はブラウザ向けの ZIP だけを書き出します。Windows 版と Mac 版は制作アプリの Liminalia Studio で書き出してください", "Studio on the web exports only the ZIP for browsers. Export Windows and Mac builds with the Liminalia Studio desktop app"],
  ["ファイルが見つかりません", "File not found"],
  ["{0} をオフライン用に保存できませんでした", "Couldn't save {0} for offline use"],
  ["ブラウザ版ではインポート元へ書き戻せません", "Can't write back to the import source in the browser version"],
  ["この暗号計算方式にはブラウザ版が対応していません", "This cryptographic operation isn't supported in the browser version"],
  ["この出力形式にはブラウザ版が対応していません", "This output format isn't supported in the browser version"],
  ["このファイル読み込み機能はブラウザ版では使えません", "This file reading feature isn't available in the browser version"],
  ["この機能はブラウザ版では使えません", "This feature isn't available in the browser version"],
  ["この圧縮機能はブラウザ版では使えません", "This compression feature isn't available in the browser version"],
];

const translate = createTranslator(CATALOG);

/** エラーメッセージを英語に翻訳する（カタログに一致しない場合は原文を返す）。 */
export function mobileErrorEn(text: string): string {
  return translate(text) ?? text;
}
