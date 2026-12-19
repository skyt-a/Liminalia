/**
 * Studio プラグイン API のバージョン番号。API 追加時にインクリメントする（プラグイン側は ctx.apiVersion で利用可否を判定できる）。
 * クライアント側（./studio）と開発サーバー側（./studio-server）の両方の ctx.apiVersion にこの値が渡される。
 * - 1: 初期 API（ctx.apiVersion 未定義）
 * - 2: クライアント側の dataDocument・assetField・askConfirm・askText、開発サーバー側の cast・speakers・assets・scripts・parse
 * - 3: クライアント側の ctx.language（UI 表示言語）と、画面・ペイン・アクションの titleEn（英語表示名）
 * - 4: クライアント側の suggestAssets（シナリオ補完への文脈に応じた素材候補の追加）
 * - 5: クライアント側の Splitter クラスを関数 splitter に変更（`new Splitter(…)` も従来どおり mount 外で利用可能）。
 *   splitter と assetField は Studio のリアクティブルート内（画面・ペインのオーナー配下）で生成する（mount 外で生成する場合は ctx を渡す）
 * - 6: 開発サーバー側の agents（ローカルに導入済みの AI エージェント連携）
 * - 7: プラグインの assetActions（素材画面・キャラクター画面へのアクションボタン追加）と、クライアント側の ctx.openView（プラグイン画面への遷移）
 */
// 定義元はプラグイン SDK（@liminalia/sdk/studio）
export { STUDIO_PLUGIN_API_VERSION } from "@liminalia/sdk/studio";
