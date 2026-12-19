import { BrowserWindow, screen } from "electron";
import { restoreBounds, type WindowState } from "../shared/bounds.ts";
import { paths } from "./paths.ts";
import { readJsonFile, writeTextFile } from "./store.ts";

/** macOS のバックグラウンド自動検証モードかどうか（一時プロファイルかつ LIMINALIA_STUDIO_BACKGROUND_CHECK=1 のときウィンドウを非表示のまま描画する）。 */
export const backgroundCheck = process.platform === "darwin" && !!process.env.LIMINALIA_STUDIO_USER_DATA && process.env.LIMINALIA_STUDIO_BACKGROUND_CHECK === "1";

/** 自動検証時の強制ミュートフラグ（Chromium の --mute-audio に加え、Studio・別ウィンドウプレビュー・テストプレイ等の全 WebContents を個別にミュートする）。 */
export const muteCheck = !!process.env.LIMINALIA_STUDIO_USER_DATA && process.env.LIMINALIA_STUDIO_MUTE === "1";

export function showWhenReady(win: BrowserWindow): void {
  if (!backgroundCheck) win.once("ready-to-show", () => win.show());
}

/** ウィンドウ位置・サイズの永続化と復元（windows.json、キーは "welcome" またはプロジェクトルートパス）。 */

function load(): Record<string, WindowState> {
  const json = readJsonFile(paths.windowsFile);
  return typeof json === "object" && json !== null ? (json as Record<string, WindowState>) : {};
}

/** 保存されていたウィンドウ位置・サイズを現在のディスプレイ作業領域内に収まるよう補正して返す（未保存時はデフォルトサイズで画面中央）。 */
export function initialBounds(key: string, size: { width: number; height: number }, min: { width: number; height: number }): Partial<WindowState> & { width: number; height: number } {
  const areas = screen.getAllDisplays().map((d) => d.workArea);
  return restoreBounds(load()[key], areas, min) ?? size;
}

/** クローズ直前に現在のウィンドウ位置・サイズを保存する（フルスクリーン・最大化時は通常状態の矩形を保存）。 */
export function rememberBounds(key: string, win: BrowserWindow): void {
  if (win.isDestroyed() || win.isMinimized()) return;
  const all = load();
  all[key] = { ...win.getNormalBounds(), maximized: win.isMaximized() };
  try {
    writeTextFile(paths.windowsFile, `${JSON.stringify(all, null, 2)}\n`);
  } catch {
    // 保存に失敗してもウィンドウのクローズ処理自体は妨げない
  }
}
