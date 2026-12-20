import { app, BrowserWindow, type WebContents } from "electron";
import { CrashLimit, goneReason, HANG_LIMIT_MS, isCleanExit } from "../shared/crash-limit.ts";
import { tr } from "../shared/i18n.ts";
import { ask, openLogFile } from "./dialogs.ts";
import { log } from "./log.ts";
import { flushStudio } from "./flush-studio.ts";

/**
 * レンダラプロセスのクラッシュ・フリーズおよびメインプロセス未捕捉例外の監視・復旧機構（main.ts から guardCrashes() で一括登録）。
 *
 * - レンダラ異常終了（render-process-gone）: ログに記録して自動リロードする。短時間に連続クラッシュした場合は無限ループを防ぐため自動リロードを停止してダイアログで通知する
 * - レンダラ応答停止（unresponsive）: ログに記録し、HANG_LIMIT_MS 経過しても復帰しなければ未保存データの flush を試みたうえでレンダラを強制再起動する
 * - メインプロセスの uncaughtException / unhandledRejection および GPU 等の子プロセス異常終了もログに記録する
 *
 * リロード時のデータ保全: Studio は打鍵停止から 1 秒ごとに自動保存し（直前世代は .liminalia/history/ に保持）、再読み込み後は直前のファイル・行へ復帰する。
 * 失われ得るのはクラッシュ直前 1 秒未満の未保存入力、メモリ上の Undo スタック、マージ解決途中の状態、および独自に未保存状態を持つプラグイン UI の入力分のみ。
 */

const limit = new CrashLimit();
let quitting = false;

function titleOf(contents: WebContents): string {
  const win = BrowserWindow.fromWebContents(contents);
  return (win && !win.isDestroyed() ? win.getTitle() : "") || contents.getURL() || `画面 ${contents.id}`;
}

function errorText(e: unknown): string {
  return e instanceof Error ? (e.stack ?? e.message) : String(e);
}

/** 異常終了した WebContents を自動リロードして復旧させる。連続クラッシュ上限に達した場合はユーザーへ通知して判断を仰ぐ。 */
async function recover(contents: WebContents, reason: string, exitCode: number): Promise<void> {
  const title = titleOf(contents);
  const { count, reload } = limit.record(contents.id, Date.now());
  log("アプリ", `画面の処理が止まりました（${goneReason(reason)}、終了コード ${exitCode}、${count} 回目）: ${title}`);
  // クローズ処理中のウィンドウやアプリ終了シーケンス中はリロードしない
  await new Promise((r) => setImmediate(r));
  if (quitting || contents.isDestroyed()) return;
  if (reload) {
    log("アプリ", `画面を開き直します: ${title}`);
    contents.reload();
    return;
  }
  log("アプリ", `画面が短い間に ${count} 回止まったので、自動で開き直すのをやめました: ${title}`);
  const win = BrowserWindow.fromWebContents(contents);
  const r = await ask({
    type: "error",
    title: tr("画面が続けて停止しました", "The window stopped repeatedly"),
    detail: tr(
      `「${title}」の画面が短い間に ${count} 回停止したため、自動での再読み込みを止めました。保存済みの内容はファイルに残っていますのでご安心ください。\n\nまず「開き直す」をお試しください。同じ問題が続く場合は、メニューの「ヘルプ → 問題を報告…」から報告するか、「ログを開く」で詳細を確認してください。`,
      `"${title}" stopped ${count} times in a short period, so automatic reload was paused. Don't worry, your saved changes are safely in your files.\n\nFirst try Reopen. If this keeps happening, use Help → Report a Problem… or open the log for details.`,
    ),
    buttons: [tr("開き直す", "Reopen"), tr("ログを開く", "Open Log"), tr("閉じる", "Close")],
    cancelId: 2,
    parent: win,
  });
  if (r === 1) await openLogFile();
  if (r === 0 && !contents.isDestroyed()) {
    limit.forget(contents.id);
    contents.reload();
  }
}

function watch(contents: WebContents): void {
  let hang: NodeJS.Timeout | null = null;
  const clearHang = () => {
    if (hang) clearTimeout(hang);
    hang = null;
  };
  contents.on("render-process-gone", (_e, details) => {
    clearHang();
    if (isCleanExit(details.reason)) return;
    void recover(contents, details.reason, details.exitCode).catch((e: unknown) => log("アプリ", `画面を開き直せません: ${errorText(e)}`));
  });
  contents.on("unresponsive", () => {
    if (hang || quitting) return;
    log("アプリ", `画面が応答しません: ${titleOf(contents)}`);
    hang = setTimeout(() => {
      hang = null;
      if (contents.isDestroyed() || quitting) return;
      log("アプリ", `画面が ${HANG_LIMIT_MS / 1000} 秒応答しないので、処理を止めて開き直します: ${titleOf(contents)}`);
      // 応答が復帰しつつある場合に備えて短時間の flush を試みてからレンダラを強制終了させる（完全にフリーズしている場合はタイムアウトで即座に進む）
      void flushStudio(contents, 3000).then((r) => {
        if (r.kind !== "ok") log("アプリ", `止める前の保存が済みません（${r.kind}）: ${titleOf(contents)}`);
        if (!contents.isDestroyed()) contents.forcefullyCrashRenderer();
      });
    }, HANG_LIMIT_MS);
  });
  contents.on("responsive", () => {
    if (!hang) return;
    clearHang();
    log("アプリ", `画面が応答するようになりました: ${titleOf(contents)}`);
  });
  contents.once("destroyed", () => {
    clearHang();
    limit.forget(contents.id);
  });
}

export function guardCrashes(): void {
  process.on("uncaughtException", (e) => log("アプリ", `処理されない例外: ${errorText(e)}`));
  process.on("unhandledRejection", (reason) => log("アプリ", `処理されない Promise の失敗: ${errorText(reason)}`));
  app.on("web-contents-created", (_e, contents) => watch(contents));
  app.on("child-process-gone", (_e, details) => {
    if (isCleanExit(details.reason)) return;
    log("アプリ", `${details.type} の処理が止まりました（${goneReason(details.reason)}、終了コード ${details.exitCode}${details.name ? `、${details.name}` : ""}）`);
  });
  app.on("will-quit", () => {
    quitting = true;
  });
}
