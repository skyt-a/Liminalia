/** TyranoScript インポート元への設定書き戻しスタブ。ブラウザ版にはインポート元のローカルフォルダ参照がないため非対応とする。 */
export const TATIE_SETTINGS = "tatie-settings-unavailable";
export function writeTatieSettings(): never {
  throw new Error("ブラウザ版ではインポート元へ書き戻せません");
}
