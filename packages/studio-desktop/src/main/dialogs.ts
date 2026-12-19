import { BrowserWindow, dialog, shell } from "electron";
import { problemDetail, type Problem } from "../shared/messages.ts";
import { log, logFile } from "./log.ts";
import { tr } from "../shared/i18n.ts";

/** ネイティブ確認ダイアログを表示し、押されたボタンのインデックスを返す（対象ウィンドウがあれば親指定でモーダル／macOS シートとして表示）。 */
export async function ask(o: { type?: "info" | "warning" | "error" | "question"; title: string; detail: string; buttons: string[]; cancelId?: number; defaultId?: number; parent?: BrowserWindow | null }): Promise<number> {
  const parent = o.parent ?? BrowserWindow.getFocusedWindow();
  const options = {
    type: o.type ?? "info",
    message: o.title,
    detail: o.detail,
    buttons: o.buttons,
    defaultId: o.defaultId ?? 0,
    cancelId: o.cancelId ?? o.buttons.length - 1,
    noLink: true,
  };
  const r = parent && !parent.isDestroyed() ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return r.response;
}

/** エラーや警告の内容と対処方法を表示するダイアログ（「ログを開く」ボタン付き）。 */
export async function showProblem(p: Problem, o: { parent?: BrowserWindow | null; warning?: boolean } = {}): Promise<void> {
  log("アプリ", `${p.title}: ${p.message.replace(/\n/g, " / ")}`);
  const buttons = [tr("閉じる", "Close"), tr("ログを開く", "Open Log")];
  const r = await ask({ type: o.warning ? "warning" : "error", title: p.title, detail: problemDetail(p), buttons, cancelId: 0, parent: o.parent ?? null });
  if (r === 1) await openLogFile();
}

export async function openLogFile(): Promise<void> {
  const file = logFile();
  if (!file) return;
  const error = await shell.openPath(file);
  // 関連付けられた既定アプリがない等の理由で直接開けなかった場合は、ファイルマネージャーで該当ファイルを表示する
  if (error) shell.showItemInFolder(file);
}
