import "./theme.ts";
import { pinEditorSession } from "../hot.ts";
import * as lang from "@liminalia/lang";
import * as runtime from "@liminalia/runtime";
import * as sdk from "@liminalia/sdk";
import * as sdkStudio from "@liminalia/sdk/studio";
import { mountStudio, S } from "@liminalia/studio/client";
import * as studioPlugin from "@liminalia/studio/plugin";
import type { StudioPlugin } from "@liminalia/studio/plugin";
import { studioLoading } from "../../../studio/src/client/loading-screen.ts";
import { tr } from "../lang.ts";
import { PLUGINS_NEEDED_EVENT } from "../protocol.ts";
import { mobileApi } from "./api.ts";
import { MobileHost } from "./host.ts";
import { ensurePlugins } from "./plugins.ts";
import { loadedPlugins } from "./plugin-session.ts";

/** Studio 画面のエントリポイント。プロジェクトプラグインの実行に同意済みであれば Studio 拡張プラグインも読み込む。 */
(globalThis as unknown as { __LIM_MODULES__: unknown }).__LIM_MODULES__ = { "@liminalia/lang": lang, "@liminalia/runtime": runtime, "@liminalia/sdk": sdk, "@liminalia/sdk/studio": sdkStudio, "@liminalia/studio/plugin": studioPlugin };

const root = document.getElementById("studio");

// Service Worker が再起動されるとメモリ上のプラグインバンドルが消えるため（IndexedDB 非永続化）、要求イベントを受けたら再バンドルして送信する
(globalThis as unknown as { __LIMINALIA_HOT__: { on(event: string, fn: () => void): void } }).__LIMINALIA_HOT__.on(PLUGINS_NEEDED_EVENT, () => {
  ensurePlugins().catch((e: unknown) => console.error("Could not rebuild the project's plugins", e));
});

async function main(): Promise<void> {
  const loading = studioLoading(S.loading);
  const host = new MobileHost(loading);
  const stage = loading.querySelector(".studio-splash-stage");
  root?.replaceChildren(loading);
  // 紐付けのない画面を編集可能にしない。場所を推測せず、選択画面へ戻る手段を残す。
  let session: string;
  try {
    const editor = await mobileApi.editor();
    session = editor.folderSession;
    if (!session || !editor.draftScope) throw new Error("Missing folder session");
    host.draftScope = editor.draftScope;
  } catch {
    // 保存先を特定できないときは、本文を読まずに再選択を案内する。

    const note = document.createElement("p");
    note.textContent = tr("このタブの保存先を確認できませんでした。", "Could not verify the folder for this tab.");
    const choose = document.createElement("a");
    choose.href = "/app/?choose=1";
    choose.textContent = tr("フォルダを選び直す", "Choose a folder again");
    root?.replaceChildren(note, choose);
    return;
  }
  pinEditorSession(session);
  host.loadedPlugins = { folderSession: session, stamp: null, active: false, css: false };
  let plugins: StudioPlugin[] = [];
  try {
    await ensurePlugins((text) => {
      if (stage) stage.textContent = text;
    });
    const active = await loadedPlugins();
    if (active.folderSession !== session) throw new Error(tr("作品が切り替わりました", "The project changed"));
    host.loadedPlugins = active;
    if (active.active && active.stamp) {
      const url = `/__mobile/plugins/studio.js?stamp=${encodeURIComponent(active.stamp)}`;
      plugins = ((await import(/* @vite-ignore */ url)) as { studio: StudioPlugin[] }).studio;
    }
  } catch (e) {
    console.error(e);
  }
  // タッチ端末または狭い画面ではモバイル向けレイアウト、マウス操作かつ広い画面ではデスクトップと同じ3ペインレイアウトでマウントする
  const wide = matchMedia("(min-width: 900px) and (pointer: fine)").matches;
  if (stage) stage.textContent = tr("制作画面を開いています…", "Opening the workspace…");
  const casterUrl = `/__liminalia/cast?embed=1&folderSession=${encodeURIComponent(session)}`;
  mountStudio(root, { plugins, mobile: host, casterUrl, layout: wide ? "wide" : "touch" });
}

void main();
