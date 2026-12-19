import { nativeTheme } from "electron";
import { asStudioTheme, themeSheetColor, type StudioTheme } from "../shared/theme.ts";
import { paths } from "./paths.ts";
import { readJsonFile, writeTextFile } from "./store.ts";

/**
 * アプリ全体の配色テーマ設定の永続化管理（userData/theme.json。未設定時は OS 設定に追従する "auto"）。
 * Studio 画面側でテーマが変更された際に記録し、スタート画面・ローディング画面・エクスポート画面・更新画面にも同期反映する。
 */
let current: StudioTheme = "auto";
const listeners: (() => void)[] = [];

/** アプリ起動時に一度だけ保存済みのテーマ設定を読み込む（app ready 後に呼び出す）。 */
export function loadTheme(): void {
  const saved = asStudioTheme((readJsonFile(paths.themeFile) as { theme?: unknown } | undefined)?.theme);
  current = saved ?? "auto";
}

export function appTheme(): StudioTheme {
  return current;
}

/** BrowserWindow の初期背景色を返す（ライト: #f5f4fb / ダーク: #0c0d18、"auto" 時は OS のダークモード状態を参照）。 */
export function sheetColor(theme: StudioTheme = current): string {
  return themeSheetColor(theme, nativeTheme.shouldUseDarkColors);
}

export function changeTheme(theme: StudioTheme): void {
  if (theme === current) return;
  current = theme;
  writeTextFile(paths.themeFile, `${JSON.stringify({ theme })}\n`);
  for (const fn of listeners) fn();
}

export function onThemeChange(fn: () => void): void {
  listeners.push(fn);
}
