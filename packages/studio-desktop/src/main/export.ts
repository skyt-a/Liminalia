import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { installSteamPlugin, steamPluginInstalled, STEAM_VERSION } from "@liminalia/cli/src/steam-plugin.ts";
import { fileNameProblems, hostPlatform } from "@liminalia/project/file-names";
import { appLanguage, tr } from "../shared/i18n.ts";
import { EXPORT_EVENT, EXPORT_THEME, SETTING_PATHS, type ExportEvent, type ExportJobKind, type ExportState, type ExportTarget, type ExportTargetId, type PackagingId, type VideoRequest } from "../shared/export-api.ts";
import { siteUrl } from "@liminalia/studio/protocol";
import { GUIDE_PAGES, isGuideId } from "../shared/export-guide.ts";
import { samePath } from "../shared/recent.ts";
import { videoStoryOrder, type VideoScene, type VideoStoryMap } from "../shared/video-scenes.ts";
import { unusedVideoOutput } from "../shared/video-output.ts";
import { releaseInfo } from "../shared/release.ts";
import { ask } from "./dialogs.ts";
import { exportGame, patchGame, recordVideo, type ExportResult } from "./engine.ts";
import { flushForRun } from "./flush-studio.ts";
import { log } from "./log.ts";
import { paths } from "./paths.ts";
import { playtestBuild, playtestLines, playtestPassed } from "./playtest.ts";
import type { ProjectEntry } from "./projects.ts";
import { appTheme, sheetColor } from "./theme.ts";
import { serveFolder, type FolderServer } from "@liminalia/cli/src/serve-folder.ts";
import { backgroundCheck, showWhenReady } from "./window-state.ts";

/**
 * ゲームエクスポートおよび動画書き出しウィンドウの管理モジュール（プロジェクトごとに最大 1 ウィンドウ）。
 * 実処理はエンジン側ワーカープロセス（lim build 等と同等）で実行し、開始前に Studio ウィンドウの未保存データを flush する。
 *
 * - プロジェクトウィンドウの子ウィンドウにはしない（エクスポート実行中にプロジェクトを閉じても進捗ウィンドウを残して継続させるため。未実行時は連動して閉じる）。
 *   同じプロジェクトを再度開いてエクスポート画面を要求した場合は、残っている既存ウィンドウを再紐付けして前面に出す。
 * - ジョブ実行中にウィンドウを閉じる操作やアプリ終了（main.ts の before-quit）が行われた場合は中断確認ダイアログを表示する。
 * - 同一出力先ディレクトリへの多重エクスポートは防止する。またアプリ自身の自動アップデート置換処理とは相互に排他制御する。
 * - 完了後は出力されたブラウザ版の一時ローカル配信（serve-folder.ts）や非表示ウィンドウでの自動通しプレイ検証（playtest.ts）を実行できる。
 */

interface ExportSession {
  mode: "export" | "video";
  entry: ProjectEntry;
  win: BrowserWindow;
  running: { cancel(): void } | null;
  /** 現在実行中のジョブの完了 Promise（「中止して終了」選択時の終了待機に使用）。 */
  finished: Promise<void> | null;
  /** ウィンドウ再表示時に復元するこれまでの進捗ログ行。 */
  lines: string[];
  /** ジョブ終了後にウィンドウを自動で閉じるフラグ（実行中のクローズ確認で「中止して閉じる」を選択した場合に true）。 */
  closeWhenDone: boolean;
  /** 「ブラウザで開く」用に起動した出力フォルダ別の一時 HTTP サーバー（エクスポートウィンドウを閉じると停止する）。 */
  servers: Map<string, FolderServer>;
}

const sessions = new Map<number, ExportSession>();

/** 現在のホスト OS 環境で選択可能なエクスポートターゲット一覧を返す。 */
function targets(): ExportTarget[] {
  const mac = process.platform === "darwin";
  // Android ビルドに必要な SDK / JDK の有無はエクスポート実行時にエンジンプロセス側で検証する（未導入時は導入手順を出して停止）
  const android: ExportTarget = { id: "android", available: true };
  return [
    { id: "browser", available: true },
    mac ? { id: "mac", available: true } : { id: "mac", available: false, note: tr("Mac 版は Mac でのみ書き出せます", "Mac version can only be exported on a Mac") },
    { id: "windows", available: true },
    { id: "linux", available: true },
    android,
    // iOS 版は Xcode プロジェクトの出力を行うため macOS のみ有効（署名ビルドと App Store 提出は Xcode 上で行う）
    mac ? { id: "ios", available: true } : { id: "ios", available: false, note: tr("iOS 版は Mac でのみ書き出せます（Xcode が必要です）", "iOS version can only be exported on a Mac (requires Xcode)") },
  ];
}

/** 自動更新 E2E テスト（scripts/update-check.ts）からエクスポート実行中状態を擬似的に保持するためのフラグ。 */
let heldForCheck = false;
export function holdExportForCheck(hold: boolean): void {
  heldForCheck = hold;
}

/** いずれかのプロジェクトでエクスポート系ジョブが実行中かどうか（true の間はアプリの自動更新を開始しない）。 */
export function exportRunning(): boolean {
  return heldForCheck || runningExports().length > 0;
}

/** 現在エクスポート系ジョブ（ビルド、パッチ、通しプレイ等）を実行中のプロジェクトタイトル一覧を返す。 */
export function runningExports(): string[] {
  return [...sessions.values()].filter((s) => s.running).map((s) => s.entry.title);
}

/** アプリ自動更新の置換フェーズに入った後は新規エクスポートの開始をブロックするフラグ。 */
let blocked = false;

/** エクスポートが実行中でなければ新規エクスポートをブロックして true を返す（アプリ自動更新の置換直前に呼び出す。実行中なら false）。 */
export function blockExports(): boolean {
  if (exportRunning()) return false;
  blocked = true;
  return true;
}

export function unblockExports(): void {
  blocked = false;
}

/** 実行中の全エクスポートジョブにキャンセルを要求し、プロセス停止まで待機する（アプリ終了時用）。 */
export async function cancelAllExports(): Promise<void> {
  const waiting = [...sessions.values()]
    .filter((s) => s.running)
    .map((s) => {
      s.running?.cancel();
      return s.finished;
    });
  await Promise.race([Promise.all(waiting), new Promise((r) => setTimeout(r, 10_000))]);
}

/** プロジェクトのビルド出力先ディレクトリを解決する（liminalia.json の paths.out、未設定時は "dist"。lim build と同一規則）。 */
export function outDirOf(root: string): string {
  try {
    const cfg = JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as { paths?: { out?: unknown } };
    return resolve(root, typeof cfg.paths?.out === "string" && cfg.paths.out.trim() ? cfg.paths.out : "dist");
  } catch {
    // liminalia.json を読み取れない場合は既定の出力先（dist）にフォールバックする
    return resolve(root, "dist");
  }
}

/** 現在の表示言語と対象プロジェクトの Studio テーマ設定に合わせてエクスポート画面 HTML を読み込む。 */
function loadExportPage(session: ExportSession): void {
  void session.win.loadFile(paths.page("export"), { query: { lang: appLanguage(), theme: session.entry.theme ?? appTheme(), mode: session.mode } });
}

/** Studio 側でテーマ設定が変更された際、対応するエクスポートウィンドウのテーマも同期更新する。 */
export function showExportTheme(entry: ProjectEntry): void {
  const theme = entry.theme ?? appTheme();
  for (const s of sessions.values()) {
    if (s.entry !== entry || s.win.isDestroyed()) continue;
    s.win.setBackgroundColor(sheetColor(theme));
    s.win.webContents.send(EXPORT_THEME, theme);
  }
}

/** OS のダーク／ライトモード切り替え時に、開いているエクスポートウィンドウの背景色を同期する。 */
export function syncExportWindowColors(): void {
  for (const s of sessions.values()) {
    if (s.win.isDestroyed()) continue;
    s.win.setBackgroundColor(sheetColor(s.entry.theme ?? appTheme()));
  }
}

const windowTitle = (entry: ProjectEntry) => tr(`書き出し — ${entry.title}`, `Export — ${entry.title}`);

export function openExportWindow(entry: ProjectEntry, mode: "export" | "video" = "export"): void {
  for (const s of sessions.values()) {
    // プロジェクトクローズ後も実行継続で残っていたエクスポートウィンドウがあれば、再オープンされたプロジェクトエントリに紐付け直す
    if (!s.win.isDestroyed() && s.mode === mode && (s.entry === entry || samePath(s.entry.root, entry.root))) {
      s.entry = entry;
      s.win.setTitle(windowTitle(entry));
      if (!backgroundCheck && !s.win.isVisible()) s.win.show();
      s.win.focus();
      return;
    }
  }
  const win = new BrowserWindow({
    width: 640,
    height: 760,
    minWidth: 520,
    minHeight: 480,
    title: windowTitle(entry),
    backgroundColor: sheetColor(entry.theme ?? appTheme()),
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false, preload: paths.preloadExport },
  });
  const session: ExportSession = { mode, entry, win, running: null, finished: null, lines: [], closeWhenDone: false, servers: new Map() };
  // ウィンドウ破棄後は webContents.id にアクセスできないため事前に変数へ保持しておく
  const id = win.webContents.id;
  sessions.set(id, session);
  showWhenReady(win);
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.on("close", (e) => {
    // ジョブ実行中に閉じようとした場合は中断確認ダイアログを出し、「中止して閉じる」が選ばれたらジョブ停止後に閉じる
    if (!session.running) return;
    e.preventDefault();
    if (session.closeWhenDone) return;
    void ask({
      type: "warning",
      title: tr("書き出しを中止しますか？", "Stop the export?"),
      detail: tr(`「${session.entry.title}」を書き出しています。閉じると書き出しを中止します。`, `"${session.entry.title}" is being exported. Closing this window stops the export.`),
      buttons: [tr("キャンセル", "Cancel"), tr("中止して閉じる", "Stop and Close")],
      cancelId: 0,
      defaultId: 0,
      parent: win,
    }).then((r) => {
      if (r !== 1 || win.isDestroyed()) return;
      if (!session.running) {
        win.destroy();
        return;
      }
      session.closeWhenDone = true;
      session.running.cancel();
    });
  });
  win.on("closed", () => {
    sessions.delete(id);
    for (const server of session.servers.values()) server.close();
    session.servers.clear();
  });
  loadExportPage(session);
}

/** プロジェクトウィンドウが閉じられた際の連動処理。ジョブ未実行ならエクスポート画面も閉じ、実行中なら画面を残して前面に出す。 */
export function projectClosed(entry: ProjectEntry): void {
  for (const s of sessions.values()) {
    if (s.entry !== entry || s.win.isDestroyed()) continue;
    if (s.running) {
      if (!backgroundCheck && !s.win.isVisible()) s.win.show();
      s.win.focus();
    } else s.win.close();
  }
}

/** liminalia.json から id, title, build.executableName を読み取る（出力ファイル名のプレビュー・バリデーション用）。 */
function namesOf(root: string, title: string): ExportState["names"] {
  try {
    const cfg = JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as { id?: unknown; title?: unknown; build?: { executableName?: unknown } };
    const name = cfg.build?.executableName;
    return { id: String(cfg.id ?? ""), title: typeof cfg.title === "string" ? cfg.title : title, ...(typeof name === "string" ? { build: { executableName: name } } : {}) };
  } catch {
    // liminalia.json の読み取りに失敗した場合は空 ID として返す（実際のエクスポート実行時は lim check でエラー停止する）
    return { id: "", title };
  }
}

/** 出力実行ファイル名を liminalia.json の build.executableName に保存する。全対象 OS で有効なファイル名か検証し、不正ならエラーメッセージを返す。 */
function saveName(root: string, name: string): string | null {
  const problems = (["windows", "mac", "linux"] as const).flatMap((p) => fileNameProblems(name, p).filter((x) => x.level === "error").map((x) => x.message));
  if (problems.length > 0) return [...new Set(problems)].join("\n");
  const file = join(root, "liminalia.json");
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> & { build?: Record<string, unknown> };
  raw.build = { ...(raw.build ?? {}), executableName: name };
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`);
  renameSync(tmp, file);
  log("アプリ", `書き出すファイルの名前を保存しました: ${name}`);
  return null;
}

/** エクスポート関連の保護設定（build.encrypt および saves）を liminalia.json から読み取る。 */
function settingsOf(root: string): ExportState["settings"] {
  try {
    const cfg = JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as { build?: { encrypt?: unknown }; saves?: { location?: unknown; protect?: unknown } };
    const location = cfg.saves?.location;
    return { encrypt: cfg.build?.encrypt === true, savesProtect: cfg.saves?.protect === true, ...(location === "user" || location === "portable" ? { savesLocation: location } : {}) };
  } catch {
    // liminalia.json を読み取れない場合はデフォルト値を返す（エクスポート実行時は lim check でエラー停止する）
    return { encrypt: false, savesProtect: false };
  }
}

/** バージョン、アイコン、コード署名の現在の設定状態を liminalia.json と環境変数から取得する。 */
function releaseOf(root: string): ExportState["release"] {
  let cfg: unknown = {};
  try {
    cfg = JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8"));
  } catch {
    // liminalia.json を読み取れない場合は空オブジェクトとして扱う
  }
  return releaseInfo(cfg, root, { env: process.env, mac: process.platform === "darwin", exists: existsSync });
}

/** 配布アーカイブ形式 ID → liminalia.json の build セクション内の対応キーパス。 */
const PACKAGING: Record<PackagingId, [group: "mac" | "browser", key: "zip" | "dmg"]> = { macZip: ["mac", "zip"], macDmg: ["mac", "dmg"], browserZip: ["browser", "zip"] };

/** 配布アーカイブ形式（build.mac.zip, build.mac.dmg, build.browser.zip）の有効状態を liminalia.json から読み取る。 */
function packagingOf(root: string): ExportState["packaging"] {
  try {
    const cfg = JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as { build?: Record<string, Record<string, unknown> | undefined> };
    const on = (id: PackagingId) => cfg.build?.[PACKAGING[id][0]]?.[PACKAGING[id][1]] === true;
    return { macZip: on("macZip"), macDmg: on("macDmg"), browserZip: on("browserZip") };
  } catch {
    // liminalia.json を読み取れない場合はすべて無効として返す（エクスポート実行時は lim check でエラー停止する）
    return { macZip: false, macDmg: false, browserZip: false };
  }
}

/** 配布アーカイブ形式の選択状態を liminalia.json に保存する（OFF にした項目はキーごと削除し、他プロパティと並び順を維持する）。 */
function savePackaging(root: string, id: PackagingId, on: boolean): void {
  const [group, key] = PACKAGING[id];
  const file = join(root, "liminalia.json");
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> & { build?: Record<string, unknown> };
  const build = { ...(raw.build ?? {}) };
  const part = { ...((build[group] as Record<string, unknown> | undefined) ?? {}) };
  if (on) part[key] = true;
  else delete part[key];
  if (Object.keys(part).length > 0) build[group] = part;
  else delete build[group];
  raw.build = build;
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`);
  renameSync(tmp, file);
  log("アプリ", `配る形を保存しました: build.${group}.${key} = ${on}`);
}

/** エクスポート画面から Studio 側の該当設定セクションへジャンプ可能な設定パス一覧。 */
const SETTINGS = new Set<string>(SETTING_PATHS);

/** liminalia.json の build.variants に定義されたエディション名一覧を取得する（未定義または読み取り失敗時は空配列）。 */
function editionsOf(root: string): string[] {
  try {
    const cfg = JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as { build?: { variants?: unknown } };
    const v = cfg.build?.variants;
    return v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).filter((k) => /^[\w-]+$/.test(k)) : [];
  } catch {
    // liminalia.json を読み取れない場合はエディション一覧を空にする
    return [];
  }
}

/** liminalia.json の build.steam 設定を読み取る（未定義または読み取り失敗時は undefined）。 */
function steamOf(root: string): ExportState["steam"] {
  try {
    const cfg = JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as { build?: { steam?: { appId?: unknown; variants?: unknown; integration?: boolean } } };
    const s = cfg.build?.steam;
    if (!s || typeof s.appId !== "number") return undefined;
    const variants = s.variants && typeof s.variants === "object" ? (s.variants as Record<string, number>) : {};
    return { appId: s.appId, variants, integration: s.integration !== false, installed: s.integration !== false && steamPluginInstalled() };
  } catch {
    // liminalia.json を読み取れない場合は Steam 設定なしとして扱う
    return undefined;
  }
}

/** プロジェクトの論理画面サイズ（liminalia.json の screen、未設定時は 1280×720）を取得する。 */
function screenOf(root: string): { width: number; height: number } {
  try {
    const s = (JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as { screen?: { width?: unknown; height?: unknown } }).screen;
    if (typeof s?.width === "number" && typeof s.height === "number" && s.width > 0 && s.height > 0) return { width: s.width, height: s.height };
  } catch {
    // 読み取り失敗時はデフォルト解像度にフォールバックする
  }
  return { width: 1280, height: 720 };
}

function send(session: ExportSession, e: ExportEvent): void {
  if (e.type === "line") session.lines.push(e.text);
  if (!session.win.isDestroyed()) session.win.webContents.send(EXPORT_EVENT, e);
}

/** 新規ジョブを開始できない状態であればその理由メッセージを返す（開始可能なら null）。 */
function refusal(session: ExportSession): string | null {
  if (blocked) return tr("アプリを更新しています。起動し直してから書き出してください。", "The app is updating. Export after it restarts.");
  // 制限モード（プラグイン無効）のままエクスポートするとプラグイン抜きの異なるゲームが出力されてしまうため拒否する
  if (session.entry.restricted) return tr("プラグインが無効になっているため、書き出しと録画はできません。プロジェクトメニューの「プラグインを読み込む…」で有効にしてから実行してください。", "Plugins are disabled, so this project can't be exported or recorded. Choose Project > Load Plugins… to enable them first.");
  const out = outDirOf(session.entry.root);
  const other = [...sessions.values()].find((s) => s !== session && s.running && samePath(outDirOf(s.entry.root), out));
  return other ? tr(`同じ書き出し先（${out}）に「${other.entry.title}」を書き出しています。終わってから始めてください。`, `"${other.entry.title}" is being exported to the same folder (${out}). Start after it finishes.`) : null;
}

/** 単一のジョブ（ビルド、パッチ、通しプレイ、録画）を実行管理し、完了時に結果を画面へ通知する（closeWhenDone 時はウィンドウを閉じる）。 */
async function runJob(session: ExportSession, kind: ExportJobKind, job: { done: Promise<ExportResult>; cancel(): void }): Promise<ExportResult> {
  session.running = job;
  let finish = () => {
    // 直後の Promise コンストラクタで実際の resolve 関数に差し替えられる初期プレースホルダ
  };
  session.finished = new Promise<void>((r) => {
    finish = r;
  });
  let result: ExportResult;
  try {
    result = await job.done;
  } catch (e) {
    result = { ok: false, outputs: [], message: e instanceof Error ? e.message : String(e) };
  }
  session.running = null;
  finish();
  send(session, { type: "done", kind, ok: result.ok, outputs: result.outputs, ...(result.message ? { message: result.message } : {}) });
  if (session.closeWhenDone && !session.win.isDestroyed()) session.win.destroy();
  else if (!backgroundCheck && !session.win.isDestroyed() && !session.win.isVisible()) session.win.show();
  return result;
}

/** エクスポート・パッチ・録画では、保存完了を確認できない場合は既存ファイルで続行しない。 */
async function flushStudio(session: ExportSession): Promise<boolean> {
  const result = await flushForRun(session.entry);
  if (result.kind === "ok") return true;
  log("アプリ", `保存待ちを済ませられませんでした: ${result.kind === "failed" ? result.message : result.kind}`);
  send(session, { type: "line", text: tr("変更の保存を確認できませんでした", "Could not confirm changes were saved") });
  return false;
}

async function start(session: ExportSession, chosen: ExportTargetId[], steam?: string, edition?: string, feedback = false): Promise<void> {
  if (session.running) return;
  const allowed = new Set(targets().filter((t) => t.available).map((t) => t.id));
  const list = chosen.filter((t) => allowed.has(t));
  if (list.length === 0) return;
  session.lines = [];
  const refused = refusal(session);
  if (refused) {
    send(session, { type: "done", kind: "export", ok: false, outputs: [], message: refused });
    return;
  }
  const { entry } = session;
  let canceled = false;
  let started = false;
  session.running = { cancel: () => { canceled = true; } };
  try {
    if (!await flushStudio(session)) {
      send(session, { type: "done", kind: "export", ok: false, outputs: [], message: tr("変更の保存を確認できなかったため書き出しを中止しました", "Export stopped because saving could not be confirmed") });
      return;
    }
    if (canceled) {
      send(session, { type: "done", kind: "export", ok: false, outputs: [] });
      return;
    }
    const refusedAfter = refusal(session);
    if (refusedAfter) {
      send(session, { type: "done", kind: "export", ok: false, outputs: [], message: refusedAfter });
      return;
    }
    log("アプリ", `書き出します: ${entry.root}（${list.join("、")}${edition ? `、エディション ${edition}` : ""}${feedback ? "、テスト版" : ""}）`);
    started = true;
    const result = await runJob(session, "export", exportGame(entry.root, entry.title, list, steam, edition, feedback, entry.restricted, (text) => send(session, { type: "line", text })));
    log("アプリ", `書き出し${result.ok ? "ました" : "を中止しました"}: ${result.outputs.join("、") || result.message || ""}`);
  } finally {
    if (!started) session.running = null;
  }
}

async function video(session: ExportSession, value: unknown): Promise<void> {
  if (session.running) return;
  session.lines = [];
  const fail = (message: string) => send(session, { type: "done", kind: "video", ok: false, outputs: [], message });
  const refused = refusal(session);
  if (refused) return fail(refused);
  if (!value || typeof value !== "object") return fail(tr("録画の設定が正しくありません", "Invalid recording settings"));
  const o = value as VideoRequest;
  if (typeof o.start !== "string" || !o.start.trim()) return fail(tr("開始シナリオを選択してください", "Select a start script"));
  if (typeof o.out !== "string" || !/^[^\\/:*?"<>|.][^\\/:*?"<>|]*$/.test(o.out) || o.out.endsWith(".")) {
    return fail(tr("出力名にはフォルダ名や使えない記号を含めず、ファイル名だけを入力してください", "Enter a valid file name for the output name without folders or invalid characters"));
  }
  if (!["none", "file", "chapter"].includes(o.split) || !["new", "resume", "redo"].includes(o.mode) ||
      !["pages", "file", "label", "all"].includes(o.range) || typeof o.showLine !== "boolean" || typeof o.avoidBadEndings !== "boolean" ||
      typeof o.auto !== "boolean" || typeof o.audio !== "boolean" || typeof o.until !== "string" || typeof o.endFile !== "string" || typeof o.choose !== "string") {
    return fail(tr("録画の設定が正しくありません。画面を開き直してからもう一度お試しください", "Invalid recording settings. Reopen this window and try again"));
  }
  if ((o.range === "file" || o.range === "label") && !o.endFile) return fail(tr("終了シナリオを選択してください", "Select an end script"));
  if (o.range === "pages" && (!Number.isSafeInteger(o.pages) || o.pages < 1)) return fail(tr("ページ数は 1 以上で指定してください", "Enter a page count of at least 1"));
  if (!Number.isSafeInteger(o.readMs) || o.readMs < 0) return fail(tr("1 ページの表示時間は 0 以上の整数で入力してください", "Enter 0 or a positive integer for time per page"));
  if (o.mode !== "new" && o.split === "none") return fail(tr("続きからの録画や録り直しは、分割を「ファイルごと」または「章ごと」にしてください", "To resume or redo a segment, set Split to By file or By chapter"));
  if (o.mode === "redo" && (!Number.isSafeInteger(o.redo) || o.redo < 1)) return fail(tr("録り直す区切りの番号は 1 以上で指定してください", "Enter a segment number of at least 1 to redo"));
  const name = o.split === "none" && !/\.mp4$/i.test(o.out) ? `${o.out}.mp4` : o.out;
  const out = o.mode === "new" ? unusedVideoOutput(outDirOf(session.entry.root), name, o.split !== "none", existsSync) : join(outDirOf(session.entry.root), name);
  let canceled = false;
  let started = false;
  session.running = { cancel: () => { canceled = true; } };
  try {
    if (!await flushStudio(session)) return fail(tr("変更を保存できなかったため録画を開始しませんでした", "Recording was not started because changes could not be saved"));
    if (canceled) return fail("");
    const refusedAfter = refusal(session);
    if (refusedAfter) return fail(refusedAfter);
    started = true;
    await runJob(session, "video", recordVideo(session.entry.root, session.entry.title, o, out, session.entry.restricted, (text) => send(session, { type: "line", text })));
  } finally {
    if (!started) session.running = null;
  }
}

/** 過去のビルド成果物をダイアログで選択してもらい、それとの差分からアップデートパッチを生成する。 */
async function patch(session: ExportSession, force: boolean): Promise<void> {
  if (session.running) return;
  const { entry } = session;
  // macOS では出力フォルダ・.app バンドル・.zip のいずれも選択可能、他 OS では出力フォルダを選択する
  const mac = process.platform === "darwin";
  let canceled = false;
  let started = false;
  session.running = { cancel: () => { canceled = true; } };
  try {
    const r = await dialog.showOpenDialog(session.win, {
      title: mac
        ? tr("前に書き出したフォルダ、アプリ、または zip を選択", "Choose the previous export (folder, app, or zip)")
        : tr("前に書き出したフォルダを選択", "Choose the previous export folder"),
      defaultPath: outDirOf(entry.root),
      properties: mac ? ["openFile", "openDirectory", "treatPackageAsDirectory"] : ["openDirectory"],
      ...(mac ? { filters: [{ name: "zip", extensions: ["zip"] }] } : {}),
    });
    const base = r.canceled || canceled ? undefined : r.filePaths[0];
    if (!base) return;
    session.lines = [];
    const refused = refusal(session);
    if (refused) {
      send(session, { type: "done", kind: "patch", ok: false, outputs: [], message: refused });
      return;
    }
    if (!await flushStudio(session)) {
      send(session, { type: "done", kind: "patch", ok: false, outputs: [], message: tr("変更の保存を確認できなかったためパッチの作成を中止しました", "Patch creation stopped because saving could not be confirmed") });
      return;
    }
    if (canceled) {
      send(session, { type: "done", kind: "patch", ok: false, outputs: [] });
      return;
    }
    const refusedAfter = refusal(session);
    if (refusedAfter) {
      send(session, { type: "done", kind: "patch", ok: false, outputs: [], message: refusedAfter });
      return;
    }
    log("アプリ", `パッチを作ります: ${entry.root}（前の書き出し: ${base}）`);
    send(session, { type: "line", text: `前の書き出し: ${base}` });
    started = true;
    const result = await runJob(session, "patch", patchGame(entry.root, entry.title, base, force, entry.restricted, (text) => send(session, { type: "line", text })));
    log("アプリ", `パッチ${result.ok ? "を作りました" : "を作れませんでした"}: ${result.outputs.join("、") || result.message || ""}`);
  } finally {
    if (!started) session.running = null;
  }
}

/** 指定パスがプロジェクト出力先配下のブラウザ版ビルド（index.html を含むディレクトリ）か検証し、有効なら正規化パスを返す。 */
function browserBuild(session: ExportSession, path: unknown): string | null {
  if (typeof path !== "string") return null;
  const out = outDirOf(session.entry.root);
  const dir = resolve(path);
  if (!dir.startsWith(out + sep)) return null;
  try {
    const realDir = realpathSync(dir);
    if (!realDir.startsWith(realpathSync(out) + sep)) return null;
    return statSync(realDir).isDirectory() && existsSync(join(realDir, "index.html")) ? realDir : null;
  } catch {
    // 削除済み等で存在しないディレクトリの場合は null を返す
    return null;
  }
}

const NO_BUILD = () => tr("書き出したブラウザ版が見つかりません。もう一度書き出してください。", "The exported browser version wasn't found. Export it again.");

async function openInBrowser(session: ExportSession, path: unknown): Promise<string | null> {
  const dir = browserBuild(session, path);
  if (!dir) return NO_BUILD();
  let server = session.servers.get(dir);
  if (!server) {
    server = await serveFolder(dir);
    session.servers.set(dir, server);
    log("アプリ", `書き出したブラウザ版を配信しています: ${dir}（${server.url}）`);
  }
  await shell.openExternal(server.url);
  return null;
}

async function playtest(session: ExportSession, path: unknown): Promise<void> {
  if (session.running) return;
  session.lines = [];
  const dir = browserBuild(session, path);
  const refused = dir ? refusal(session) : NO_BUILD();
  if (!dir || refused) {
    send(session, { type: "done", kind: "playtest", ok: false, outputs: [], message: refused ?? NO_BUILD() });
    return;
  }
  const run = playtestBuild(dir, { screen: screenOf(session.entry.root), shots: join(outDirOf(session.entry.root), "playtest"), onLine: (text) => send(session, { type: "line", text }) });
  const done = run.done.then((r): ExportResult => {
    for (const text of playtestLines(r)) send(session, { type: "line", text });
    if (playtestPassed(r)) return { ok: true, outputs: [] };
    const reached = r.outcome === "ended" || r.outcome === "title";
    const message =
      r.outcome === "canceled"
        ? tr("通しプレイを中止しました", "Stopped the playthrough")
        : reached
          ? tr(`通しプレイで最後まで進みましたが、エラーが ${r.errors.length} 件ありました`, `The playthrough reached the end, with ${r.errors.length} ${r.errors.length === 1 ? "error" : "errors"}`)
          : tr("通しプレイで最後まで進めませんでした", "The playthrough couldn't reach the end");
    return { ok: false, outputs: r.shot ? [r.shot] : [], message };
  });
  await runJob(session, "playtest", { done, cancel: run.cancel });
}

/** 管理下のエクスポートウィンドウから送信された IPC リクエストのみを受け付けるハンドラ登録ヘルパー。 */
function handle<A extends unknown[], R>(name: string, fn: (session: ExportSession, ...args: A) => R | Promise<R>): void {
  ipcMain.handle(`export:${name}`, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    const session = sessions.get(event.sender.id);
    if (!session) throw new Error("書き出しの画面からの呼び出しではありません");
    return fn(session, ...(args as A));
  });
}

/** アプリの表示言語変更時に、ジョブ未実行のエクスポートウィンドウを新しい言語で再読み込みする（実行中のウィンドウは完了まで維持）。 */
export function reloadExportWindows(): void {
  for (const session of sessions.values()) {
    if (session.running || session.win.isDestroyed()) continue;
    session.win.setTitle(windowTitle(session.entry));
    loadExportPage(session);
  }
}

export function registerExportIpc(): void {
  handle("state", (s): ExportState => {
    const steam = steamOf(s.entry.root);
    const outDir = outDirOf(s.entry.root);
    return {
      title: s.entry.title,
      // 破損した liminalia.json はエクスポート時のチェックで報告されるため、ここでは既定のエントリポイント "start" にフォールバックする
      entry: (() => { try { const cfg = JSON.parse(readFileSync(join(s.entry.root, "liminalia.json"), "utf8")) as { entry?: unknown }; return typeof cfg.entry === "string" && cfg.entry ? cfg.entry : "start"; } catch { return "start"; } })(),
      outDir,
      outDirExists: existsSync(outDir),
      targets: targets(),
      running: s.running !== null,
      log: [...s.lines],
      names: namesOf(s.entry.root, s.entry.title),
      host: hostPlatform(process.platform),
      settings: settingsOf(s.entry.root),
      packaging: packagingOf(s.entry.root),
      editions: editionsOf(s.entry.root),
      release: releaseOf(s.entry.root),
      ...(steam ? { steam } : {}),
    };
  });
  handle("start", (s, chosen: ExportTargetId[], steam?: string, edition?: string, feedback?: unknown) => {
    const name = (v: unknown) => (typeof v === "string" && /^[\w-]+$/.test(v) ? v : undefined);
    // 指定されたエディション名がプロジェクトに実在する場合のみ採用する
    const e = name(edition);
    void start(s, chosen, name(steam), e && editionsOf(s.entry.root).includes(e) ? e : undefined, feedback === true);
  });
  handle("installSteam", async (s) => {
    if (s.running || !steamOf(s.entry.root)?.integration) return false;
    if (steamPluginInstalled()) return true;
    const choice = await ask({
      parent: s.win,
      title: tr("Steam 連携を追加しますか？", "Install Steam integration?"),
      detail: tr(
        `Steam パートナー向けの機能です。npm から steamworks.js ${STEAM_VERSION} をこの端末にダウンロードします。ゲームを配布する前に Steamworks の契約をご確認ください。`,
        `For Steam partners. This downloads steamworks.js ${STEAM_VERSION} from npm to this computer. Check your Steamworks agreement before distributing your game.`,
      ),
      buttons: [tr("追加する", "Install"), tr("キャンセル", "Cancel")],
      defaultId: 1,
    });
    if (choice !== 0 || s.win.isDestroyed() || s.running) return false;
    try {
      await installSteamPlugin();
      if (!steamPluginInstalled()) throw new Error("LIMINALIA_STEAMWORKS_ARCHIVE");
      return true;
    } catch (error) {
      if (!s.win.isDestroyed()) await ask({ parent: s.win, type: "error", title: tr("Steam 連携を追加できませんでした", "Could not install Steam integration"), detail: error instanceof Error ? error.message : String(error), buttons: ["OK"] });
      return false;
    }
  });
  handle("setName", (s, name: unknown) => (typeof name === "string" && !s.running ? saveName(s.entry.root, name) : tr("今は名前を変更できません", "The name can't be changed now")));
  handle("setPackaging", (s, id: unknown, on: unknown) => {
    if (s.running || typeof id !== "string" || !(id in PACKAGING) || typeof on !== "boolean") return;
    savePackaging(s.entry.root, id as PackagingId, on);
  });
  handle("patch", (s, force?: unknown) => patch(s, force === true));
  handle("openSetting", (s, path: unknown) => {
    if (typeof path !== "string" || !SETTINGS.has(path) || s.entry.win.isDestroyed()) return;
    s.entry.win.focus();
    // Studio ウィンドウがクローズ途中の場合はエラーを無視する
    void s.entry.win.webContents.executeJavaScript(`window.__liminaliaStudio?.showSetting?.(${JSON.stringify(path)})`, true).catch(() => undefined);
  });
  handle("cancel", (s) => {
    s.running?.cancel();
  });
  handle("reveal", (s, targetPath: string) => {
    // 対象パスが出力先ディレクトリ配下の場合のみファイルマネージャーで表示する（出力先ルート自体の場合はフォルダを開く）
    const out = resolve(outDirOf(s.entry.root));
    if (typeof targetPath !== "string") return;
    const normalized = resolve(targetPath);
    if (normalized !== out && !normalized.startsWith(out + sep)) return;
    try {
      const realOut = realpathSync(out);
      if (s.entry.restricted) {
        const root = realpathSync(s.entry.root);
        if (realOut !== root && !realOut.startsWith(root + sep)) return;
      }
      if (!statSync(realOut).isDirectory()) return;
      if (normalized === out || !existsSync(normalized)) {
        void shell.openPath(realOut);
        return;
      }
      const realTarget = realpathSync(normalized);
      if (realTarget !== realOut && !realTarget.startsWith(realOut + sep)) return;
      shell.showItemInFolder(realTarget);
    } catch {
      // 実体を確認できなければ OS に渡さない。
    }
  });
  handle("openInBrowser", (s, path: unknown) => openInBrowser(s, path));
  handle("playtest", (s, path: unknown) => playtest(s, path));
  handle("recordVideo", (s, options: unknown) => video(s, options));
  handle("videoScenes", async (s): Promise<VideoScene[]> => {
    if (!s.entry.url) throw new Error(tr("シナリオの一覧を読み込めません", "Cannot load the script list"));
    const base = `${s.entry.url}/__liminalia/studio/api`;
    const [info, map] = await Promise.all([fetch(`${base}/project`), fetch(`${base}/map`)]);
    if (!info.ok || !map.ok) throw new Error(tr("シナリオの一覧を読み込めません", "Cannot load the script list"));
    const project = await info.json() as { files: VideoScene[] };
    return videoStoryOrder(project.files, await map.json() as VideoStoryMap);
  });
  // 公開手順ガイド（許可リスト内の公式ドキュメントページのみ外部ブラウザで開く）
  handle("openGuide", (_s, id: unknown) => (isGuideId(id) ? shell.openExternal(siteUrl(GUIDE_PAGES[id], appLanguage())) : undefined));
}
