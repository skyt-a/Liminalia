import { TEST_PLAY_FROM_PLAY, TEST_PLAY_FROM_STUDIO, testPlayNotice, type TestPlayMessage } from "@liminalia/studio/protocol";

/**
 * テストプレイウィンドウと Studio ウィンドウ間の IPC チャンネル定数およびメッセージ検証ロジック（Electron 非依存）。
 * - テストプレイ → Studio: `preload-test-play` → `TEST_PLAY_SEND`（main/test-play-ipc.ts）→ `STUDIO_TEST_PLAY`（`preload-studio`）
 * - アプリメニュー → テストプレイ: `TEST_PLAY_COMMAND`（「この場所から再読み込み」「このページをシナリオで開く」）
 * - Studio → テストプレイ: `studio:testPlayReply`（main/studio-ipc.ts）→ `TEST_PLAY_REPLY`（ACK および未解決コメント件数のみ）
 */

/** テストプレイウィンドウから Studio へメッセージを送る invoke チャンネル（Studio ウィンドウが開いていれば true）。 */
export const TEST_PLAY_SEND = "test-play:send";
/** アプリメニューからテストプレイウィンドウへ操作コマンドを送る send チャンネル。 */
export const TEST_PLAY_COMMAND = "test-play:command";
/** メインプロセスから Studio ウィンドウへテストプレイ通知を転送する send チャンネル。 */
export const STUDIO_TEST_PLAY = "studio:test-play";

/** メインプロセスからテストプレイウィンドウへ Studio からの応答を転送する send チャンネル。 */
export const TEST_PLAY_REPLY = "test-play:reply";

const FROM_PLAY: readonly string[] = TEST_PLAY_FROM_PLAY;
const FROM_STUDIO: readonly string[] = TEST_PLAY_FROM_STUDIO;

/**
 * テストプレイ画面から受信したペイロードを検証する（不正な形式や逆方向のメッセージ種別は null として拒否）。
 * スキーマ検証にはブラウザ版中継（@liminalia/cli の origin-split.ts）と共通の `testPlayNotice` を使用し、`TEST_PLAY_FROM_PLAY` 種別のみ許可する。
 */
export function testPlayMessage(raw: unknown): TestPlayMessage | null {
  const m = testPlayNotice(raw);
  return m && FROM_PLAY.includes(m.type) ? m : null;
}

/** Studio からテストプレイウィンドウへ返す応答メッセージ（ACK と未解決コメント件数のみ、`TEST_PLAY_FROM_STUDIO` 種別）を検証する（不正時は null）。 */
export function testPlayReply(raw: unknown): TestPlayMessage | null {
  const m = testPlayNotice(raw);
  return m && FROM_STUDIO.includes(m.type) ? m : null;
}

/** アプリメニューからテストプレイウィンドウへ送信する操作コマンド種別。 */
export type TestPlayCommand = "reload" | "open";
