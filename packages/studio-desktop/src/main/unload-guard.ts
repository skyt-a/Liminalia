import { BrowserWindow, dialog, type MessageBoxSyncOptions, type WebContents } from "electron";
import { tr } from "../shared/i18n.ts";
import { log } from "./log.ts";

/**
 * Studio 画面の beforeunload キャンセル時の確認ダイアログ制御。
 * Studio は未保存・保存失敗・競合中の変更がある場合に beforeunload で遷移を抑止するが、Electron の既定動作では何も表示せず無言でクローズやリロードが中止される。
 * そのため will-prevent-unload を捕捉してネイティブ確認ダイアログを表示し、「保存せずに続ける」が選ばれた場合は e.preventDefault() でアンロードを続行させる。
 * 既に requestClose 側のクローズ前保存確認でユーザーが続行を選択済み（decided() === true）の場合は二重確認せずそのまま通過させる。
 */
export function confirmUnload(contents: WebContents, decided: () => boolean): void {
  contents.on("will-prevent-unload", (e) => {
    if (decided()) {
      e.preventDefault();
      return;
    }
    const options: MessageBoxSyncOptions = {
      type: "warning",
      message: tr("保存が完了していない変更があります", "Some changes aren't saved yet"),
      detail: tr("このまま続けると、保存していない変更は失われます。", "If you continue, the unsaved changes will be lost."),
      buttons: [tr("キャンセル", "Cancel"), tr("保存せずに続ける", "Continue Without Saving")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const win = BrowserWindow.fromWebContents(contents);
    const choice = win && !win.isDestroyed() ? dialog.showMessageBoxSync(win, options) : dialog.showMessageBoxSync(options);
    log("アプリ", `保存していない変更があるページを離れる確かめ: ${choice === 1 ? "続ける" : "キャンセル"}`);
    if (choice === 1) e.preventDefault();
  });
}
