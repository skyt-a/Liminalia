import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { engineProblem, timeoutProblem, type Problem } from "../shared/messages.ts";
import { appLanguage, tr } from "../shared/i18n.ts";
import { defaultTitle, folderNameFromTitle, projectId, projectIdOf, uniqueFolderName, validProjectId } from "../shared/names.ts";
import { displayPath, formatOpenedAt, samePath } from "../shared/recent.ts";
import { IMPORT_KINDS, WELCOME_EVENT, type CreateResult, type ImportKind, type ImportPick, type NewProjectOptions, type WelcomePanel, type WelcomeState } from "../shared/welcome-api.ts";
import type { Imported } from "../shared/engine-protocol.ts";
import { renpyProject, storyProject, tyranoProject } from "../shared/folder.ts";
import { ask, openLogFile } from "./dialogs.ts";
import { distribution } from "./distribution.ts";
import { createProject, EngineFailure } from "./engine.ts";
import { log } from "./log.ts";
import { paths } from "./paths.ts";
import { projectLook } from "./project-look.ts";
import { chooseAndOpenProject, fixImportProject, isDev, onImportChosen, openProject, openProjects, safePreferences } from "./projects.ts";
import { forgetRecent, onRecentChange, recentProjects } from "./recent-store.ts";
import { acceptTerms, termsAccepted } from "./terms.ts";
import { appTheme, sheetColor } from "./theme.ts";
import { initialBounds, rememberBounds, showWhenReady } from "./window-state.ts";
import { readJsonFile } from "./store.ts";
import { rememberedAi, rememberNewProject, writeAiChoice } from "./new-project-store.ts";
import { rememberTemplateRoot } from "./restricted-store.ts";
import { copyReport, reportDraft, saveReport, sendReport } from "./report.ts";

/**
 * スタート画面（welcome.html）のウィンドウ管理および IPC ハンドラモジュール。
 * プロジェクトが 1 つも開いていない状態（初回起動時、最後のプロジェクトを閉じた時、macOS で Dock アイコンをクリックした時）に表示し、
 * 新規プロジェクト作成、既存プロジェクトを開く、最近使ったプロジェクト一覧、問題報告、および初回ガイドを提供する。
 */

let welcome: BrowserWindow | null = null;
/** 「プロジェクトを開く」から引き継がれた他エンジンプロジェクトのインポート候補（スタート画面の state 取得時に一度だけ渡して新規作成フォームへ反映する）。 */
let pendingImport: ImportPick | null = null;

export function welcomeWindow(): BrowserWindow | null {
  return welcome && !welcome.isDestroyed() ? welcome : null;
}

export function showWelcome(panel: WelcomePanel = "start"): void {
  // 現行バージョンの利用規約に未同意の間は、どのパネル要求であっても利用規約パネルを優先表示する
  if (!termsAccepted()) panel = "terms";
  const open = welcomeWindow();
  if (open) {
    if (open.isMinimized()) open.restore();
    open.focus();
    open.webContents.send(WELCOME_EVENT, { panel, refresh: true });
    return;
  }
  const bounds = initialBounds("welcome", { width: 1100, height: 700 }, { width: 720, height: 520 });
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 720,
    minHeight: 520,
    title: "Liminalia Studio",
    backgroundColor: sheetColor(),
    // macOS ではヒーロー画像をウィンドウ上端まで広げる（信号機ボタン分の余白は CSS 側で確保）
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const } : {}),
    show: false,
    webPreferences: { ...safePreferences(), preload: paths.preload },
  });
  welcome = win;
  showWhenReady(win);
  // スタート画面内での別ページ遷移は禁止し、外部リンク（http / https）はすべて OS の既定ブラウザで開く
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("close", () => rememberBounds("welcome", win));
  win.on("closed", () => {
    if (welcome === win) welcome = null;
  });
  void win.loadFile(paths.page("welcome"), { query: { panel, lang: appLanguage(), theme: appTheme() } });
}

/** アプリの表示言語変更時に、開いているスタート画面を新しい言語で再読み込みする。 */
export function reloadWelcome(): void {
  const win = welcomeWindow();
  if (!win) return;
  const panel = new URL(win.webContents.getURL()).searchParams.get("panel") ?? "start";
  win.setBackgroundColor(sheetColor());
  void win.loadFile(paths.page("welcome"), { query: { panel, lang: appLanguage(), theme: appTheme() } });
}

/** アプリテーマまたは OS カラースキーム変更時に、開いているスタート画面へ配色を同期する。 */
export function syncWelcomeTheme(sendTheme = true): void {
  const win = welcomeWindow();
  if (!win) return;
  win.setBackgroundColor(sheetColor());
  if (sendTheme) win.webContents.send(WELCOME_EVENT, { theme: appTheme() });
}

export function closeWelcome(): void {
  welcomeWindow()?.close();
}

/** 新規プロジェクトのデフォルト保存先親フォルダを返す（new-project.json に前回保存先があり現存すればそのパス、なければ `書類/Liminalia`）。 */
function defaultParent(): string {
  const last = (readJsonFile(paths.newProjectFile) as { parent?: unknown } | undefined)?.parent;
  if (typeof last === "string" && last !== "" && existsSync(last)) return last;
  return join(app.getPath("documents"), "Liminalia");
}

function state(): WelcomeState {
  const home = homedir();
  return {
    recent: recentProjects().map((r) => ({
      root: r.root,
      title: r.title,
      opened: formatOpenedAt(r.openedAt),
      place: displayPath(r.root, home),
      exists: existsSync(join(r.root, "liminalia.json")),
    })),
    defaultParent: defaultParent(),
    ai: rememberedAi(paths.newProjectFile),
    platform: process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "other",
    version: app.getVersion(),
    trusted: process.platform === "darwin" ? distribution().notarized : process.platform === "win32" && distribution().codeSigned,
    termsPending: !termsAccepted(),
    ...(takeImport() ?? {}),
  };
}

function takeImport(): { importPick: ImportPick } | null {
  const pick = pendingImport;
  pendingImport = null;
  return pick ? { importPick: pick } : null;
}

function importPick(pick: Omit<ImportPick, "place">): ImportPick {
  return { ...pick, place: displayPath(pick.root, homedir()) };
}

/** 選択されたパスが指定されたインポート元エンジンのプロジェクトとして有効か判定し、プロジェクト情報を返す。 */
function findImport(kind: ImportKind, picked: string): Omit<ImportPick, "place"> | null {
  if (kind === "tyrano") {
    const found = tyranoProject(picked);
    return found ? { kind, ...found, language: "ja" } : null;
  }
  const found = kind === "renpy" ? renpyProject(picked) : storyProject(kind, picked);
  return found ? { kind, ...found } : null;
}

/** インポート元エンジン種別ごとの選択ダイアログ文言およびエラー案内定義（file は単一ファイル選択も可能な形式の拡張子一覧）。 */
const IMPORT_TEXT: Record<ImportKind, { name: string; folder: [ja: string, en: string]; missing: (place: string) => [ja: string, en: string]; file?: string[] }> = {
  tyrano: {
    name: "TyranoScript",
    folder: ["TyranoScript か TyranoBuilder のプロジェクトのフォルダ（data/scenario のあるフォルダ）", "the folder of a TyranoScript or TyranoBuilder project (the one with data/scenario)"],
    missing: (place) => [`「${place}」に data/scenario の .ks がありません。`, `"${place}" has no .ks files in data/scenario.`],
  },
  renpy: {
    name: "Ren'Py",
    folder: ["Ren'Py のプロジェクトのフォルダ（game フォルダのあるフォルダ）", "the folder of a Ren'Py project (the one with the game folder)"],
    missing: (place) => [`「${place}」の game フォルダに .rpy がありません。`, `"${place}" has no .rpy files in its game folder.`],
  },
  ink: {
    name: "Ink",
    folder: ["Ink の始まりのファイル（.ink）か、.ink の入ったフォルダ", "the main Ink file (.ink) or a folder with .ink files"],
    missing: (place) => [`「${place}」に .ink のファイルがありません。`, `"${place}" has no .ink files.`],
    file: ["ink"],
  },
  yarn: {
    name: "Yarn Spinner",
    folder: ["Yarn Spinner のファイル（.yarn）か、.yarn の入ったフォルダ", "a Yarn Spinner file (.yarn) or a folder with .yarn files"],
    missing: (place) => [`「${place}」に .yarn のファイルがありません。`, `"${place}" has no .yarn files.`],
    file: ["yarn"],
  },
  twine: {
    name: "Twine",
    folder: ["Twine の Twee 3 のファイル（.twee、.tw）か、それの入ったフォルダ", "a Twine Twee 3 file (.twee, .tw) or a folder with them"],
    missing: (place) => [`「${place}」に .twee と .tw のファイルがありません。`, `"${place}" has no .twee or .tw files.`],
    file: ["twee", "tw"],
  },
};

function newFolder(title: string, parent: string): string {
  return join(parent, uniqueFolderName(folderNameFromTitle(title), (name) => existsSync(join(parent, name))));
}

async function create(title: string, parent: string, options?: NewProjectOptions): Promise<CreateResult> {
  const trimmed = title.trim();
  if (trimmed === "") {
    return { ok: false, problem: { title: tr("タイトルが入力されていません", "The title is empty"), message: tr("プロジェクトのタイトルを入力してください。", "Enter a title for the project."), next: tr("あとから変更できるので、仮のタイトルでかまいません。", "You can change it later, so a working title is fine.") } };
  }
  if (parent.trim() === "") {
    return { ok: false, problem: { title: tr("保存先が選ばれていません", "No location chosen"), message: tr("プロジェクトを保存するフォルダを選んでください。", "Choose the folder to put the project in."), next: tr("「選択…」から保存先を選んでください。", "Choose a location with Choose….") } };
  }
  const given = options?.id?.trim() ?? "";
  if (given !== "" && !validProjectId(given)) {
    return { ok: false, problem: { title: tr("プロジェクト ID に使えない文字があります", "The project ID can't be used"), message: tr("英数字、_、- を使い、英数字で始めてください。", "Use letters, digits, _ and -, starting with a letter or digit."), next: tr("空にすると、タイトルから作ります。", "Leave it empty to make one from the title.") } };
  }
  // 他エンジンからのインポート作成時は、レンダラから渡されたパスをそのまま信用せず対象エンジンのプロジェクト構造を再検証する
  const from = options?.importFrom;
  const source = from && IMPORT_KINDS.includes(from.kind) && typeof from.root === "string" ? findImport(from.kind, from.root) : null;
  if (from !== undefined && !source) {
    const folder = IMPORT_TEXT[IMPORT_KINDS.includes(from.kind) ? from.kind : "tyrano"].folder;
    return { ok: false, problem: { title: tr("インポート元が選ばれていません", "No import source chosen"), message: tr(`${folder[0]}を選んでください。`, `Choose ${folder[1]}.`), next: tr("「インポート元」の「選択…」から選んでください。", "Choose one with Choose… next to Import from.") } };
  }
  const dest = newFolder(trimmed, parent);
  const id = given || projectId(folderNameFromTitle(trimmed));
  log("アプリ", `新規プロジェクトを作成します: ${trimmed}（${dest}、id: ${id}${source ? `、インポート元: ${source.root}` : ""}）`);
  let imported: Imported | null;
  try {
    // 原文言語はフォーム選択値（未指定時はアプリの UI 言語）を使用する（英語 UI で作成した空プロジェクトはサンプル文言やシステム画面も英語になる）
    const { id: _id, importFrom: _from, ai: _ai, ...rest } = options ?? {};
    imported = await createProject(dest, trimmed, id, { ...rest, language: options?.language ?? appLanguage(), ...(source ? { importFrom: { kind: source.kind, root: source.root } } : {}) });
  } catch (e) {
    log("アプリ", `新規プロジェクトを作成できませんでした: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    return { ok: false, problem: creationProblem(e) };
  }
  // 今回使用した保存先親フォルダと「AI を使う」の選択値を次回新規作成時の初期値として保存する
  rememberNewProject(paths.newProjectFile, parent, options?.ai !== false);
  // 「AI を使う」が OFF で作成された場合のみプロジェクトを開く前に .liminalia/studio.json へ記録する（書き込み失敗時もログのみ残してプロジェクトは開く）
  try {
    writeAiChoice(dest, options?.ai !== false);
  } catch (e) {
    log("アプリ", `「AI を使う」を切にして作りましたが、設定を書けませんでした: ${e instanceof Error ? e.message : String(e)}`);
  }
  // 作成完了後にそのまま Studio で開き、インポート作成だった場合は結果サマリーダイアログ（レポート表示や「AI で修正」導線付き）を表示する
  const aiEnabled = options?.ai !== false;
  // 自前のひな形にコードがなく、取り込みでもない場合だけ、作成直後の版を記録する。
  if (!source) await rememberTemplateRoot(dest);
  await openProject(dest);
  if (imported) void showImported(dest, imported, aiEnabled);
  return { ok: true };
}

/** 他エンジンからのインポート完了後に結果サマリーダイアログを表示する（要確認箇所がある場合は「AI で修正」や変換レポートの閲覧を選択可能）。 */
async function showImported(root: string, r: Imported, aiEnabled = true): Promise<void> {
  const c = r.counts;
  const mb = (c.bytes / 1024 / 1024).toFixed(1);
  const files = r.kind === "tyrano"
    ? tr(`シナリオ ${c.files} ファイルをインポートしました（本文の一致 ${r.counts.matched} / ${r.counts.checked} ファイル）。`, `Imported ${c.files} script ${c.files === 1 ? "file" : "files"} (text matches in ${r.counts.matched} of ${r.counts.checked}).`)
    : tr(`シナリオ ${c.files} ファイルをインポートしました（変換できた文 ${r.counts.mapped}%）。`, `Imported ${c.files} script ${c.files === 1 ? "file" : "files"} (${r.counts.mapped}% of statements converted).`);
  const missing = r.kind !== "tyrano" && r.counts.missing > 0 ? r.counts.missing : 0;
  const canFixWithAi = aiEnabled && (c.issues > 0 || missing > 0);
  // アセットコピー件数の行を表示するのはアセット変換を行う TyranoScript と Ren'Py のみ（Ink / Yarn Spinner / Twine では省略）
  const assets = r.kind === "tyrano" || r.kind === "renpy" || c.copied > 0 || missing > 0;
  const [file, label] = r.entry.split("#") as [string, string | undefined];
  const detail = [
    files,
    c.issues > 0
      ? canFixWithAi
        ? tr(`手作業が必要な箇所とエラーが ${c.issues} 件あります。「AI で修正」から依頼を作成するか、報告とチェックの画面で確認できます。`, `${c.issues} ${c.issues === 1 ? "place needs" : "places need"} manual work or ${c.issues === 1 ? "has" : "have"} errors. Start a task with Fix with AI, or review them in the report and on the Check screen.`)
        : tr(`手作業が必要な箇所とエラーが ${c.issues} 件あります。報告とチェックの画面で確認してください。`, `${c.issues} ${c.issues === 1 ? "place needs" : "places need"} manual work or ${c.issues === 1 ? "has" : "have"} errors. Review them in the report and on the Check screen.`)
      : tr("手作業が必要な箇所はありません。", "Nothing needs manual work."),
    ...(!assets
      ? []
      : missing > 0
        ? [tr(`素材 ${c.copied} 件をコピーしました（${mb} MB）。インポート元に見つからなかったものが ${missing} 件あります。`, `Copied ${c.copied} ${c.copied === 1 ? "asset" : "assets"} (${mb} MB). ${missing} could not be found in the source.`)]
        : [tr(`素材 ${c.copied} 件をコピーしました（${mb} MB）。`, `Copied ${c.copied} ${c.copied === 1 ? "asset" : "assets"} (${mb} MB).`)]),
    ...(r.kind !== "tyrano" && r.counts.languages.length > 0 ? [tr(`翻訳をインポートした言語: ${r.counts.languages.join("、")}。`, `Imported translations: ${r.counts.languages.join(", ")}.`)] : []),
    label ? tr(`「はじめから」は ${file}.lim の ${label} から始まります。`, `New Game starts at ${label} in ${file}.lim.`) : tr(`「はじめから」は ${file}.lim から始まります。`, `New Game starts at ${file}.lim.`),
  ].join("\n");
  const entry = openProjects().find((e) => samePath(e.root, root)) ?? null;
  const parent = entry?.win ?? null;
  const name = IMPORT_TEXT[r.kind].name;
  if (canFixWithAi) {
    const choice = await ask({
      title: tr(`${name} のプロジェクトをインポートしました`, `Imported the ${name} project`),
      detail,
      buttons: [tr("AI で修正", "Fix with AI"), tr("報告を開く", "Open report"), tr("閉じる", "Close")],
      cancelId: 2,
      parent,
    });
    if (choice === 0 && entry) void fixImportProject(entry);
    else if (choice === 1) await openReport(root, r.reportPath);
    return;
  }
  const choice = await ask({ title: tr(`${name} のプロジェクトをインポートしました`, `Imported the ${name} project`), detail, buttons: [tr("報告を開く", "Open report"), tr("閉じる", "Close")], cancelId: 1, parent });
  if (choice === 0) await openReport(root, r.reportPath);
}

/**
 * インポートレポート（Markdown）を HTML に整形して既定ブラウザで開く（.md の関連付けアプリがない環境でも閲覧できるようにするため）。
 * ブラウザ起動に失敗した場合はレポートファイルをファイルマネージャーで表示する。
 */
async function openReport(root: string, reportPath: string): Promise<void> {
  try {
    const text = readFileSync(reportPath, "utf8");
    const escape = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
    const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escape(tr("インポートの報告", "Import report"))}</title><style>body{font:14px/1.7 system-ui,sans-serif;margin:24px auto;max-width:960px;padding:0 16px;color:#222;background:#fff}pre{white-space:pre-wrap;word-break:break-word;font:13px/1.6 ui-monospace,monospace}@media (prefers-color-scheme:dark){body{color:#eee;background:#161616}}</style></head><body><pre>${escape(text)}</pre></body></html>`;
    const dir = paths.cacheFor(root);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "import-report.html");
    writeFileSync(file, html);
    const error = await shell.openPath(file);
    if (error) shell.showItemInFolder(reportPath);
  } catch (e) {
    log("アプリ", `インポートの報告を開けませんでした: ${e instanceof Error ? e.message : String(e)}`);
    shell.showItemInFolder(reportPath);
  }
}

function creationProblem(e: unknown): Problem {
  if (e instanceof EngineFailure) {
    if (e.error.code === "timeout") return timeoutProblem(60);
    if (e.error.code === "exited") {
      log("アプリ", `新規プロジェクト作成プロセスが終了しました（終了コード ${e.error.exitCode ?? "不明"}）`);
      return engineProblem({ code: "create", message: tr("プロジェクトの作成が途中で停止しました。", "Project creation stopped partway through.") });
    }
    return engineProblem(e.error);
  }
  return engineProblem({ code: "create", message: e instanceof Error ? e.message : String(e) });
}

/** スタート画面の WebContents から送信された IPC リクエストのみを受け付けるハンドラ登録ヘルパー。 */
function handle<A extends unknown[], R>(name: string, fn: (...args: A) => R | Promise<R>): void {
  ipcMain.handle(`welcome:${name}`, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    const win = welcomeWindow();
    if (!win || event.sender !== win.webContents) throw new Error("はじめの画面からの呼び出しではありません");
    return fn(...(args as A));
  });
}

export function registerWelcomeIpc(): void {
  handle("state", () => state());
  handle("chooseParent", async (current: string) => {
    const win = welcomeWindow();
    const options: Electron.OpenDialogOptions = { title: tr("プロジェクトの保存先を選択", "Choose where to put the project"), defaultPath: current || defaultParent(), properties: ["openDirectory", "createDirectory"], buttonLabel: tr("選択", "Put it here") };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  handle("chooseImport", async (given: unknown) => {
    const kind: ImportKind = IMPORT_KINDS.find((k) => k === given) ?? "tyrano";
    const text = IMPORT_TEXT[kind];
    const win = welcomeWindow();
    // 単一ファイル入力に対応する形式では、macOS はファイル／フォルダ両選択を許可し、両立できない Windows / Linux ではファイル選択ダイアログを開く
    const properties: Electron.OpenDialogOptions["properties"] = !text.file ? ["openDirectory"] : process.platform === "darwin" ? ["openFile", "openDirectory"] : ["openFile"];
    const options: Electron.OpenDialogOptions = {
      title: tr(`インポートする ${text.name} のプロジェクトを選択`, `Choose the ${text.name} project to import`),
      message: tr(`${text.folder[0]}を選んでください`, `Choose ${text.folder[1]}`),
      properties,
      ...(text.file && process.platform !== "darwin" ? { filters: [{ name: text.name, extensions: text.file }] } : {}),
      buttonLabel: tr("選択", "Choose"),
    };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const picked = r.canceled ? null : (r.filePaths[0] ?? null);
    if (!picked) return null;
    const found = findImport(kind, picked);
    if (found) return importPick(found);
    return { problem: { title: tr(`${text.name} のプロジェクトではありません`, `Not a ${text.name} project`), message: tr(...text.missing(displayPath(picked, homedir()))), next: tr(`${text.folder[0]}を選んでください。`, `Choose ${text.folder[1]}.`) } };
  });
  handle("previewNew", (title: string, parent: string) => {
    const folder = newFolder(title.trim() || defaultTitle(), parent || defaultParent());
    const made = projectIdOf(folderNameFromTitle(title.trim() || defaultTitle()));
    return { folder, place: displayPath(folder, homedir()), id: made.id, idFrom: made.from };
  });
  handle("create", (title: string, parent: string, options?: NewProjectOptions) => create(title, parent, options));
  handle("open", () => chooseAndOpenProject());
  handle("openRecent", (root: string) => openProject(root));
  handle("forget", (root: string) => forgetRecent(root));
  handle("look", (root: string) => (recentProjects().some((r) => samePath(r.root, root)) ? projectLook(root) : { cover: null, story: null }));
  handle("openLog", () => openLogFile());
  handle("acceptTerms", () => {
    const held = acceptTerms();
    welcomeWindow()?.webContents.send(WELCOME_EVENT, { panel: "start", refresh: true });
    for (const root of held) void openProject(root);
  });
  handle("quit", () => app.quit());
  handle("reportDraft", () => reportDraft());
  handle("reportCopy", (text: unknown) => copyReport(String(text)));
  handle("reportSave", (text: unknown) => saveReport(String(text)));
  handle("reportSend", (text: unknown, title: unknown) => sendReport(String(text), String(title)));
  onRecentChange(() => welcomeWindow()?.webContents.send(WELCOME_EVENT, { refresh: true }));
  // 「プロジェクトを開く」で他エンジンプロジェクトのインポート作成が選ばれた際、インポート元情報をセットして新規作成パネルを開く
  onImportChosen((pick) => {
    pendingImport = importPick(pick);
    showWelcome("new");
  });
  if (isDev) log("アプリ", "開発時の起動です（開発者ツールを使えます）");
}
