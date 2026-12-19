import { CHROMIUM_MISSING_STATUS } from "../protocol.ts";
import { ApiError } from "./api.ts";
import { S } from "./strings.ts";

/**
 * 例外や API エラーをユーザー通知向けの分かりやすいメッセージへ整形する（生のスタックや HTTP ステータスはコンソールにのみ出力）。
 * - 開発サーバーが利用者向けの理由文を返した `4xx`（「〜はすでにあります」など）はそのまま表示する。
 * - サーバー内部エラー（`5xx`）・通信失敗・プログラム例外（`TypeError` など）は汎用メッセージへ言い換える。
 * - クライアント側で生成したユーザー向け `Error` や文字列はそのまま表示する。
 * - ヘッドレス Chromium 未導入エラー（スクリーンショット・パフォーマンス計測時の `CHROMIUM_MISSING_STATUS`）は導入手順付きの文言にする。
 */
/**
 * API 契約違反や内部プロトコルエラーか判定する（クライアント・サーバー間の内部不整合であり、ユーザーが対処できない生メッセージは画面に出さない）。
 * 日英両言語のエラー応答に対応する。
 */
function isProtocolError(status: number, message: string): boolean {
  const m = message.trim();
  if (status === 415) return true;
  if (status === 403) return /別のオリジン|another origin|ヘッダー|header/i.test(m);
  if (status === 404) {
    return /(?:^|\s)(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//.test(m) || /開発サーバー側の API|dev server routes/.test(m);
  }
  if (status === 400) {
    if (
      /送ってください$/.test(m) ||
      /を指定してください$/.test(m) ||
      /^[a-zA-Z0-9_.,、\sと]+が必要です$/.test(m) ||
      /^(?:JSON として読み込めません|dir の指定が正しくありません|設定のファイルとして扱えません:|変更履歴の ID として使えません:|ごみ箱の ID として使えません:)/.test(m) ||
      /(?:は\s*(?:オブジェクト|文字列(?:の配列)?|true か false)|の配列)\s*で指定します$/.test(m)
    ) {
      return true;
    }
    if (
      /^(?:Send |Specify )/.test(m) ||
      /^[a-zA-Z0-9_.,\s]+(?:and [a-zA-Z0-9_.]+ )?(?:is|are) required$/i.test(m) ||
      /^(?:Can't read it as JSON|dir is malformed|Not a settings file:|Not a usable (?:change history|trash) ID:)/.test(m) ||
      /\bmust be (?:an? (?:object|array|string)|true or false|strings)\b/.test(m)
    ) {
      return true;
    }
  }
  return false;
}

export function errorText(e: unknown): string {
  console.error(e);
  if (typeof e === "string") return e;
  if (e instanceof ApiError) {
    if (e.status === CHROMIUM_MISSING_STATUS) return S.errors.noChromium;
    if (e.status >= 500 || e.status === 0) return S.errors.server;
    if (isProtocolError(e.status, e.message)) return S.errors.unexpected;
    return e.message || S.errors.unexpected;
  }
  if (e instanceof TypeError && /fetch|network|load failed/i.test(e.message)) return S.errors.offline;
  if (e instanceof Error) return e.name === "Error" && e.message ? e.message : S.errors.unexpected;
  return S.errors.unexpected;
}
