// @ts-check
// レンダラー（ゲーム画面）へデスクトップ版専用の IPC ブリッジ API のみを公開する（Node.js API は直接公開しない）。
const { contextBridge, ipcRenderer } = require("electron");
// アップデート設定の取得（liminalia.json の build.update が有効な場合のみオブジェクトが返る）
const updateConfig = ipcRenderer.sendSync("liminalia:update-enabled");
// ストア情報（Steam またはプロジェクトプラグインのストア）。購入確認 API を持つストアのみ store オブジェクトを公開する
const storeInfo = ipcRenderer.sendSync("liminalia:store-info");
// 初期ウィンドウ状態（前回の位置・サイズを復元したか、フルスクリーン状態か）
const windowInfo = ipcRenderer.sendSync("liminalia:window-info") || { restored: false, fullscreen: false };
// ウィンドウクローズ前フック（オートセーブ等の保存処理用）。完了後にメインプロセスへ応答する（セーブ書き込みは送信順に直列処理される）
/** @type {(() => unknown) | null} */
let beforeClose = null;
ipcRenderer.on("liminalia:before-close", async () => {
  try {
    if (beforeClose) await beforeClose();
  } catch {
    // クローズ前処理が失敗してもウィンドウ終了自体は妨げない
  }
  ipcRenderer.send("liminalia:close-ready");
});
contextBridge.exposeInMainWorld("liminaliaDesktop", {
  ...(storeInfo && storeInfo.purchases
    ? {
        store: {
          name: String(storeInfo.name),
          // ids は各ストアの商品 ID 配列（liminalia.json の build.store.products.<ストア名> の値）
          owned: (/** @type {unknown[]} */ ids) => ipcRenderer.invoke("liminalia:store-owned", (ids || []).map(String)),
          buy: (/** @type {unknown} */ id) => ipcRenderer.invoke("liminalia:store-buy", String(id)),
          restore: (/** @type {unknown[]} */ ids) => ipcRenderer.invoke("liminalia:store-restore", (ids || []).map(String)),
        },
      }
    : {}),
  ...(updateConfig
    ? {
        update: {
          startup: !!updateConfig.startup,
          // fresh が true の場合はマニフェストを再取得する（メニューからの手動確認用）。起動時の自動確認は1回だけフェッチする
          check: (/** @type {unknown} */ fresh) => ipcRenderer.invoke("liminalia:update-check", !!fresh),
          apply: (/** @type {unknown} */ what) => ipcRenderer.invoke("liminalia:update-apply", String(what)),
          onProgress: (/** @type {(p: unknown) => void} */ listener) => {
            ipcRenderer.on("liminalia:update-progress", (_event, p) => listener(p));
          },
          // クローズ前イベント（オートセーブ保存）を経由してからアプリを終了・再起動する
          relaunch: () => ipcRenderer.send("liminalia:relaunch"),
        },
      }
    : {}),
  platform: process.platform,
  // ストア側のコントローラー入力（Steam Input アクションにバインドされたゲームパッド操作やシステム画面操作）の押下・解放イベント
  onInputAction: (/** @type {(action: string, pressed: boolean) => void} */ listener) => {
    ipcRenderer.on("liminalia:input-action", (_event, action, pressed) => listener(String(action), !!pressed));
  },
  achievement: (/** @type {unknown} */ id) => ipcRenderer.send("liminalia:achievement", String(id)),
  // カウント型実績の進捗（現在値と目標値）を送信する
  achievementProgress: (/** @type {unknown} */ id, /** @type {unknown} */ value, /** @type {unknown} */ goal) => ipcRenderer.send("liminalia:achievement-progress", String(id), Number(value), Number(goal)),
  // 導入済みの追加コンテンツ・パッチ（パック）の ID 一覧を取得する
  packs: () => ipcRenderer.invoke("liminalia:packs"),
  // ファイルベースのセーブストレージ（保存先の saves/。Steam Auto-Cloud の同期対象）。書き込み・削除は完了後に結果（{ ok, code, message }）を返す
  storage: {
    deviceId: ipcRenderer.sendSync("liminalia:storage-device"),
    load: () => ipcRenderer.sendSync("liminalia:storage-load"),
    set: (/** @type {unknown} */ key, /** @type {unknown} */ value) => ipcRenderer.invoke("liminalia:storage-set", String(key), String(value)),
    remove: (/** @type {unknown} */ key) => ipcRenderer.invoke("liminalia:storage-remove", String(key)),
    replace: (/** @type {Record<string, string | null>} */ expected, /** @type {Record<string, string | null>} */ changes) =>
      ipcRenderer.invoke("liminalia:storage-replace", expected, changes),
  },
  // ストアのオーバーレイ仮想キーボードを開く（Steam Deck またはゲームパッド接続中のみ有効）
  gamepadText: async (/** @type {unknown} */ o) => {
    const pad = typeof navigator !== "undefined" && [...(navigator.getGamepads?.() ?? [])].some((g) => g && g.connected);
    if (!pad && !(await ipcRenderer.invoke("liminalia:steam-deck"))) return null;
    return ipcRenderer.invoke("liminalia:gamepad-text", o);
  },
  // ゲーム画面のスクリーンショットを撮影する（ピクチャフォルダ配下の <タイトル>/ に保存）
  screenshot: () => ipcRenderer.invoke("liminalia:screenshot"),
  // クラッシュ情報を logs/ に記録する
  crash: (/** @type {unknown} */ text) => ipcRenderer.send("liminalia:crash", String(text)),
  // ストアのステータステキスト（Steam Rich Presence 等）を更新する
  presence: (/** @type {unknown} */ text) => ipcRenderer.send("liminalia:presence", String(text)),
  // 体験版などの別アプリからセーブデータを引き継ぐ（liminalia.json の saves.carryFrom）
  carry: (/** @type {unknown} */ from) => ipcRenderer.invoke("liminalia:carry", from),
  // フルスクリーン状態の切り替え（Alt+Enter / F11 でも切り替え可能で、変化時は onFullscreen に通知される）
  setFullscreen: (/** @type {unknown} */ on) => ipcRenderer.send("liminalia:set-fullscreen", !!on),
  // 起動時点でフルスクリーン状態かどうか（ウィンドウ表示前に保存状態を復元した場合を含む）
  fullscreenAtStart: !!windowInfo.fullscreen,
  // ウィンドウの表示倍率を変更する（ゲーム論理解像度に対する倍率。0 は画面に合わせた初期サイズ）
  setWindowScale: (/** @type {unknown} */ scale) => ipcRenderer.send("liminalia:set-window-scale", Number(scale) || 0),
  // 前回保存したウィンドウ位置・サイズを復元して起動したかどうか（true の場合、起動時に設定側のウィンドウ倍率を再適用しない）
  windowRestored: !!windowInfo.restored,
  onFullscreen: (/** @type {(on: boolean) => void} */ listener) => {
    ipcRenderer.on("liminalia:fullscreen", (_event, on) => listener(!!on));
  },
  // ウィンドウの最小化・復元イベント（backgroundThrottling 無効時はページの visibilitychange が発火しないためメインプロセスから通知）
  onWindowVisible: (/** @type {(visible: boolean) => void} */ listener) => {
    ipcRenderer.on("liminalia:window-visible", (_event, visible) => listener(!!visible));
  },
  // 最小化時の描画・タイマースロットリングを切り替える（プレイヤー設定でバックグラウンド音声再生を有効にした場合は無効化する）
  setBackgroundThrottling: (/** @type {unknown} */ on) => ipcRenderer.send("liminalia:background-throttling", !!on),
  // ディスプレイのスリープ抑止を切り替える（オートモード中および動画再生中に使用）
  keepAwake: (/** @type {unknown} */ on) => ipcRenderer.send("liminalia:keep-awake", !!on),
  // 現在のプレイ言語をメインプロセスへ通知する（macOS メニューおよびネイティブダイアログの言語を同期するため）
  setLanguage: (/** @type {unknown} */ language) => ipcRenderer.send("liminalia:language", String(language || "")),
  // ウィンドウを閉じる前に実行するコールバックを登録する（完了または最大 2 秒のタイムアウトまでクローズを待機）
  onBeforeClose: (/** @type {() => unknown} */ listener) => {
    beforeClose = listener;
  },
});
