/** 英語の数値＋名詞フォーマット（1 のときは単数形、数値は 3 桁区切り）。 */
export const pl = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
/** 曜日の英語略称（0 = 日曜。定期実行の次回実行日時表示用）。 */
export const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** @liminalia/project が返す定型のプラグイン読み込み失敗理由の英訳マップ。 */
export const PLUGIN_REASONS: Record<string, string> = {
  パッケージが見つかりません: "package not found",
  フォルダがありません: "folder not found",
  "package.json がありません": "no package.json",
  "制限付きで開いているので、プラグインのコードを動かしません": "the project is open in restricted mode, so its plugin code doesn't run",
};
