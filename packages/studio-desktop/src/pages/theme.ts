/**
 * アプリ内蔵ローカル画面のテーマ切り替えスクリプト（Radix Colors のダークパレットはルート要素の `.dark-theme` で適用）。
 * クエリパラメータ `?theme=light|dark` が指定されていればそれに従い（エクスポート画面等は Studio 側の設定を受け取り `setTheme` で追従）、
 * 未指定または `auto` の場合は OS のカラースキームと変更イベントに追従する。
 */
type Theme = "auto" | "light" | "dark";

const asTheme = (v: unknown): Theme => (v === "light" || v === "dark" ? v : "auto");
const dark = window.matchMedia("(prefers-color-scheme: dark)");
let theme = asTheme(new URLSearchParams(location.search).get("theme"));

const apply = () => {
  const on = theme === "dark" || (theme === "auto" && dark.matches);
  document.documentElement.classList.toggle("dark-theme", on);
  document.documentElement.classList.toggle("light-theme", !on);
};
apply();
dark.addEventListener("change", apply);

export function setTheme(next: unknown): void {
  theme = asTheme(next);
  apply();
}
