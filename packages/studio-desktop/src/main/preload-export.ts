import { contextBridge, ipcRenderer } from "electron";
import { EXPORT_CHANNELS, EXPORT_EVENT, EXPORT_THEME, type ExportApi } from "../shared/export-api.ts";

/** エクスポートウィンドウ専用の preload スクリプト。許可されたチャンネル（export:*）を invoke する限定 API のみを公開する。 */
const api = Object.fromEntries(EXPORT_CHANNELS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(`export:${name}`, ...args)])) as unknown as ExportApi;
api.onEvent = (listener) => {
  ipcRenderer.on(EXPORT_EVENT, (_e, payload: Parameters<typeof listener>[0]) => listener(payload));
};
api.onTheme = (listener) => {
  ipcRenderer.on(EXPORT_THEME, (_e, theme: unknown) => listener(String(theme)));
};

contextBridge.exposeInMainWorld("liminaliaExport", api);
