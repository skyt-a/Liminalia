import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dialog, ipcMain, Notification, shell, type IpcMainInvokeEvent } from "electron";
import type { STUDIO_DESKTOP_CHANNELS, StudioDesktopApi } from "@liminalia/studio/protocol";
import { tr } from "../shared/i18n.ts";
import { showWelcome } from "./welcome.ts";
import { showExportTheme } from "./export.ts";
import { paths } from "./paths.ts";
import { log } from "./log.ts";
import { askToLoadPlugins, openProjects, type ProjectEntry } from "./projects.ts";
import { changeTheme, sheetColor } from "./theme.ts";
import { readJsonFile, writeTextFile } from "./store.ts";
import { pickStart } from "../shared/asset-pick.ts";
import { TEST_PLAY_REPLY, testPlayReply } from "../shared/test-play.ts";
import { backgroundCheck } from "./window-state.ts";
import { importPlaytestKnowledge } from "./playtest-knowledge.ts";

/**
 * Studio 画面（preload-studio）からの IPC リクエストを処理するハンドラ登録ヘルパー。
 * 送信元が開いているプロジェクトウィンドウであり、かつそのプロジェクトの開発サーバーと同一オリジンのページである場合のみ受け付ける。
 */
function handle<K extends (typeof STUDIO_DESKTOP_CHANNELS)[number]>(name: K, fn: (entry: ProjectEntry, ...args: Parameters<StudioDesktopApi[K]>) => ReturnType<StudioDesktopApi[K]>): void {
  ipcMain.handle(`studio:${name}`, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    const entry = openProjects().find((e) => !e.win.isDestroyed() && e.win.webContents === event.sender);
    if (!entry?.url || !sameOrigin(event.senderFrame?.url ?? "", entry.url)) throw new Error("Studio からの呼び出しではありません");
    return fn(entry, ...(args as Parameters<StudioDesktopApi[K]>));
  });
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    // URL としてパースできない文字列は不一致とみなす
    return false;
  }
}

/** 表示中の OS ネイティブ通知インスタンス集合（クリックまたはクローズまで GC されないよう参照を保持）。 */
const shown = new Set<Notification>();

export function registerStudioIpc(): void {
  handle("showProjectPicker", async () => showWelcome("start"));
  handle("pickPluginFolder", async (entry) => {
    const r = await dialog.showOpenDialog(entry.win, {
      title: tr("プラグインのフォルダを選択", "Choose a plugin folder"),
      message: tr("プラグインのフォルダ（設定ファイル package.json が入っているフォルダ）を選択してください", "Choose the plugin folder (the folder containing its package.json settings file)"),
      buttonLabel: tr("選択", "Choose"),
      defaultPath: entry.root,
      properties: ["openDirectory"],
    });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  handle("pickAssetFiles", async (entry, pick) => {
    if (!pick || typeof pick.kind !== "string" || !/^[A-Za-z0-9_-]+$/.test(pick.kind)) throw new Error("kind を送ってください");
    const store = (readJsonFile(paths.assetPickFile) as Record<string, Record<string, string>> | undefined) ?? {};
    const defaultPath = pickStart({ root: entry.root, assets: assetsDir(entry.root), kind: pick.kind, folder: typeof pick.folder === "string" ? pick.folder : "", last: store[entry.root]?.[pick.kind] ?? null, exists: (p) => existsSync(p) && statSync(p).isDirectory() });
    const extensions = Array.isArray(pick.extensions) ? pick.extensions.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9]+$/.test(x)) : [];
    const r = await dialog.showOpenDialog(entry.win, {
      title: tr("素材を選択", "Choose assets"),
      buttonLabel: tr("追加", "Add"),
      defaultPath,
      properties: pick.multiple ? ["openFile", "multiSelections"] : ["openFile"],
      ...(extensions.length > 0 ? { filters: [{ name: tr("素材", "Assets"), extensions }] } : {}),
    });
    if (r.canceled || r.filePaths.length === 0) return [];
    // 次回同じ種別のアセットを選択する際の初期フォルダとしてプロジェクト単位で記憶する
    writeTextFile(paths.assetPickFile, `${JSON.stringify({ ...store, [entry.root]: { ...store[entry.root], [pick.kind]: dirname(r.filePaths[0]!) } }, null, 2)}\n`);
    return r.filePaths.map((p) => ({ name: basename(p), data: new Uint8Array(readFileSync(p)) }));
  });
  handle("pickSettingsPath", async (entry, pick) => {
    if (!pick || (pick.base !== "project" && pick.base !== "assets") || typeof pick.directories !== "boolean" || typeof pick.current !== "string") {
      throw new Error("base、directories、current を送ってください");
    }
    const root = pick.base === "assets" ? assetsDir(entry.root) : entry.root;
    const current = resolve(root, pick.current);
    const folder = pick.directories || !pick.current ? current : dirname(current);
    const hasRoot = statSync(root, { throwIfNoEntry: false })?.isDirectory();
    const defaultPath = hasRoot && relativeInside(root, folder) !== null && statSync(folder, { throwIfNoEntry: false })?.isDirectory()
      ? folder : hasRoot ? root : entry.root;
    const result = await dialog.showOpenDialog(entry.win, {
      title: pick.directories ? tr("フォルダを選択", "Choose a folder") : tr("ファイルを選択", "Choose a file"),
      defaultPath,
      properties: [pick.directories ? "openDirectory" : "openFile"],
    });
    const selected = result.filePaths[0];
    if (result.canceled || !selected) return null;
    const path = relativeInside(root, selected);
    if (path !== null && relativeInside(realpathSync.native(root), realpathSync.native(selected)) !== null) return path;
    const message = pick.base === "assets"
      ? tr("素材フォルダ内の項目を選択してください。", "Choose an item inside the assets folder.")
      : tr("プロジェクトフォルダ内の項目を選択してください。", "Choose an item inside the project folder.");
    await dialog.showMessageBox(entry.win, { type: "info", message });
    return null;
  });
  handle("showFile", async (entry, path) => {
    // プロジェクトルート配下のファイルのみ対象とする（ファイルが未作成の場合は存在する親フォルダまでさかのぼって開く）
    if (typeof path !== "string") throw new Error("path を送ってください");
    const full = resolve(entry.root, path);
    const rel = relative(entry.root, full);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("プロジェクトフォルダの外は開けません");
    if (existsSync(full)) shell.showItemInFolder(full);
    else await shell.openPath(entry.root);
  });
  handle("pickPlaytestKnowledge", async (entry, kind) => {
    if (kind !== "file" && kind !== "project") return null;
    const result = await dialog.showOpenDialog(entry.win, {
      title: kind === "file" ? tr("前作の資料を選択", "Choose a reference from the previous game") : tr("前作のフォルダを選択", "Choose the previous project folder"),
      defaultPath: dirname(entry.root),
      properties: [kind === "file" ? "openFile" : "openDirectory"],
      ...(kind === "file" ? { filters: [{ name: tr("資料と読書ノート", "References and reading notes"), extensions: ["md", "txt", "lim", "json"] }] } : {}),
    });
    const path = result.filePaths[0];
    return result.canceled || !path ? null : await importPlaytestKnowledge(path, kind);
  });
  handle("focusStagePopup", async (entry) => {
    const win = entry.stagePopup;
    if (!win || win.isDestroyed()) return false;
    if (backgroundCheck) return true;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.moveTop();
    return true;
  });
  handle("tourSeen", async () => (readJsonFile(paths.tourFile) as { seen?: unknown } | undefined)?.seen === true);
  handle("markTourSeen", async () => writeTextFile(paths.tourFile, `${JSON.stringify({ seen: true })}\n`));
  // レンダラ側は要求を送るのみで引数は受け取らず、制限解除の可否はメインプロセスが出すネイティブ確認ダイアログで決定する（projects.ts の askToLoadPlugins）
  handle("askLoadPlugins", async (entry) => {
    void askToLoadPlugins(entry);
  });
  // OS ネイティブ通知（AI の承認待ちや完了通知）。クリック時に対象プロジェクトのウィンドウを前面化して該当ビューを開く（自動検証モード時は抑止）
  handle("notify", async (entry, notice) => {
    if (!notice || typeof notice.title !== "string" || typeof notice.body !== "string" || typeof notice.view !== "string" || !/^[A-Za-z0-9_:-]{1,64}$/.test(notice.view)) {
      throw new Error("title、body、view を送ってください");
    }
    if (backgroundCheck || !Notification.isSupported()) return;
    const n = new Notification({ title: notice.title.slice(0, 120), body: notice.body.slice(0, 240) });
    // GC されるとクリックイベントが発火しなくなる環境があるため、close / click まで Set で参照を保持する
    shown.add(n);
    const done = () => shown.delete(n);
    n.on("close", done);
    n.on("click", () => {
      done();
      const win = entry.win;
      if (win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      void win.webContents.executeJavaScript(`window.__liminaliaStudio?.showView?.(${JSON.stringify(notice.view)})`, true).catch((e: unknown) => log("アプリ", `通知から画面を開けませんでした: ${String(e)}`));
    });
    n.show();
  });
  // テストプレイウィンドウへの応答送信（ACK と未解決コメント件数のみ。スキーマは shared/test-play.ts の testPlayReply で検証）。
  // 同一プロジェクトのテストプレイウィンドウが開いている場合のみ転送し、閉じていれば false を返す
  handle("testPlayReply", async (entry, raw) => {
    const message = testPlayReply(raw);
    if (!message) throw new Error("テストプレイへ返す知らせの形ではありません");
    const player = entry.player;
    if (!player || player.isDestroyed()) return false;
    player.webContents.send(TEST_PLAY_REPLY, message);
    return true;
  });
  handle("setTheme", async (entry, theme) => {
    if (theme !== "auto" && theme !== "light" && theme !== "dark") throw new Error("theme は auto、light、dark のどれかです");
    entry.theme = theme;
    if (!entry.win.isDestroyed()) entry.win.setBackgroundColor(sheetColor(theme));
    changeTheme(theme);
    showExportTheme(entry);
  });
}

/** 指定したベースフォルダ配下の相対パスに変換する（親ディレクトリ `..` や別ドライブを指すパスは null として拒否）。 */
function relativeInside(root: string, path: string): string | null {
  const rel = relative(root, path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel.split(sep).join("/") || ".";
}

/** プロジェクトのアセットルートフォルダを解決する（liminalia.json の paths.assets、未設定または読み取り失敗時は "assets"）。 */
function assetsDir(root: string): string {
  try {
    const assets = (JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as { paths?: { assets?: unknown } }).paths?.assets;
    return resolve(root, typeof assets === "string" && assets !== "" ? assets : "assets");
  } catch {
    // 設定ファイルを読み取れない場合も既定の assets フォルダへフォールバックする
    return join(root, "assets");
  }
}
