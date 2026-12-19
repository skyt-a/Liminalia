import { ORIGINS_META, type DevOrigins } from "../protocol.ts";

/**
 * ゲーム実行ページ（プレビュー・UI プレビュー・テストプレイ）の配信オリジン解決。
 * 開発サーバーはセキュリティ分離のため Studio とゲームを別ポートで配信する（`packages/cli` の `origin-split.ts`）。
 * ポート情報は Studio HTML の `<meta>`（`ORIGINS_META`）から読み取り、未設定時（LAN 共有やモバイル版）は同一オリジンを使用する。
 */

function readOrigins(): DevOrigins | null {
  if (typeof document === "undefined") return null;
  // LAN 共有スマホ接続（?lan=1、プロキシ中継経由）は別ポートへ直接接続できないため同一オリジンのままにする
  if (new URLSearchParams(location.search).get("lan") === "1") return null;
  const meta = document.querySelector<HTMLMetaElement>(`meta[name="${ORIGINS_META}"]`);
  if (!meta) return null;
  try {
    const v = JSON.parse(meta.content) as Partial<DevOrigins>;
    return Number.isInteger(v.game) && Number.isInteger(v.studio) && location.port === String(v.studio) ? { studio: v.studio!, game: v.game! } : null;
  } catch {
    // メタタグが存在しない・パースできない場合は同一オリジン動作とみなす
    return null;
  }
}

let cached: string | undefined;

/** ゲームページのオリジン文字列（例: `"http://127.0.0.1:20432"`）を返す。 */
export function gameOrigin(): string {
  if (cached !== undefined) return cached;
  const o = readOrigins();
  cached = o && typeof location !== "undefined" ? `${location.protocol}//${location.hostname}:${o.game}` : typeof location !== "undefined" ? location.origin : "";
  return cached;
}

/** ゲームページの完全 URL を生成する（`"/?studio=1"` のような相対パス＋クエリにゲームオリジンを付与）。 */
export function gameUrl(path: string): string {
  return /^https?:/i.test(path) ? path : `${gameOrigin()}${path.startsWith("/") ? path : `/${path}`}`;
}

/** `postMessage` イベントが期待するゲーム `iframe` / ウィンドウおよびゲームオリジンから送信されたものか検証する。 */
export function fromGame(e: MessageEvent, source: Window | null | undefined): boolean {
  return !!source && e.source === source && e.origin === gameOrigin();
}
