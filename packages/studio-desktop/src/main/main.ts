import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { warmAgentPath } from "./engine.ts";
import { app, BrowserWindow, nativeTheme, session } from "electron";
import { projectArg } from "../shared/argv.ts";
import { samePath } from "../shared/recent.ts";
import { log, openLog } from "./log.ts";
import { askStudioFind, buildMenu } from "./menu.ts";
import { paths } from "./paths.ts";
import { clearPlayData, closeAllForQuit, exportProject, isDev, onLastProjectClosed, onProjectOpened, onProjectsChange, openPlayer, openProject, openProjects, playAfterSaving, reopenStudioPages, showPendingForCheck, syncProjectThemes } from "./projects.ts";
import { setReportProject } from "./report.ts";
import { onRecentChange } from "./recent-store.ts";
import { closeWelcome, registerWelcomeIpc, reloadWelcome, showWelcome, syncWelcomeTheme, welcomeWindow } from "./welcome.ts";
import { cancelAllExports, holdExportForCheck, registerExportIpc, reloadExportWindows, runningExports, syncExportWindowColors } from "./export.ts";
import { ask } from "./dialogs.ts";
import { registerStudioIpc } from "./studio-ipc.ts";
import { registerTestPlayIpc, sendTestPlayCommand } from "./test-play-ipc.ts";
import { loadLanguage, onLanguageChange } from "./language.ts";
import { loadTheme, onThemeChange } from "./theme.ts";
import { tr } from "../shared/i18n.ts";
import { registerUpdateIpc, reloadUpdateWindow, startUpdater, syncUpdateTheme } from "./updater.ts";
import { guardCrashes } from "./crash-guard.ts";
import { sessionToReopen, setQuittingSession, trackSession } from "./session-store.ts";
import { setTermsPrompt } from "./terms.ts";
import { backgroundCheck, muteCheck } from "./window-state.ts";

/**
 * デスクトップ版 Studio（Liminalia Studio）の Electron メインプロセスエントリポイント。
 *
 * - 引数なしで起動された場合は前回終了時に開いていたプロジェクトを復元し（session-store.ts、設定で無効化可）、なければスタート画面（welcome.ts）を表示する
 * - プロジェクトを開くと内蔵エンジンプロセスで開発サーバーを起動し（engine.ts）、プロジェクト専用ウィンドウで Studio を開く（projects.ts）
 * - シングルインスタンスで動作し、2 つ目の起動や OS からのファイル／フォルダ関連付け起動は既存インスタンス側で受け取って開く
 * - ウィンドウクローズおよびアプリ終了前に Studio の未保存データの保存完了（flush）を待機する
 * - 更新配信 URL が設定されたパッケージビルドでは、起動後にバックグラウンドで新バージョンを確認する（updater.ts）
 *
 * 開発・自動テスト用環境変数:
 *   - LIMINALIA_STUDIO_USER_DATA=<パス>: userData（履歴、ウィンドウ位置、ログ等）の保存先を上書きする（E2E テストの環境隔離用）
 *   - LIMINALIA_STUDIO_ECHO=1: ログ出力を標準出力にもミラーリングする
 */

const NAME = "Liminalia Studio";
app.setName(NAME);
if (backgroundCheck) app.setActivationPolicy("accessory");
// ゲームプレビュー描画のパフォーマンス確保のため、デュアル GPU 搭載ノート PC 等で高性能 GPU を優先使用する
app.commandLine.appendSwitch("force_high_performance_gpu");
// 複数の Studio ウィンドウやゲーム iframe（いずれも 127.0.0.1 の別ポート）が 1 つの Renderer プロセスを共有して
// 互いにフリーズさせ合わないよう、オリジン（ポート）ごとに Renderer プロセスを分離する
app.commandLine.appendSwitch("enable-features", "OriginKeyedProcessesByDefault");
if (process.env.LIMINALIA_STUDIO_USER_DATA) {
  app.setPath("userData", process.env.LIMINALIA_STUDIO_USER_DATA);
  app.setPath("logs", `${process.env.LIMINALIA_STUDIO_USER_DATA}/logs`);
}
// レンダラのクラッシュ・応答停止およびメインプロセス未捕捉例外の監視・自動復旧を有効化する（crash-guard.ts）
guardCrashes();

/** 起動引数や OS のファイルオープンイベントで渡された、app ready 前に保留中のプロジェクトパス一覧。 */
const pending: string[] = [];
let ready = false;

function openFromOutside(path: string): void {
  if (!ready) {
    pending.push(path);
    return;
  }
  void openProject(path);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // macOS: liminalia.json やプロジェクトフォルダのアプリアイコンへのドロップ、または「このアプリケーションで開く」からの起動
  app.on("open-file", (e, path) => {
    e.preventDefault();
    openFromOutside(path);
  });
  // 多重起動時（Windows の「プログラムから開く」や CLI からの引数付き再実行など）は既存インスタンス側で対象プロジェクトを開く
  app.on("second-instance", (_e, argv, cwd) => {
    const path = projectArg(argv, { defaultApp: !!process.defaultApp, cwd });
    if (path) openFromOutside(path);
    else if (openProjects().length === 0) showWelcome();
    else {
      const win = openProjects().at(-1)!.win;
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  void app.whenReady().then(start);
}

function about(): void {
  app.setAboutPanelOptions({ applicationName: NAME, applicationVersion: app.getVersion(), version: "", credits: tr("AI と一緒に作ることを前提にした、ビジュアルノベルの制作ツール", "A visual novel studio built for making games together with AI") });
}

async function start(): Promise<void> {
  openLog(paths.logFile);
  // AI エージェント CLI 検索用のログインシェル PATH をバックグラウンドで先行取得しておく（開発サーバー起動時に渡す）
  void warmAgentPath();
  loadLanguage();
  loadTheme();
  log("アプリ", `${NAME} ${app.getVersion()} を起動しました（Electron ${process.versions.electron}、${process.platform} ${process.arch}${isDev ? "、開発時" : ""}）`);
  await dropStaleCache();
  about();
  secure();
  registerWelcomeIpc();
  registerExportIpc();
  registerStudioIpc();
  registerTestPlayIpc();
  registerUpdateIpc();
  buildMenu();
  // 表示言語変更時に About パネル、アプリメニュー、スタート画面、エクスポート画面、Studio 画面を再読み込みする
  onLanguageChange(() => {
    about();
    buildMenu();
    reloadWelcome();
    reloadExportWindows();
    reloadUpdateWindow();
    void reopenStudioPages();
  });
  onThemeChange(() => {
    syncWelcomeTheme(true);
    syncProjectThemes(true);
    syncUpdateTheme(true);
  });
  nativeTheme.on("updated", () => {
    syncWelcomeTheme(false);
    syncProjectThemes(false);
    syncExportWindowColors();
    syncUpdateTheme(false);
  });
  onRecentChange(buildMenu);
  onProjectsChange(buildMenu);
  app.on("browser-window-focus", buildMenu);
  // 利用規約に未同意の場合は、プロジェクトを開く前にスタート画面で利用規約パネルを表示して待機する（terms.ts）
  setTermsPrompt(() => showWelcome("terms"));
  // 開いている最後のプロジェクトウィンドウが閉じられたらスタート画面を表示する
  onLastProjectClosed(() => showWelcome());
  // 新規または既存プロジェクトを開き終えたタイミングでスタート画面を一度だけ閉じる（プロジェクトウィンドウへのフォーカス移動のたびには閉じず、新規作成フォームの入力中データを保護する）
  onProjectOpened(() => closeWelcome());

  trackSession();

  ready = true;
  const first = projectArg(process.argv, { defaultApp: !!process.defaultApp, cwd: process.cwd() });
  if (first) pending.unshift(first);
  // 起動引数でプロジェクトが指定されなかった場合は前回開いていたプロジェクト群を復元対象に追加する（ファイルメニュー「起動したときに前のプロジェクトを開く」で切り替え可）
  pending.push(...sessionToReopen(pending.length));
  if (pending.length === 0) showWelcome();
  for (const path of pending.splice(0)) {
    void openProject(path).then((opened) => {
      if (!opened && openProjects().length === 0 && !welcomeWindow()) showWelcome();
    });
  }
  startUpdater();
}

/**
 * アプリのバージョンやバンドル更新日時が変化した際に Chromium の HTTP キャッシュをクリアする。
 * 旧バージョンの開発サーバーが同梱エンジン（node_modules/@liminalia/*）を不変バージョンクエリ付きで配信していた名残で、
 * アプリ更新後も古い Studio アセットがキャッシュから読み込まれるのを防ぐためのキャッシュ破棄処理。
 */
async function dropStaleCache(): Promise<void> {
  try {
    const stamp = `${app.getVersion()} ${statSync(app.getAppPath()).mtimeMs} ${statSync(join(app.getAppPath(), "package.json")).mtimeMs}`;
    const before = existsSync(paths.buildFile) ? (JSON.parse(readFileSync(paths.buildFile, "utf8")) as { stamp?: string }).stamp : undefined;
    if (before === stamp) return;
    await session.defaultSession.clearCache();
    writeFileSync(paths.buildFile, JSON.stringify({ stamp }));
    log("アプリ", before ? "アプリが入れ替わったので、ページの控えを捨てました" : "ページの控えを捨てました（はじめての起動か、記録がありません）");
  } catch (e) {
    log("アプリ", `ページの控えを捨てられませんでした: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** 全 WebContents に対するセキュリティ制約を設定する（権限要求はクリップボード書き込みとフルスクリーンのみ許可し、任意の新規ウィンドウ生成を拒否）。 */
function secure(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === "clipboard-sanitized-write" || permission === "fullscreen"));
  app.on("web-contents-created", (_e, contents) => {
    contents.on("will-attach-webview", (e) => e.preventDefault());
    if (muteCheck) contents.setAudioMuted(true);
  });
}

// アプリ終了前にエクスポート実行中であれば中断確認を行い、その後全プロジェクトウィンドウを閉じて未保存データの保存と開発サーバー停止を完了させる
let quitReady = false;
let exportsStopped = false;
app.on("before-quit", (e) => {
  if (quitReady) return;
  const running = runningExports();
  if (running.length > 0 && !exportsStopped) {
    e.preventDefault();
    void ask({
      type: "warning",
      title: tr("書き出しの途中です", "An export is running"),
      detail: tr(`「${running.join("」「")}」を書き出しています。終了すると書き出しを中止します。`, `${running.map((t) => `"${t}"`).join(", ")} ${running.length === 1 ? "is" : "are"} being exported. Quitting stops the export.`),
      buttons: [tr("キャンセル", "Cancel"), tr("中止して終了", "Stop and Quit")],
      cancelId: 0,
      defaultId: 0,
    }).then(async (r) => {
      if (r !== 1) return;
      exportsStopped = true;
      await cancelAllExports();
      app.quit();
    });
    return;
  }
  if (openProjects().length === 0) return;
  e.preventDefault();
  // アプリ終了シーケンスによる順次クローズ中はセッション記録を更新しない（次回起動時に終了時点で開いていたプロジェクトを復元するため）
  setQuittingSession(true);
  void closeAllForQuit().then((ok) => {
    if (!ok) {
      setQuittingSession(false);
      exportsStopped = false;
      return;
    }
    quitReady = true;
    app.quit();
  });
});

app.on("window-all-closed", () => {
  // macOS では全ウィンドウを閉じてもアプリプロセスを維持する（Dock アイコンクリックでスタート画面を再度開く）
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) showWelcome();
});

// E2E 自動検証スクリプト（scripts/smoke.ts, nav-check.ts 等）から内部状態を参照・操作するためのテスト用フック（開発実行または LIMINALIA_STUDIO_USER_DATA 指定時のみ公開）。
// ネイティブメニューは前面ウィンドウにしか作用しないため、バックグラウンド検証環境でも特定プロジェクトを指定して各メニュー操作を呼び出せるメソッドを提供する
if (isDev || process.env.LIMINALIA_STUDIO_USER_DATA) {
  const find = (root: string) => openProjects().find((e) => samePath(e.root, root));
  (globalThis as Record<string, unknown>).__liminaliaStudioDesktop = {
    projects: () => openProjects().map((p) => ({ root: p.root, title: p.title, url: p.url, gameUrl: p.gameUrl ?? null, pid: p.server?.pid ?? null, windowId: p.win.id, playerId: p.player?.id ?? null })),
    welcomeId: () => welcomeWindow()?.id ?? null,
    holdExport: holdExportForCheck,
    runningExports,
    openProject,
    openPlayer: (root: string) => {
      const p = find(root);
      if (p) openPlayer(p);
    },
    /** メニュー「テストプレイ」と同等の処理を実行し、ウィンドウを開いた時刻（ミリ秒）を返す（未保存 flush 完了後の起動順序検証用）。 */
    playAfterSaving: async (root: string) => {
      const p = find(root);
      if (p) await playAfterSaving(p);
      return Date.now();
    },
    /** メニュー「編集 → 検索」および「編集 → すべてのファイルを検索」を実行する。 */
    find: async (root: string, kind: "find" | "findAll") => {
      const p = find(root);
      if (p) await askStudioFind(p, kind);
    },
    clearPlayData: async (root: string) => {
      const p = find(root);
      if (p) await clearPlayData(p);
    },
    /** メニュー「この場所から読み直す」および「このページをシナリオで開く」をテストプレイウィンドウへ送信する。 */
    testPlayCommand: (root: string, command: "reload" | "open") => {
      const p = find(root);
      if (p) sendTestPlayCommand(p, command);
    },
    openExport: (root: string) => {
      const p = find(root);
      if (p) void exportProject(p);
    },
    showPending: (root: string, reason: string) => {
      const p = find(root);
      if (p) showPendingForCheck(p, reason);
    },
    /** メニュー「ヘルプ → 問題を報告…」を、指定した root プロジェクトが直前にアクティブだった状態で開く。 */
    report: (root: string | null) => {
      setReportProject(root);
      showWelcome("report");
    },
  };
}
