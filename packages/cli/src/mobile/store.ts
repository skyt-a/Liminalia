/**
 * モバイル版のアプリ内課金ユーティリティ。Web プレイヤー側（packages/web の store.ts）は、
 * iOS では `window.webkit.messageHandlers.liminaliaStore`、Android では `window.LiminaliaStore.call` へ `{"id", "method", "product"}` の JSON を送り、
 * ネイティブ側（Swift / Java）は `window.__liminaliaStoreReply(id, result)` で応答する。
 * `method` は `owned`（購入済み Product ID 一覧）、`buy`（`purchased` / `pending` / `cancelled` / `failed`）、`restore`（復元後の購入済み Product ID 一覧）の 3 種。
 */

/** ビルド設定の商品定義マップから、指定ストア（`ios` / `android`）向けの Product ID 一覧を重複なしで抽出する。 */
export function mobileProductIds(products: Record<string, Record<string, string | number | undefined>> | undefined, store: "ios" | "android"): string[] {
  return [...new Set(Object.values(products ?? {}).map((p) => p[store]).filter((x): x is string => typeof x === "string" && x !== ""))];
}
