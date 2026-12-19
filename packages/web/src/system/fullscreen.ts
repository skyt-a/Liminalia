/**
 * フルスクリーン表示の切り替えラッパー。
 * デスクトップ版は Electron ウィンドウのフルスクリーン切り替え（Alt+Enter / F11 連動）を使用し、Web ブラウザは Fullscreen API を使用する
 * （Web ブラウザではユーザージェスチャ時のみ有効化できるため、起動時の自動復元は行わない）。
 * プロジェクト設定でフルスクリーンが禁止されている場合（ui.screen.fullscreen === false）は常に非対応として扱う。
 */
let allowed = true;

export const fullscreen = {
  /** プロジェクト設定によるフルスクリーン許可状態を更新する（ui.screen.fullscreen）。禁止に切り替わった時点でフルスクリーン中なら解除する。 */
  allow(on: boolean): void {
    const was = allowed;
    allowed = on;
    if (was && !on) fullscreen.set(false);
  },

  allowed(): boolean {
    return allowed;
  },

  /** 現在の環境および設定でフルスクリーン切り替えが可能かどうか（プロジェクト側で禁止されている場合も false）。 */
  supported(): boolean {
    return allowed && (!!window.liminaliaDesktop?.setFullscreen || (typeof document !== "undefined" && document.fullscreenEnabled === true));
  },

  /** アプリ起動時に前回のフルスクリーン状態を自動復元できる環境か（デスクトップ版のみ true）。 */
  restorable(): boolean {
    return !!window.liminaliaDesktop?.setFullscreen;
  },

  set(on: boolean): void {
    if (on && !allowed) return;
    const desktop = window.liminaliaDesktop;
    if (desktop?.setFullscreen) return desktop.setFullscreen(on);
    if (on && !document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => undefined);
    if (!on && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  },

  /** フルスクリーン状態の変化を購読する（Esc / F11 / Alt+Enter など外部操作による変化も含む）。 */
  onChange(listener: (on: boolean) => void): void {
    const desktop = window.liminaliaDesktop;
    if (desktop?.onFullscreen) desktop.onFullscreen(listener);
    else if (typeof document !== "undefined") document.addEventListener("fullscreenchange", () => listener(!!document.fullscreenElement));
  },
};
