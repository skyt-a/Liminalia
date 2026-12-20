// @ts-check
/**
 * エクスポートされたデスクトップ版のエントリポイント（Electron メインプロセス）。
 *
 * 基本動作（TyranoBuilder 出力互換の仕様）:
 * - ゲームの論理画面サイズでウィンドウを開く。リサイズ可否はビルド設定に従い、フルスクリーン切り替えはゲーム内メニューまたはショートカットで行う
 * - 開発者ツールは無効化し、Windows / Linux ではメニューバーを非表示にする
 *
 * 拡張・改善仕様:
 * - アセットおよびシナリオは独自スキーム（liminalia://）で配信し、file:// 特有の ES モジュール制約やパス解決の問題を回避する
 * - リサイズ時もアスペクト比を維持する。macOS では標準アプリケーションメニュー（終了、編集、フルスクリーン、最小化）を設定し、ウィンドウを閉じた時点でアプリを終了する。
 *   メニューおよびネイティブダイアログの言語はプレイ言語（レンダラーからの通知値。未通知時またはプロジェクトで言語未指定の場合は OS ロケール）に追従する
 * - ウィンドウの位置、サイズ、ディスプレイ、フルスクリーン状態を保存し、次回起動時はウィンドウ表示前に復元する（window-state.cjs）
 * - セーブデータの既定保存先は OS 標準のユーザーデータディレクトリ配下の saves/（Windows: %APPDATA%\<タイトル>、macOS: ~/Library/Application Support/<タイトル>、Linux: ~/.config/<タイトル>）。
 *   game.json の saves（liminalia.json の saves.location）が "portable" の場合は実行ファイル横の savedata（macOS は .app 横の "<タイトル> savedata"）にセーブファイルを直接配置し、
 *   Electron の内部データ（キャッシュ、追加パック、ログ等）はその配下の system/ にまとめる（OS 標準ディレクトリには何も作成しない）。
 *   Program Files 等の書き込み不可ディレクトリに配置されている場合は OS 標準ディレクトリへフォールバックする。また、旧バージョンの既定保存先（Windows / Linux の実行ファイル横）にセーブデータがある場合は初回起動時に自動移行する
 * - セーブ書き込み失敗時は短い待機を挟んでリトライし、それでも失敗した場合はレンダラーへエラーを返す（saves.cjs）
 * - 高性能 GPU を優先指定する（ノート PC 等で省電力 GPU が選ばれるのを防ぐ）。game.json の gpu が "default" の場合は OS の自動選択に委ねる
 * - 多重起動を防止し、2つ目のプロセス起動時は既存ウィンドウを前面に出して即終了する
 * - レンダラープロセスがクラッシュした際はログを記録して再読み込みする。短時間に連続クラッシュした場合は再読み込みを停止してダイアログで通知し、次回起動時から GPU アクセラレーションを無効化する（recovery.cjs）
 * - オートモード中および動画再生中はディスプレイのスリープを抑止する
 *
 * ストア連携:
 * - Steam 連携有効時は起動時に Steam API を初期化し、ゲームの @achieve コマンドを Steam 実績に反映する（ビルド時に steamworks.js を同梱）。
 *   Steam クライアント未起動等で接続できない場合も実績送信をスキップしてそのままプレイ可能にする。
 * - store（build.store.desktop）設定がある場合は、プロジェクトプラグインのストアアダプタ（GOG Galaxy 等）を読み込む（store.cjs）。
 *
 * アップデート:
 * - game.json に update（liminalia.json の build.update）設定がある場合、更新マニフェストを取得して本体および追加パックの更新を確認する。
 *   追加パックは userData/packs/ に展開して再起動で反映する。本体更新は Windows ではインストーラーを起動し、macOS（zip）と Linux（tar.gz）では隣に展開・検証したうえで自己入れ替えスクリプトにより再起動する（app-swap.cjs）。
 *   対象 OS のアーカイブが無い場合は配布ページをブラウザで開く（update.cjs）。
 * - 再起動および終了時はクローズ前イベントを経由し、レンダラー側のオートセーブ完了を待ってから終了する。
 *
 * Linux のサンドボックス制約対応:
 * - chrome-sandbox の権限不足やユーザー名前空間の制限でサンドボックスを利用できない環境では --no-sandbox 引数付きで起動でき、再起動や本体入れ替え後の再起動にも同引数を引き継ぐ。
 *
 * 自動スモークテスト:
 * - 環境変数 LIMINALIA_SMOKE=<出力PNGパス> 指定時は、タイトル画面の表示を確認してスクリーンショットを保存し、自動終了する。
 */
const { app, BrowserWindow, dialog, ipcMain, Menu, net, powerSaveBlocker, protocol, screen, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pathToFileURL } = require("node:url");
const update = require("./update.cjs");
const appSwap = require("./app-swap.cjs");
const { createStore } = require("./store.cjs");
const saves = require("./saves.cjs");
const recovery = require("./recovery.cjs");
const windowState = require("./window-state.cjs");
const menus = require("./menu.cjs");

/**
 * ビルド時に生成される game.json の型定義（packages/cli の build.ts）。
 * @typedef {{
 *   title: string, id: string, width: number, height: number, resizable?: boolean,
 *   saves?: "user" | "portable", carryFrom?: Record<string, string>, encrypt?: string, gpu?: "default", fullscreen?: false,
 *   steam?: { appId: number } & Record<string, unknown>, update?: { url: string, publicKey?: string | string[], startup?: boolean } & Record<string, unknown>,
 *   store?: { module: string, options?: unknown },
 * }} GameConfig
 */

/** @type {GameConfig} */
const game = JSON.parse(fs.readFileSync(path.join(__dirname, "game.json"), "utf8"));
const webRoot = path.join(__dirname, "web");
// アセットはビルド時に resources 配下へ配置される（アセット保護が有効な場合は assets.asar）
const assetsRoot = [path.join(process.resourcesPath, "assets.asar"), path.join(process.resourcesPath, "assets"), path.join(webRoot, "assets")].find((p) => fs.existsSync(p));
const smoke = process.env.LIMINALIA_SMOKE;
/** ファイル名に使用できない記号をアンダースコアに置換したタイトル文字列。 */
const safeTitle = game.title.replace(/[\\/:*?"<>|]/g, "_");

/** @param {unknown} e */
const message = (e) => (e instanceof Error ? e.message : String(e));
/** レンダラーから通知されたプレイ言語（プロジェクト側で未指定の場合は空文字）。メニューとネイティブダイアログの文言選択に使用する。 */
let language = "";

protocol.registerSchemesAsPrivileged([
  { scheme: "liminalia", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

// ---- セーブデータの保存先 ----

/** ポータブルモード用のセーブディレクトリ（saves === "portable" かつ書き込み可能な場合）。OS 標準の保存先を使う場合は null。 */
/** @type {string | null} */
let portableDir = null;
/** ポータブルモード時の保存先候補パス。macOS は <名前>.app/Contents/MacOS/<実行ファイル> 構造のため、.app バンドルと同じ階層に "<タイトル> savedata" として配置する。 */
const exeDir = path.dirname(process.execPath);
const portableCandidate = process.platform === "darwin" ? path.join(path.resolve(exeDir, "../../.."), `${safeTitle} savedata`) : path.join(exeDir, "savedata");

/** セーブ保存先を実行ファイル横のポータブルディレクトリに切り替える（app ready 前に実行）。書き込み不可の場合は OS 標準ディレクトリのままとする。 */
function usePortableSaves() {
  try {
    fs.mkdirSync(portableCandidate, { recursive: true });
    fs.accessSync(portableCandidate, fs.constants.W_OK);
    // セーブファイルはポータブルディレクトリ直下に置き、Electron の userData は配下の system/ に分離する
    app.setPath("userData", path.join(portableCandidate, "system"));
    portableDir = portableCandidate;
  } catch (e) {
    console.log(`セーブを ${portableCandidate} に置けないので、標準の場所に置きます: ${message(e)}`);
  }
}
if (game.saves === "portable") usePortableSaves();

/** プロジェクト固有のストレージキー接頭辞（ポータブル保存時はファイル名から除去する）。 */
const keyPrefix = `liminalia:${game.id}:`;
/** セーブファイルの保存先ディレクトリ（通常は userData/saves/ で Steam Auto-Cloud の同期対象、ポータブル時はポータブルディレクトリ直下）。 */
function savesDir() {
  return portableDir ?? path.join(app.getPath("userData"), "saves");
}
/** セーブファイル名から省略するキー接頭辞（ポータブル保存時のみ有効）。 */
function savesPrefix() {
  return portableDir && game.id ? keyPrefix : null;
}
/** クラッシュログの保存先ディレクトリ。 */
const logsDir = () => path.join(app.getPath("userData"), "logs");

/**
 * 旧バージョンの既定保存先（Windows / Linux の実行ファイル横 savedata/）にあるセーブデータと追加パック（savedata/system/packs）を、
 * OS 標準の userData 配下へ初回起動時に一度だけコピーする（移行元のファイルは削除しない）。
 */
function carryOldDefaultSaves() {
  if (game.saves !== undefined || process.platform === "darwin" || portableDir) return;
  const mark = path.join(app.getPath("userData"), "saves-carried.json");
  if (fs.existsSync(mark) || !fs.existsSync(portableCandidate)) return;
  try {
    const n = saves.carrySaves({ dir: portableCandidate, prefix: game.id ? keyPrefix : null }, { dir: savesDir(), prefix: null });
    const oldPacks = path.join(portableCandidate, "system", "packs");
    const packs = path.join(app.getPath("userData"), "packs");
    if (n > 0 && fs.existsSync(oldPacks) && !fs.existsSync(packs)) fs.cpSync(oldPacks, packs, { recursive: true });
    fs.mkdirSync(path.dirname(mark), { recursive: true });
    fs.writeFileSync(mark, JSON.stringify({ from: portableCandidate, files: n, date: new Date().toISOString() }));
    if (n > 0) console.log(`以前のバージョンのセーブ（${portableCandidate}）を ${savesDir()} にコピーしました（${n} 件）`);
  } catch (e) {
    console.log(`以前のバージョンのセーブ（${portableCandidate}）をコピーできませんでした: ${message(e)}`);
  }
}

// ---- メインプロセスの例外処理と GPU フォールバック ----

/** @type {BrowserWindow | null} */
let win = null;

/**
 * メインプロセスの未捕捉例外および unhandledRejection をクラッシュログに記録する。
 * ウィンドウ生成前の未捕捉例外はエラーダイアログを表示して即終了し、バックグラウンドにゾンビプロセスが残るのを防ぐ。ウィンドウ表示後はプロセスを継続する。
 * @param {string} kind
 * @param {unknown} error
 */
function mainError(kind, error) {
  const e = error instanceof Error ? error : new Error(String(error));
  console.error(`${kind}: ${e.stack || e.message}`);
  recovery.writeCrashLog(logsDir(), JSON.stringify({ message: `${kind}: ${e.message}`, stack: e.stack ?? "", process: "main", version: app.getVersion(), date: new Date().toISOString() }, null, 2));
  if (kind === "uncaughtException" && !win) fatal();
}
/** 起動失敗ダイアログを表示してプロセスを異常終了する（詳細エラーは mainError でログに記録済み）。 */
function fatal() {
  if (!smoke) dialog.showErrorBox(game.title, menus.texts(textLanguage()).startFailed);
  app.exit(1);
}
process.on("uncaughtException", (e) => mainError("uncaughtException", e));
process.on("unhandledRejection", (e) => mainError("unhandledRejection", e));

/** GPU 無効化フラグファイルのパス（レンダラーが連続クラッシュした際に作成され、アプリのバージョンが変わるまで有効）。 */
const gpuFile = () => path.join(app.getPath("userData"), "gpu.json");
const gpuOff = !smoke && recovery.gpuOff(gpuFile(), app.getVersion());
if (gpuOff) {
  app.disableHardwareAcceleration();
  console.log(`前に画面のプロセスが続けて止まったため、GPU を使わずに表示します（${gpuFile()} を消すと使い直します）`);
} else if (game.gpu !== "default") app.commandLine.appendSwitch("force_high_performance_gpu");
if (process.platform === "linux" && (app.commandLine.hasSwitch("no-sandbox") || process.env.ELECTRON_DISABLE_SANDBOX)) console.log("sandbox を使わずに起動しました（--no-sandbox）");

// 多重起動時は既存インスタンスのウィンドウを前面に出して（second-instance）即終了し、ストア初期化やウィンドウ生成を行わない
if (!smoke && !app.requestSingleInstanceLock()) {
  app.exit(0);
  // @ts-expect-error 多重起動時はここでモジュール評価を打ち切る（CommonJS ラッパー関数内のため実行時は return 可能だが、TypeScript の型検査ではトップレベル return 扱いになる）
  return;
}
carryOldDefaultSaves();

/**
 * ストア連携アダプタ（Steam、またはプロジェクトプラグイン経由の GOG Galaxy 等。未接続時は null。store.cjs）。
 * Steam オーバーレイ用のコマンドラインスイッチ設定を含むため、app ready 前に初期化する。
 */
const store = createStore(game, { appDir: __dirname, version: app.getVersion() });

/** ゲーム内の実績解除（@achieve の ID）をストア側に送信する。Steam で ID が異なる場合は build.steam.achievements でマッピングする。 */
ipcMain.on("liminalia:achievement", (_event, id) => {
  if (store && store.achievement) store.achievement(String(id));
});

/** カウント型実績の進捗（@achieve-progress）を送信する。Steam では build.steam.stats で紐付けた統計値を更新する。 */
ipcMain.on("liminalia:achievement-progress", (_event, id, value, goal) => {
  if (store && store.achievementProgress) store.achievementProgress(String(id), Number(value), Number(goal));
});

/** 接続中のストア名と購入確認 API の有無を返す（preload 側で公開するブリッジ API の構成に使用）。 */
ipcMain.on("liminalia:store-info", (event) => {
  event.returnValue = store ? { name: store.name, purchases: typeof store.owned === "function" } : null;
});
ipcMain.handle("liminalia:store-owned", async (_event, ids) => (store && store.owned ? store.owned((ids || []).map(String)) : []));
ipcMain.handle("liminalia:store-buy", async (_event, id) => (store && store.buy ? store.buy(String(id)) : "failed"));
ipcMain.handle("liminalia:store-restore", async (_event, ids) => (store && store.restore ? store.restore((ids || []).map(String)) : store && store.owned ? store.owned((ids || []).map(String)) : []));

// ---- 暗号化アセットとシナリオの配信（build.encrypt） ----

const assetKey = game.encrypt ? Buffer.from(game.encrypt, "base64") : null;
// アセット用の MIME タイプ定義（packages/lang/src/media.ts の MEDIA_TYPES と同期すること）
/** @type {Record<string, string>} */
const MIME = { ".lim": "text/plain; charset=utf-8", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml", ".avif": "image/avif", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".aac": "audio/aac", ".opus": "audio/ogg", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".ogv": "video/ogg", ".vtt": "text/vtt", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".eot": "application/vnd.ms-fontobject", ".frag": "text/plain; charset=utf-8", ".glsl": "text/plain; charset=utf-8", ".moc3": "application/octet-stream", ".skel": "application/octet-stream", ".atlas": "text/plain; charset=utf-8", ".js": "text/javascript" };
const { byteRange, unsatisfiable, encryptedReader } = require("./asset-stream.cjs");
const readAsset = encryptedReader(assetKey);

/** @param {string} file @param {Request} request */
function serveEncrypted(file, request) {
  return readAsset(file, request, MIME[path.extname(file).toLowerCase()] || "application/octet-stream");
}

/**
 * 非暗号化ファイルを配信する。Range ヘッダーがある場合は対象範囲のみをストリームで読み込んで 206 で返す
 * （長尺 BGM 等をメモリに全展開せずストリーミング再生するため。net.fetch の file:// は Range 非対応）。
 * Range 指定がない場合は従来どおり file:// 経由で返す。
 * @param {string} file
 * @param {Request} request
 * @returns {Response | Promise<Response>}
 */
function serveFile(file, request) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    // ファイルが存在しない場合は 404 を返す
    return new Response("Not Found", { status: 404 });
  }
  if (!stat.isFile()) return new Response("Not Found", { status: 404 });
  const header = request.headers.get("range");
  if (!header) return net.fetch(pathToFileURL(file).toString());
  const size = stat.size;
  const range = byteRange(header, size);
  if (range === "bad") return unsatisfiable(size);
  if (!range) return net.fetch(pathToFileURL(file).toString());
  const [start, end] = range;
  let body;
  try {
    body = /** @type {ReadableStream} */ (Readable.toWeb(fs.createReadStream(file, { start, end })));
  } catch {
    return net.fetch(pathToFileURL(file).toString());
  }
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  return new Response(body, { status: 206, headers: { "content-type": type, "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes", "content-length": String(end - start + 1) } });
}

/** SVG レスポンスに付与する CSP ヘッダー（直接ドキュメントとして開かれても内部スクリプトを実行させない。開発サーバーの vite.config.ts やモバイル版 Service Worker と同一方針）。 */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/**
 * SVG ファイルのレスポンスにスクリプト実行抑止用の CSP ヘッダーを付与する（それ以外の拡張子はそのまま返す。<img> 読み込みの描画には影響しない）。
 * @param {string} file
 * @param {Response | Promise<Response>} response
 * @returns {Response | Promise<Response>}
 */
function withSvgPolicy(file, response) {
  if (path.extname(file).toLowerCase() !== ".svg") return response;
  return Promise.resolve(response).then((r) => {
    const headers = new Headers(r.headers);
    headers.set("content-security-policy", SVG_CSP);
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
  });
}

// ---- 追加コンテンツ・パッチ（パック） ----

/**
 * 外部追加パックの探索ディレクトリ一覧（先頭ほど優先度が高い）:
 * 1. userData/packs/（アップデータで導入したパック。署名済みアプリバンドル内は書き換え不可な場合があるため）
 * 2. resources/packs/（Steam DLC デポ等で後から配置されたパック）
 * ビルド同梱パック（web/packs）は上記いずれにも存在しない場合のみ使用される。
 */
function packRoots() {
  return [path.join(app.getPath("userData"), "packs"), path.join(process.resourcesPath, "packs")];
}

/** 検出された外部パックのマップ（パック ID → ディレクトリパス）。起動時に一度だけ走査し、更新時は再起動して反映する。 */
/** @type {Map<string, string>} */
let packFolders = new Map();

function findPacks() {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const root of packRoots()) {
    if (!fs.existsSync(root)) continue;
    for (const d of fs.readdirSync(root)) {
      if (d.startsWith(".") || out.has(d) || !fs.existsSync(path.join(root, d, "pack.json"))) continue;
      out.set(d, path.join(root, d));
    }
  }
  // ストア経由の追加パック（Steam ワークショップのサブスクライブ項目など）。同一 ID がある場合は公式配置（上記ディレクトリ）を優先する
  if (store && store.packs) {
    try {
      for (const p of store.packs()) if (!out.has(p.id)) out.set(p.id, p.folder);
    } catch (e) {
      console.log(`店の追加の中身を読めませんでした: ${message(e)}`);
    }
  }
  return out;
}

/** ビルド同梱パックの ID 一覧（web/packs/index.json）を読み込む。 */
function builtInPacks() {
  try {
    return /** @type {unknown[]} */ (JSON.parse(fs.readFileSync(path.join(webRoot, "packs", "index.json"), "utf8"))).map(String);
  } catch {
    return [];
  }
}

/** 導入済みパックのバージョン一覧（ID → pack.json の version）を返す。アップデートの差分判定に使用する。 */
function installedPackVersions() {
  /** @type {Record<string, string>} */
  const out = {};
  for (const id of builtInPacks()) {
    try {
      out[id] = String(JSON.parse(fs.readFileSync(path.join(webRoot, "packs", id, "pack.json"), "utf8")).version ?? "0");
    } catch {
      // pack.json を読み込めない同梱パックは未導入として扱う
    }
  }
  for (const [id, dir] of packFolders) {
    try {
      out[id] = String(JSON.parse(fs.readFileSync(path.join(dir, "pack.json"), "utf8")).version ?? "0");
    } catch {
      // pack.json を読み込めない外部パックは未導入扱いとし、次回アップデートで再取得させる
      delete out[id];
    }
  }
  return out;
}

// ---- セーブデータのファイル読み書き ----

/** セーブ書き込みの直列化キュー（リクエスト順に1件ずつ実行する）。 */
const writes = saves.createQueue();
/** セーブ書き込み失敗のクラッシュログ出力済みフラグ（同一起動中に1回だけ記録する）。 */
let saveFailureLogged = false;

/**
 * セーブ書き込み失敗時にコンソールとクラッシュログへ原因を記録する（レンダラー側にもエラー結果を返し、ゲーム画面上で保存失敗を通知する）。
 * @param {saves.WriteResult} r
 * @param {string} key
 */
function reportWrite(r, key) {
  if (r.ok) return r;
  console.log(`セーブを書けませんでした（${key}、${savesDir()}）: ${r.code} ${r.message}`);
  if (!saveFailureLogged) {
    saveFailureLogged = true;
    recovery.writeCrashLog(logsDir(), JSON.stringify({ message: `save-failed: ${r.code} ${r.message}`, key, dir: savesDir(), version: app.getVersion(), date: new Date().toISOString() }, null, 2));
  }
  return r;
}

ipcMain.on("liminalia:storage-device", (event) => {
  event.returnValue = saves.ensureDeviceId(savesDir());
});
ipcMain.on("liminalia:storage-load", (event) => {
  event.returnValue = saves.readSaves(savesDir(), savesPrefix());
});
ipcMain.handle("liminalia:storage-set", (_event, key, value) => writes.run(async () => reportWrite(await saves.writeSafely(saves.fileOf(savesDir(), String(key), savesPrefix()), String(value)), String(key))));
ipcMain.handle("liminalia:storage-remove", (_event, key) => writes.run(async () => reportWrite(await saves.removeSafely(saves.fileOf(savesDir(), String(key), savesPrefix())), String(key))));
ipcMain.handle("liminalia:storage-replace", (_event, expected, changes) => writes.run(async () => {
  const result = await saves.replaceSafely(savesDir(), savesPrefix(), expected, changes);
  return !result.ok && result.code === "CONFLICT" ? result : reportWrite(result, "restore");
}));

// ---- クラッシュログとスクリーンショット ----

ipcMain.on("liminalia:crash", (_event, text) => recovery.writeCrashLog(logsDir(), String(text)));

/** 現在のゲーム画面をキャプチャし、OS のピクチャフォルダ配下の <タイトル>/ に PNG として保存してファイルパスを返す。 */
ipcMain.handle("liminalia:screenshot", async () => {
  if (!win || win.isDestroyed()) return "";
  const image = await win.webContents.capturePage();
  const dir = path.join(app.getPath("pictures"), safeTitle);
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date();
  /** @param {number} n */
  const pad = (n) => String(n).padStart(2, "0");
  const file = path.join(dir, `${safeTitle} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.png`);
  fs.writeFileSync(file, image.toPNG());
  return file;
});

/** ストアのオーバーレイ仮想キーボード（Steam Deck / ゲームパッド操作時）を開く。非対応環境では null を返し、ゲーム内の入力欄へフォールバックさせる。 */
ipcMain.handle("liminalia:gamepad-text", async (_event, o) => (store && store.gamepadText ? store.gamepadText(o) : null));
ipcMain.handle("liminalia:steam-deck", () => {
  try {
    return !!(store && store.isDeck && store.isDeck());
  } catch {
    // Steam API から取得できない場合は非 Steam Deck 環境とみなす
    return false;
  }
});

/** ストアのステータステキスト（Steam Rich Presence 等）を更新する。 */
ipcMain.on("liminalia:presence", (_event, text) => {
  if (store && store.presence) store.presence(String(text || ""));
});

/**
 * 別アプリ（体験版など。liminalia.json の saves.carryFrom で許可されたプロジェクト）からセーブデータを引き継ぐ。
 * 対象アプリの保存先（appData/<タイトル>）に現行形式のセーブファイル（saves/）があればそれを読み込み、
 * 無ければ別 Electron セッションで liminalia://game オリジンの localStorage から該当プロジェクト ID のエントリを抽出して返す。
 */
ipcMain.handle("liminalia:carry", async (_event, from) => {
  const id = typeof from?.id === "string" ? from.id : "";
  if (!game.carryFrom || !Object.hasOwn(game.carryFrom, id)) return null;
  const rawTitle = game.carryFrom[id];
  if (typeof rawTitle !== "string" || !rawTitle.trim()) return null;
  const title = rawTitle.replace(/[\\/:*?"<>|]/g, "_");
  const appData = path.resolve(app.getPath("appData"));
  const dir = path.resolve(appData, title);
  if (!dir.startsWith(appData + path.sep)) return null;
  // 現行のファイル形式セーブデータ（saves/ 配下）が存在すれば優先して読み込む
  const files = saves.readSaves(path.join(dir, "saves"), null);
  const prefix = `liminalia:${id}:`;
  const fromFiles = Object.fromEntries(Object.entries(files).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
  if (Object.keys(fromFiles).length > 0) return { project: id, entries: fromFiles };
  if (!fs.existsSync(path.join(dir, "Local Storage"))) return null;
  const ses = session.fromPath(dir);
  if (!ses.protocol.isProtocolHandled("liminalia")) {
    ses.protocol.handle("liminalia", () => new Response("<!doctype html><meta charset=utf-8>", { headers: { "content-type": "text/html" } }));
  }
  const reader = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true, contextIsolation: true } });
  try {
    await reader.loadURL("liminalia://game/carry.html");
    const entries = await reader.webContents.executeJavaScript(
      `(() => { const p = ${JSON.stringify(`liminalia:${id}:`)}; const out = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(p)) out[k.slice(p.length)] = localStorage.getItem(k); } return out; })()`,
    );
    return { project: id, entries };
  } catch (e) {
    console.log(`${title} のセーブを読めませんでした: ${message(e)}`);
    return null;
  } finally {
    reader.destroy();
  }
});

/** 利用可能な全パック ID の一覧（ビルド同梱パック + userData/packs + resources/packs + ストア提供パック）。 */
ipcMain.handle("liminalia:packs", () => [...new Set([...builtInPacks(), ...packFolders.keys()])]);

// ---- ウィンドウ管理 ----

/** 前回終了時のウィンドウ位置・サイズを復元して起動したかどうか（true の場合、ゲーム画面側の初期ウィンドウ倍率設定で上書きしない）。 */
let restoredWindow = false;
/** 前回終了時のフルスクリーン状態を復元して起動したかどうか（ウィンドウ表示前は isFullScreen() が false を返す場合があるため、初期状態の通知に併用する）。 */
let fullscreenAtStart = false;

// 設定画面の「ウィンドウサイズ」変更。フルスクリーン中は解除してから適用し（0 は初期サイズにフィット）、現在の中心位置を維持してリサイズする
ipcMain.on("liminalia:set-window-scale", (_event, scale) => {
  const w = win;
  if (!w || w.isDestroyed()) return;
  const want = Number(scale) > 0 ? Math.min(4, Number(scale)) : 1;
  if (w.isFullScreen()) {
    w.once("leave-full-screen", () => fitToScreen(want, true));
    w.setFullScreen(false);
  } else fitToScreen(want, true);
});
ipcMain.on("liminalia:set-fullscreen", (_event, on) => {
  if (win && !win.isDestroyed() && win.isFullScreen() !== !!on) win.setFullScreen(!!on);
});
/** 現在のウィンドウ復元状態とフルスクリーン状態を同期取得する（ゲーム画面の初期化時に参照）。 */
ipcMain.on("liminalia:window-info", (event) => {
  event.returnValue = { restored: restoredWindow, fullscreen: !!win && !win.isDestroyed() && (win.isFullScreen() || fullscreenAtStart) };
});
/**
 * バックグラウンド時（最小化時など）の描画・タイマースロットリングを切り替える。
 * プレイヤーの設定（「バックグラウンドでも音声再生を継続」など）に応じてレンダラーから制御される。
 * スロットリングを無効にすると最小化中もテキスト送りやオートモードが進行する点に注意。
 */
ipcMain.on("liminalia:background-throttling", (_event, on) => {
  if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(!!on);
});

// ---- ディスプレイスリープ抑止 ----

/** ディスプレイスリープ抑止中のブロッカー ID（powerSaveBlocker の戻り値）。未抑止時は null。 */
/** @type {number | null} */
let awake = null;
/**
 * ディスプレイのスリープ抑止を開始・解除する（オートモード中および動画再生中にレンダラーから呼び出される）。
 * @param {boolean} on
 */
function keepAwake(on) {
  if (on && awake === null) awake = powerSaveBlocker.start("prevent-display-sleep");
  else if (!on && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}
ipcMain.on("liminalia:keep-awake", (_event, on) => keepAwake(!!on));

// ---- 表示言語（メニューおよびネイティブダイアログ） ----

/** メニューやエラーダイアログに使用する表示言語コード（"ja" | "en"）を返す。 */
function textLanguage() {
  /** @type {string[]} */
  let system = [];
  try {
    system = app.getPreferredSystemLanguages();
  } catch {
    // app ready 前などでシステム優先言語を取得できない場合は後続の getLocale() にフォールバックする
  }
  if (system.length === 0) system = [app.getLocale()];
  return menus.textLanguage(language, system);
}
ipcMain.on("liminalia:language", (_event, lang) => {
  const before = textLanguage();
  language = String(lang || "");
  if (app.isReady() && textLanguage() !== before) buildMenu();
});

// ---- アップデート（game.json の update / liminalia.json の build.update） ----

/** 現在の実行 OS 識別子（更新マニフェストの app.files キーに対応）。 */
const osName = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : "linux";
/** 直近の更新確認で計算された更新プラン（update-apply 実行時に参照する）。 */
/** @type {ReturnType<typeof update.planUpdate> | null} */
let updatePlan = null;
/** 起動時の自動更新チェック Promise（1回だけフェッチし、ゲーム画面側からの問い合わせ時に結果を返す）。 */
/** @type {Promise<ReturnType<typeof update.planUpdate> | null> | null} */
let startupCheck = null;

async function checkForUpdate() {
  if (!game.update) throw new Error("アップデートの確認は設定されていません");
  const keys = game.update.publicKey;
  const signedFeed = (Array.isArray(keys) ? keys : [keys]).some((key) => typeof key === "string" && key.trim() !== "");
  if (!signedFeed) {
    const local = new URL(game.update.url);
    if (local.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(local.hostname)) {
      throw new Error("公開更新には署名確認用の公開鍵が必要です");
    }
  }
  const res = await net.fetch(game.update.url, { cache: "no-store", signal: AbortSignal.timeout(20_000), ...(!signedFeed ? { redirect: "error" } : {}) });
  if (!res.ok) throw new Error(`アップデートの情報を取得できません（${res.status}）`);
  const json = await res.json();
  // ビルド時に公開鍵（build.update.publicKey）が設定されている場合は、署名検証に通過したマニフェストのみ受け入れる
  const signed = update.verifyManifestSignature(json, game.update.publicKey);
  if (!signed.ok) throw new Error(signed.problem ?? "");
  const { manifest, problems } = update.validateManifest(json, game.update.url);
  if (!manifest) throw new Error(`アップデートの情報の形が正しくありません\n${problems.join("\n")}`);
  const plan = update.planUpdate(manifest, { appVersion: app.getVersion(), platform: osName, installed: installedPackVersions() });
  updatePlan = plan;
  return plan.app || plan.packs.length > 0 ? plan : null;
}

ipcMain.on("liminalia:update-enabled", (event) => {
  // スモークテスト実行時（LIMINALIA_SMOKE）は自動更新チェックを無効化する（タイトル画面のキャプチャに更新確認ダイアログが重なるのを防ぐため）
  event.returnValue = game.update && !smoke ? { startup: game.update.startup !== false } : null;
});
ipcMain.handle("liminalia:update-check", async (_event, fresh) => {
  if (!game.update) return { ok: false, code: "unknown", error: "unknown" };
  try {
    const plan = await (fresh ? checkForUpdate() : (startupCheck ??= checkForUpdate()));
    return { ok: true, plan };
  } catch (e) {
    if (!fresh) startupCheck = null;
    console.log(`アップデートを確認できませんでした: ${message(e)}`);
    const code = update.classifyUpdateError(e);
    return { ok: false, code, error: code };
  }
});

/**
 * ダウンロード進捗をレンダラープロセスへ通知する。
 * @param {string} name
 * @param {number} done
 * @param {number} total
 */
function updateProgress(name, done, total) {
  if (win && !win.isDestroyed()) win.webContents.send("liminalia:update-progress", { name, done, total });
}

/**
 * 確認済みの更新プランを適用する。
 * - "packs": 追加パックをダウンロードして SHA-256 を検証し、userData/packs/ に展開する（再起動後に有効化）。
 * - "app": 現在の OS 向けアーカイブがあればダウンロード・検証し、macOS / Linux で自己入れ替え可能な場合は入れ替えスクリプトを起動、Windows インストーラー等はファイルを開いてアプリを終了する。
 *   OS 向けファイルがマニフェストに無い場合は配布ページを外部ブラウザで開く。終了時はクローズ前イベントを経由してオートセーブを実行させる。
 */
ipcMain.handle("liminalia:update-apply", async (_event, what) => {
  const plan = updatePlan;
  if (!plan) return { ok: false, code: "unknown", error: "unknown" };
  const downloads = path.join(app.getPath("userData"), "updates");
  try {
    if (what === "packs") {
      for (const p of plan.packs) {
        const zip = path.join(downloads, `${p.id}-${p.version}.zip`);
        await update.download(net.fetch, p.url, zip, p, (done, total) => updateProgress(p.title || p.id, done, total));
        update.installPack(zip, /** @type {string} */ (packRoots()[0]), p.id);
        fs.rmSync(zip, { force: true });
        console.log(`パック ${p.id} ${p.version} を入れました`);
      }
      return { ok: true, action: "packs" };
    }
    if (what === "app" && plan.app) {
      const file = plan.app.file;
      if (!file) {
        await shell.openExternal(plan.app.page ?? "");
        return { ok: true, action: "page" };
      }
      const name = decodeURIComponent(new URL(file.url).pathname.split("/").pop() || `update-${plan.app.version}`).replace(/[\\/:*?"<>|]/g, "_");
      const dest = path.join(downloads, name);
      await update.download(net.fetch, file.url, dest, file, (done, total) => updateProgress(name, done, total));
      // macOS（zip）と Linux（tar.gz）: アプリの隣に展開・検証し、ゲーム終了後に本体を入れ替えて再起動する（app-swap.cjs）。
      // 書き込み権限がない場所や Gatekeeper の App Translocation 下で自己入れ替えできない場合は、ダウンロードしたアーカイブをそのまま開く
      const loc = app.isPackaged ? appSwap.appLocation(process.execPath, process.platform) : null;
      if (loc && appSwap.swappableArchive(name, process.platform) && appSwap.canReplace(loc)) {
        const swap = appSwap.swapPlan(loc, game.id, path.join(app.getPath("userData"), "updates"));
        const check = { version: plan.app.version, bundleId: process.platform === "darwin" ? readBundleId(loc.target) : undefined, name: readOwnPackageName() };
        await appSwap.prepare(dest, swap, process.platform, check);
        fs.writeFileSync(pendingUpdateFile(), JSON.stringify({ from: app.getVersion(), to: plan.app.version, started: swap.started, result: swap.result, staging: swap.staging }));
        // Linux では現在の起動引数（--no-sandbox 等）を新バージョンの再起動時にも引き継ぐ
        appSwap.launchSwap(swap, process.platform, process.pid, appSwap.START_WAIT_SECONDS, process.platform === "linux" ? process.argv.slice(1) : []);
        console.log(`本体を ${plan.app.version} に入れ替えて起動し直します（${swap.target}）`);
        setTimeout(() => app.quit(), 300);
        return { ok: true, action: "restart" };
      }
      if (process.platform === "win32" && /\.(exe|msi)$/i.test(name)) {
        const { spawn } = require("node:child_process");
        spawn(dest, [], { detached: true, stdio: "ignore" }).unref();
        setTimeout(() => app.quit(), 300);
        return { ok: true, action: "installer" };
      }
      const problem = await shell.openPath(dest);
      if (problem) shell.showItemInFolder(dest);
      return { ok: true, action: "opened" };
    }
    return { ok: false, code: "unknown", error: "unknown" };
  } catch (e) {
    const detail = message(e);
    console.error(`アップデートできませんでした: ${detail}`);
    recovery.writeCrashLog(logsDir(), JSON.stringify({ message: `update-failed: ${detail}`, stack: e instanceof Error ? (e.stack ?? "") : "", version: app.getVersion(), date: new Date().toISOString() }, null, 2));
    const code = update.classifyUpdateError(e);
    return { ok: false, code, error: code };
  }
});

/** 本体入れ替え開始前に書き出す保留状態ファイルのパス（次回起動時に結果を検証してクリーンアップするために使用）。 */
function pendingUpdateFile() {
  const dir = path.join(app.getPath("userData"), "updates");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "pending.json");
}

/**
 * macOS の .app バンドル内 Info.plist から CFBundleIdentifier を読み取る。
 * @param {string} appPath
 */
function readBundleId(appPath) {
  const plist = fs.readFileSync(path.join(appPath, "Contents", "Info.plist"), "utf8");
  const m = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
  return m ? (m[1] ?? "") : "";
}

/** 現在のアプリの package.json から name を読み取る（Linux の本体入れ替え時に同一ゲームか検証するために使用）。 */
function readOwnPackageName() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).name;
  } catch {
    // 読み取れない場合は undefined を返す（検証が不要または呼び出し側で判定される）
    return undefined;
  }
}

// パック適用後のアプリ再起動。ウィンドウの close イベント（オートセーブ保存）を経由してから終了し、同一引数で再起動する
ipcMain.on("liminalia:relaunch", () => {
  app.relaunch();
  if (win && !win.isDestroyed()) win.close();
  else app.quit();
});

function serve() {
  protocol.handle("liminalia", (request) => {
    const url = new URL(request.url);
    let rel;
    try {
      rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    } catch {
      // 不正なパーセントエンコーディングを含む URL は 400 Bad Request で拒否する
      return new Response("Bad Request", { status: 400 });
    }
    /** @param {string} p */
    const isFile = (p) => {
      try {
        return fs.statSync(p).isFile();
      } catch {
        // ファイルが存在しないかアクセスできない場合は false を返す
        return false;
      }
    };
    // 外部追加パック（userData/packs/、resources/packs/、ストア提供パック）をビルド同梱パック（web/packs）より優先して解決する
    const packMatch = /^\/packs\/([^/]+)\/(.+)$/.exec(rel);
    const packDir = packMatch ? packFolders.get(packMatch[1] ?? "") : undefined;
    if (packMatch && packDir) {
      const file = path.normalize(path.join(packDir, packMatch[2] ?? ""));
      // 暗号化設定がある場合は復号して返す（serveEncrypted は非暗号化ファイルもそのまま返せる）
      if (file.startsWith(packDir + path.sep) && isFile(file)) return withSvgPolicy(file, assetKey ? serveEncrypted(file, request) : serveFile(file, request));
    }
    const base = rel.startsWith("/assets/") && assetsRoot ? assetsRoot : webRoot;
    const file = path.normalize(path.join(base, base === webRoot ? rel : rel.slice("/assets".length)));
    if (!file.startsWith(base + path.sep)) return new Response("Not Found", { status: 404 });
    // 暗号化されたアセットおよびプロジェクトデータ（シナリオ、データ、キャスト、翻訳。build.encrypt）は復号して配信する
    if (assetKey && (base === assetsRoot || rel.startsWith("/project/") || rel.startsWith("/packs/"))) return withSvgPolicy(file, serveEncrypted(file, request));
    // 任意ファイル（packs/index.json 等）が存在しない場合は 404 を返す
    if (!isFile(file)) return new Response("Not Found", { status: 404 });
    return withSvgPolicy(file, serveFile(file, request));
  });
}

/** macOS のアプリケーションメニューをプレイ言語で構築する。Windows / Linux ではメニューバーを非表示にする（テキスト入力欄のコピー＆ペーストは OS 標準ショートカットで動作する）。 */
function buildMenu() {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(menus.menuTemplate(game.title, { fullscreen: game.fullscreen !== false }, textLanguage())));
}

/**
 * コンテンツ領域をゲーム解像度の want 倍に設定し（useContentSize）、ディスプレイの作業領域を超える場合はアスペクト比を保ったまま縮小する
 * （OS 側の自動クランプに任せるとアスペクト比が崩れて上下左右に黒帯が生じるため）。
 * keep が true なら現在のウィンドウ中心座標を維持し（作業領域外にはみ出さないよう補正）、false なら画面中央に配置する。
 * @param {number} [want]
 * @param {boolean} [keep]
 */
function fitToScreen(want = 1, keep = false) {
  const w = win;
  if (!w) return;
  const before = w.getBounds();
  const area = screen.getDisplayMatching(before).workArea;
  const [outerW = 0, outerH = 0] = w.getSize();
  const [innerW = 0, innerH = 0] = w.getContentSize();
  const frameW = outerW - innerW;
  const frameH = outerH - innerH;
  const scale = Math.min(want, (area.width - frameW) / game.width, (area.height - frameH) / game.height);
  w.setContentSize(Math.floor(game.width * scale), Math.floor(game.height * scale));
  if (!keep) {
    w.center();
    return;
  }
  const after = w.getBounds();
  /** @param {number} v @param {number} lo @param {number} hi */
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  const x = clamp(before.x + (before.width - after.width) / 2, area.x, area.x + area.width - after.width);
  const y = clamp(before.y + (before.height - after.height) / 2, area.y, area.y + area.height - after.height);
  w.setPosition(Math.round(x), Math.round(y));
}

/** コンテンツ領域のアスペクト比をゲーム解像度に補正する（保存されたウィンドウサイズを小さいディスプレイに合わせて縮小した際、ウィンドウ枠の分だけ生じる比率ずれを解消するため）。 */
function fixAspect() {
  const w = win;
  if (!w) return;
  const [innerW = 0] = w.getContentSize();
  w.setContentSize(innerW, Math.round((innerW * game.height) / game.width));
}

/**
 * ユーザーによるウィンドウリサイズ時もコンテンツ領域（タイトルバーと枠を除いた描画領域）のアスペクト比をゲーム解像度と一致させる。
 * Windows の BrowserWindow.setAspectRatio はウィンドウ枠込みの外寸に対して比率を適用するため、描画領域の比率がずれて黒帯が生じる。
 * そのため Windows では will-resize でドラッグ中の辺に応じて外寸を自前計算し、macOS / Linux では標準の setAspectRatio を使用する。
 */
function keepAspect() {
  const w = win;
  if (!w) return;
  const ratio = game.width / game.height;
  if (process.platform !== "win32") {
    w.setAspectRatio(ratio);
    return;
  }
  w.on("will-resize", (event, next, details) => {
    const [outerW = 0, outerH = 0] = w.getSize();
    const [innerW = 0, innerH = 0] = w.getContentSize();
    const frameW = outerW - innerW;
    const frameH = outerH - innerH;
    // Windows で上辺のみをドラッグした場合は Electron の型定義に含まれない "top" が渡される
    const edge = /** @type {string} */ ((details && details.edge) || "");
    let width = next.width;
    let height = next.height;
    // 上辺または下辺のドラッグ時は高さを基準に幅を算出し、それ以外は幅を基準に高さを算出する
    if (edge === "top" || edge === "bottom") width = Math.round((height - frameH) * ratio) + frameW;
    else height = Math.round((width - frameW) / ratio) + frameH;
    event.preventDefault();
    w.setBounds({
      x: edge.includes("left") ? next.x + next.width - width : next.x,
      y: edge.includes("top") ? next.y + next.height - height : next.y,
      width,
      height,
    });
  });
}

/** ウィンドウの位置・サイズ状態の保存先ファイルパス。 */
const windowFile = () => path.join(app.getPath("userData"), "window.json");

/** 現在のウィンドウ位置、サイズ、ディスプレイ、フルスクリーン状態をファイルに保存する。 */
function rememberWindow() {
  const w = win;
  if (!w || w.isDestroyed() || smoke) return;
  const bounds = w.getNormalBounds();
  windowState.writeWindowState(windowFile(), { bounds, display: screen.getDisplayMatching(bounds).id, ...(w.isFullScreen() ? { fullscreen: true } : {}), ...(w.isMaximized() ? { maximized: true } : {}) });
}

/** レンダラープロセスの短時間連続クラッシュを検知するカウンタ。 */
const renderCrashes = recovery.crashCounter({ limit: 3, within: 60_000 });

/**
 * レンダラープロセスが短時間に連続クラッシュした際のフォールバック処理。
 * 自動リロードを停止してエラーダイアログを表示し、次回起動時から GPU アクセラレーションを無効化する（既に無効化済みの場合は通知のみ）。
 * ユーザーが再起動を選択した場合はアプリを再起動する。ダイアログ表示中も終了シグナルや多重起動ロック通知を処理できるよう非同期で待機する。
 * @param {string} reason
 */
function giveUpRendering(reason) {
  const t = menus.texts(textLanguage());
  const marked = !gpuOff && recovery.turnGpuOff(gpuFile(), app.getVersion(), reason);
  const detail = marked ? t.crashMessage : t.crashMessageNoGpu;
  if (smoke) return app.quit();
  const options = { type: /** @type {const} */ ("error"), title: game.title, message: t.crashTitle, detail, buttons: [t.restart, t.quitButton], defaultId: 0, cancelId: 1 };
  const w = win && !win.isDestroyed() ? win : null;
  void (w ? dialog.showMessageBox(w, options) : dialog.showMessageBox(options)).then(({ response }) => {
    if (response === 0) app.relaunch();
    app.quit();
  });
}

function createWindow() {
  // 前回保存したウィンドウ位置・サイズを復元する（スモークテスト時は未使用）。保存先ディスプレイが存在しない場合や画面外の場合は中央に配置する
  const saved = smoke ? null : windowState.readWindowState(windowFile());
  const placed = windowState.placeWindow(saved, [screen.getPrimaryDisplay(), ...screen.getAllDisplays()].map((d) => ({ id: d.id, workArea: d.workArea })));
  const fullscreen = !!saved?.fullscreen && game.fullscreen !== false;
  const w = new BrowserWindow({
    ...(placed ? { ...placed.bounds } : { width: game.width, height: game.height, useContentSize: true }),
    resizable: !!game.resizable,
    // プロジェクト設定でフルスクリーンが禁止されている場合（liminalia.json の ui.screen.fullscreen === false）はフルスクリーン化を無効にする
    fullscreenable: game.fullscreen !== false,
    fullscreen,
    backgroundColor: "#000000",
    title: game.title,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      devTools: !app.isPackaged,
      autoplayPolicy: "no-user-gesture-required",
      spellcheck: false,
    },
  });
  win = w;
  fullscreenAtStart = fullscreen;
  w.once("show", () => {
    fullscreenAtStart = false;
  });
  if (placed) {
    restoredWindow = true;
    if (placed.scaled) fixAspect();
    if (saved?.maximized && game.resizable) w.maximize();
  } else fitToScreen();
  if (game.resizable) keepAspect();
  w.once("ready-to-show", () => w.show());
  // ウィンドウの移動・リサイズ時はデバウンスして状態を保存する（強制終了しても次回同じ位置に復元できるようにする）
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let rememberTimer;
  const rememberLater = () => {
    clearTimeout(rememberTimer);
    rememberTimer = setTimeout(rememberWindow, 500);
  };
  w.on("resize", rememberLater);
  w.on("move", rememberLater);
  w.on("maximize", rememberLater);
  w.on("unmaximize", rememberLater);
  w.on("enter-full-screen", rememberLater);
  w.on("leave-full-screen", rememberLater);
  // ウィンドウの最小化・復元をレンダラーへ通知する（backgroundThrottling 無効時はページの visibilitychange が発火しないため）
  const tellVisible = () => !w.isDestroyed() && w.webContents.send("liminalia:window-visible", w.isVisible() && !w.isMinimized());
  w.on("minimize", tellVisible);
  w.on("restore", tellVisible);
  w.on("hide", tellVisible);
  w.on("show", tellVisible);
  // ウィンドウを閉じる前（終了メニュー、閉じるボタン、Cmd+Q、再起動）にレンダラーへクローズ通知を送り、オートセーブ等の保存猶予を与える。
  // レンダラーから完了応答が返るか 2 秒経過した時点で、書き込みキューの完了を短時間待ってからウィンドウを破棄する
  let closing = false;
  w.on("close", (event) => {
    if (!closing) rememberWindow();
    if (closing || w.webContents.isDestroyed() || w.webContents.isCrashed()) return;
    closing = true;
    event.preventDefault();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      ipcMain.removeListener("liminalia:close-ready", ready);
      void Promise.race([writes.idle(), new Promise((r) => setTimeout(r, 3000))]).then(() => {
        if (!w.isDestroyed()) w.close();
      });
    };
    /** @param {Electron.IpcMainEvent} e */
    const ready = (e) => {
      if (e.sender === w.webContents) close();
    };
    const timer = setTimeout(close, 2000);
    ipcMain.on("liminalia:close-ready", ready);
    w.webContents.send("liminalia:before-close");
  });
  w.on("closed", () => keepAwake(false));
  // ウィンドウタイトルをゲームのタイトルに固定する（HTML 側の <title> 変更で上書きさせない）
  w.on("page-title-updated", (event) => event.preventDefault());
  // フルスクリーン切り替え: Windows / Linux にはメニューバーがないため Alt+Enter と F11 をハンドルする（macOS はメニューの Ctrl+Cmd+F も有効）。
  // ゲーム内の設定画面とも双方向に同期し、状態変更時はレンダラーへ通知して設定値に反映させる
  w.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat) return;
    if (game.fullscreen !== false && (input.key === "F11" || (input.key === "Enter" && input.alt))) {
      event.preventDefault();
      w.setFullScreen(!w.isFullScreen());
    }
  });
  const tell = () => !w.isDestroyed() && w.webContents.send("liminalia:fullscreen", w.isFullScreen());
  w.on("enter-full-screen", tell);
  w.on("leave-full-screen", tell);
  // ゲーム画面から外部 URL への直接ナビゲーションを禁止し、外部リンクは OS の既定ブラウザで開く
  w.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("liminalia://")) e.preventDefault();
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // レンダラープロセスがクラッシュした場合はログを記録して再読み込みする。1 分間に 3 回クラッシュした場合は再読み込みを打ち切って通知する
  w.webContents.on("render-process-gone", (_event, details) => {
    recovery.writeCrashLog(logsDir(), JSON.stringify({ message: `render-process-gone: ${details.reason}`, exitCode: details.exitCode, version: app.getVersion(), gpu: !gpuOff, date: new Date().toISOString() }, null, 2));
    keepAwake(false);
    if (details.reason === "clean-exit" || w.isDestroyed()) return;
    if (renderCrashes.record()) giveUpRendering(details.reason);
    else void w.loadURL("liminalia://game/index.html");
  });
  if (smoke) watchForSmoke();
  // Steam Input のアクション状態変化（build.steam.input）をゲーム操作イベントとしてレンダラーへ転送する
  if (store && store.input) store.input.start((/** @type {string} */ action, /** @type {boolean} */ pressed) => !w.isDestroyed() && w.webContents.send("liminalia:input-action", action, pressed));
  void w.loadURL("liminalia://game/index.html");
}

/**
 * タイトル画面（タイトル画面がないプロジェクトでは本編画面）の描画完了を待機する。
 * 表示された場合は画面種別名を返し、timeout ミリ秒以内に表示されなければ null を返す。
 * @param {number} timeout
 * @returns {Promise<string | null>}
 */
function titleShown(timeout) {
  const started = Date.now();
  return new Promise((resolve) => {
    const timer = setInterval(async () => {
      const w = win;
      if (!w || w.isDestroyed()) {
        clearInterval(timer);
        resolve(null);
        return;
      }
      try {
        const mode = await w.webContents.executeJavaScript("window.__liminalia?.screen().mode ?? null");
        if (mode === "title" || mode === "game") {
          clearInterval(timer);
          resolve(mode);
          return;
        }
      } catch {
        // ページ読み込み途中で DOM 未初期化の場合は次のポーリングまで待機する
      }
      if (Date.now() - started > timeout) {
        clearInterval(timer);
        resolve(null);
      }
    }, 500);
  });
}

/** スモークテスト監視: タイトル画面が表示されたらスクリーンショットを保存して正常終了し、タイムアウトやエラー時は異常終了する。 */
function watchForSmoke() {
  const w = win;
  if (!w || !smoke) return;
  /** @type {string[]} */
  const errors = [];
  w.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === "warning") errors.push(`${event.level}: ${event.message}`);
  });
  void titleShown(90_000).then(async (mode) => {
    if (mode) {
      await new Promise((r) => setTimeout(r, 2500));
      const image = await w.webContents.capturePage();
      fs.writeFileSync(smoke, image.toPNG());
      for (const e of errors) console.log(e);
      console.log(`LIMINALIA_SMOKE ok: タイトル画面を ${smoke} に撮りました`);
      app.exit(0);
    } else {
      for (const e of errors) console.log(e);
      console.log("LIMINALIA_SMOKE ng: 90 秒たってもタイトル画面になりません");
      app.exit(1);
    }
  });
}

app.setName(game.title);
app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});
app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => {
  keepAwake(false);
  if (store && store.shutdown) {
    try {
      store.shutdown();
    } catch {
      // アプリ終了処理中のためストア終了時の例外は無視する
    }
  }
});
app
  .whenReady()
  .then(async () => {
    // ストア側の起動ライセンス確認（DRM ラッパー経由の起動チェック等）を実行し、未通過ならエラーダイアログを表示して終了する
    if (store && store.checkLicense) {
      let ok = false;
      try {
        ok = (await store.checkLicense()) !== false;
      } catch (e) {
        console.log(`ライセンスを確認できませんでした: ${message(e)}`);
      }
      if (!ok) {
        // ゲーム画面を開く前のため OS ロケールでメッセージを選択する（ストアアダプタ側に licenseMessage があれば優先する）
        const ja = app.getLocale().startsWith("ja");
        dialog.showErrorBox(game.title, store.licenseMessage || (ja ? "ライセンスを確認できませんでした。購入したストアのアプリから起動してください。" : "Couldn't verify your license. Start the game from the store app where you bought it."));
        app.quit();
        return;
      }
    }
    // 本体入れ替え後の初回起動であれば、タイトル画面の表示を確認してから起動完了マーカーを書き込む（入れ替えスクリプトに旧バージョンの削除を許可する）。
    // タイトル画面が表示されなければマーカーを書かず、スクリプト側のタイムアウトで旧バージョンへロールバックさせる。前回失敗時はログに記録する
    /** @type {appSwap.PendingCheck | null} */
    let swapped = null;
    if (app.isPackaged && !smoke) {
      try {
        swapped = appSwap.checkPending(path.join(app.getPath("userData"), "updates", "pending.json"), app.getVersion());
        if (swapped?.kind === "failed") console.log(`本体を ${swapped.to} に入れ替えられませんでした（${swapped.code}）。${swapped.from} のまま起動しています`);
      } catch (e) {
        console.log(`前の本体の入れ替えを確かめられませんでした: ${message(e)}`);
      }
    }
    packFolders = findPacks();
    serve();
    buildMenu();
    createWindow();
    if (swapped?.kind === "updated") {
      const done = swapped;
      void titleShown(appSwap.START_WAIT_SECONDS * 1000).then((mode) => {
        if (!mode) return console.log(`本体を ${done.to} に入れ替えましたが、ゲームの画面が出ません。以前のバージョンへ戻します`);
        done.confirm();
        console.log(`本体を ${done.from} から ${done.to} に入れ替えました`);
      });
    }
  })
  .catch((e) => {
    // 起動処理中に例外が発生した場合は、ウィンドウ無しのプロセスが残らないようログ記録とエラー通知を行って終了する
    mainError("startup", e);
    fatal();
  });
