import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import { app, BrowserWindow, ipcMain, net, shell, type IpcMainInvokeEvent } from "electron";
import update, { type UpdateFile } from "../../../desktop/update.cjs";
import { appLanguage, tr } from "../shared/i18n.ts";
import { UPDATE_EVENT, type UpdatePhase, type UpdateState } from "../shared/update-api.ts";
import { APP_NAME, appLocation, BUNDLE_ID, canReplaceApp, foreignEntries, MAC_SWAP_SCRIPT, readManifest, redirectProblem, studioUrlAllowed, swapCommand, swapPlan, teamIdentifier, teamProblem, unsafeZipEntries, updateOutcome, waitForPendingOutcome, WINDOWS_SWAP_SCRIPT, zipAppEntries, type PendingUpdate, type SwapPlan } from "./app-update.ts";
import { ask } from "./dialogs.ts";
import { distribution } from "./distribution.ts";
import { blockExports, exportRunning, unblockExports } from "./export.ts";
import { log } from "./log.ts";
import { paths } from "./paths.ts";
import { closeAllForQuit, safePreferences } from "./projects.ts";
import { readJsonFile, writeTextFile } from "./store.ts";
import { appTheme, sheetColor } from "./theme.ts";
import { backgroundCheck } from "./window-state.ts";

/**
 * デスクトップ版 Studio の自動アップデート制御モジュール。
 * アプリ起動後およびメニュー「更新を確認…」実行時に配信先の update.json（ゲームと共通の liminalia-update 形式）を取得し、
 * 新バージョンがあれば専用ウィンドウで通知する。ユーザーが開始すると userData/updates へ zip をダウンロードして SHA-256 を検証し、
 * アプリと同階層に展開・署名検証したのち、開いている全プロジェクトを通常手順（未保存 flush 込み）で閉じて外部置換スクリプト（app-update.ts）へ引き継いで終了する。
 * 置換スクリプトは新バージョンの起動完了マーカーを確認してから旧バージョンを削除し、起動失敗時は旧バージョンへ自動ロールバックする。
 * Developer ID 署名なしビルドでも動作するよう electron-updater / Squirrel は使用しない。updateUrl 未設定ビルドでは何もしない。
 */

const STARTUP_DELAY_MS = 6000;

/** ユーザー向け画面にそのまま表示可能なメッセージを持つ更新エラークラス（技術的詳細は投げられる前にログへ記録する）。 */
class UpdateUserError extends Error {}

interface Offer {
  version: string;
  notes: string;
  file: UpdateFile | null;
  page: string | null;
}

let offer: Offer | null = null;
let phase: UpdatePhase = "available";
let progress = { done: 0, total: 0 };
let downloaded: string | null = null;
let message: string | null = null;
let win: BrowserWindow | null = null;
let aborter: AbortController | null = null;
/** 新バージョン zip 内のアプリルート直下のエントリ名一覧（Windows での未知ファイル混在チェック用。ダウンロード完了後に確定）。 */
let zipEntries: string[] = [];

const updatesDir = () => join(app.getPath("userData"), "updates");
const pendingFile = () => join(updatesDir(), "pending.json");
const location = () => (app.isPackaged ? appLocation(process.execPath, process.platform) : null);

export function updateConfigured(): boolean {
  return distribution().updateUrl !== null;
}

function state(): UpdateState {
  return {
    phase,
    platform: process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "other",
    current: app.getVersion(),
    version: offer?.version ?? "",
    notes: offer?.notes ?? "",
    canReplace: canReplaceApp(location(), process.platform, zipEntries),
    foreign: foreignEntries(location(), process.platform, zipEntries),
    hasFile: !!offer?.file,
    done: progress.done,
    total: progress.total,
    downloaded,
    message,
    theme: appTheme(),
  };
}

function send(): void {
  if (win && !win.isDestroyed()) win.webContents.send(UPDATE_EVENT, state());
}

function setPhase(next: UpdatePhase, why: string | null = null): void {
  phase = next;
  message = why;
  send();
}

/**
 * https（およびローカルテスト用の http://127.0.0.1）のみを許可するセキュア fetch ラッパー。
 * リダイレクトは自動追跡せずホップごとに遷移先 URL と上限回数を検証する（Electron の net.fetch は redirect: "manual" でエラーになるため net.request をラップする）。
 */
function guardedFetch(signal: AbortSignal): (url: string) => Promise<Response> {
  return (url) =>
    new Promise((resolve, reject) => {
      if (!studioUrlAllowed(url)) {
        log("更新", `安全でない URL を拒否しました: ${url}`);
        throw new UpdateUserError(tr("安全でない通信先のため、ダウンロードを中止しました。", "Stopped the download because the address isn't secure."));
      }
      signal.throwIfAborted();
      const req = net.request({ url, redirect: "manual", cache: "no-store" });
      let body: Readable | null = null;
      const stop = () => {
        req.abort();
        body?.destroy(signal.reason as Error);
        reject(signal.reason as Error);
      };
      signal.addEventListener("abort", stop, { once: true });
      let hops = 0;
      req.on("redirect", (_status, _method, to) => {
        const problem = redirectProblem(to, ++hops);
        if (problem === null) return req.followRedirect();
        log("更新", `リダイレクトを拒否しました（${hops} 回目）: ${to}`);
        req.abort();
        reject(new UpdateUserError(problem));
      });
      req.on("response", (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) for (const one of Array.isArray(v) ? v : [v]) headers.append(k, one);
        // ボディを持たないステータスコード（204, 205, 304）のレスポンスは null ボディで生成する
        const empty = [204, 205, 304].includes(res.statusCode);
        body = res as unknown as Readable;
        resolve(new Response(empty ? null : (Readable.toWeb(body) as ReadableStream), { status: res.statusCode, headers }));
      });
      req.on("error", (e) => {
        body?.destroy(e);
        reject(e);
      });
      req.end();
    });
}

// ---- 更新マニフェストの確認 ----

/** 配信先の更新マニフェストを確認する。manual: true（メニュー実行）なら最新時やエラー時も必ず画面表示し、起動後の自動確認時は新バージョンがある場合のみ通知する。 */
export async function checkForUpdates(manual: boolean): Promise<void> {
  const url = distribution().updateUrl;
  if (!url) return;
  // 前回の更新置換処理が進行中または結果未確定の間は、作業ディレクトリを上書きしないよう新規チェックを抑止する
  if (existsSync(pendingFile())) {
    if (manual) await ask({ title: tr("更新の確認中です", "Checking the update"), detail: tr("前の更新の結果を確認しています。しばらく待ってから、もう一度確認してください。", "The previous update is still being checked. Please wait before trying again."), buttons: [tr("閉じる", "Close")] });
    return;
  }
  if (win && !win.isDestroyed()) {
    if (manual && !backgroundCheck) win.show();
    return;
  }
  try {
    const res = await guardedFetch(AbortSignal.timeout(20_000))(url);
    if (!res.ok) {
      log("更新", `更新情報を取得できませんでした: HTTP ${res.status}`);
      throw new UpdateUserError(tr("更新情報を取得できませんでした。インターネット接続を確認して、もう一度お試しください。", "Couldn't get the update information. Check your internet connection and try again."));
    }
    const r = readManifest(await res.json(), url, { version: app.getVersion(), platform: process.platform, arch: process.arch, language: appLanguage(), publicKey: distribution().updatePublicKey });
    if (r.kind === "invalid") {
      log("更新", `更新情報が不正です: ${r.problems.join(" / ")}`);
      throw new UpdateUserError(tr("更新情報の形式が正しくありません。時間をおいてもう一度お試しください。", "The update information isn't valid. Please try again later."));
    }
    if (r.kind === "none") {
      log("更新", `新しいバージョンはありません（現在のバージョン ${app.getVersion()}）`);
      if (manual) await ask({ title: tr("最新バージョンです", "You're up to date"), detail: tr(`${APP_NAME} ${app.getVersion()} は最新バージョンです。`, `${APP_NAME} ${app.getVersion()} is the latest version.`), buttons: [tr("閉じる", "Close")] });
      return;
    }
    log("更新", `新しいバージョンがあります: ${r.version}（現在 ${app.getVersion()}）`);
    offer = r;
    progress = { done: 0, total: r.file?.size ?? 0 };
    downloaded = null;
    phase = "available";
    message = null;
    openWindow(manual);
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    log("更新", `確認できませんでした: ${raw}`);
    const shown = e instanceof UpdateUserError
      ? e.message
      : tr("更新を確認できませんでした。インターネット接続を確認して、もう一度お試しください。", "Couldn't check for updates. Check your internet connection and try again.");
    if (manual) await ask({ type: "warning", title: tr("更新を確認できませんでした", "Couldn't check for updates"), detail: shown, buttons: [tr("閉じる", "Close")] });
  }
}

function openWindow(focus: boolean): void {
  const w = new BrowserWindow({
    width: 520,
    height: 460,
    minWidth: 420,
    minHeight: 320,
    title: tr("アプリの更新", "App Update"),
    backgroundColor: sheetColor(),
    show: false,
    autoHideMenuBar: true,
    webPreferences: { ...safePreferences(), preload: join(paths.dist, "preload-update.cjs") },
  });
  win = w;
  // 起動直後の自動通知時は、ユーザーの作業中ウィンドウからフォーカスを奪わないよう非アクティブ表示（showInactive）にする
  if (!backgroundCheck) w.once("ready-to-show", () => (focus ? w.show() : w.showInactive()));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.on("close", (e) => {
    // アーカイブ展開中およびプロジェクトクローズ処理中は更新ウィンドウを閉じさせない（完了後に再起動またはエラー表示へ遷移するため）
    if (phase === "preparing" || phase === "closing") e.preventDefault();
  });
  w.on("closed", () => {
    aborter?.abort();
    if (win === w) win = null;
  });
  void w.loadFile(join(paths.dist, "pages/update.html"), { query: { lang: appLanguage(), theme: appTheme() } });
}

/** アプリの表示言語変更時に、開いている更新ウィンドウの表示を新しい言語で再読み込みする。 */
export function reloadUpdateWindow(): void {
  if (!win || win.isDestroyed()) return;
  win.setTitle(tr("アプリの更新", "App Update"));
  win.setBackgroundColor(sheetColor());
  void win.loadFile(join(paths.dist, "pages/update.html"), { query: { lang: appLanguage(), theme: appTheme() } });
}

/** アプリテーマまたは OS カラースキーム変更時に、開いている更新ウィンドウへ配色を同期する。 */
export function syncUpdateTheme(sendTheme = true): void {
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(sheetColor());
  if (sendTheme) send();
}

// ---- ダウンロード・展開・アプリ置換の実行 ----

/** 外部コマンドを非同期実行して終了を待機する（多数のファイルを含む展開や codesign 検証でメインプロセスをブロックしないため）。 */
function run(cmd: string, args: string[]): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
  });
}

/** ディレクトリツリーを削除する（内部に .asar ファイルが含まれていても通常ファイルとして削除できるよう一時的に process.noAsar を有効化する）。 */
function removeTree(path: string): void {
  const before = process.noAsar;
  process.noAsar = true;
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch (e) {
    log("更新", `消せませんでした: ${path}（${e instanceof Error ? e.message : String(e)}）`);
  } finally {
    process.noAsar = before;
  }
}

async function plistValue(bundle: string, key: string): Promise<string> {
  const r = await run("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, join(bundle, "Contents/Info.plist")]);
  return r.output.trim();
}

/** macOS: ditto で zip を展開し（シンボリックリンクと実行権限を保持）、bundle ID・バージョン・コード署名と TeamIdentifier の整合性を検証する。 */
async function prepareMac(zip: string, plan: SwapPlan, version: string): Promise<void> {
  const bad = unsafeZipEntries(update.listZip(zip).map((e) => e.name));
  if (bad.length > 0) {
    log("更新", `zip に展開先の外を指す名前があります: ${bad[0]}`);
    throw new UpdateUserError(tr("更新ファイルの内容に問題があるため、更新を中止しました。", "Stopped the update because the update file contains an invalid entry."));
  }
  const unzip = await run("/usr/bin/ditto", ["-x", "-k", "--sequesterRsrc", zip, plan.staging]);
  if (unzip.code !== 0) {
    log("更新", `zip を展開できませんでした（終了コード ${unzip.code ?? "不明"}）: ${unzip.output.trim()}`);
    throw new UpdateUserError(tr("ダウンロードした更新ファイルを展開できませんでした。もう一度お試しください。", "Couldn't unpack the downloaded update file. Please try again."));
  }
  if (!existsSync(plan.incoming)) {
    log("更新", `zip の中に ${APP_NAME}.app がありません`);
    throw new UpdateUserError(tr("更新ファイルの中にアプリが見つかりませんでした。", "The app wasn't found inside the update file."));
  }
  const id = await plistValue(plan.incoming, "CFBundleIdentifier");
  if (id !== BUNDLE_ID) {
    log("更新", `zip の中のアプリのバンドル ID が違います: ${id}`);
    throw new UpdateUserError(tr("更新ファイルの中身が別のアプリだったため、更新を中止しました。", "Stopped the update because the update file contains a different app."));
  }
  const got = await plistValue(plan.incoming, "CFBundleShortVersionString");
  if (got !== version) {
    log("更新", `zip の中のアプリのバージョン（${got}）が更新情報（${version}）と一致しません`);
    throw new UpdateUserError(tr("ダウンロードしたアプリのバージョンが更新情報と一致しないため、更新を中止しました。", "Stopped the update because the downloaded app's version doesn't match."));
  }
  const verify = await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", plan.incoming]);
  if (verify.code !== 0) {
    log("更新", `新しいアプリの署名を確認できませんでした（終了コード ${verify.code ?? "不明"}）: ${verify.output.trim()}`);
    throw new UpdateUserError(tr("新しいアプリの署名を確認できなかったため、更新を中止しました。", "Stopped the update because the new app's signature couldn't be verified."));
  }
  const team = async (bundle: string) => teamIdentifier((await run("/usr/bin/codesign", ["-dv", bundle])).output);
  const currentTeam = await team(plan.target);
  const incomingTeam = await team(plan.incoming);
  const problem = teamProblem(currentTeam, incomingTeam);
  if (problem) {
    log("更新", `新しいアプリの署名者（${incomingTeam ?? "なし"}）が現在のアプリ（${currentTeam ?? "なし"}）と違います`);
    throw new UpdateUserError(problem);
  }
}

/** Windows: Worker スレッド（update-extract.cjs）で zip を展開し、実行ファイルと package.json のアプリ名・バージョンが一致することを検証する。 */
async function prepareWindows(zip: string, plan: SwapPlan, version: string): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      const worker = new Worker(join(paths.dist, "update-extract.cjs"), { workerData: { zip, dir: plan.staging } });
      worker.once("message", () => resolve());
      worker.once("error", reject);
      worker.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
    });
  } catch (e) {
    log("更新", `zip の展開に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    throw new UpdateUserError(tr("ダウンロードした更新ファイルを展開できませんでした。もう一度お試しください。", "Couldn't unpack the downloaded update file. Please try again."));
  }
  if (!existsSync(join(plan.incoming, `${APP_NAME}.exe`))) {
    log("更新", `zip の中に ${APP_NAME}.exe がありません`);
    throw new UpdateUserError(tr("更新ファイルの中にアプリが見つかりませんでした。", "The app wasn't found inside the update file."));
  }
  const pkg = JSON.parse(readFileSync(join(plan.incoming, "resources/app/package.json"), "utf8")) as { name?: string; version?: string };
  if (pkg.name !== "liminalia-studio") {
    log("更新", `zip の中のパッケージ名が違います: ${pkg.name}`);
    throw new UpdateUserError(tr("更新ファイルの中身が別のアプリだったため、更新を中止しました。", "Stopped the update because the update file contains a different app."));
  }
  if (pkg.version !== version) {
    log("更新", `zip の中のアプリのバージョン（${pkg.version}）が更新情報（${version}）と一致しません`);
    throw new UpdateUserError(tr("ダウンロードしたアプリのバージョンが更新情報と一致しないため、更新を中止しました。", "Stopped the update because the downloaded app's version doesn't match."));
  }
}

/** 外部置換スクリプトを detached プロセスとして起動する（現アプリの終了を待機してから置換と再起動を実行させる）。 */
async function launchSwap(plan: SwapPlan): Promise<void> {
  const windows = process.platform === "win32";
  const script = join(updatesDir(), windows ? "swap.ps1" : "swap.sh");
  writeFileSync(script, windows ? WINDOWS_SWAP_SCRIPT : MAC_SWAP_SCRIPT);
  rmSync(plan.result, { force: true });
  rmSync(plan.started, { force: true });
  // 自動テスト用の一時 userData 指定（LIMINALIA_STUDIO_USER_DATA）がある場合は再起動後のアプリにも引き継ぐ
  const env = process.env.LIMINALIA_STUDIO_USER_DATA ? { LIMINALIA_STUDIO_USER_DATA: process.env.LIMINALIA_STUDIO_USER_DATA } : {};
  const { cmd, args } = swapCommand(plan, process.pid, script, process.platform, env);
  const out = openSync(join(updatesDir(), "swap.log"), "w");
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(cmd, args, { detached: true, windowsHide: true, stdio: ["ignore", out, out], cwd: updatesDir() });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  } finally {
    closeSync(out);
  }
}

async function startUpdate(): Promise<void> {
  if (!offer || (phase !== "available" && phase !== "failed")) return;
  if (!offer.file) {
    if (offer.page) await shell.openExternal(offer.page);
    win?.close();
    return;
  }
  const { file, version } = offer;
  const loc = location();
  const plan = loc ? swapPlan(loc, updatesDir(), process.platform) : null;
  // 開始時点で「更新して再起動」と案内していたかどうかを記録する（事前判定で手動展開扱いだった場合はダウンロード後に自動再起動へ進めない）
  const promised = canReplaceApp(loc, process.platform, zipEntries);
  try {
    if (exportRunning()) {
      setPhase("available", tr("書き出しの途中です。終わってからもう一度選んでください。", "An export is running. Try again when it finishes."));
      return;
    }
    const zip = join(updatesDir(), `Liminalia-Studio-${version.replace(/[^\w.-]/g, "_")}.zip`);
    // プロジェクトクローズを一度キャンセルした後の再試行時は、ダウンロード・ハッシュ検証済みの既存 zip を再利用する
    if (phase !== "available" || downloaded !== zip || !existsSync(zip)) {
      // 前回のダウンロード残骸や一時展開ディレクトリをクリーンアップする
      removeTree(updatesDir());
      if (plan) {
        removeTree(plan.staging);
        removeTree(plan.backup);
      }
      mkdirSync(updatesDir(), { recursive: true });
      aborter = new AbortController();
      downloaded = null;
      progress = { done: 0, total: file.size ?? 0 };
      setPhase("downloading");
      let sent = 0;
      log("更新", `ダウンロードします: ${file.url}`);
      await update.download(guardedFetch(aborter.signal), file.url, zip, file, (done, total) => {
        progress = { done, total };
        if (Date.now() - sent > 100) {
          sent = Date.now();
          send();
        }
      });
      aborter = null;
      downloaded = zip;
      log("更新", `ダウンロードしました（SHA-256 が一致）: ${zip}`);
    }
    if (update.sha256File(zip).toLowerCase() !== file.sha256.toLowerCase()) {
      downloaded = null;
      throw new UpdateUserError(tr("更新ファイルのハッシュが一致しません。", "The update file hash does not match."));
    }
    if (process.platform === "win32") zipEntries = zipAppEntries(update.listZip(zip).map((e) => e.name));
    if (!plan || !canReplaceApp(loc, process.platform, zipEntries)) {
      const foreign = foreignEntries(loc, process.platform, zipEntries);
      log("更新", `この場所では入れ替えません: ${loc?.target ?? "開発時"}${foreign.length > 0 ? `（アプリのものと分からない項目: ${foreign.join(", ")}）` : ""}`);
      setPhase("downloaded");
      return;
    }
    if (!promised) {
      // zip 内容との照合で実は自動置換可能と判明した場合も、ボタン表示が「ダウンロード」だったため自動置換はせず確認画面に戻す
      setPhase("available");
      return;
    }
    setPhase("preparing");
    mkdirSync(plan.staging, { recursive: true });
    await (process.platform === "win32" ? prepareWindows(zip, plan, version) : prepareMac(zip, plan, version));
    // ダウンロード・展開中に開始されたゲームエクスポートを中断させないよう、クローズ直前にも再確認する（検証済み zip は残るため再実行時は再ダウンロード不要）。
    // エクスポート中でなければ、ここからアプリ置換完了まで新規エクスポートの開始をロックする
    if (!blockExports()) {
      log("更新", "書き出しの途中なので、入れ替えをやめました");
      removeTree(plan.staging);
      setPhase("available", tr("書き出しの途中なので、入れ替えをやめました。ダウンロードしたファイルは残しています。終わってからもう一度選んでください。", "An export is running, so the update was stopped. The download is kept. Try again when the export finishes."));
      return;
    }
    setPhase("closing");
    if (!(await closeAllForQuit())) {
      log("更新", "閉じるのをやめたので、更新を取りやめました");
      unblockExports();
      removeTree(plan.staging);
      setPhase("available", tr("プロジェクトを閉じるのをやめたので、更新を取りやめました。", "The update was stopped because the project stayed open."));
      return;
    }
    const pending: PendingUpdate = { from: app.getVersion(), to: version, zip, staging: plan.staging, result: plan.result, started: plan.started, backup: plan.backup };
    writeTextFile(pendingFile(), `${JSON.stringify(pending)}\n`);
    await launchSwap(plan);
    log("更新", `終了して入れ替えます: ${app.getVersion()} → ${version}（${plan.target}）`);
    setPhase("restarting");
    app.quit();
    // 万一閉じられないウィンドウが残っていても置換スクリプトを待たせないよう 5 秒後に強制終了する（プロジェクトの未保存データは flush 済み）
    setTimeout(() => app.exit(0), 5000);
  } catch (e) {
    aborter = null;
    unblockExports();
    if (plan) removeTree(plan.staging);
    if (e instanceof Error && e.name === "AbortError") {
      log("更新", "ダウンロードを中止しました");
      setPhase("available");
      return;
    }
    const raw = e instanceof Error ? e.message : String(e);
    log("更新", `更新できませんでした: ${raw}`);
    const shown = e instanceof UpdateUserError
      ? e.message
      : tr("更新の処理中にエラーが発生しました。インターネット接続を確認して、もう一度お試しください。詳しくはログを確認してください。", "An error occurred during the update. Check your internet connection and try again. See the log for details.");
    setPhase("failed", shown);
  }
}

// ---- 次回起動時の結果確認とクリーンアップ ----

/** 外部置換スクリプトが result JSON を書き出すまで待機する（旧バージョンの削除完了前に updates ディレクトリを消さないため）。 */
async function waitForResult(result: string, timeout = 30_000): Promise<void> {
  const started = Date.now();
  while (!existsSync(result) && Date.now() - started < timeout) await new Promise((r) => setTimeout(r, 200));
}

/** 前回終了時に実行された更新置換の結果を確認して一時ファイルを片付ける。失敗・ロールバック時は旧バージョンで起動している旨とダウンロード済み zip の場所を案内する。 */
async function finishPending(): Promise<void> {
  const pending = readJsonFile(pendingFile()) as PendingUpdate | undefined;
  if (!pending) return;
  let outcome = updateOutcome(pending, app.getVersion());
  // 旧バージョンが手動で早期起動された場合など、裏で置換スクリプトがまだ実行中の可能性があるため、
  // 結果確定前に staging を削除して置換処理と競合しないよう完了を待機する
  if (outcome.kind === "failed" && outcome.code === "unknown") {
    outcome = await waitForPendingOutcome(pending, app.getVersion());
    if (outcome.kind === "failed" && outcome.code === "unknown") {
      log("更新", "入れ替えの結果がまだ確認できません。更新の作業ファイルを残します");
      await ask({ type: "warning", title: tr("更新の結果を確認できません", "Couldn't confirm the update"), detail: tr("更新の作業ファイルを残しました。アプリを終了し、少し待ってから起動し直してください。", "The update files were kept. Quit the app, wait a little, and open it again."), buttons: [tr("閉じる", "Close")] });
      return;
    }
  }
  if (outcome.kind === "updated") {
    // 新バージョンでの正常起動を示す完了マーカーファイルを作成する（待機中の置換スクリプトがこれを確認して旧バージョンのバックアップを削除する）
    if (pending.started) {
      try {
        writeFileSync(pending.started, "");
        await waitForResult(pending.result);
      } catch (e) {
        log("更新", `起動できた目印を置けませんでした: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    removeTree(pending.staging);
    if (pending.backup) removeTree(pending.backup);
    log("更新", `更新しました: ${pending.from} → ${pending.to}`);
    removeTree(updatesDir());
    return;
  }
  removeTree(pending.staging);
  log("更新", `入れ替えられませんでした（${outcome.code}${outcome.detail ? `: ${outcome.detail}` : ""}）。現在のバージョン ${app.getVersion()}`);
  rmSync(pendingFile(), { force: true });
  const keep = existsSync(pending.zip);
  const why = outcome.code === "no-start"
    ? tr(`新しいバージョン（${pending.to}）を起動できなかったため、前のバージョン（${app.getVersion()}）に戻しました。`, `The new version (${pending.to}) couldn't start, so the previous version (${app.getVersion()}) was restored.`)
    : tr(`新しいバージョン（${pending.to}）に入れ替えられなかったため、現在のバージョン（${app.getVersion()}）のままです。`, `Couldn't switch to the new version (${pending.to}), so this is still ${app.getVersion()}.`);
  const detail = tr(`${why}\n${keep ? `ダウンロードしたファイル: ${pending.zip}\n` : ""}詳しくはログをご覧ください。`, `${why}\n${keep ? `Downloaded file: ${pending.zip}\n` : ""}See the log for details.`);
  const reveal = process.platform === "darwin" ? tr("Finder で表示", "Show in Finder") : tr("エクスプローラーで表示", "Show in Explorer");
  const r = await ask({ type: "warning", title: tr("更新できませんでした", "The update didn't finish"), detail, buttons: keep ? [tr("閉じる", "Close"), reveal] : [tr("閉じる", "Close")], cancelId: 0 });
  if (r === 1) shell.showItemInFolder(pending.zip);
}

/** スタート画面やメニューの初期化完了後に一度呼び出し、前回更新の後処理とバックグラウンド更新チェックをスケジュールする。 */
export function startUpdater(): void {
  setTimeout(() => void finishPending(), 1000);
  if (updateConfigured()) setTimeout(() => void checkForUpdates(false), STARTUP_DELAY_MS);
}

function handle(name: string, fn: () => unknown): void {
  ipcMain.handle(`update:${name}`, (event: IpcMainInvokeEvent) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error("更新の画面からの呼び出しではありません");
    return fn();
  });
}

export function registerUpdateIpc(): void {
  handle("state", () => state());
  handle("start", () => void startUpdate());
  handle("cancel", () => aborter?.abort());
  handle("later", () => win?.close());
  handle("reveal", () => {
    if (downloaded && existsSync(downloaded)) shell.showItemInFolder(downloaded);
  });
  // アプリ終了時は進行中の更新ダウンロードを中断する
  app.on("before-quit", () => aborter?.abort());
}
