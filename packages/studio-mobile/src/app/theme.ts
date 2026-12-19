/**
 * ブラウザ版・モバイル版のエントリ画面と読み込み画面に、Studio のテーマ設定（localStorage の liminalia.studio.theme）を反映する。
 * auto（未設定を含む）は OS の prefers-color-scheme に追従し、html 要素の dark-theme / light-theme クラスと meta[name="theme-color"] を更新する。
 */
export type StudioTheme = "auto" | "light" | "dark";

export const THEME_STORAGE_KEY = "liminalia.studio.theme";

export function asStudioTheme(value: unknown): StudioTheme {
  return value === "light" || value === "dark" ? value : "auto";
}

export function readStoredTheme(storage: Pick<Storage, "getItem"> | null | undefined = typeof localStorage === "undefined" ? null : localStorage): StudioTheme {
  try {
    return asStudioTheme(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    // プライベートブラウジングなどで localStorage を読めない環境では自動（OS 設定）にする
    return "auto";
  }
}

export function applyDocumentTheme(
  doc: Document,
  theme: StudioTheme,
  osIsDark: boolean,
): boolean {
  const root = doc.documentElement;
  if (theme === "auto") root.removeAttribute("data-theme");
  else root.dataset.theme = theme;
  const dark = theme === "dark" || (theme === "auto" && osIsDark);
  root.classList.toggle("dark-theme", dark);
  root.classList.toggle("light-theme", !dark);
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#0c0d18" : "#f5f4fb");
  return dark;
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");
  const sync = () => applyDocumentTheme(document, readStoredTheme(), darkScheme.matches);
  sync();
  darkScheme.addEventListener("change", sync);
  window.addEventListener("storage", (e) => {
    if (e.key === null || e.key === THEME_STORAGE_KEY) sync();
  });
  window.addEventListener("pageshow", sync);
}
