import { HOT_CHANNEL } from "./protocol.ts";

/** Vite 開発サーバーの HMR クライアント（import.meta.hot）の代替実装。Service Worker からの BroadcastChannel イベントを受信するため、他モジュールより先に読み込む。 */
const channel = new BroadcastChannel(HOT_CHANNEL);
let editorSession: string | null = null;

/** 全タブ共通のチャネルでも、開いた後で別の作品の編集通知を取り込まない。 */
export function pinEditorSession(session: string): void {
  editorSession ??= session;
}
const handlers = new Map<string, ((data: unknown) => void)[]>();
channel.onmessage = (e: MessageEvent<{ event: string; data: unknown; folderSession?: string }>) => {
  if (editorSession && e.data.folderSession && editorSession !== e.data.folderSession) return;
  for (const h of handlers.get(e.data.event) ?? []) h(e.data.data);
};
(globalThis as unknown as { __LIMINALIA_HOT__: unknown }).__LIMINALIA_HOT__ = {
  on(event: string, fn: (data: unknown) => void) {
    handlers.set(event, [...(handlers.get(event) ?? []), fn]);
  },
  send() {},
  accept() {},
};
