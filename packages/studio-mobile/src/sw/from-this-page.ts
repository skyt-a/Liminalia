/** ページ遷移またはドキュメント埋め込み（iframe / object 等）としてのリクエストかを判定する。 */
const DOCUMENT_DESTINATIONS = new Set(["document", "iframe", "frame", "embed", "object"]);
const isNavigation = (request: Request) => request.mode === "navigate" || DOCUMENT_DESTINATIONS.has(request.destination);

/**
 * /__mobile/ へのリクエストが同一オリジンのページ内スクリプトから発行されたものかを検証する。
 * ナビゲーションリクエスト（外部サイトのフォーム POST、リンク遷移、iframe 読み込み）はすべて拒否し、
 * Sec-Fetch-Site ヘッダーが存在する場合は same-origin のみを許可する（非対応ブラウザでは非ナビゲーションであることのみ確認）。
 */
export function fromThisPage(request: Request): boolean {
  if (isNavigation(request)) return false;
  const site = request.headers.get("Sec-Fetch-Site");
  return site === null || site === "same-origin";
}

/**
 * Studio 画面が同一オリジンからのナビゲーション（ダウンロードリンク）として直接開く Studio API パス一覧。これ以外の API パスへのナビゲーションは拒否する。
 *   - assets/requests.csv: アセット発注リスト CSV 出力（assets-view.tsx、Content-Disposition 付き）
 *   - shots/file: 保存済みスクリーンショットのダウンロード（stage-actions.ts）
 *   - reviews/recording: レビューコメント添付のプレイ録画取得（panes/review.tsx）
 * なお /__liminalia/api/（立ち絵の位置調整 API）にはナビゲーションで開くエンドポイントは存在しない。
 */
const NAVIGABLE_STUDIO_API = new Set([
  "/__liminalia/studio/api/assets/requests.csv",
  "/__liminalia/studio/api/shots/file",
  "/__liminalia/studio/api/reviews/recording",
]);

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    // referrer が空または不正な URL の場合は同一オリジンとみなさず拒否する
    return false;
  }
}

/**
 * Studio API（/__liminalia/studio/api/ および /__liminalia/api/）へのリクエストを内部の開発サーバーへ通してよいか判定する。
 * 外部サイトからの GET ナビゲーションには Origin も Sec-Fetch-Site も付与されない場合があり、内部サーバー側の同一オリジン検査を素通りし得る（監査 W-7）。
 * そのためナビゲーションリクエストは上記の許可パスへの GET かつ referrer が同一オリジンの場合のみ許可し、非ナビゲーション（fetch 等）は通常どおり通す。
 */
export function studioApiRequestAllowed(request: Request): boolean {
  if (!isNavigation(request)) return true;
  const url = new URL(request.url);
  return request.method === "GET" && NAVIGABLE_STUDIO_API.has(url.pathname) && sameOrigin(request.referrer, url.origin);
}
