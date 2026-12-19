// @ts-check
/**
 * デスクトップ版ストア連携の共通インターフェース（main.cjs から参照）。
 * 実績解除、Rich Presence、仮想キーボード、DLC の所有確認・購入処理などをストア別のアダプタ実装へ委譲する。
 * Steam は組み込みアダプタ（steam.cjs）を使用し、それ以外のストア（GOG Galaxy、Epic Games Store 等）は
 * プロジェクトのプラグインモジュールから読み込む（liminalia.json の build.store.desktop.module。詳細は docs/distribution.md）。
 *
 * アダプタ実装（create() の戻り値）は以下のプロパティ・メソッドを任意で提供できる（未実装の項目は何もしない）:
 *   name                                  ストア識別名（build.store.products のストア別商品 ID マップのキー）
 *   achievement(id)                       @achieve の実績解除をストアへ送信する（id はゲーム内の実績 ID）
 *   achievementProgress(id, value, goal)  @achieve-progress の進捗値を送信する（goal は目標値。目標なしの場合は 0）
 *   presence(text)                        ステータステキスト（Rich Presence）を設定する（空文字でクリア）
 *   gamepadText(o)                        オーバーレイ仮想キーボードを表示し、入力文字列または null を返す
 *   isDeck()                              Steam Deck 等の物理キーボードを持たない携帯機環境かどうかを返す
 *   owned(ids)                            指定したストア商品 ID（DLC 等）のうち所有済みの ID 配列を返す
 *   buy(id)                               購入フローを開始する（戻り値: "purchased" | "pending" | "cancelled" | "failed" | "opened"。"opened" はストア画面を開いた状態）
 *   restore(ids)                          購入状態を同期・復元し、所有済みの商品 ID 配列を返す
 *   checkLicense()                        起動ライセンスを検証する（false の場合はエラーを表示してアプリを終了。DRM ラッパー検証用）
 *   packs()                               ストア経由で導入された追加パック（ワークショップ等）の一覧 [{ id, folder }] を返す
 *   input                                 コントローラー入力連携（Steam Input 等）。start(send) で監視を開始し、send(操作名, 押下状態) で通知する
 *   shutdown()                            アプリ終了時のクリーンアップ処理
 */
const path = require("node:path");

/**
 * game.json 内のストア関連設定（packages/cli の build.ts が生成）。steam は build.steam、store は build.store.desktop に対応。
 * @typedef {{ title: string, steam?: any, store?: { module: string, options?: unknown } }} StoreGame
 * @typedef {{ appDir?: string, log?: (m: string) => void, require?: (name: string) => any, version?: string }} StoreOptions
 * @typedef {{ start(send: (action: string, pressed: boolean) => void, every?: number): { stop(): void, poll(): void }, targets?: readonly string[] }} StoreInput
 * @typedef {{
 *   name: string, client?: any,
 *   achievement?(id: string): void, achievementProgress?(id: string, value: number, goal: number): void, presence?(text: string): void,
 *   gamepadText?(o: { description?: string, max?: number, text?: string } | null | undefined): Promise<string | null>, isDeck?(): boolean,
 *   owned?(ids: string[]): Promise<string[]>, buy?(id: string): Promise<string>, restore?(ids: string[]): Promise<string[]>,
 *   checkLicense?(): boolean | Promise<boolean>, licenseMessage?: string,
 *   packs?(): { id: string, folder: string }[], input?: StoreInput, shutdown?(): void,
 * }} Store
 */

/** @param {unknown} e */
const message = (e) => (e instanceof Error ? e.message : e && typeof e === "object" && "message" in e ? String(e.message) : String(e));

/**
 * game.json の設定に基づいてストアアダプタを初期化する（未設定または接続失敗時は null を返す）。
 * @param {StoreGame} game
 * @param {StoreOptions} [o]
 * @returns {Store | null}
 */
function createStore(game, o = {}) {
  const log = o.log || console.log;
  if (game.steam?.appId && game.steam.integration !== false) return require("./steam.cjs").steamStore(game, { ...o, log });
  if (game.store && game.store.module) return pluginStore(game, { ...o, log });
  return null;
}

/**
 * プロジェクトプラグインとして提供されたストアアダプタを読み込む（ビルド時に build.store.desktop.module が store/ 配下へ同梱される）。
 * @param {StoreGame} game
 * @param {StoreOptions & { log: (m: string) => void }} o
 * @returns {Store | null}
 */
function pluginStore(game, o) {
  const spec = game.store;
  if (!spec) return null;
  const file = path.join(o.appDir || __dirname, spec.module);
  try {
    const mod = require(file);
    const create = mod.create || (mod.default && mod.default.create);
    if (typeof create !== "function") throw new Error(`${spec.module} が create を書き出していません`);
    const impl = create({ game: { title: game.title, version: o.version || "" }, options: spec.options || {}, log: o.log, dir: path.dirname(file) });
    if (!impl) return null;
    const name = impl.name || mod.name || "plugin";
    o.log(`店（${name}）につなぎました`);
    return { ...impl, name };
  } catch (e) {
    o.log(`ストア連携モジュール（${spec.module}）を読み込めませんでした。ストア機能を使わずに続けます: ${message(e)}`);
    return null;
  }
}

module.exports = { createStore, pluginStore };
