import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { connectAssistant } from "./assistants.ts";
import { app, BrowserWindow, dialog, Menu, shell, type MenuItemConstructorOptions } from "electron";
import { siteUrl } from "@liminalia/studio/protocol";
import { appLanguage, tr } from "../shared/i18n.ts";
import { openLogFile } from "./dialogs.ts";
import { changeLanguage } from "./language.ts";
import { logFile } from "./log.ts";
import { askToLoadPlugins, chooseAndOpenProject, chooseAndOpenRestricted, clearPlayData, exportProject, focusedProject, isDev, projectOfWindow, openCaster, openProject, openProjects, playAfterSaving, reimportProject, reloadProject, requestClose, revealProject } from "./projects.ts";
import { clearRecent, recentProjects } from "./recent-store.ts";
import { reopenEnabled, setReopenEnabled } from "./session-store.ts";
import { checkForUpdates, updateConfigured } from "./updater.ts";
import { sendTestPlayCommand } from "./test-play-ipc.ts";
import { showWelcome } from "./welcome.ts";
import { rememberReportProject } from "./report.ts";

/**
 * アプリケーションメニューの構築モジュール（日本語／英語対応、shared/i18n.ts）。
 * 「プロジェクト」メニューの各項目は現在フォーカスされているプロジェクトウィンドウを対象とし、非アクティブ時は無効化される。
 * 最近使ったプロジェクト一覧やフォーカス対象ウィンドウが変化するたびにメニューを再構築する。
 */
/** パッケージビルド時に Resources/app 直下へ生成される同梱サードパーティライセンス一覧ファイルのパス（開発実行時は存在しない）。 */
const noticesFile = (): string => join(app.getAppPath(), "THIRD-PARTY-NOTICES.txt");

/** メニュークリック時点のアクティブなプロジェクトを取得してアクションを実行する（メニュー構築後のフォーカス移動に対応）。 */
function withProject(action: (p: NonNullable<ReturnType<typeof focusedProject>>) => unknown): void {
  const p = focusedProject();
  if (p) void action(p);
}

/** メニュー上にショートカット表記のみを表示し、実際のキー入力はページ側へそのまま渡すオプションを返す（Windows / Linux 専用。macOS ではメニュー登録するとページより先に消費されるため付与しない）。 */
function shownKey(accelerator: string): Partial<MenuItemConstructorOptions> {
  return process.platform === "darwin" ? {} : { accelerator, registerAccelerator: false };
}

/**
 * 表示の拡大・縮小・リセット処理。
 * Studio ウィンドウでは Studio 側へショートカットキー（⌘/Ctrl + `=` / `-` / `0`）を送出してエディタ・UI フォントサイズを変更させ、
 * それ以外のウィンドウ（スタート画面やテストプレイ画面）では WebContents 全体のズーム倍率を変更する。
 */
function zoom(key: "=" | "-" | "0", target?: Electron.BaseWindow): void {
  // メニュークリック時に渡された対象ウィンドウ（未指定時は現在のフォーカスウィンドウ）を取得する
  const win = (target instanceof BrowserWindow ? target : null) ?? BrowserWindow.getFocusedWindow();
  if (!win) return;
  const project = projectOfWindow(win);
  const contents = win.webContents;
  if (project && project.win === win) {
    const modifiers: ("meta" | "control")[] = [process.platform === "darwin" ? "meta" : "control"];
    contents.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
    contents.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
    return;
  }
  contents.setZoomLevel(key === "0" ? 0 : contents.getZoomLevel() + (key === "=" ? 0.5 : -0.5));
}

/**
 * ページ内検索（⌘F）およびプロジェクト全体検索（⌘⇧F）を実行する。
 * Electron にはブラウザ標準の検索バーがないため、アクティブな Studio 画面の __liminaliaStudio API を呼び出す（シナリオタブではエディタ検索、他タブでは各画面の検索欄を開く）。
 */
function find(kind: "find" | "findAll"): void {
  const project = focusedProject();
  if (project && BrowserWindow.getFocusedWindow() === project.win) void askStudioFind(project, kind);
}

/** 指定プロジェクトの Studio 画面に検索 UI の起動を要求する（メニューおよび自動テスト用フックから呼び出し）。 */
export function askStudioFind(project: NonNullable<ReturnType<typeof focusedProject>>, kind: "find" | "findAll"): Promise<unknown> {
  // ウィンドウがクローズ処理中の場合はエラーを無視する
  return project.win.webContents.executeJavaScript(`window.__liminaliaStudio?.${kind}?.()`, true).catch(() => undefined);
}

/** 直近でフォーカスを持っていた BrowserWindow（アプリが非アクティブ状態でメニューの Undo/Redo が呼ばれた際のフォールバック対象）。 */
let lastFocused: BrowserWindow | null = null;
app.on("browser-window-focus", (_e, win) => {
  lastFocused = win;
});

/**
 * 元に戻す／やり直す（メニューおよび ⌘Z / ⇧⌘Z）。
 * Studio ウィンドウでは Studio 側の __liminaliaStudio.undo を呼び出し（テキスト入力欄フォーカス中はネイティブ Undo に委譲、それ以外はキャラクター編集やファイル操作等の Studio Undo を実行）、
 * Studio 側で処理されなかった場合および他ウィンドウでは WebContents 標準の undo / redo を実行する。
 * 標準の role: "undo" は前面ウィンドウにしか効かず Studio 独自の履歴にも連携できないためカスタムハンドラとしている。
 */
export async function editHistory(dir: "undo" | "redo"): Promise<void> {
  const win = BrowserWindow.getFocusedWindow() ?? (lastFocused && !lastFocused.isDestroyed() ? lastFocused : null);
  if (!win) return;
  const contents = win.webContents;
  if (openProjects().some((p) => p.win === win && p.url)) {
    // Studio 画面がクローズ途中の場合や初期化前は未処理（false）としてフォールバックする
    const handled = await contents.executeJavaScript(`window.__liminaliaStudio?.undo?.(${JSON.stringify(dir)}) === true`, true).catch(() => false);
    if (handled === true || contents.isDestroyed()) return;
  }
  if (dir === "undo") contents.undo();
  else contents.redo();
}

export function buildMenu(): void {
  const mac = process.platform === "darwin";
  const project = focusedProject();
  const name = "Liminalia Studio";

  // 自動更新 URL が未設定のビルドでは「更新を確認…」メニュー項目を表示しない
  const checkUpdates: MenuItemConstructorOptions[] = updateConfigured() ? [{ label: tr("更新を確認…", "Check for Updates…"), click: () => void checkForUpdates(true) }] : [];

  const recent = recentProjects();
  const recentMenu: MenuItemConstructorOptions[] =
    recent.length === 0
      ? [{ label: tr("（なし）", "(none yet)"), enabled: false }]
      : [
          ...recent.map((r) => ({ label: `${r.title}　—　${basename(r.root)}`, click: () => void openProject(r.root) })),
          { type: "separator" as const },
          { label: tr("一覧を消去", "Clear Menu"), click: () => clearRecent() },
        ];

  const template: MenuItemConstructorOptions[] = [];
  if (mac) {
    template.push({
      label: name,
      submenu: [
        { role: "about", label: tr(`${name} について`, `About ${name}`) },
        ...checkUpdates,
        { type: "separator" },
        { role: "services", label: tr("サービス", "Services") },
        { type: "separator" },
        { role: "hide", label: tr(`${name} を隠す`, `Hide ${name}`) },
        { role: "hideOthers", label: tr("ほかを隠す", "Hide Others") },
        { role: "unhide", label: tr("すべてを表示", "Show All") },
        { type: "separator" },
        { role: "quit", label: tr(`${name} を終了`, `Quit ${name}`) },
      ],
    });
  }
  template.push({
    label: tr("ファイル", "File"),
    submenu: [
      { label: tr("新規プロジェクト…", "New Project…"), accelerator: "CmdOrCtrl+N", click: () => showWelcome("new") },
      { label: tr("プロジェクトを開く…", "Open Project…"), accelerator: "CmdOrCtrl+O", click: () => void chooseAndOpenProject() },
      { label: tr("プラグインを無効にして開く…", "Open with Plugins Disabled…"), click: () => void chooseAndOpenRestricted() },
      { label: tr("最近使ったプロジェクト", "Recent Projects"), submenu: recentMenu },
      { label: tr("起動したときに前のプロジェクトを開く", "Reopen Last Projects at Launch"), type: "checkbox", checked: reopenEnabled(), click: (item) => setReopenEnabled(item.checked) },
      { type: "separator" },
      { label: mac ? tr("プロジェクトのフォルダを Finder で表示", "Show Project Folder in Finder") : tr("プロジェクトのフォルダをエクスプローラーで表示", "Show Project Folder in Explorer"), enabled: !!project, click: () => withProject(revealProject) },
      { label: tr("スタート画面", "Start Screen"), click: () => showWelcome("start") },
      { type: "separator" },
      {
        label: tr("ウィンドウを閉じる", "Close Window"),
        accelerator: "CmdOrCtrl+W",
        click: () => {
          const win = BrowserWindow.getFocusedWindow();
          if (!win) return;
          // プロジェクトウィンドウの場合は未保存データの保存確認（requestClose）を経由してから閉じる
          const p = focusedProject();
          if (p && p.win === win) void requestClose(p);
          else win.close();
        },
      },
      ...(mac ? [] : [{ type: "separator" as const }, { role: "quit" as const, label: tr("終了", "Quit") }]),
    ],
  });
  template.push({
    label: tr("編集", "Edit"),
    submenu: [
      // Windows / Linux ではキーイベントをページ側へ直接渡すため registerAccelerator: false とし、メニュークリック時のみ click ハンドラを実行する
      { label: tr("元に戻す", "Undo"), accelerator: "CmdOrCtrl+Z", ...(mac ? {} : { registerAccelerator: false }), click: () => void editHistory("undo") },
      { label: tr("やり直す", "Redo"), accelerator: mac ? "Shift+CmdOrCtrl+Z" : "CmdOrCtrl+Y", ...(mac ? {} : { registerAccelerator: false }), click: () => void editHistory("redo") },
      { type: "separator" },
      { role: "cut", label: tr("切り取り", "Cut") },
      { role: "copy", label: tr("コピー", "Copy") },
      { role: "paste", label: tr("貼り付け", "Paste") },
      { role: "selectAll", label: tr("すべて選択", "Select All") },
      { type: "separator" },
      { label: tr("検索", "Find"), accelerator: "CmdOrCtrl+F", enabled: !!project?.url, click: () => find("find") },
      { label: tr("すべてのファイルを検索", "Find in All Files"), accelerator: "CmdOrCtrl+Shift+F", enabled: !!project?.url, click: () => find("findAll") },
    ],
  });
  template.push({
    label: tr("表示", "View"),
    submenu: [
      // Studio の文字サイズ変更はページ側が ⌘/Ctrl + Plus/-/0 を受け取って処理する。メニューの role やアクセラレータを有効にすると先に横取りされるため、
      // クリック時に同じキーイベントをページへ送出するのみとする（macOS はアクセラレータ非設定、Windows / Linux は表示のみで非登録）
      { label: tr("拡大", "Zoom In"), ...shownKey("CmdOrCtrl+Plus"), click: (_item, win) => zoom("=", win) },
      { label: tr("縮小", "Zoom Out"), ...shownKey("CmdOrCtrl+-"), click: (_item, win) => zoom("-", win) },
      { label: tr("実際のサイズ", "Actual Size"), ...shownKey("CmdOrCtrl+0"), click: (_item, win) => zoom("0", win) },
      { type: "separator" },
      { role: "togglefullscreen", label: tr("全画面", "Toggle Full Screen") },
      { type: "separator" },
      {
        label: tr("言語", "Language"),
        submenu: [
          { label: "日本語", type: "radio", checked: appLanguage() === "ja", click: () => changeLanguage("ja") },
          { label: "English", type: "radio", checked: appLanguage() === "en", click: () => changeLanguage("en") },
        ],
      },
      ...(isDev
        ? [{ type: "separator" as const }, { role: "reload" as const, label: tr("再読み込み（開発時）", "Reload (development)") }, { role: "toggleDevTools" as const, label: tr("開発者ツール（開発時）", "Developer Tools (development)") }]
        : []),
    ],
  });
  template.push({
    label: tr("プロジェクト", "Project"),
    submenu: [
      // Studio の未保存変更を保存完了（flush）させてからテストプレイウィンドウを開く
      { label: tr("テストプレイ", "Test Play"), accelerator: "CmdOrCtrl+R", enabled: !!project?.url, click: () => withProject(playAfterSaving) },
      // テストプレイウィンドウが開いている間のみ有効（テストプレイ画面上の ⇧R / ⇧E と同等の操作）
      { label: tr("この場所から読み直す", "Reload from Here"), enabled: !!project?.player && !project.player.isDestroyed(), click: () => withProject((p) => sendTestPlayCommand(p, "reload")) },
      { label: tr("このページをシナリオで開く", "Open This Page in the Script"), enabled: !!project?.player && !project.player.isDestroyed(), click: () => withProject((p) => sendTestPlayCommand(p, "open")) },
      { label: tr("テストプレイのセーブデータを削除…", "Delete Test Play Save Data…"), enabled: !!project?.url, click: () => withProject(clearPlayData) },
      { label: tr("立ち絵の位置調整", "Adjust Sprite Positions"), enabled: !!project?.url, click: () => withProject(openCaster) },
      { label: tr("再読み込み", "Reload"), accelerator: "CmdOrCtrl+Shift+R", enabled: !!project?.url, click: () => withProject(reloadProject) },
      { label: tr("再インポート", "Import Again"), enabled: !!project?.url, click: () => withProject(reimportProject) },
      { label: tr("書き出し…", "Export…"), accelerator: "CmdOrCtrl+Shift+E", enabled: !!project, click: () => withProject(exportProject) },
      // 制限モードで開いているプロジェクトのみ「プラグインを読み込む…」を表示する
      ...(project?.restricted ? [{ type: "separator" as const }, { label: tr("プラグインを読み込む…", "Load Plugins…"), enabled: !!project.url, click: () => withProject(askToLoadPlugins) }] : []),
    ],
  });
  if (mac) {
    template.push({
      label: tr("ウインドウ", "Window"),
      role: "windowMenu",
      submenu: [{ role: "minimize", label: tr("しまう", "Minimize") }, { role: "zoom", label: tr("拡大/縮小", "Zoom") }, { type: "separator" }, { role: "front", label: tr("すべてを手前に移動", "Bring All to Front") }],
    });
  }
  template.push({
    label: tr("ヘルプ", "Help"),
    role: "help",
    submenu: [
      { label: tr("はじめての方へ", "Getting Started"), click: () => showWelcome("help") },
      { label: tr("使い方（サイト）", "Guide (Website)"), click: () => void shell.openExternal(siteUrl("/guide/", appLanguage())) },
      { label: tr("やりたいこと別（サイト）", "How-To Guides (Website)"), click: () => void shell.openExternal(siteUrl("/howto/", appLanguage())) },
      { label: tr("コマンドリファレンス（サイト）", "Command Reference (Website)"), click: () => void shell.openExternal(siteUrl("/reference/", appLanguage())) },
      { label: tr("AI アシスタントと連携…", "Connect an AI Assistant…"), click: () => void connectAssistant() },
      { type: "separator" },
      { label: tr("ログを開く", "Open Log"), enabled: !!logFile(), click: () => void openLogFile() },
      { label: tr("ログのフォルダを表示", "Show Log Folder"), enabled: !!logFile(), click: () => shell.showItemInFolder(logFile()!) },
      // スタート画面が前面に出る前に、直前まで開いていたプロジェクトを問題報告の添付対象として記憶しておく（report.ts）
      {
        label: tr("問題を報告…", "Report a Problem…"),
        click: () => {
          rememberReportProject();
          showWelcome("report");
        },
      },
      { label: tr("オープンソースのライセンス", "Open Source Licenses"), enabled: existsSync(noticesFile()), click: () => void shell.openPath(noticesFile()) },
      ...(mac
        ? []
        : [
            { type: "separator" as const },
            ...checkUpdates,
            {
              label: tr(`${name} について`, `About ${name}`),
              click: () => void dialog.showMessageBox({ title: name, message: name, detail: tr(`バージョン ${app.getVersion()}\nAI と一緒に作ることを前提にした、ビジュアルノベルの制作ツール。`, `Version ${app.getVersion()}\nA visual novel studio built for making games together with AI.`), buttons: [tr("閉じる", "Close")] }),
            },
          ]),
    ],
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
