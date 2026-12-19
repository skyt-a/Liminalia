import { STUDIO_DESKTOP_GLOBAL, type StudioDesktopApi } from "../../protocol.ts";
import { openProjectSetting } from "../project-view.tsx";
import type { StudioApp } from "./context.ts";
import type { Theme } from "./state.ts";
import * as Ops from "./script-ops.ts";

/**
 * デスクトップ版 Studio（Electron シェル）との連携ブリッジ。
 * グローバル公開 API（STUDIO_DESKTOP_GLOBAL）の参照、シェル側アクションの呼び出し（askApp）、およびシェル側から呼ばれるフック（window.__liminaliaStudio）を集約する。
 */

/**
 * ブラウザ上で開かれているか（デスクトップ版は ?desktop=1 が付与される）。
 * ブラウザ実行時はブラウザ標準ショートカット（⌘P / Ctrl+P、⌘1〜9 / Ctrl+1〜9）を奪わず、素材画面の「フォルダを開く」をファイルダウンロードに置き換える。
 */
export const IN_BROWSER = typeof location !== "undefined" && new URLSearchParams(location.search).get("desktop") !== "1";

/** 現在の URL クエリからデスクトップ版 Studio 内で動作中かを判定する。 */
export function inDesktop(): boolean {
  return new URLSearchParams(location.search).get("desktop") === "1";
}

/** デスクトップ版シェルが注入したブリッジ API を返す（ブラウザ実行時は null）。 */
export function desktopApi(): StudioDesktopApi | null {
  return (window as unknown as Record<string, StudioDesktopApi | undefined>)[STUDIO_DESKTOP_GLOBAL] ?? null;
}

/** デスクトップ版シェルへ現在のテーマ設定を同期する（エクスポート用サブウィンドウ等の配色を揃えるため外枠の effect から呼ぶ）。 */
export function tellAppTheme(theme: Theme): void {
  const desktop = desktopApi();
  // アプリ終了処理中のエラーは無視する（次回起動時にテーマが同期される）
  if (typeof desktop?.setTheme === "function") void desktop.setTheme(theme).catch(() => undefined);
}

/** デスクトップ版シェルへの画面遷移・操作要求（askApp）と、要求直後の遷移中フラグ（beforeunload 警告の抑止用）。 */
export interface AppAsk {
  askApp(url: string): void;
  asking(): boolean;
}

/**
 * デスクトップ版シェルへカスタム URL（STUDIO_PLAY / STUDIO_EXPORT / STUDIO_LANGUAGE / STUDIO_RESTART）で操作を依頼する。
 * ページ離脱ではないため、呼び出し後 1 秒間は beforeunload の未保存確認ダイアログを抑止する。
 */
export function appAsk(): AppAsk {
  let asking = false;
  return {
    askApp: (url) => {
      asking = true;
      location.assign(url);
      setTimeout(() => (asking = false), 1000);
    },
    asking: () => asking,
  };
}

/** デスクトップ版シェル側から呼び出されるフック（終了前保存、メニューからの「再インポート」「更新」等）を window.__liminaliaStudio に公開する。 */
export function exposeDesktop(app: StudioApp): void {
  const { tools, dispatch } = app;
  (window as unknown as { __liminaliaStudio: { flush(): Promise<void>; reimport(): Promise<void>; reload(): Promise<void>; fixImport(): Promise<void>; find(): void; findAll(): void; showView(id: string): void; showSetting(path: string): void; undo(dir: "undo" | "redo"): boolean } }).__liminaliaStudio = {
    flush: () => tools.script.flush(),
    // デスクトップアプリのネイティブメニューからの「元に戻す」「やり直す」（⌘Z / ⇧⌘Z）を受け取る
    undo: (dir) => tools.undo.menuUndo(dir),
    reimport: () => dispatch({ type: "project/reimport" }),
    fixImport: () => tools.screens.fixImport(),
    reload: () => dispatch({ type: "studio/reload" }),
    find: () => void Ops.find(app),
    findAll: () => Ops.findAll(app),
    showView: (id) => tools.layout.setSurface(id),
    // エクスポート画面などから指定パス（"build.encrypt" 等）のプロジェクト設定項目を直接開く
    showSetting: (path) => openProjectSetting((surface) => tools.layout.setSurface(surface), path),
  };
}
