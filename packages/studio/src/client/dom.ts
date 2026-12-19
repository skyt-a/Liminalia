/** Studio クライアント共通の文字列・フォーマット補助ユーティリティ（DOM 要素生成自体は Solid JSX で行う）。 */
export { middleTruncated } from "./ui/trunc.tsx";

/** 選択肢などの HTML 断片を一覧表示用の1行プレーンテキストに変換する（`DOMParser` の独立ドキュメントで解析するためスクリプトは実行されない）。 */
export function plainHtml(html: string): string {
  const content = new DOMParser().parseFromString(html, "text/html").body;
  content.querySelectorAll("script, style, template, rt, rp").forEach((el) => el.remove());
  content.querySelectorAll("br, hr").forEach((el) => el.replaceWith(" "));
  content.querySelectorAll("img").forEach((el) => el.replaceWith(el.getAttribute("alt") ?? ""));
  content.querySelectorAll("div, p, li, tr, td, th, h1, h2, h3, h4, h5, h6").forEach((el) => {
    el.prepend(" ");
    el.append(" ");
  });
  return (content.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** ISO 日時文字列を `"14:05"` 形式の時刻文字列に整形する。 */
export function clock(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

/** 任意の変数値・事実値をインスペクタ表示用の短い文字列に整形する。 */
export function showValue(v: unknown): string {
  if (typeof v === "string") return `"${v.length > 40 ? `${v.slice(0, 40)}…` : v}"`;
  if (v === null || v === undefined) return "—";
  if (typeof v === "object") {
    const s = JSON.stringify(v);
    return s.length > 60 ? `${s.slice(0, 60)}…` : s;
  }
  return String(v);
}
