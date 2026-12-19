import { contextBridge, ipcRenderer } from "electron";
import { STUDIO_DESKTOP_CHANNELS, STUDIO_DESKTOP_GLOBAL, type StudioDesktopApi, type TestPlayMessage } from "@liminalia/studio/protocol";
import { STUDIO_TEST_PLAY } from "../shared/test-play.ts";

/**
 * Studio 画面（開発サーバー配信ページ）ウィンドウ専用の preload スクリプト。
 * OS ネイティブダイアログ表示等の許可されたチャンネル（studio:*）のみを公開し、ipcRenderer 自体は公開しない。
 * 受信側（studio-ipc.ts）でも該当プロジェクトの Studio ウィンドウからの呼び出しのみを受け付ける。
 */
const api = Object.fromEntries(STUDIO_DESKTOP_CHANNELS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(`studio:${name}`, ...args)])) as unknown as StudioDesktopApi;
// テストプレイウィンドウからの通知受信ハンドラ（メインプロセス側でスキーマ検証済みのメッセージのみ転送される。test-play-ipc.ts）
api.onTestPlay = (listener) => {
  ipcRenderer.on(STUDIO_TEST_PLAY, (_e, message: TestPlayMessage) => listener(message));
};

contextBridge.exposeInMainWorld(STUDIO_DESKTOP_GLOBAL, api);
