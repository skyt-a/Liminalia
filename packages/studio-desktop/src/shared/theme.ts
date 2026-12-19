/** Studio およびデスクトップアプリ各画面の配色テーマ設定（"auto" は OS のダーク／ライト設定に追従）。 */
export type StudioTheme = "auto" | "light" | "dark";

export function asStudioTheme(value: unknown): StudioTheme | null {
  return value === "auto" || value === "light" || value === "dark" ? value : null;
}

/** ページ読み込み完了前に表示される BrowserWindow の初期背景色を返す（pages.css の `--canvas` と一致: ライト `#f5f4fb` / ダーク `#0c0d18`）。 */
export function themeSheetColor(theme: StudioTheme, osIsDark: boolean): string {
  const dark = theme === "dark" || (theme === "auto" && osIsDark);
  return dark ? "#0c0d18" : "#f5f4fb";
}
