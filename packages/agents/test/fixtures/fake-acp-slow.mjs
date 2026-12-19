// 起動遅延テスト用のモック ACP エージェント。通常の fake-acp.mjs と同じ動作だが、初回応答まで
// LIMINALIA_FAKE_START_MS（デフォルト 5000ms）待機する。待機中に標準入力へ届いたリクエストはバッファされ、ロード完了後に処理される。
const ms = Number(process.env.LIMINALIA_FAKE_START_MS ?? 5000);
await new Promise((resolve) => setTimeout(resolve, ms));
await import("./fake-acp.mjs");
