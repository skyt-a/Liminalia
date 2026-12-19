import { DEFAULT_SCREEN, isPortrait, screenAspect, type ScreenSize } from "@liminalia/lang";

/**
 * プロジェクトの画面解像度・アスペクト比（`liminalia.json` の `screen`）を Studio UI の CSS カスタムプロパティへ反映する。
 * プレビュー枠・フィルム帯・フローチャート等のサムネイルが `<html>` の `--work-aspect` / `--work-ratio` を参照する（16:9 標準時はクラス付与なし）。
 */

/** 別ウィンドウで開くポップアウトプレビューの基準サイズ（16:9 横長プロジェクト用）。 */
const POPUP_LANDSCAPE = { width: 1280, height: 720 };
/** 標準の 16:9 アスペクト比定数。 */
const WIDE_RATIO = 16 / 9;

let current: ScreenSize = DEFAULT_SCREEN;

/** プロジェクト読み込み・再読み込み時に画面解像度からアスペクト比クラスと CSS 変数を更新する。 */
export function applyWorkScreen(screen: ScreenSize, root: HTMLElement = document.documentElement): void {
  current = screen;
  const wide = Math.abs(screen.width / screen.height - WIDE_RATIO) < 0.01;
  root.classList.toggle("work-aspect", !wide);
  root.classList.toggle("work-portrait", isPortrait(screen));
  if (wide) {
    root.style.removeProperty("--work-aspect");
    root.style.removeProperty("--work-ratio");
  } else {
    root.style.setProperty("--work-aspect", screenAspect(screen));
    root.style.setProperty("--work-ratio", String(screen.width / screen.height));
  }
}

/** 現在読み込まれているプロジェクトの画面解像度を返す。 */
export function workScreen(): ScreenSize {
  return current;
}

/**
 * ポップアウトプレビューウィンドウの初期サイズを算出する。
 * 横長プロジェクトは幅 1280px 基準（16:9 なら 1280×720）とし、縦長プロジェクトは 720×1280 をディスプレイ有効高（`availHeight`）内に収まるよう縮小する。
 */
export function popupStageSize(screen: ScreenSize, availHeight: number): { width: number; height: number } {
  if (!isPortrait(screen)) return { width: POPUP_LANDSCAPE.width, height: Math.round((POPUP_LANDSCAPE.width * screen.height) / screen.width) };
  const height = Math.min(1280, Math.round(availHeight * 0.9));
  return { width: Math.round((height * screen.width) / screen.height), height };
}
