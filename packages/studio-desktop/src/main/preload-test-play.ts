import { contextBridge, ipcRenderer } from "electron";
import { TEST_PLAY_GLOBAL, type TestPlayDesktopApi, type TestPlayMessage } from "@liminalia/studio/protocol";
import { TEST_PLAY_COMMAND, TEST_PLAY_REPLY, TEST_PLAY_SEND, type TestPlayCommand } from "../shared/test-play.ts";

/**
 * テストプレイウィンドウ専用の preload スクリプト。
 * Studio への通知送信（現在位置をエディタで開く、実行時診断、場面コメント）、アプリメニュー操作（「この場所から再読み込み」等）の受信、
 * および Studio からの応答（ACK と未解決コメント数、メインプロセスで検証済み）の受信メソッドのみを公開し、ipcRenderer 自体は公開しない。
 * エクスポートされたデスクトップ版ゲーム用のグローバル名（liminaliaDesktop）と衝突してプレイヤーが本番デスクトップ挙動に切り替わらないよう別名で公開する。
 */
const api: TestPlayDesktopApi = {
  send: (message) => ipcRenderer.invoke(TEST_PLAY_SEND, message) as Promise<boolean>,
  onCommand: (listener) => {
    ipcRenderer.on(TEST_PLAY_COMMAND, (_e, command: TestPlayCommand) => listener(command));
  },
  onMessage: (listener) => {
    ipcRenderer.on(TEST_PLAY_REPLY, (_e, message: TestPlayMessage) => listener(message));
  },
};

contextBridge.exposeInMainWorld(TEST_PLAY_GLOBAL, api);
