import { contextBridge, ipcRenderer } from "electron";
import { UPDATE_CHANNELS, UPDATE_EVENT, type UpdateApi, type UpdateState } from "../shared/update-api.ts";

/** アプリ更新ウィンドウ専用の preload スクリプト。許可されたチャンネル（update:*）を invoke する限定 API のみを公開する。 */
const api = Object.fromEntries(UPDATE_CHANNELS.map((name) => [name, () => ipcRenderer.invoke(`update:${name}`)])) as unknown as UpdateApi;
api.onChange = (listener) => {
  ipcRenderer.on(UPDATE_EVENT, (_e, state: UpdateState) => listener(state));
};

contextBridge.exposeInMainWorld("liminaliaStudioUpdate", api);
