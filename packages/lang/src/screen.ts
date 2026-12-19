/**
 * プロジェクトの画面解像度（liminalia.json の screen）と UI スケーリング計算。Web プレイヤーのステージ、テンプレート、Studio のプレビューで共通使用する。
 *
 * - ステージ座標系（背景、立ち絵、@image などの px 指定）は常にプロジェクトの screen 解像度をそのまま使用する。
 * - UI 座標系（メッセージウィンドウ、選択肢、システム画面および ui 設定の px 指定）は基準解像度（横画面 1280×720、縦画面 720×1280）で定義し、
 *   screen が基準と異なる場合は同じ比率（uiScale）でスケーリングする（例: 1920×1080 なら 1.5 倍になり 1280×720 と同じレイアウト比率になる）。
 */
export interface ScreenSize {
  width: number;
  height: number;
}

/** screen 未指定時のデフォルト画面解像度（横画面）。 */
export const DEFAULT_SCREEN: Readonly<ScreenSize> = { width: 1280, height: 720 };

/** 縦画面プロジェクトにおける UI 座標系の基準解像度。 */
export const PORTRAIT_SCREEN: Readonly<ScreenSize> = { width: 720, height: 1280 };

/** 縦画面かどうかを判定する（正方形は横画面として扱う）。 */
export function isPortrait(screen: ScreenSize): boolean {
  return screen.height > screen.width;
}

/** UI 座標系の基準解像度を返す。 */
export function uiBaseSize(screen: ScreenSize): Readonly<ScreenSize> {
  return isPortrait(screen) ? PORTRAIT_SCREEN : DEFAULT_SCREEN;
}

/** UI 座標系のスケーリング倍率を返す（基準解像度と一致する場合は 1）。 */
export function uiScale(screen: ScreenSize): number {
  const base = uiBaseSize(screen);
  return Math.round(Math.min(screen.width / base.width, screen.height / base.height) * 10000) / 10000;
}

/** UI 座標系（ui の px 単位）に換算したステージサイズを返す。 */
export function uiSpace(screen: ScreenSize): ScreenSize {
  const scale = uiScale(screen);
  return { width: screen.width / scale, height: screen.height / scale };
}

/** CSS の aspect-ratio プロパティ用の文字列（例: "720 / 1280"）を返す。 */
export function screenAspect(screen: ScreenSize): string {
  return `${screen.width} / ${screen.height}`;
}

/** 立ち位置 left / center / right の中心 X 座標（画面幅に対する割合）を返す。縦画面では横幅が狭いため中央寄りに配置する。 */
export function positionCenters(screen: ScreenSize): { left: number; center: number; right: number } {
  return isPortrait(screen) ? { left: 0.3, center: 0.5, right: 0.7 } : { left: 0.25, center: 0.5, right: 0.75 };
}

/** 縦画面プロジェクトでの立ち絵の最大高さ（画面高に対する割合）。下部のメッセージウィンドウ上に顔が収まるよう制限する。 */
const PORTRAIT_SPRITE_HEIGHT = 0.72;
/** 縦画面プロジェクトでの立ち絵の最大幅（画面幅に対する割合）。 */
const PORTRAIT_SPRITE_WIDTH = 0.92;

/** 縦画面プロジェクトで指定サイズの立ち絵を画面内に収める表示倍率を返す（縦方向に余裕があるため 1 を超える場合がある）。 */
export function portraitSpriteScale(size: ScreenSize, screen: ScreenSize): number {
  return Math.min((screen.height * PORTRAIT_SPRITE_HEIGHT) / size.height, (screen.width * PORTRAIT_SPRITE_WIDTH) / size.width);
}
