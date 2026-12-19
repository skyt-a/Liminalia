import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { STUDIO_API, STUDIO_EXPORT, STUDIO_LANGUAGE, STUDIO_PAGE, STUDIO_PLAY, STUDIO_RESTART, STUDIO_STAGE_WINDOW } from "@liminalia/studio/protocol";
import { app, BrowserWindow, dialog, screen, session, shell, type WebContents } from "electron";
import { fitScreen } from "../shared/bounds.ts";
import { CONFIG_FILE, inspectFolder, type FolderCheck } from "../shared/folder.ts";
import type { ImportKind } from "../shared/welcome-api.ts";
import { appLanguage, asLanguage, tr } from "../shared/i18n.ts";
import { engineProblem, folderProblem, problemDetail, stoppedProblem, timeoutProblem, type Problem } from "../shared/messages.ts";
import { samePath } from "../shared/recent.ts";
import type { StudioTheme } from "../shared/theme.ts";
import { ask, showProblem } from "./dialogs.ts";
import { EngineFailure, startServer, type RunningServer } from "./engine.ts";
import { openExportWindow, projectClosed, showExportTheme } from "./export.ts";
import { log } from "./log.ts";
import { paths } from "./paths.ts";
import { addRecent, forgetRecent, recentProjects } from "./recent-store.ts";
import { changeLanguage } from "./language.ts";
import { appTheme, sheetColor } from "./theme.ts";
import { backgroundCheck, initialBounds, rememberBounds, showWhenReady } from "./window-state.ts";
import { confirmUnload } from "./unload-guard.ts";
import { setupSpellcheck } from "./spellcheck.ts";
import { holdForTerms, termsAccepted } from "./terms.ts";
import { waitForStudio } from "../shared/studio-wait.ts";
import { MAC_ACCESS_WAIT_MS, macProtectedFolder } from "../shared/mac-access.ts";
import { allowPlugins } from "../shared/restricted-open.ts";
import { matchesReview, reviewCode, type CodeReview } from "../shared/code-review.ts";
import { rememberAllowedRoot, rememberRestrictedRoot, restrictedOnOpen } from "./restricted-store.ts";

/**
 * プロジェクトウィンドウのライフサイクル管理モジュール（プロジェクトごとに 1 つの BrowserWindow と 1 つの開発サーバーを割り当てる）。
 * 起動時はまず「開いています」画面を表示し、開発サーバーの起動完了後に Studio 画面（STUDIO_PAGE）へ遷移させる。
 * クローズ時は Studio 側の未保存データの保存完了（flush）を待ってから開発サーバーを停止する。
 */

export type { StudioTheme };

export interface ProjectEntry {
  root: string;
  title: string;
  screen: { width: number; height: number };
  win: BrowserWindow;
  server: RunningServer | null;
  /** 開発サーバーの Studio 用ベース URL（`http://127.0.0.1:<ポート>`。サーバー起動完了までは null）。 */
  url: string | null;
  /** ゲーム画面（プレビュー、テストプレイ）用の別ポートオリジン URL（サーバー起動完了までは null）。 */
  gameUrl?: string | null;
  player: BrowserWindow | null;
  /** このプロジェクトの Studio からポップアップ表示された別ウィンドウプレビュー。 */
  stagePopup?: BrowserWindow | null;
  /** クローズ許可済みフラグ（未保存データの保存が完了した、またはユーザーが保存せず閉じることを選択した場合に true）。 */
  allowClose: boolean;
  closing: Promise<boolean> | null;
  closed: boolean;
  /** 初回オープン（プロジェクト用の Vite キャッシュがまだ無い状態での起動）かどうか。 */
  firstOpen?: boolean;
  /** 開発サーバーを再起動処理中かどうか（restartProject 実行中フラグ）。 */
  restarting: boolean;
  /**
   * 制限モード（プロジェクト内プラグインのコードを実行しないモード、shared/restricted-open.ts）で開いているかどうか。
   * openProject 時に決定し、再起動やエクスポートにも引き継ぐ。解除されるのは askToLoadPlugins の確認ダイアログで許可された場合のみ。
   */
  restricted: boolean;
  /** プラグイン読み込み確認ダイアログを表示中かどうか（多重表示防止用）。 */
  askingPlugins?: boolean;
  /** Studio 画面のテーマ設定（setTheme で通知されるまでは "auto"）。エクスポートウィンドウのテーマ同期に使用する。 */
  theme?: StudioTheme;
  /** ウィンドウクローズと開発サーバー停止の両方が完了した時点で解決する Promise。 */
  stopped: Promise<void>;
  markStopped: () => void;
}

const entries: ProjectEntry[] = [];
const listeners = { change: [] as (() => void)[], lastClosed: [] as (() => void)[], opened: [] as (() => void)[], importChosen: [] as ((pick: ImportChoice) => void)[] };

/** 「プロジェクトを開く」で選択された、インポート新規作成が可能な他エンジン（TyranoScript / Ren'Py）のプロジェクト情報。 */
export type ImportChoice = { kind: ImportKind; root: string; title: string; screen: { width: number; height: number }; language: "ja" | "en" };

export const isDev = !app.isPackaged;

/** プロジェクトウィンドウの開閉やフォーカス変化時のリスナーを登録する（メニュー再構築用）。 */
export function onProjectsChange(listener: () => void): void {
  listeners.change.push(listener);
}
/** 開いていた最後のプロジェクトウィンドウがユーザー操作で閉じられた際のリスナーを登録する（スタート画面復帰用）。 */
export function onLastProjectClosed(listener: () => void): void {
  listeners.lastClosed.push(listener);
}
/**
 * プロジェクトウィンドウが開いた際のリスナーを登録する（開発サーバー起動後、ウィンドウ表示時点で 1 度だけ発火しスタート画面を閉じる）。
 * Studio 画面の完全ロード完了までは待たない（初回起動時はロードに時間がかかり、スタート画面が前面に残り続けてしまうのを防ぐため）。
 * 開発サーバーの起動失敗時および再起動時（restartProject）には発火しない。
 */
export function onProjectOpened(listener: () => void): void {
  listeners.opened.push(listener);
}
const changed = () => {
  for (const l of listeners.change) l();
};

export function openProjects(): readonly ProjectEntry[] {
  return entries;
}

/** 現在フォーカスされているプロジェクトエントリを返す（テストプレイウィンドウにフォーカスがある場合も対応するプロジェクトを返す）。 */
export function focusedProject(): ProjectEntry | null {
  return projectOfWindow(BrowserWindow.getFocusedWindow());
}

/** 指定した BrowserWindow（Studio ウィンドウまたはテストプレイウィンドウ）に対応するプロジェクトエントリを返す。 */
export function projectOfWindow(win: BrowserWindow | null | undefined): ProjectEntry | null {
  if (!win) return null;
  return entries.find((e) => e.win === win || e.player === win) ?? null;
}

/** セキュリティ強化された既定の WebPreferences（Node 統合無効・コンテキスト分離・サンドボックス有効）。 */
export function safePreferences(): Electron.WebPreferences {
  return { contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false, devTools: isDev };
}

// ---- プロジェクトのオープン処理 ----

/**
 * 指定パス（プロジェクトフォルダまたは liminalia.json）のプロジェクトを開く。無効なパスの場合は対処方法を案内するダイアログを表示する。
 * 正常に開いた（または既に開いているウィンドウを前面化した）場合は true を返す。
 */
export async function openProject(input: string): Promise<boolean> {
  // 利用規約に未同意の場合はオープン対象として保留し、同意完了後に開く（terms.ts）
  if (!termsAccepted()) {
    holdForTerms(input);
    return false;
  }
  const check = inspectFolder(input);
  if (check.kind !== "project") return resolveFolderProblem(check, input);

  const focusOpen = () => {
    const open = entries.find((e) => samePath(e.root, check.root));
    if (!open) return false;
    if (open.win.isMinimized()) open.win.restore();
    open.win.focus();
    return true;
  };
  if (focusOpen()) return true;
  // 外部からダウンロードされたプロジェクト等は制限モードで開く（スタート画面、履歴、ドラッグ＆ドロップ、CLI 引数、セッション復元の全経路で共通）
  const restricted = await restrictedOnOpen(check.root);
  // 検疫属性等の非同期チェック中に同一プロジェクトが別経路で既に開かれた場合はそのウィンドウを前面化して終了
  if (focusOpen()) return true;
  const entry = createProjectWindow(check, restricted);
  let server: RunningServer;
  try {
    server = await startProjectServer(entry);
  } catch (e) {
    log("アプリ", `プロジェクトを開けませんでした: ${entry.root}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    entry.allowClose = true;
    if (!entry.win.isDestroyed()) entry.win.destroy();
    await showProblem(failureProblem(e));
    return false;
  }
  // 開発サーバーの起動待機中にウィンドウが閉じられた場合はサーバーを停止して終了
  if (entry.closed) {
    await server.stop();
    return false;
  }
  entry.server = server;
  entry.url = server.url;
  entry.gameUrl = server.gameUrl;
  server.onUnexpectedExit((code) => void serverStopped(entry, code));
  addRecent(check.root, check.title);
  log("アプリ", `プロジェクトを開きました: ${check.title}（${check.root}）${server.url}`);
  changed();
  // プロジェクトウィンドウが立ち上がった時点でスタート画面を閉じる（Studio 本体の読み込み完了までは待たない）
  for (const l of listeners.opened) l();
  const page = await studioPage(entry, server.url, { offerRestart: true });
  // Studio API 待機中にウィンドウが閉じられた、または「開き直す」で再起動に切り替わった場合は現在のロード処理を中断する
  if (page === null) return !entry.closed;
  await entry.win.loadURL(page).catch((e: Error) => log("アプリ", `Studio を読み込めませんでした: ${e.message}`));
  changed();
  return true;
}

/**
 * プロジェクトの開発サーバーを起動する（初回オープンおよび再起動時共通）。
 * macOS で書類フォルダ等の TCC 保護領域にプロジェクトがあり（shared/mac-access.ts）、MAC_ACCESS_WAIT_MS 経過しても起動しない場合は、
 * OS のアクセス許可ダイアログが背面に隠れていないか確認を促す案内をローディング画面とログに出力する。
 */
async function startProjectServer(entry: ProjectEntry): Promise<RunningServer> {
  let noted = false;
  const timer =
    process.platform === "darwin" && macProtectedFolder(entry.root, app.getPath("home"))
      ? setTimeout(() => {
          if (entry.closed || entry.win.isDestroyed()) return;
          noted = true;
          log("アプリ", `開発サーバーが ${MAC_ACCESS_WAIT_MS / 1000} 秒たっても立ちません。macOS がフォルダへのアクセスを確認している（確認のダイアログがほかのウィンドウの後ろに出ている）かもしれません: ${entry.root}`);
          const note = tr("macOS がこのフォルダへのアクセスを確認しています。確認のダイアログがほかのウィンドウの後ろに出ていないか確認してください", "macOS is checking access to this folder. Check whether a confirmation dialog is hidden behind other windows");
          void entry.win.loadURL(loadingPage(entry, { note })).catch((e: Error) => log("アプリ", `「開いています」に macOS のアクセスの確認を出せませんでした: ${e.message}`));
        }, MAC_ACCESS_WAIT_MS)
      : null;
  try {
    const server = await startServer(entry.root, entry.title, (warning) => void showProblem(engineProblem(warning), { parent: entry.win, warning: true }), entry.restricted);
    if (server.restricted) entry.restricted = true;
    return server;
  } finally {
    if (timer) clearTimeout(timer);
    if (noted && !entry.closed && !entry.win.isDestroyed()) {
      log("アプリ", `開発サーバーが立ちました（macOS のアクセスの確認を待った可能性があります）: ${entry.root}`);
      void entry.win.loadURL(loadingPage(entry)).catch((e: Error) => log("アプリ", `「開いています」を出し直せませんでした: ${e.message}`));
    }
  }
}

function failureProblem(e: unknown): Problem {
  if (e instanceof EngineFailure) {
    const err = e.error;
    if (err.code === "timeout") return timeoutProblem(60);
    if (err.code === "exited") return stoppedProblem(err.exitCode);
    return engineProblem(err);
  }
  return engineProblem({ code: "unknown", message: e instanceof Error ? e.message : String(e) });
}

/**
 * 開発サーバーの Studio API（STUDIO_API/project）が応答可能になるまで待機し（shared/studio-wait.ts）、読み込むべき Studio 画面 URL を返す。
 * サーバー側がエラーを返した場合（プロジェクト設定破損など）は内蔵の「準備中」エラー画面 URL を返す。
 * デスクトップ版であることを示す `?desktop=1` を付与し、query に指定があれば再起動前のファイル・行・タブ位置（file, line, surface）を引き継ぐ。
 * 待機中にウィンドウクローズやサーバー再起動が発生した場合は null を返す。offerRestart: true の場合は長時間待機時に「開き直す」ボタンを表示する。
 */
async function studioPage(entry: ProjectEntry, url: string, o: { query?: URLSearchParams; offerRestart?: boolean } = {}): Promise<string | null> {
  const r = await waitForStudio(`${url}${STUDIO_API}/project`, {
    fetch: (u, init) => fetch(u, init),
    alive: () => !entry.closed && entry.url === url && !entry.win.isDestroyed(),
    onSlow: (waited) => {
      log("アプリ", `Studio の読み込みを待っています（${Math.round(waited / 1000)} 秒）: ${entry.title}`);
      if (o.offerRestart && !entry.win.isDestroyed()) {
        void entry.win.loadURL(loadingPage(entry, { restart: `${url}${STUDIO_RESTART}` })).catch((e: Error) => log("アプリ", `「開き直す」を出せませんでした: ${e.message}`));
      }
    },
  });
  if (r === null) return null;
  if (r.kind === "ready") {
    const q = new URLSearchParams({ desktop: "1", lang: appLanguage(), theme: entry.theme ?? appTheme() });
    // 再起動前に開いていたファイル・行番号、およびプラグインタブからの再起動時の surface=plugins をクエリに引き継ぐ
    for (const key of ["file", "line", "surface"]) {
      const v = o.query?.get(key);
      if (v) q.set(key, v);
    }
    return `${url}${STUDIO_PAGE}?${q}`;
  }
  log("アプリ", `Studio を開けないのでエラー画面にします: ${entry.title}: HTTP ${r.status}${r.error ? ` / ${r.error.replace(/\n/g, " / ")}` : ""}`);
  const reason = tr("プロジェクトを読み込めませんでした。もう一度開き直すか、ログを確認してください。", "Couldn't load the project. Try reopening it or check the log for details.");
  return localPage("pending", { title: entry.title, url, reason, restart: `${url}${STUDIO_RESTART}` });
}

/** E2E 検証スクリプト（scripts/nav-check.ts）から「準備中」画面と「開き直す」導線を検証するためのテスト用ヘルパー。 */
export function showPendingForCheck(entry: ProjectEntry, reason: string): void {
  if (!entry.url) return;
  void entry.win.loadURL(localPage("pending", { title: entry.title, url: entry.url, reason, restart: `${entry.url}${STUDIO_RESTART}` }));
}

function loadingPage(entry: ProjectEntry, extra: Record<string, string> = {}): string {
  return localPage("loading", { title: entry.title, ...(entry.firstOpen ? { first: "1" } : {}), ...extra });
}

export function localPage(name: "loading" | "pending", params: Record<string, string>): string {
  const u = pathToFileURL(paths.page(name));
  for (const [k, v] of Object.entries({ theme: appTheme(), ...params, lang: appLanguage() })) u.searchParams.set(k, v);
  return u.href;
}

/** アプリテーマまたは OS カラースキーム変更時に、開いている全プロジェクトウィンドウの背景色とエクスポート画面の配色を同期する。 */
export function syncProjectThemes(themeChanged = false): void {
  const theme = appTheme();
  for (const entry of entries) {
    if (entry.win.isDestroyed()) continue;
    if (themeChanged) entry.theme = theme;
    entry.win.setBackgroundColor(sheetColor(entry.theme ?? theme));
    if (themeChanged) showExportTheme(entry);
  }
}

/** Liminalia プロジェクトとして開けないパスが選択された際、理由を説明し代替候補（親・子フォルダや他エンジンインポート）があれば提示する。 */
async function resolveFolderProblem(check: Exclude<FolderCheck, { kind: "project" }>, input: string): Promise<boolean> {
  const problem = folderProblem(check)!;
  log("アプリ", `プロジェクトを開けません: ${problem.title}（${input}）`);
  const detail = problemDetail(problem);
  switch (check.kind) {
    case "inside": {
      const r = await ask({ title: problem.title, detail, buttons: [tr(`「${check.title}」を開く`, `Open "${check.title}"`), tr("選び直す…", "Choose Again…"), tr("キャンセル", "Cancel")] });
      if (r === 0) return openProject(check.root);
      if (r === 1) return chooseAndOpenProject();
      return false;
    }
    case "contains": {
      const shown = check.projects.slice(0, 4);
      const r = await ask({ title: problem.title, detail, buttons: [...shown.map((p) => tr(`「${p.title}」を開く`, `Open "${p.title}"`)), tr("選び直す…", "Choose Again…"), tr("キャンセル", "Cancel")] });
      if (r < shown.length) return openProject(shown[r]!.root);
      if (r === shown.length) return chooseAndOpenProject();
      return false;
    }
    case "missing": {
      const known = recentProjects().some((p) => samePath(p.root, check.picked));
      const buttons = known ? [tr("場所を選ぶ…", "Locate…"), tr("最近使ったプロジェクトから外す", "Remove from Recent"), tr("キャンセル", "Cancel")] : [tr("選び直す…", "Choose Again…"), tr("キャンセル", "Cancel")];
      const r = await ask({ type: "warning", title: problem.title, detail, buttons });
      if (r === 0) {
        const opened = await chooseAndOpenProject();
        if (opened && known) forgetRecent(check.picked);
        return opened;
      }
      if (known && r === 1) forgetRecent(check.picked);
      return false;
    }
    case "broken": {
      const r = await ask({ type: "error", title: problem.title, detail, buttons: [tr("設定ファイルを表示", "Show Settings File"), tr("閉じる", "Close")] });
      if (r === 0) shell.showItemInFolder(join(check.root, CONFIG_FILE));
      return false;
    }
    case "tyrano":
    case "renpy": {
      // 他エンジンのプロジェクトが選択された場合はインポート新規作成を提案し、選ばれたらスタート画面の新規作成フォームへ引き継ぐ
      const r = await ask({ title: problem.title, detail, buttons: [tr("インポートして新しいプロジェクトを作る", "Import into a new project"), tr("選び直す…", "Choose Again…"), tr("キャンセル", "Cancel")] });
      const language = check.kind === "renpy" ? check.language : "ja";
      if (r === 0) for (const l of listeners.importChosen) l({ kind: check.kind, root: check.root, title: check.title, screen: check.screen, language });
      if (r === 1) return chooseAndOpenProject();
      return false;
    }
    case "other": {
      const r = await ask({ type: "warning", title: problem.title, detail, buttons: [tr("選び直す…", "Choose Again…"), tr("キャンセル", "Cancel")] });
      if (r === 0) return chooseAndOpenProject();
      return false;
    }
  }
}

/** 「プロジェクトを開く」で他エンジンのプロジェクトが選択され、インポート新規作成が選ばれた際のリスナーを登録する（welcome.ts 側でフォームを開く）。 */
export function onImportChosen(listener: (pick: ImportChoice) => void): void {
  listeners.importChosen.push(listener);
}

/** OS のフォルダ選択ダイアログを表示してプロジェクトを開く。 */
export async function chooseAndOpenProject(): Promise<boolean> {
  if (!termsAccepted()) {
    holdForTerms();
    return false;
  }
  const picked = await chooseProjectFolder();
  return picked ? openProject(picked) : false;
}

export async function chooseProjectFolder(): Promise<string | null> {
  const parent = BrowserWindow.getFocusedWindow();
  const mac = process.platform === "darwin";
  const options: Electron.OpenDialogOptions = {
    title: tr("プロジェクトを開く", "Open Project"),
    // macOS ではフォルダに加えて liminalia.json ファイル自体の直接選択も許可する
    properties: mac ? ["openDirectory", "openFile"] : ["openDirectory"],
    buttonLabel: tr("開く", "Open"),
    message: tr("プロジェクトのフォルダ（liminalia.json が入っているフォルダ）を選んでください", "Choose the project folder (the folder containing liminalia.json)"),
    ...(mac ? { filters: [{ name: tr("プロジェクト設定（liminalia.json）", "Project settings (liminalia.json)"), extensions: ["json"] }] } : {}),
  };
  const r = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return r.canceled ? null : (r.filePaths[0] ?? null);
}

// ---- ウィンドウ生成とナビゲーション保護 ----

function createProjectWindow(check: Extract<FolderCheck, { kind: "project" }>, restricted: boolean): ProjectEntry {
  const theme = appTheme();
  const bounds = initialBounds(check.root, { width: 1440, height: 900 }, { width: 900, height: 600 });
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 600,
    title: `${check.title} — Liminalia Studio`,
    backgroundColor: sheetColor(theme),
    show: false,
    // Studio 画面には用途別に限定した preload-studio のみを割り当てる（IPC 受信は studio-ipc.ts）。
    // Chromium のスペルチェックを有効化する（非日本語プロジェクトの台詞・地の文のみに spellcheck 属性を付与する制御は Studio 側で行う。spellcheck.ts）
    webPreferences: { ...safePreferences(), spellcheck: true, preload: paths.preloadStudio },
  });
  if (bounds.maximized && !backgroundCheck) win.maximize();
  setupSpellcheck(win, check.root);
  // macOS のウィンドウタイトルバーにプロキシアイコンを設定する（⌘ クリックでパス階層を表示可能）
  if (process.platform === "darwin") win.setRepresentedFilename(check.root);

  let markStopped = () => {};
  const stopped = new Promise<void>((resolve) => {
    markStopped = resolve;
  });
  const firstOpen = !existsSync(join(paths.cacheFor(check.root), "vite"));
  const entry: ProjectEntry = { root: check.root, title: check.title, screen: check.screen, win, server: null, url: null, player: null, allowClose: false, closing: null, closed: false, firstOpen, restarting: false, restricted, theme, stopped, markStopped };
  entries.push(entry);
  guardNavigation(win.webContents, () => [entry.url, entry.gameUrl ?? null], (query) => void restartProject(entry, query), (action, query) => (action === "play" ? openPlayer(entry, query) : void exportProject(entry, query.get("mode") === "video" ? "video" : "export")));
  win.webContents.on("did-create-window", (child, details) => {
    if (details.frameName !== STUDIO_STAGE_WINDOW) return;
    entry.stagePopup = child;
    child.once("closed", () => { if (entry.stagePopup === child) entry.stagePopup = null; });
  });
  confirmUnload(win.webContents, () => entry.allowClose);
  showWhenReady(win);
  win.on("page-title-updated", (e) => e.preventDefault());
  win.on("focus", changed);
  win.on("close", (e) => {
    if (entry.allowClose) {
      rememberBounds(entry.root, win);
      return;
    }
    e.preventDefault();
    void requestClose(entry);
  });
  win.on("closed", () => void afterClosed(entry));
  void win.loadURL(loadingPage(entry));
  changed();
  return entry;
}

/**
 * WebContents のナビゲーションを制限する。開発サーバー内の同一オリジン遷移は許可し、外部の http(s) URL は OS の既定ブラウザで開く。
 * Studio オリジンからの STUDIO_LANGUAGE / STUDIO_RESTART / STUDIO_PLAY / STUDIO_EXPORT への遷移をフックし、
 * それぞれ言語切り替え、開発サーバー再起動（onRestart）、テストプレイ／エクスポート起動（onAction、クエリパラメータ付き）を実行する。
 */
export function guardNavigation(contents: WebContents, origins: () => readonly (string | null)[], onRestart?: (query: URLSearchParams) => void, onAction?: (action: "play" | "export", query: URLSearchParams) => void): void {
  const originOf = (target: string) => {
    try {
      return new URL(target).origin;
    } catch {
      // URL としてパースできない文字列は外部遷移とみなしてブロックする
      return null;
    }
  };
  const inside = (target: string) => {
    const o = originOf(target);
    return o !== null && origins().some((base) => base !== null && originOf(base) === o);
  };
  /** Studio 側のオリジンかどうかを判定する（言語変更・再起動・テストプレイ・エクスポート要求は Studio オリジンからのみ受け付ける）。 */
  const studio = (target: string) => {
    const base = origins()[0];
    return !!base && originOf(target) === originOf(base);
  };
  const external = (target: string) => {
    if (/^https?:/i.test(target) && !inside(target)) void shell.openExternal(target);
  };
  contents.on("will-navigate", (e) => {
    const target = e.url;
    // ゲーム側オリジンからの制御パス遷移は拒否する（ゲーム内スクリプトから勝手に再起動やエクスポートを起動させないため）。
    // アプリ内蔵のローカル画面（file: スキームのローディング画面・準備中画面）にある「開き直す」ボタンからの遷移は許可する
    const by = e.initiator?.url ?? "";
    const fromStudio = e.isMainFrame && (studio(by) || by.startsWith("file:"));
    // Studio からの表示言語切り替え要求（Studio 側で未保存データの保存を完了してから遷移してくる）
    if (fromStudio && studio(target) && new URL(target).pathname === STUDIO_LANGUAGE) {
      e.preventDefault();
      const language = asLanguage(new URL(target).searchParams.get("lang"));
      if (language) changeLanguage(language);
      return;
    }
    if (onRestart && fromStudio && studio(target) && new URL(target).pathname === STUDIO_RESTART) {
      e.preventDefault();
      onRestart(new URL(target).searchParams);
      return;
    }
    const path = studio(target) ? new URL(target).pathname : null;
    if (onAction && fromStudio && (path === STUDIO_PLAY || path === STUDIO_EXPORT)) {
      e.preventDefault();
      onAction(path === STUDIO_PLAY ? "play" : "export", new URL(target).searchParams);
      return;
    }
    // 非許可オリジンから Studio 制御用パスへの直接遷移は開発サーバーへ到達させずブロックする
    if (path === STUDIO_LANGUAGE || path === STUDIO_RESTART || path === STUDIO_PLAY || path === STUDIO_EXPORT) {
      e.preventDefault();
      return;
    }
    if (inside(target)) return;
    e.preventDefault();
    external(target);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (inside(url)) return { action: "allow", overrideBrowserWindowOptions: { webPreferences: safePreferences(), autoHideMenuBar: true, ...(backgroundCheck ? { show: false } : {}) } };
    external(url);
    return { action: "deny" };
  });
}

/**
 * 開発サーバーを再起動して Studio 画面を開き直す（liminalia.json やコマンドプラグインが変更された際、Studio の「更新」等から要求される）。
 * 旧開発サーバーを参照しているテストプレイウィンドウは閉じてから再起動する。
 */
export async function restartProject(entry: ProjectEntry, query: URLSearchParams = new URLSearchParams()): Promise<void> {
  if (entry.restarting || entry.closed) return;
  entry.restarting = true;
  try {
    const old = entry.server;
    entry.server = null;
    entry.url = null;
    entry.gameUrl = null;
    if (entry.player && !entry.player.isDestroyed()) entry.player.destroy();
    entry.player = null;
    changed();
    log("アプリ", `開発サーバーを起動し直します: ${entry.title}`);
    entry.firstOpen = false;
    // ローディング画面の表示に失敗した場合でも開発サーバーの再起動処理自体は続行する
    await entry.win.loadURL(loadingPage(entry)).catch(() => undefined);
    if (old) await old.stop();
    let server: RunningServer;
    try {
      server = await startProjectServer(entry);
    } catch (e) {
      log("アプリ", `プロジェクトを開き直せませんでした: ${entry.root}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      entry.allowClose = true;
      if (!entry.win.isDestroyed()) entry.win.close();
      await showProblem(failureProblem(e));
      return;
    }
    if (entry.closed) {
      await server.stop();
      return;
    }
    entry.server = server;
    entry.url = server.url;
    entry.gameUrl = server.gameUrl;
    server.onUnexpectedExit((code) => void serverStopped(entry, code));
    changed();
    const page = await studioPage(entry, server.url, { query });
    if (page !== null) await entry.win.loadURL(page).catch((e: Error) => log("アプリ", `Studio を読み込めませんでした: ${e.message}`));
    changed();
  } finally {
    entry.restarting = false;
  }
}

/**
 * 制限モードで開いているプロジェクトのプラグイン読み込み許可をユーザーに確認する（Studio ヘッダーバーまたはメニューから呼び出し）。
 * レンダラ側は信頼せず、メインプロセスが出す OS ネイティブダイアログ（デフォルトおよびキャンセルは「キャンセル」）で同意を得る。
 * 許可された場合は許可リストに記録し、未保存変更を flush したうえで制限モードを解除して開発サーバーを再起動する。
 */
export async function askToLoadPlugins(entry: ProjectEntry): Promise<void> {
  if (entry.closed) return;
  let reviewed: CodeReview | null = null;
  let failed = false;
  await allowPlugins({
    restricted: entry.restricted,
    busy: entry.askingPlugins === true || entry.restarting,
    confirm: async () => {
      entry.askingPlugins = true;
      try {
        const before = await reviewCode(entry.root, app.getVersion());
        if (!before) {
          failed = true;
          return false;
        }
        if (entry.closed || entry.restarting) return false;
        const r = await ask({
          type: "warning",
          title: tr("このプロジェクトのプラグインを読み込みますか？", "Load this project's plugins?"),
          detail: tr(
            `信頼できる作成元のプロジェクトの場合のみ「読み込む」を選択してください。プラグインのプログラムは、このパソコン上で制限なく動作します。\nプラグイン ${before.plugins} 件、確認したファイル ${before.files} 件。次回は確認したコードと設定が同じ場合に限り読み込みます。\n\nフォルダ: ${entry.root}`,
            `Choose Load Plugins only if you trust the source of this project. Plugin code will run on this computer without restrictions.\nPlugins: ${before.plugins}. Files checked: ${before.files}. Automatic loading applies only while the checked code and settings match.\n\nFolder: ${entry.root}`,
          ),
          buttons: [tr("キャンセル", "Cancel"), tr("読み込む", "Load Plugins")],
          cancelId: 0,
          defaultId: 0,
          parent: entry.win,
        });
        if (r !== 1 || entry.closed || !await flushBeforeRestart(entry)) return false;
        // 確認ダイアログの表示中や保存中に実行設定・プラグインが変わった場合は、再確認が必要。
        if (!await matchesReview(entry.root, app.getVersion(), before.digest)) {
          failed = true;
          return false;
        }
        if (entry.closed || entry.restarting) return false;
        reviewed = before;
        return true;
      } finally {
        entry.askingPlugins = false;
      }
    },
    remember: () => {
      if (!reviewed || !rememberAllowedRoot(entry.root, reviewed)) {
        failed = true;
        return false;
      }
      entry.restricted = false;
      log("アプリ", `プラグインを読み込むことにしました: ${entry.root}`);
    },
    restart: () => restartProject(entry),
  });
  if (failed && !entry.closed) {
    await ask({
      type: "warning", title: tr("プラグインを読み込みませんでした", "Plugins were not loaded"),
      detail: tr("確認中に内容が変わったか、コードの読み取りまたは許可の保存ができませんでした。制限付きのままです。ファイルを確認してから、もう一度お試しください。",
        "The code changed, could not be read, or approval could not be saved. Restricted mode is still on. Check the project files and try again."),
      buttons: [tr("閉じる", "Close")], parent: entry.win,
    });
  }
}

/**
 * メニュー「制限付きで開く…」のハンドラ。フォルダを選択させ、検疫属性の有無にかかわらず制限モードで開いて記録する
 * （次回以降も「プラグインを読み込む…」で解除するまで制限モードで開く。既に開いているプロジェクトなら flush 後に制限モードで再起動する）。
 */
export async function chooseAndOpenRestricted(): Promise<boolean> {
  if (!termsAccepted()) {
    holdForTerms();
    return false;
  }
  const picked = await chooseProjectFolder();
  if (!picked) return false;
  const check = inspectFolder(picked);
  const root = check.kind === "project" || check.kind === "inside" ? check.root : null;
  if (!root) {
    const problem = folderProblem(check)!;
    log("アプリ", `制限付きで開けません: ${problem.title}（${picked}）`);
    await ask({ type: "warning", title: problem.title, detail: problemDetail(problem), buttons: [tr("閉じる", "Close")] });
    return false;
  }
  rememberRestrictedRoot(root);
  const open = entries.find((e) => samePath(e.root, root));
  if (open && !open.restricted) {
    if (open.win.isMinimized()) open.win.restore();
    open.win.focus();
    if (!(await flushBeforeRestart(open))) return true;
    open.restricted = true;
    log("アプリ", `制限付きで開き直します: ${open.root}`);
    await restartProject(open);
    return true;
  }
  return openProject(root);
}

/** 開発サーバー再起動前に Studio の未保存データを flush する。保存失敗時は未保存のまま再起動してよいか確認ダイアログを出し、続行可なら true を返す。 */
async function flushBeforeRestart(entry: ProjectEntry): Promise<boolean> {
  const r = await flushStudio(entry.win.webContents);
  if (r.kind === "ok") return true;
  log("アプリ", `開き直す前の保存が済みません（${r.kind}${r.kind === "failed" ? `: ${r.message}` : ""}）: ${entry.title}`);
  const detail =
    r.kind === "timeout"
      ? tr(
          `「${entry.title}」の保存が ${FLUSH_TIMEOUT_MS / 1000} 秒たっても終わりません。今開き直すと、最後の変更が保存されないことがあります。`,
          `Saving "${entry.title}" hasn't finished after ${FLUSH_TIMEOUT_MS / 1000} seconds. If you reopen now, the last edits may not be saved.`,
        )
      : tr(
          `「${entry.title}」に保存できなかった変更があります。今開き直すと、その変更は失われます。`,
          `"${entry.title}" has changes that couldn't be saved. If you reopen now, they'll be lost.`,
        );
  const choice = await ask({ type: "warning", title: tr("保存が完了していません", "Not saved yet"), detail, buttons: [tr("キャンセル", "Cancel"), tr("保存せずに開き直す", "Reopen Without Saving")], cancelId: 0, defaultId: 0, parent: entry.win });
  return choice === 1 && !entry.closed;
}

/**
 * アプリの表示言語変更時に、開いている全 Studio ウィンドウを未保存データの flush 後に新しい言語で再読み込みする。
 * flush に失敗したウィンドウは未保存変更の消失を防ぐため再読み込みをスキップし、次回起動時に反映される旨を通知する。
 */
export async function reopenStudioPages(): Promise<void> {
  for (const entry of entries) {
    if (!entry.url || entry.restarting || entry.closed || entry.win.isDestroyed()) continue;
    const r = await flushStudio(entry.win.webContents);
    if (r.kind !== "ok") {
      log("アプリ", `言語を変えるための保存が済みません（${r.kind}${r.kind === "failed" ? `: ${r.message}` : ""}）: ${entry.title}`);
      void ask({
        type: "warning",
        title: tr("言語を変えずに残しました", "Kept the current language"),
        detail: tr(`「${entry.title}」に保存できなかった変更があるため、開き直していません。保存してから開き直すと、新しい言語になります。`, `"${entry.title}" has changes that couldn't be saved, so it wasn't reopened. Save and reopen it to use the new language.`),
        buttons: [tr("閉じる", "Close")],
        parent: entry.win,
      });
      continue;
    }
    const page = await studioPage(entry, entry.url);
    if (page !== null) await entry.win.loadURL(page).catch((e: Error) => log("アプリ", `Studio を読み込めませんでした: ${e.message}`));
  }
}

/** 外部変更の再読み込みを Studio 画面に要求する（設定やプラグイン変更でサーバー再起動が必要な場合は Studio 側から restartProject が要求される）。 */
export function reloadProject(entry: ProjectEntry): void {
  if (!entry.url) return;
  // Studio ウィンドウがクローズ途中の場合はエラーを無視する
  void entry.win.webContents.executeJavaScript("window.__liminaliaStudio?.reload?.()", true).catch(() => undefined);
}

async function afterClosed(entry: ProjectEntry): Promise<void> {
  entry.closed = true;
  const i = entries.indexOf(entry);
  if (i >= 0) entries.splice(i, 1);
  if (entry.player && !entry.player.isDestroyed()) entry.player.destroy();
  // エクスポートウィンドウはプロジェクトウィンドウの子にしていないため、エクスポート実行中であれば残して進捗表示を継続させる
  projectClosed(entry);
  changed();
  // Windows で全ウィンドウ閉鎖によるアプリ終了が走る前にスタート画面を表示する
  if (entries.length === 0 && !quitting) for (const l of listeners.lastClosed) l();
  if (entry.server) await entry.server.stop();
  entry.markStopped();
  log("アプリ", `プロジェクトを閉じました: ${entry.title}`);
}

async function serverStopped(entry: ProjectEntry, code: number | null): Promise<void> {
  if (entry.closed) return;
  const p = stoppedProblem(code);
  const r = await ask({ type: "error", title: p.title, detail: problemDetail(p), buttons: [tr("開き直す", "Reopen"), tr("閉じる", "Close")], cancelId: 1, parent: entry.win });
  entry.server = null;
  entry.allowClose = true;
  if (!entry.win.isDestroyed()) entry.win.close();
  if (r === 0) {
    // 既存ウィンドウのクローズ処理が完了してからプロジェクトを開き直す
    setTimeout(() => void openProject(entry.root), 300);
  }
}

// ---- クローズ前の未保存データ保存（flush） ----

/** クローズ時に Studio の未保存データ書き込み完了を待機するタイムアウト時間（ミリ秒。超過時は強制クローズ確認ダイアログを表示）。 */
export const FLUSH_TIMEOUT_MS = 5000;

export type FlushResult = { kind: "ok" } | { kind: "timeout" } | { kind: "failed"; message: string };

/**
 * Studio 画面の `window.__liminaliaStudio.flush()` を呼び出して未保存データの保存完了を待機する。
 * ローディング画面や準備中画面など flush API が未定義のページでは即座に `{ kind: "ok" }` を返す。
 */
export async function flushStudio(contents: WebContents, timeoutMs = FLUSH_TIMEOUT_MS): Promise<FlushResult> {
  if (contents.isDestroyed() || contents.isCrashed()) return { kind: "ok" };
  // Studio 側の flush() は失敗時に理由メッセージ文字列で reject するため、ページ内でキャッチして文字列として受け取る
  const script = `(async () => {
    const studio = window.__liminaliaStudio;
    if (!studio || typeof studio.flush !== "function") return null;
    try {
      await studio.flush();
      return null;
    } catch (e) {
      return String(e && e.message ? e.message : e);
    }
  })()`;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<FlushResult>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
  });
  const run = contents.executeJavaScript(script, true).then(
    (reason: string | null): FlushResult => (reason === null ? { kind: "ok" } : { kind: "failed", message: reason }),
    (e: unknown): FlushResult => ({ kind: "failed", message: e instanceof Error ? e.message : String(e) }),
  );
  try {
    return await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** 未保存データの保存確認を行ったうえでプロジェクトウィンドウを閉じる（クローズ完了時は true、ユーザーがキャンセルした場合は false）。 */
export function requestClose(entry: ProjectEntry): Promise<boolean> {
  if (entry.closed) return Promise.resolve(true);
  if (entry.closing) return entry.closing;
  entry.closing = (async () => {
    const r = await flushStudio(entry.win.webContents);
    if (r.kind !== "ok") {
      log("アプリ", `閉じる前の保存が済みません（${r.kind}${r.kind === "failed" ? `: ${r.message}` : ""}）: ${entry.title}`);
      const detail =
        r.kind === "timeout"
          ? tr(
              `「${entry.title}」の保存が ${FLUSH_TIMEOUT_MS / 1000} 秒たっても終わりません。今閉じると、最後の変更が保存されないことがあります。`,
              `Saving "${entry.title}" hasn't finished after ${FLUSH_TIMEOUT_MS / 1000} seconds. If you close now, the last edits may not be saved.`,
            )
          : tr(`「${entry.title}」に保存できなかった変更があります。今閉じると、その変更は失われます。`, `"${entry.title}" has changes that couldn't be saved. If you close now, they'll be lost.`);
      if (!entry.win.isDestroyed()) entry.win.focus();
      const choice = await ask({ type: "warning", title: tr("保存が完了していません", "Not saved yet"), detail, buttons: [tr("キャンセル", "Don't Close"), tr("保存せずに閉じる", "Close Without Saving")], cancelId: 0, defaultId: 0, parent: entry.win });
      if (choice !== 1) return false;
    }
    entry.allowClose = true;
    if (!entry.win.isDestroyed()) entry.win.close();
    return true;
  })().finally(() => {
    entry.closing = null;
  });
  return entry.closing;
}

let quitting = false;

/** アプリ終了前に開いている全プロジェクトウィンドウを順次クローズする（いずれかでキャンセルされた場合は false）。 */
export async function closeAllForQuit(): Promise<boolean> {
  quitting = true;
  const closing = [...entries];
  for (const entry of closing) {
    if (!(await requestClose(entry))) {
      quitting = false;
      return false;
    }
  }
  // 全ウィンドウのクローズと開発サーバープロセスの完全停止を待機する
  await Promise.all(closing.map((e) => e.stopped));
  return true;
}

// ---- プロジェクトメニュー操作 ----

/**
 * テストプレイ用プレイヤーを専用ウィンドウ（ゲームの論理画面サイズ）で開く。
 * query には Studio の「ここからテストプレイ」が付与したパラメータ（`from=...&start=...`）が渡され、プレイヤー URL の `?play=1` に連結される。
 */
export function openPlayer(entry: ProjectEntry, query: URLSearchParams = new URLSearchParams()): void {
  if (!entry.url) return;
  // 本番ゲームと同じ表示にするため `?play=1` で開く（エディタ埋め込み用のオーバーレイ等は表示しない）
  const extra = query.toString();
  const url = `${entry.gameUrl ?? entry.url}/?play=1${extra ? `&${extra}` : ""}`;
  // 既にテストプレイウィンドウが開いている場合は前面に出して新しい URL で再読み込みする
  if (entry.player && !entry.player.isDestroyed()) {
    entry.player.focus();
    void entry.player.loadURL(url);
    return;
  }
  const area = screen.getDisplayMatching(entry.win.getBounds()).workArea;
  const size = fitScreen(entry.screen, area);
  const player = new BrowserWindow({
    ...size,
    useContentSize: true,
    title: tr(`${entry.title} — テストプレイ`, `${entry.title} — Test Play`),
    backgroundColor: "#000000",
    autoHideMenuBar: true,
    show: !backgroundCheck,
    // テストプレイ連携 API（「このページをシナリオで開く」や実行時診断の送信）を提供する preload-test-play を設定する
    webPreferences: { ...safePreferences(), preload: paths.preloadTestPlay, autoplayPolicy: "no-user-gesture-required" },
  });
  player.setAspectRatio(entry.screen.width / entry.screen.height);
  guardNavigation(player.webContents, () => [entry.gameUrl ?? null]);
  player.on("page-title-updated", (e) => e.preventDefault());
  player.on("closed", () => {
    entry.player = null;
    // テストプレイウィンドウ閉鎖に伴い、メニュー上のテストプレイ専用項目を無効化するためメニューを更新する
    changed();
  });
  entry.player = player;
  changed();
  void player.loadURL(url);
}

/**
 * メニュー「テストプレイ」（⌘R）のハンドラ。Studio の未保存データを flush してからテストプレイを開く
 * （保存に失敗した場合もテストプレイ自体は開き、エラー理由は Studio 上の保存ステータスに表示される）。
 */
export async function playAfterSaving(entry: ProjectEntry): Promise<void> {
  const r = await flushStudio(entry.win.webContents);
  if (r.kind !== "ok") log("アプリ", `テストプレイの前の保存が済みません（${r.kind}${r.kind === "failed" ? `: ${r.message}` : ""}）: ${entry.title}`);
  openPlayer(entry);
}

/** liminalia.json からプロジェクト ID を読み取る（セーブデータの localStorage キープレフィックス `liminalia:<id>:` の特定用）。 */
function projectIdOf(root: string): string | null {
  try {
    const id = (JSON.parse(readFileSync(join(root, CONFIG_FILE), "utf8")) as { id?: unknown }).id;
    return typeof id === "string" && id !== "" ? id : null;
  } catch {
    // liminalia.json を読み取れない場合は null を返す（キープレフィックス不明のため旧 localStorage の選択削除は行わない）
    return null;
  }
}

/**
 * 「テストプレイのセーブデータを削除…」のハンドラ。
 * ゲーム側オリジン（packages/cli の origin-split.ts）に保存されたセーブ・既読・解放状態・コンフィグ（localStorage および IndexedDB）を一括消去する。
 * オリジン分離前の旧バージョンで Studio オリジン側に残ったデータについても、Studio 設定を消さないよう `liminalia:<id>:` プレフィックスのキーと IndexedDB を消去する。
 * 削除後にメモリ上のデータが書き戻されないよう、開いているテストプレイウィンドウは事前に閉じる。
 */
export async function clearPlayData(entry: ProjectEntry): Promise<void> {
  if (!entry.url) return;
  const choice = await ask({
    type: "warning",
    title: tr("テストプレイのセーブデータを削除しますか？", "Delete the test play save data?"),
    detail: tr(`「${entry.title}」のテストプレイのセーブデータ（セーブ、既読、解放したもの、コンフィグ）を削除します。プロジェクトのファイルは削除されません。`, `This deletes the test play save data of "${entry.title}" (saves, read text, unlocked items and Settings). The project files aren't deleted.`),
    buttons: [tr("キャンセル", "Cancel"), tr("削除", "Delete")],
    cancelId: 0,
    defaultId: 0,
    parent: entry.win,
  });
  if (choice !== 1) return;
  if (entry.player && !entry.player.isDestroyed()) entry.player.destroy();
  entry.player = null;
  if (entry.gameUrl) await session.defaultSession.clearStorageData({ origin: new URL(entry.gameUrl).origin, storages: ["indexdb", "localstorage"] });
  const origin = new URL(entry.url).origin;
  await session.defaultSession.clearStorageData({ origin, storages: ["indexdb"] });
  const id = projectIdOf(entry.root);
  if (id && !entry.win.isDestroyed() && entry.win.webContents.getURL().startsWith(origin)) {
    const prefix = JSON.stringify(`liminalia:${id}:`);
    const failed = await entry.win.webContents
      .executeJavaScript(
        `(() => {
          const prefix = ${prefix};
          for (const k of Object.keys(localStorage)) if (k.startsWith(prefix)) localStorage.removeItem(k);
          const journal = JSON.parse(localStorage.getItem("liminalia-journal") || "null");
          if (journal) {
            const rest = Object.fromEntries(Object.entries(journal).filter(([k]) => !k.startsWith(prefix)));
            if (Object.keys(rest).length === 0) localStorage.removeItem("liminalia-journal");
            else localStorage.setItem("liminalia-journal", JSON.stringify(rest));
          }
        })()`,
        true,
      )
      .then(
        () => null,
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
    // Studio オリジン側の旧 localStorage キー削除に失敗した場合は完了扱いせず警告を表示する（IndexedDB 側は消去済み）
    if (failed !== null) {
      log("アプリ", `テストプレイのセーブデータの一部を削除できませんでした: ${entry.title}（${origin}）: ${failed}`);
      await ask({
        type: "warning",
        title: tr("テストプレイのセーブデータの一部を削除できませんでした", "Couldn't delete some of the test play save data"),
        detail: tr("前のバージョンの保存先のデータが残っています。Studio を開き直してから、もう一度削除してください。", "Data from an older version remains. Reopen the Studio window and delete it again."),
        buttons: [tr("閉じる", "Close")],
        parent: entry.win,
      });
      return;
    }
  }
  log("アプリ", `テストプレイのセーブデータを削除しました: ${entry.title}（${origin}）`);
  await ask({ title: tr("テストプレイのセーブデータを削除しました", "Deleted the test play save data"), detail: "", buttons: [tr("閉じる", "Close")], parent: entry.win });
}

/** Studio ウィンドウを前面に出し、「キャラクター」タブ（立ち絵位置調整）を表示する。 */
export function openCaster(entry: ProjectEntry): void {
  if (!entry.url) return;
  if (entry.win.isMinimized()) entry.win.restore();
  entry.win.focus();
  void entry.win.webContents.executeJavaScript("window.__liminaliaStudio?.showView?.('cast')", true).catch((e: unknown) => log("アプリ", `キャラクターのタブを開けませんでした: ${String(e)}`));
}

/**
 * インポート管理プロジェクト（TyranoScript 等から変換されたプロジェクト）で変換元からの再インポートを実行する。
 * Studio 画面の `reimport()` を呼び出し、結果通知も Studio 画面側で表示する。
 */
export function reimportProject(entry: ProjectEntry): void {
  if (!entry.url) return;
  void entry.win.webContents.executeJavaScript("window.__liminaliaStudio?.reimport?.()", true).catch((e: unknown) => log("アプリ", `取り込み直しを始められませんでした: ${String(e)}`));
}

/**
 * インポート完了ダイアログの「AI で修正」ハンドラ。Studio の AI パネルを開き、インポートレポートに基づく修正依頼プロンプトを下書きセットする。
 * プロジェクト起動直後で Studio の初期化が未完了の場合は API が利用可能になるまで短時間ポーリングして待機する。
 */
export async function fixImportProject(entry: ProjectEntry): Promise<void> {
  if (entry.closed || entry.win.isDestroyed()) return;
  if (entry.win.isMinimized()) entry.win.restore();
  entry.win.focus();
  const deadline = Date.now() + 10_000;
  while (!entry.closed && !entry.win.isDestroyed() && Date.now() < deadline) {
    if (entry.url) {
      try {
        const started = await entry.win.webContents.executeJavaScript(
          "typeof window.__liminaliaStudio?.fixImport === 'function' ? (window.__liminaliaStudio.fixImport(), true) : false",
          true,
        );
        if (started === true) return;
      } catch {
        // ページ遷移途中の評価エラー時は次のポーリングで再試行する
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  log("アプリ", `インポート後の AI 修正の入力欄を開けませんでした: ${entry.root}`);
}

/** エクスポートまたは動画書き出しウィンドウを開く（export.ts）。 */
export async function exportProject(entry: ProjectEntry, mode: "export" | "video" = "export"): Promise<void> {
  openExportWindow(entry, mode);
}

export function revealProject(entry: ProjectEntry): void {
  void shell.openPath(entry.root);
}
