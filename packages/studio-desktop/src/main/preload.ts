import { contextBridge, ipcRenderer } from "electron";
import { WELCOME_CHANNELS, WELCOME_EVENT, type WelcomeApi } from "../shared/welcome-api.ts";

/**
 * スタート画面（welcome.html）専用の preload スクリプト。許可されたチャンネル（welcome:*）のみを公開し、ipcRenderer 自体は公開しない。
 * Studio ウィンドウには preload-studio、テストプレイウィンドウには preload-test-play を個別に割り当てる。
 */
const api = Object.fromEntries(WELCOME_CHANNELS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(`welcome:${name}`, ...args)])) as unknown as WelcomeApi;
api.onChange = (listener) => {
  ipcRenderer.on(WELCOME_EVENT, (_e, payload: Parameters<typeof listener>[0]) => listener(payload));
};

contextBridge.exposeInMainWorld("liminaliaStudio", api);
