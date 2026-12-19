/**
 * Service Worker が返す HTML レスポンス（固定 HTML シェル、フォールバック画面など）に付与するセキュリティヘッダー。
 * 静的配信用の _headers ファイルは Service Worker が生成するレスポンスには適用されないため、応答直前にここで付与する。
 * - iframe 埋め込みは同一オリジンのみ許可（Studio 自身がプレイヤーと立ち絵の位置調整画面を iframe 表示するため 'none' にはしない）
 * - script-src はヘッダー側では付与しない（ページごとの <meta> CSP、または同意済みプラグインの new Function / esbuild-wasm 実行と競合させないため）
 */
const DOCUMENT_HEADERS: [string, string][] = [
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "same-origin"],
  ["X-Frame-Options", "SAMEORIGIN"],
];
const FRAME_ANCESTORS = "frame-ancestors 'self'";

/** HTML レスポンスであれば不足しているセキュリティヘッダーを追加した新しい Response を返す（既存ヘッダーは上書きせず、非 HTML はそのまま返す）。 */
export function withDocumentHeaders(response: Response): Response {
  if (response.type === "opaque" || response.type === "opaqueredirect" || response.status < 200 || response.status > 599) return response;
  if (!/^text\/html\b/i.test(response.headers.get("Content-Type") ?? "")) return response;
  const headers = new Headers(response.headers);
  let changed = false;
  for (const [name, value] of DOCUMENT_HEADERS) {
    if (headers.has(name)) continue;
    headers.set(name, value);
    changed = true;
  }
  if (!/frame-ancestors/i.test(headers.get("Content-Security-Policy") ?? "")) {
    // 既存の CSP ヘッダーがある場合は別ポリシーとして追記する（ブラウザは複数ポリシーの積集合を強制する）
    headers.append("Content-Security-Policy", FRAME_ANCESTORS);
    changed = true;
  }
  // Cache Storage や fetch 由来の Response ヘッダーはイミュータブルなため、新しい Response インスタンスを生成する
  return changed ? new Response(response.body, { status: response.status, statusText: response.statusText, headers }) : response;
}
