import { app } from "electron";
import { parseRecent, removeRecent, serializeRecent, touchRecent, type RecentProject } from "../shared/recent.ts";
import { log } from "./log.ts";
import { paths } from "./paths.ts";
import { readJsonFile, writeTextFile } from "./store.ts";

/** 最近使ったプロジェクト履歴（recent.json）の永続化管理。更新時は登録リスナーへ通知してメニューとスタート画面を更新する。 */

const listeners: (() => void)[] = [];

export function onRecentChange(listener: () => void): void {
  listeners.push(listener);
}

export function recentProjects(): RecentProject[] {
  return parseRecent(readJsonFile(paths.recentFile));
}

function save(list: RecentProject[]): void {
  try {
    writeTextFile(paths.recentFile, serializeRecent(list));
  } catch (e) {
    log("アプリ", `最近使ったプロジェクトを保存できませんでした: ${e instanceof Error ? e.message : String(e)}`);
  }
  for (const l of listeners) l();
}

export function addRecent(root: string, title: string): void {
  save(touchRecent(recentProjects(), { root, title, openedAt: new Date().toISOString() }));
  // macOS の Dock および Windows のジャンプリストの「最近使った項目」にも登録する
  app.addRecentDocument(root);
}

export function forgetRecent(root: string): void {
  save(removeRecent(recentProjects(), root));
}

export function clearRecent(): void {
  save([]);
  app.clearRecentDocuments();
}
