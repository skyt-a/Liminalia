import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { STUDIO_TEST_PLAY, TEST_PLAY_COMMAND, TEST_PLAY_SEND, testPlayMessage, type TestPlayCommand } from "../shared/test-play.ts";
import { openProjects, type ProjectEntry } from "./projects.ts";
import { backgroundCheck } from "./window-state.ts";

/**
 * テストプレイウィンドウ（preload-test-play）からのメッセージを対応する Studio ウィンドウへ中継する IPC モジュール。
 * 送信元が開いているプロジェクトのテストプレイウィンドウであり、かつ開発サーバーのゲーム側オリジンと一致する場合のみ受け付ける。
 * 「このページをシナリオで開く」および「コメント一覧を Studio で開く」では Studio ウィンドウを前面化してから転送する（ウィンドウ破棄済みなら false）。
 * 逆方向（Studio → テストプレイの ACK・未解決コメント数通知）は studio-ipc.ts の testPlayReply が処理する。
 */
export function registerTestPlayIpc(): void {
  ipcMain.handle(TEST_PLAY_SEND, (event: IpcMainInvokeEvent, raw: unknown) => {
    const entry = openProjects().find((e) => e.player && !e.player.isDestroyed() && e.player.webContents === event.sender);
    // テストプレイ画面はゲーム側オリジン（Studio とは別ポート）で動作する
    const base = entry?.gameUrl ?? entry?.url;
    if (!entry || !base || !sameOrigin(event.senderFrame?.url ?? "", base)) throw new Error("テストプレイからの呼び出しではありません");
    const message = testPlayMessage(raw);
    if (!message) throw new Error("テストプレイの知らせの形ではありません");
    const win = entry.win;
    if (win.isDestroyed()) return false;
    // Studio ウィンドウを前面に出すのはユーザーが Studio 側へ移動する操作（エディタジャンプ、コメント一覧表示）のみとし、その場でのコメント投稿時はフォーカスを奪わない
    if ((message.type === "test-play-open" || message.type === "test-play-reviews") && !backgroundCheck) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    win.webContents.send(STUDIO_TEST_PLAY, message);
    return true;
  });
}

/** アプリメニューからの操作コマンド（「この場所から再読み込み」「このページをシナリオで開く」）をテストプレイウィンドウへ送信する（未起動時は何もしない）。 */
export function sendTestPlayCommand(entry: ProjectEntry, command: TestPlayCommand): void {
  const player = entry.player;
  if (!player || player.isDestroyed()) return;
  player.webContents.send(TEST_PLAY_COMMAND, command);
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    // URL としてパースできない文字列は不一致とみなす
    return false;
  }
}
