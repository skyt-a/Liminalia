import { asLanguage, setAppLanguage } from "../shared/i18n.ts";

/**
 * アプリ内蔵ローカル画面（welcome / status / export / update）の多言語化初期化スクリプト。
 * クエリパラメータ `?lang=` で渡された言語を設定し（各画面スクリプトの先頭で import する）、
 * 英語表示時は `data-en` / `data-en-title` / `data-en-aria-label` / `data-en-placeholder` 属性の値で DOM を書き換え、`data-lang` 要素の表示を切り替える。
 */
const language = asLanguage(new URLSearchParams(location.search).get("lang")) ?? "ja";
setAppLanguage(language);
document.documentElement.lang = language;
for (const el of document.querySelectorAll<HTMLElement>("[data-lang]")) el.hidden = el.dataset.lang !== language;
if (language === "en") {
  for (const el of document.querySelectorAll<HTMLElement>("[data-en]")) el.textContent = el.dataset.en ?? "";
  for (const attr of ["title", "aria-label", "placeholder"]) {
    for (const el of document.querySelectorAll<HTMLElement>(`[data-en-${attr}]`)) el.setAttribute(attr, el.getAttribute(`data-en-${attr}`) ?? "");
  }
}
