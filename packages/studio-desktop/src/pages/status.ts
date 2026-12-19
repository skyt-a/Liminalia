// プロジェクト起動時の「開いています」およびエラー時の「準備中」画面のスクリプト。URL クエリパラメータ（title, reason 等）を data-param 要素に反映する。多言語化は lang.ts で行う。
// 「開き直す」ボタンは STUDIO_RESTART パスへのリンクになっており、クリックするとメインプロセス側の guardNavigation が捕捉して開発サーバーを再起動する。
// 「開いています」画面でも起動待機が長引いた場合のみ（restart パラメータ付与時）同じ「開き直す」ボタンを表示する。
import "./lang.ts";
import "./theme.ts";

const params = new URLSearchParams(location.search);
for (const el of document.querySelectorAll<HTMLElement>("[data-when]")) {
  el.hidden = params.get(el.dataset.when ?? "") !== "1";
}
for (const el of document.querySelectorAll<HTMLElement>("[data-param]")) {
  el.textContent = params.get(el.dataset.param ?? "") ?? "";
  // 値が空の補足説明段落（reason など）は非表示にする
  if (el.tagName === "P" && el.textContent === "") el.hidden = true;
}
for (const el of document.querySelectorAll<HTMLAnchorElement>("a[data-param-href]")) {
  const href = params.get(el.dataset.paramHref ?? "");
  if (href && /^http:\/\/127\.0\.0\.1:\d+\//.test(href)) el.href = href;
  else {
    el.hidden = true;
    // 有効なアクションリンクが 1 つもない場合はボタン行全体を非表示にする
    const row = el.closest<HTMLElement>(".status-actions");
    if (row && [...row.querySelectorAll("a")].every((a) => a.hidden)) row.hidden = true;
  }
}
const title = params.get("title");
if (title) document.title = `${title} — Liminalia Studio`;

export {};
