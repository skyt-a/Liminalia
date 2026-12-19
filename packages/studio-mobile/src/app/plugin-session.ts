import { HOT_CHANNEL, MOBILE_API, PLUGINS_CHANGED_EVENT, type LoadedPlugins, type PluginsInfo } from "../protocol.ts";
import { mobileApi } from "./api.ts";
import { tr } from "../lang.ts";

export type PluginUpdate = "folder" | "plugins";

export function pluginUpdate(loaded: LoadedPlugins, latest: PluginsInfo): PluginUpdate | null {
  if (loaded.folderSession !== latest.folderSession) return "folder";
  // SW 再起動直後にまだ再構築していないだけなら、同じ許可を受けた画面には再読込を求めない。
  return loaded.stamp && (latest.consent !== true || latest.stamp !== loaded.stamp) ? "plugins" : null;
}

export async function loadedPlugins(): Promise<LoadedPlugins> {
  const response = await fetch(`${MOBILE_API}/plugins/active`, { cache: "no-store" });
  if (!response.ok) throw new Error(tr("プラグインの許可を確認できません", "Could not check plugin approval"));
  return response.json() as Promise<LoadedPlugins>;
}

/** 通知そのものを許可とはみなさず、SW へ現在の許可を問い合わせる。保留中の編集には触れない。 */
export function watchPlugins(loaded: LoadedPlugins, changed: (reason: PluginUpdate) => void): void {
  if (!loaded.folderSession) return;
  const channel = new BroadcastChannel(HOT_CHANNEL);
  let reported: PluginUpdate | null = null;
  let checking = false;
  let again = false;
  const check = async () => {
    if (reported === "folder") return;
    if (checking) { again = true; return; }
    checking = true;
    try {
      const current = await mobileApi.plugins();
      const reason = pluginUpdate(loaded, current);
      if (reason && reason !== reported) {
        reported = reason;
        changed(reason);
      }
    } catch (error) {
      // 作品が閉じられたときは保存を勧めない。その他の一時的な競合は次のフォーカス時にも確認する。
      if ((error as { status?: number })?.status === 412) {
        reported = "folder";
        changed(reported);
      } else if (loaded.stamp && !reported) {
        reported = "plugins";
        changed(reported);
      }
    } finally {
      checking = false;
      if (again) { again = false; void check(); }
    }
  };
  channel.onmessage = (e: MessageEvent<{ event?: string; data?: string }>) => {
    if (e.data?.event === PLUGINS_CHANGED_EVENT && e.data.data === loaded.folderSession) void check();
  };
  window.addEventListener("focus", () => void check());
  window.addEventListener("pageshow", () => void check());
  navigator.serviceWorker?.addEventListener("controllerchange", () => void check());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void check(); });
  // 初期化の途中で届いた通知を取りこぼしていても、古い版のまま使い続けないよう案内する。
  if (loaded.stamp) void check();
}

export async function playerPlugins() {
  const loaded = await loadedPlugins();
  const stamp = loaded.active && loaded.stamp ? encodeURIComponent(loaded.stamp) : null;
  let stale = false;
  let css: HTMLLinkElement | undefined;
  watchPlugins(loaded, () => {
    if (stale) return;
    stale = true;
    css?.remove();
    // 読み込み済みの JS は画面を離れるまで残る。プレイ中の進行を自動で破棄しない。
    const notice = document.createElement("dialog");
    const text = document.createElement("p");
    text.textContent = tr("作品かプラグインが変わりました。前の内容で表示中です。", "The project or its plugins changed. This preview still uses the previous version.");
    const reload = document.createElement("button");
    reload.textContent = tr("プレビューを再読み込み", "Reload preview");
    reload.onclick = () => location.reload();
    notice.append(text, reload);
    document.body.append(notice);
    notice.show();
  });
  return {
    url: stamp ? `${MOBILE_API}/plugins/web.js?stamp=${stamp}` : null,
    installStylesheet() {
      if (stale || !stamp || !loaded.css) return;
      css = Object.assign(document.createElement("link"), { rel: "stylesheet", href: `${MOBILE_API}/plugins/bundle.css?stamp=${stamp}` });
      document.head.append(css);
    },
  };
}
