import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { STUDIO_API, STUDIO_DESKTOP_CHANNELS, STUDIO_DESKTOP_GLOBAL, STUDIO_PAGE, type ProjectInfo as StudioProject } from "@liminalia/studio/protocol";
import { reviewCode } from "../src/shared/code-review.ts";
import { approvalState, parseRestrictedRecord } from "../src/shared/restricted-open.ts";
import { hasAcceptedTerms, TERMS_URL } from "../src/shared/terms.ts";
import { buildDesktop } from "./build.ts";
import { appEnv } from "./app-env.ts";
import { STUDIO_BUNDLES } from "../src/shared/studio-bundle.ts";

/**
 * デスクトップ版 Studio を実機起動し、ユーザーの主要操作フローを一通り検証するスモークテスト（Playwright _electron）。
 *
 *   tsx packages/studio-desktop/scripts/smoke.ts [アプリの実行ファイル] [--shots フォルダ]
 *
 * 実行ファイル省略時はリポジトリ上から開発ビルド（electron packages/studio-desktop）を起動する。
 * ユーザーデータ（最近使ったプロジェクト等）は一時ディレクトリに隔離し、フォルダ選択ダイアログはスタブ化する。
 * macOS ではウィンドウを非表示のまま操作・スクリーンショット撮影を行う（前面表示の挙動は Windows 側で確認）。
 *
 * 1. 初回起動時にスタート画面で利用規約パネルが表示され、同意するとスタートパネルへ切り替わる（同意状態は terms.json に保存）
 * 2. 「新しいプロジェクトを作る」でタイトル・保存先・画面サイズ（1920×1080）・サウンドノベル形式を指定して新規作成する
 * 3. プロジェクトウィンドウが開き、127.0.0.1 上で開発サーバーが応答する。初回 API 応答が遅延しても「準備中」画面に落とさず待機して Studio を開き、スタート画面を閉じる
 * 3b. プロジェクトを開いた状態から「ファイル → 新規プロジェクト…」で空のプロジェクトを作成すると、スタート画面が閉じて Studio が開く
 * 3c. macOS の配布アプリで一時作品のプラグインを確認し、補助コードの変更で許可が失効して再確認を求めることを検証する
 * 4. テストプレイウィンドウが開いてタイトル画面が表示され、レンダラプロセス強制終了時にログ記録と自動再読み込みが行われる
 * 5. 無効なフォルダ（プロジェクト配下のサブフォルダや壊れた liminalia.json を持つフォルダ）を開こうとした際に適切な案内メッセージを表示する
 * 6. 表示メニューの拡大で Studio のフォントサイズが変化する。クローズ時の未保存データ flush が拒否またはタイムアウトした際に確認ダイアログを表示する
 * 7. プロジェクトウィンドウを閉じると開発サーバーが停止し、スタート画面に戻って「最近使ったプロジェクト」に表示される
 * 8. 多重起動時にプロジェクトパスを引数で渡すと、2 つ目のプロセスは即終了し既存プロセス側で該当プロジェクトが開く
 * 9. プロジェクトを開いたままアプリを終了した際も開発サーバーが確実に終了し、次回引数なし起動時に前回のプロジェクトが復元される
 */

const PACKAGE_DIR = resolve(import.meta.dirname, "..");
const step = (m: string) => console.log(`● ${m}`);
const ok = (m: string) => console.log(`  ok: ${m}`);

interface ProjectInfo {
  root: string;
  title: string;
  url: string | null;
  gameUrl?: string | null;
  pid: number | null;
  windowId: number;
  playerId: number | null;
}

async function poll<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeout = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`${timeout / 1000} 秒たっても ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

const projects = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __liminaliaStudioDesktop: { projects(): ProjectInfo[] } }).__liminaliaStudioDesktop.projects());

async function pageOf(app: ElectronApplication, test: (url: string) => boolean): Promise<Page> {
  return poll("ウィンドウが開きません", async () => app.windows().find((p) => test(p.url())));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function watchBackground(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app, BrowserWindow }) => {
    const state = globalThis as unknown as { smokeForeground?: boolean };
    const observer = {
      mark() { state.smokeForeground = true; },
      watch(win: Electron.BrowserWindow) {
        if (win.isVisible() || win.isFocused()) observer.mark();
        win.on("show", observer.mark);
        win.on("focus", observer.mark);
      },
    };
    for (const win of BrowserWindow.getAllWindows()) observer.watch(win);
    app.on("browser-window-created", (_event, win) => observer.watch(win));
  });
}

/** 起動中の全 WebContents がミュート状態になっていることを検証する（--mute-audio が効かない環境でも音声を鳴らさないための確認）。 */
async function assertSilent(app: ElectronApplication): Promise<void> {
  const loud = await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => !c.isDestroyed() && !c.isAudioMuted()).map((c) => c.getURL()));
  if (loud.length > 0) throw new Error(`検証中に音を消していないページがあります\n${loud.join("\n")}`);
}

/** アプリを終了する。テスト途中失敗時はクローズ前保存確認がキャンセル応答になって閉じられない場合があるため、タイムアウト時はプロセスを強制終了する。 */
async function closeOrKill(app: ElectronApplication): Promise<void> {
  // 既に終了済みのアプリでは process() 参照時に例外が投げられる場合がある
  let pid: number | undefined;
  try {
    pid = app.process().pid;
  } catch {
    return;
  }
  let handle: ReturnType<typeof setTimeout>;
  const timer = new Promise<"timeout">((r) => { handle = setTimeout(() => r("timeout"), 20_000); });
  const closed = await Promise.race([app.close().then(() => "closed" as const, () => "closed" as const), timer]);
  clearTimeout(handle!);
  if (closed === "timeout" && pid !== undefined && alive(pid)) process.kill(pid, "SIGKILL");
}

async function assertBackground(app: ElectronApplication): Promise<void> {
  if (await app.evaluate(() => (globalThis as unknown as { smokeForeground?: boolean }).smokeForeground === true)) {
    throw new Error("検証中に Studio のウィンドウが表示されたか、フォーカスを取りました");
  }
}

async function checkBundledStudio(studio: Page, root: string, gameUrl: string): Promise<void> {
  const editorScript = studio.locator('script[src^="' + STUDIO_BUNDLES.editor.base + '"]').first();
  await editorScript.waitFor({ state: "attached" });
  const stage = studio.frameLocator(".stage-frame");
  await stage.locator('script[src^="' + STUDIO_BUNDLES.preview.base + '"]').first().waitFor({ state: "attached" });
  const path = await editorScript.getAttribute("src");
  if (!path || (await fetch(new URL(path, gameUrl))).status !== 403) throw new Error("ゲーム用ポートから制作画面のコードを読めてしまいます");
  const file = join(root, "scenario", "sync_check.lim");
  const body = stage.locator("body");
  type StudioWindow = typeof window & { __liminaliaStudioApp: Pick<import("@liminalia/studio/client").Studio, "open" | "project"> };
  const open = (file: string) => studio.evaluate((name) => (window as StudioWindow).__liminaliaStudioApp.open(name, 1), file);
  try {
    writeFileSync(file, "更新前の本文。\n@stop\n");
    await studio.waitForFunction(() => (window as StudioWindow).__liminaliaStudioApp.project.files.some((f) => f.file === "sync_check"));
    await open("sync_check");
    await poll("プレビューに本文が出ません", async () => (await body.textContent())?.includes("更新前の本文。"));
    const origin = await body.evaluate(() => performance.timeOrigin);
    writeFileSync(file, "更新後の本文。\n@stop\n");
    await poll("外から変更した本文がプレビューに届きません", async () => (await body.textContent())?.includes("更新後の本文。"));
    if (origin !== await body.evaluate(() => performance.timeOrigin)) throw new Error("外部変更のたびにプレビュー画面を開き直しています");
    await open("start");
  } finally {
    rmSync(file, { force: true });
  }
}

interface SmokePluginReply {
  root: string;
  windowId: number;
  allow: boolean;
  answered: boolean;
}

interface SmokeDialogs {
  smokeMessages: string[];
  smokePluginReply?: SmokePluginReply;
}

/** 既存の空の作品のコピーのみを使う。許可記録は読み取り専用で、書き込みは実アプリの操作に任せる。 */
async function checkPluginApproval(app: ElectronApplication, blank: string, work: string, userData: string): Promise<void> {
  step("プラグインを確認した版だけ読み込む");
  const root = join(work, "plugin-review");
  cpSync(blank, root, { recursive: true, filter: (path) => basename(path) !== ".liminalia" });
  const config = join(root, "liminalia.json");
  const dir = join(root, "plugins", "smoke");
  mkdirSync(dir, { recursive: true });
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), id: "smoke-review", title: "読み込み確認", plugins: ["./plugins/smoke"] }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "smoke", type: "module", private: true, exports: { "./commands": "./commands.js" } }));
  // 副作用のないコマンド。2 回目は入口や設定を変えず、読み込んでいる補助コードだけを更新する。
  writeFileSync(join(dir, "commands.js"), 'import { name } from "./name.js";\nexport default { name: "smoke", commands: [{ name, params: {}, summary: "確認用", run() { return undefined; } }] };\n');
  const helper = join(dir, "name.js");
  writeFileSync(helper, 'export const name = "smoke-first";\n');

  const record = join(userData, "restricted.json");
  const approval = () => approvalState(parseRestrictedRecord(existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : {}), root);
  const version = await app.evaluate(({ app }) => app.getVersion());
  const revision = async () => {
    const review = await reviewCode(root, version);
    if (!review || review.plugins !== 1) throw new Error("確認用プラグインの版が読めません");
    return review.digest;
  };
  const current = async () => (await projects(app)).find((p) => p.root === root);
  const button = (page: Page) => page.locator(".app-banner").getByRole("button", { name: "プラグインを読み込む", exact: true });
  const ready = async (previous: number | null, expected: "smoke-first" | "smoke-later" | null) => {
    // 開き直してもポートは同じことがある。新しいワーカーと制作画面の両方を待つ。
    const window = await poll("プラグイン確認用の制作画面が開きません", async () => {
      const p = await current();
      if (!p?.url || !p.pid || p.pid === previous) return null;
      const page = app.windows().find((w) => w.url().startsWith(`${p.url}${STUDIO_PAGE}`));
      if (!page || !(await page.locator(".cm-content").count())) return null;
      return { page, pid: p.pid, windowId: p.windowId, url: p.url };
    }, 90_000);
    await window.page.waitForFunction("typeof window.__liminaliaStudio?.reload === 'function'");
    const response = await fetch(`${window.url}${STUDIO_API}/project`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`実アプリの作品情報が読めません（${response.status}）`);
    const info = await response.json() as StudioProject;
    const loaded = Object.keys(info.commandSources).filter((name) => info.commandSources[name] === "smoke");
    if (info.id !== "smoke-review" || !!info.restricted !== (expected === null)
      || (expected === null ? loaded.length !== 0 : loaded.length !== 1 || loaded[0] !== expected)) {
      throw new Error(`プラグインの状態が違います: 期待 ${expected ?? "制限付き"}、制限 ${!!info.restricted}、命令 ${loaded.join(",")}`);
    }
    await button(window.page).waitFor({ state: expected === null ? "visible" : "hidden" });
    return window;
  };
  const reply = async (w: Awaited<ReturnType<typeof ready>>, allow: boolean) => {
    await app.evaluate((_e, request) => {
      (globalThis as unknown as SmokeDialogs).smokePluginReply = request;
    }, { root, windowId: w.windowId, allow, answered: false });
    await button(w.page).click();
    await poll("対象作品の読み込みを確認していません", () => app.evaluate(() => (globalThis as unknown as SmokeDialogs).smokePluginReply?.answered), 15_000);
  };

  const plain = join(work, "plain-review");
  cpSync(blank, plain, { recursive: true, filter: (path) => basename(path) !== ".liminalia" });
  writeFileSync(join(plain, "tools.ts"), "throw new Error()");
  const open = (folder: string) => app.evaluate((_e, path) => (globalThis as unknown as { __liminaliaStudioDesktop: { openProject(p: string): Promise<boolean> } }).__liminaliaStudioDesktop.openProject(path), folder);
  if (!await open(plain)) throw new Error("実行コードのない作品が開きません");
  const ordinary = await poll("実行コードのない作品が起動しません", async () => (await projects(app)).find((p) => p.root === plain && p.url && p.pid), 90_000);
  const response = await fetch(`${ordinary.url}${STUDIO_API}/project`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok || (await response.json() as StudioProject).restricted) throw new Error("実行コードのない作品が制限付きになりました");
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), ordinary.windowId);
  await poll("実行コードのない作品が閉じません", async () => !(await projects(app)).some((p) => p.root === plain), 30_000);
  ok("既存の作品に制作ツールだけがあるときは初回から通常モードで開きます");

  const first = await revision();
  if (approval() !== "unknown") throw new Error("確認用の作品に前の許可が残っています");
  const opened = await open(root);
  if (!opened) throw new Error("確認用の作品が開きません");
  const initial = await ready(null, null);
  await initial.page.addLocatorHandler(initial.page.locator(".tour"), () => initial.page.keyboard.press("Escape"), { times: 1 });
  await reply(initial, false);
  if ((await current())?.pid !== initial.pid || !["unknown", "restricted"].includes(approval())) throw new Error("キャンセルしたのにプラグインを許可しました");
  ok("未知の作品は制限付きで開き、キャンセルしても読み込みません");

  await reply(initial, true);
  let allowed = await ready(initial.pid, "smoke-first");
  if (approval() !== first) throw new Error("最初に確認した版を記録していません");
  ok("読み込みを許可すると、新しいワーカーで最初の命令が使えます");

  writeFileSync(join(dir, "unused.ts"), "export const unused = 1;");
  await allowed.page.evaluate("void window.__liminaliaStudio.reload()");
  allowed = await ready(allowed.pid, "smoke-first");
  if (approval() !== first) throw new Error("未使用のスクリプトで許可が失効しました");
  ok("使っていないスクリプトを追加しても確認済みの命令を使えます");

  writeFileSync(helper, 'export const name = "smoke-later";\n');
  const later = await revision();
  if (later === first) throw new Error("補助コードの変更が版に反映されません");
  // 閉じて選び直さず「更新」する。起動済みの許可を渡された utilityProcess 自身が変更に気づく必要がある。
  await allowed.page.evaluate("void window.__liminaliaStudio.reload()");
  const changed = await ready(allowed.pid, null);
  if (changed.windowId !== allowed.windowId || approval() !== "restricted") throw new Error("開き直しで古いプラグイン許可が失効しません");
  ok("補助コードが変わると古い許可が消え、同じウィンドウで制限付きに戻ります");

  await reply(changed, true);
  const approvedAgain = await ready(changed.pid, "smoke-later");
  if (approval() !== later) throw new Error("読み込み直した版の許可が残っていません");
  ok("再確認した後でだけ新しい命令に切り替わります");
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), approvedAgain.windowId);
  await poll("確認用の作品とワーカーが閉じません", async () => !(await current()) && !alive(approvedAgain.pid), 30_000);
}

export async function runSmoke(o: { executable?: string; shots: string; bundles?: boolean }): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "liminalia-studio-smoke-"));
  const userData = join(work, "user-data");
  const parent = join(work, "作品");
  mkdirSync(parent, { recursive: true });
  mkdirSync(o.shots, { recursive: true });
  // 日本語のメニュー項目・ダイアログ文言を検証するため、OS ロケールによらず日本語設定で起動する（Windows CI は英語ロケール）
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, "language.json"), '{"language":"ja"}\n');
  const executable = o.executable ?? (createRequire(import.meta.url)("electron") as string);
  const args = o.executable ? [] : [PACKAGE_DIR];
  const background = process.platform === "darwin";
  const env = appEnv({ LIMINALIA_STUDIO_USER_DATA: userData, LIMINALIA_STUDIO_BACKGROUND_CHECK: background ? "1" : "0", LIMINALIA_STUDIO_MUTE: "1" });
  const launch = () => _electron.launch({ executablePath: executable, args: [...args, "--mute-audio"], env, timeout: 60_000 });
  step(`${background ? "非表示で起動" : "起動"}: ${executable}`);
  const app = await launch();
  const errors: string[] = [];
  let serverPid: number | null = null;
  try {
    if (background) await watchBackground(app);
    // ネイティブダイアログをスタブ化する（フォルダ選択 → 一時ディレクトリを返却、メッセージボックス → 文言を記録して応答）
    await app.evaluate(({ dialog }, dir) => {
      const g = globalThis as unknown as SmokeDialogs;
      g.smokeMessages = [];
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog;
      dialog.showMessageBox = (async (...a: unknown[]) => {
        const options = (a.length > 1 ? a[1] : a[0]) as Electron.MessageBoxOptions;
        // このテストが指定した一時作品・ウィンドウ・確認文に限り、1 回だけ指定のボタンを選ぶ。
        const request = g.smokePluginReply;
        if (request && !request.answered && a.length === 2 && (a[0] as Electron.BrowserWindow).id === request.windowId
          && options.type === "warning" && options.message === "このプロジェクトのプラグインを読み込みますか？"
          && options.detail?.endsWith(`フォルダ: ${request.root}`) && options.cancelId === 0 && options.defaultId === 0
          && options.buttons?.[0] === "キャンセル" && options.buttons[1] === "読み込む") {
          request.answered = true;
          return { response: request.allow ? 1 : 0, checkboxChecked: false };
        }
        g.smokeMessages.push(`${options.message}\n${options.detail ?? ""}`);
        // 保存未完了ダイアログ（データ消失警告を含まないタイムアウト確認）では「保存せずに閉じる」、それ以外はキャンセル側を選択する
        const response = options.message === "保存が完了していません" && !String(options.detail).includes("失われます") ? 1 : (options.cancelId ?? options.buttons!.length - 1);
        return { response, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
    }, parent);
    const messages = () => app.evaluate(() => (globalThis as unknown as { smokeMessages: string[] }).smokeMessages.splice(0));

    // 1. スタート画面（初回起動のため利用規約の同意画面から開始）
    step("はじめの画面");
    const welcome = await pageOf(app, (u) => u.includes("welcome.html"));
    welcome.on("console", (m) => {
      if (m.type() === "error") errors.push(`はじめの画面: ${m.text()}`);
    });
    await welcome.locator("#panel-terms").waitFor({ state: "visible" });
    if ((await welcome.getAttribute("#terms-link", "href")) !== TERMS_URL) throw new Error("ライセンスの案内の全文へのリンクが違います");
    if (!(await welcome.locator("#panel-terms").innerText()).includes("MIT")) throw new Error("MIT ライセンスの案内がありません");
    await welcome.screenshot({ path: join(o.shots, "1-terms.png") });
    await welcome.click("#terms-accept");
    await welcome.locator("#new").waitFor({ state: "visible" });
    if (!hasAcceptedTerms(JSON.parse(readFileSync(join(userData, "terms.json"), "utf8")))) throw new Error("確認済みのライセンスの版が記録されていません");
    ok("ライセンスの案内を示し、確認した版を記録しました");
    await welcome.screenshot({ path: join(o.shots, "1-welcome.png") });
    ok("「新しい作品を作る」「作品を開く」「最近の作品」が出ました");

    // 2. 新規プロジェクト作成
    step("新しい作品を作る");
    // 新規作成直後は開発サーバー起動からプロジェクト読み込み完了まで時間がかかる場合がある。Studio API の最初の 2 回の応答を意図的に失敗させ、
    // アプリが即座に「準備中」エラー画面へ遷移せず、応答可能になるまでリトライして Studio を開くことを検証する
    await app.evaluate(() => {
      const g = globalThis as unknown as { fetch: typeof fetch; smokeStalls: number };
      const original = g.fetch;
      g.smokeStalls = 2;
      g.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).endsWith("/__liminalia/studio/api/project") && g.smokeStalls > 0) {
          g.smokeStalls--;
          throw new TypeError("fetch failed");
        }
        return original(input, init);
      }) as typeof fetch;
    });
    await welcome.click("#new");
    await welcome.fill("#title", "テスト作品");
    await welcome.locator("#new-advanced > summary").click();
    await welcome.click("#choose-parent");
    await poll("置き場所が変わりません", async () => (await welcome.textContent("#where"))?.includes("テスト作品"));
    await welcome.selectOption("#screen", "1920x1080");
    await welcome.check('input[name="style"][value="novel"]');
    await welcome.screenshot({ path: join(o.shots, "2-new.png") });
    await welcome.click("#create");
    const root = join(parent, "テスト作品");
    const project = await poll("作品のウィンドウで開発サーバーが立ちません", async () => (await projects(app)).find((p) => p.url));
    if (!existsSync(join(root, "liminalia.json")) || !existsSync(join(root, "scenario/start.lim"))) throw new Error(`ひな形が写されていません: ${root}`);
    const config = JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as { title: string; id: string; screen?: { width: number } };
    if (config.title !== "テスト作品" || !/^[a-z0-9][a-z0-9_-]*$/.test(config.id)) throw new Error(`題名か id が違います: ${JSON.stringify(config)}`);
    if (config.screen?.width !== 1920 || !readFileSync(join(root, "scenario/start.lim"), "utf8").includes("@nvl on")) throw new Error(`画面の大きさかサウンドノベルの選びが効いていません: ${JSON.stringify(config)}`);
    ok(`ひな形から作りました（${root}、id: ${config.id}）`);

    // 3. 開発サーバーと Studio 画面の起動確認
    step("開発サーバーと制作画面");
    const url = project.url!;
    const gameUrl = project.gameUrl ?? url;
    serverPid = project.pid;
    if (!url.startsWith("http://127.0.0.1:")) throw new Error(`開発サーバーが 127.0.0.1 で待っていません: ${url}`);
    const cast = await fetch(`${url}/project/cast.json`);
    if (!cast.ok || !Array.isArray(((await cast.json()) as { speakers?: unknown }).speakers)) throw new Error(`/project/cast.json が答えません（${cast.status}）`);
    ok(`${url}/project/cast.json が答えました`);
    const api = await fetch(`${url}${STUDIO_API}/project`);
    const studioReady = api.ok && (api.headers.get("content-type") ?? "").includes("json");
    if (!studioReady) throw new Error(`${STUDIO_API}/project が答えません（${api.status}）`);
    ok(`${STUDIO_API}/project → ${api.status}`);
    const studio = await pageOf(app, (u) => u.startsWith(`${url}${STUDIO_PAGE}`) || u.includes("pending.html"));
    studio.on("pageerror", (e) => errors.push(`制作画面: ${e.message}`));
    await studio.waitForLoadState("load");
    await studio.screenshot({ path: join(o.shots, "3-project.png") });
    // 新規作成直後でも「準備中」画面で止まらず Studio 本体が読み込まれることを確認
    if (studio.url().includes("pending.html")) throw new Error(`作ったばかりの作品が「準備中」の画面になりました: ${await studio.locator("#reason").textContent()}`);
    if ((await app.evaluate(() => (globalThis as unknown as { smokeStalls: number }).smokeStalls)) !== 0) throw new Error("制作画面の口に問い直していません");
    ok(`作品のウィンドウ: ${studio.url().split("?")[0]}（答えの遅い制作画面の口を待って開きました）`);
    // Studio 画面には用途別に限定した preload API（preload-studio）のみが公開されていることをメソッド名一覧で検証する
    const desktop = await studio.evaluate((name) => Object.keys((window as unknown as Record<string, object | undefined>)[name] ?? {}), STUDIO_DESKTOP_GLOBAL);
    // invoke チャンネル群（STUDIO_DESKTOP_CHANNELS）とテストプレイ通知受信用の onTestPlay のみが存在する
    if (JSON.stringify(desktop) !== JSON.stringify([...STUDIO_DESKTOP_CHANNELS, "onTestPlay"])) throw new Error(`制作画面のデスクトップの口が違います: ${JSON.stringify(desktop)}`);
    ok(`制作画面にデスクトップの口があります（${desktop.join("、")}）`);
    // 別ウィンドウプレビューを開き、前面表示ボタンと埋め込み復帰ボタンの動作を確認する
    await studio.waitForFunction(() => !!(window as unknown as { __liminaliaStudioApp?: { debug?: { editor?: unknown } } }).__liminaliaStudioApp?.debug?.editor);
    if (o.bundles) {
      await checkBundledStudio(studio, root, gameUrl);
      ok("事前に束ねた制作画面とプレビューで、ポートの分離と外部変更への追従を確かめました");
    }
    // 初回案内は非同期で開くため、クリック直前に表示された場合も閉じる。
    await studio.addLocatorHandler(studio.locator(".tour"), () => studio.keyboard.press("Escape"), { times: 1 });
    await studio.locator(".stage-popout").click();
    await studio.locator(".stage-away:not([hidden])").waitFor();
    const stageId = await poll("別ウィンドウのプレビューが開きません", async () => app.evaluate(({ BrowserWindow }, base) => BrowserWindow.getAllWindows().find((w) => {
      const u = w.webContents.getURL();
      return u.startsWith(base) && new URL(u).searchParams.get("studio") === "1";
    })?.id, gameUrl));
    if (!background) await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.focus(), project.windowId);
    await studio.locator(".stage-away-actions button").first().click();
    if (background) {
      const found = await studio.evaluate((name) => (window as unknown as Record<string, { focusStagePopup(): Promise<boolean> }>)[name]!.focusStagePopup(), STUDIO_DESKTOP_GLOBAL);
      if (!found) throw new Error("別ウィンドウのプレビューが見つかりません");
      await assertBackground(app);
      ok("別ウィンドウのプレビューを非表示で開きました");
    } else {
      const front = await poll("プレビューが前面に出ません", () => app.evaluate(({ BrowserWindow }, id) => {
        const focused = BrowserWindow.getFocusedWindow();
        if (focused?.id === id) return "front";
        return focused === null && BrowserWindow.fromId(id)?.isVisible() ? "inactive" : null;
      }, stageId), 15_000);
      ok(front === "front" ? "別ウィンドウのプレビューを前面に表示できました" : "別ウィンドウのプレビューを表示しました（前面かは確かめていません）");
    }
    await studio.locator(".stage-away-actions button").nth(1).click();
    await studio.locator(".stage-away[hidden]").waitFor({ state: "attached" });
    // MCP サーバー連携用の稼働情報ファイル（.liminalia/studio-server.json）と内蔵非表示ウィンドウによるスクリーンショット撮影 API を検証
    if (studioReady) {
      const running = JSON.parse(readFileSync(join(root, ".liminalia/studio-server.json"), "utf8")) as { url: string; app: string };
      if (running.url !== url || running.app !== "desktop") throw new Error(`開いている制作画面の控えが違います: ${JSON.stringify(running)}`);
      const shot = await fetch(`${url}${STUDIO_API}/shot/play`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: true }), signal: AbortSignal.timeout(120_000) });
      const png = Buffer.from(await shot.arrayBuffer());
      if (!shot.ok || png.subarray(1, 4).toString() !== "PNG") throw new Error(`開いている制作画面で撮れません（${shot.status}）: ${png.subarray(0, 4000).toString()}`);
      writeFileSync(join(o.shots, "3-mcp-shot.png"), png);
      ok(`AI のための控えを書き、この開発サーバーでタイトル画面を撮れました（${png.length} バイト）`);
    }
    const welcomeId = () => app.evaluate(() => (globalThis as unknown as { __liminaliaStudioDesktop: { welcomeId(): number | null } }).__liminaliaStudioDesktop.welcomeId());
    if (await poll("はじめの画面が閉じません", async () => (await welcomeId()) === null, 10_000)) ok("はじめの画面は閉じました");

    // 3b. プロジェクトを開いたまま「ファイル → 新規プロジェクト…」で空のプロジェクトを作成する（スタート画面が閉じて新しい Studio ウィンドウが開く）
    step("作品を開いたまま、空のプロジェクトを作る");
    await app.evaluate(({ Menu }) => {
      for (const top of Menu.getApplicationMenu()?.items ?? []) for (const item of top.submenu?.items ?? []) if (item.label === "新規プロジェクト…") item.click();
    });
    const newPanel = await pageOf(app, (u) => u.includes("welcome.html"));
    await newPanel.locator("#title").waitFor({ state: "visible" });
    await newPanel.fill("#title", "空の作品");
    await newPanel.locator("#new-advanced > summary").click();
    await newPanel.check('input[name="start"][value="blank"]');
    await newPanel.click("#create");
    const blankRoot = join(parent, "空の作品");
    const blank = await poll("空のプロジェクトのウィンドウで開発サーバーが立ちません", async () => (await projects(app)).find((p) => p.url && p.root === blankRoot));
    if (await poll("空のプロジェクトを作ったあと、はじめの画面が閉じません", async () => (await welcomeId()) === null, 15_000)) ok("作ったあと、はじめの画面は閉じました");
    const blankStudio = await pageOf(app, (u) => u.startsWith(`${blank.url}${STUDIO_PAGE}`) || (u.includes("pending.html") && u.includes(encodeURIComponent(blank.url!))));
    await blankStudio.waitForLoadState("load");
    if (blankStudio.url().includes("pending.html")) throw new Error(`空のプロジェクトが「準備中」の画面になりました: ${await blankStudio.locator("#reason").textContent()}`);
    await blankStudio.waitForSelector(".cm-content", { state: "attached", timeout: 90_000 });
    await blankStudio.screenshot({ path: join(o.shots, "3b-blank.png") });
    const blankScript = readFileSync(join(blankRoot, "scenario/start.lim"), "utf8");
    if (!blankScript.includes("# start") || existsSync(join(blankRoot, "assets/backgrounds/hill_dusk.webp"))) throw new Error(`空のプロジェクトになっていません:\n${blankScript}`);
    ok(`空のプロジェクトを作って制作画面を開きました（${blankRoot}）`);
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), blank.windowId);
    await poll("空のプロジェクトのウィンドウが閉じません", async () => !(await projects(app)).some((p) => p.root === blankRoot), 30_000);
    ok("空のプロジェクトを閉じました");
    if (o.executable && process.platform === "darwin") await checkPluginApproval(app, blankRoot, work, userData);

    // 4. テストプレイウィンドウの起動確認
    step("遊んで確かめる");
    await app.evaluate((_e, r) => (globalThis as unknown as { __liminaliaStudioDesktop: { openPlayer(root: string): void } }).__liminaliaStudioDesktop.openPlayer(r), project.root);
    const player = await pageOf(app, (u) => u === `${gameUrl}/?play=1`);
    player.on("pageerror", (e) => errors.push(`プレイヤー: ${e.message}`));
    await player.waitForFunction(() => !!(window as unknown as { __liminalia?: unknown }).__liminalia, null, { timeout: 60_000 });
    await player.evaluate(() => void (window as unknown as { __liminalia: { system: { boot(): unknown } } }).__liminalia.system.boot());
    await player.waitForFunction(() => ["title", "game"].includes((window as unknown as { __liminalia: { screen(): { mode: string } } }).__liminalia.screen().mode), null, { timeout: 60_000 });
    await player.waitForTimeout(1500);
    await player.screenshot({ path: join(o.shots, "4-player.png") });
    ok("プレイヤーでエンジンが動き、タイトル画面になりました");
    if (await player.evaluate((name) => name in window, STUDIO_DESKTOP_GLOBAL)) throw new Error("プレイヤーのウィンドウにデスクトップの口があります");
    ok("プレイヤーのウィンドウにはデスクトップの口がありません");
    await assertSilent(app);
    ok("どのページも音を消しています（プレイヤー、別ウィンドウのプレビューを含む）");

    // 4b. レンダラプロセスがクラッシュした際にログへ記録して自動リロードすることを検証（src/main/crash-guard.ts）
    step("画面の処理が落ちたら開き直す");
    const logPath = join(userData, "logs", "studio.log");
    const logText = () => (existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
    const playerId = (await projects(app)).find((p) => p.root === project.root)!.playerId!;
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.webContents.forcefullyCrashRenderer(), playerId);
    await poll("落ちた画面を開き直しません", async () => logText().includes("画面を開き直します") && !(await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.webContents.isCrashed(), playerId)));
    if (!logText().includes("画面の処理が止まりました")) throw new Error("落ちたことがログに残っていません");
    // Playwright の Page オブジェクトはクラッシュ後に再接続されないため、リロード後の状態はメインプロセス経由で確認する
    await poll("開き直したプレイヤーでエンジンが動きません", () =>
      app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.webContents.executeJavaScript("!!window.__liminalia"), playerId),
    );
    ok("落ちたことをログに残し、プレイヤーを開き直しました");

    // 5. プロジェクトではないフォルダや設定ファイル破損時のエラー案内を確認
    step("作品でないフォルダを開こうとする");
    const open = (p: string) => app.evaluate((_e, path) => (globalThis as unknown as { __liminaliaStudioDesktop: { openProject(p: string): Promise<boolean> } }).__liminaliaStudioDesktop.openProject(path), p);
    if (await open(join(root, "scenario"))) throw new Error("作品の中のフォルダが開けてしまいました");
    const inside = (await messages()).join("\n");
    if (!inside.includes("プロジェクトの中のフォルダ") || !inside.includes("テスト作品")) throw new Error(`作品の中のフォルダを選んだときの説明が違います:\n${inside}`);
    ok("作品の中のフォルダ → 一つ上の作品のフォルダを教えました");
    const broken = join(work, "壊れた作品");
    mkdirSync(broken);
    writeFileSync(join(broken, "liminalia.json"), '{\n  "id": "broken",\n  "title": "壊れた作品"\n  "entry": "start"\n}\n');
    if (await open(broken)) throw new Error("設定の壊れた作品が開けてしまいました");
    const brokenText = (await messages()).join("\n");
    if (!brokenText.includes("壊れています") || !brokenText.includes("4 行目")) throw new Error(`設定が壊れているときの説明が違います:\n${brokenText}`);
    ok("設定の壊れた作品 → 壊れている行と直し方を出しました");

    // 6・7. 表示ズームとウィンドウクローズ時の未保存ガード確認
    if (studioReady) {
      step("表示メニューの拡大（制作画面の文字の大きさ）");
      // tsx が関数リテラルに注入する __name ヘルパーがページ側に存在しないため、式文字列で evaluate する
      const fontSize = () => studio.evaluate("getComputedStyle(document.documentElement).fontSize");
      const before = await fontSize();
      // ネイティブメニュー実行時と同様に、対象 BrowserWindow を引数に渡してメニュー項目の click を呼び出す
      await app.evaluate(({ BrowserWindow, Menu }, id) => {
        const view = Menu.getApplicationMenu()?.items.find((i) => i.label === "表示");
        const item = view?.submenu?.items.find((i) => i.label === "拡大") as unknown as { click(event?: unknown, win?: unknown): void } | undefined;
        item?.click(undefined, BrowserWindow.fromId(id));
      }, project.windowId);
      const after = await poll("制作画面の文字の大きさが変わりません", async () => {
        const v = await fontSize();
        return v !== before ? v : null;
      }, 10_000);
      await app.evaluate(({ BrowserWindow, Menu }, id) => {
        const item = Menu.getApplicationMenu()?.items.find((i) => i.label === "表示")?.submenu?.items.find((i) => i.label === "実際のサイズ") as unknown as { click(event?: unknown, win?: unknown): void } | undefined;
        item?.click(undefined, BrowserWindow.fromId(id));
      }, project.windowId);
      await poll("制作画面の文字の大きさが戻りません", async () => (await fontSize()) === before, 10_000);
      ok(`表示 → 拡大で制作画面の文字が ${before} → ${after}、実際のサイズで戻りました`);

      step("閉じる（保存が済ませられないとき）");
      if (!(await studio.evaluate("typeof window.__liminaliaStudio?.flush === 'function'"))) throw new Error("制作画面に window.__liminaliaStudio.flush がありません");
      await studio.evaluate("window.__liminaliaStudio = { ...window.__liminaliaStudio, flush: () => Promise.reject('合わせ直しが終わっていない変更があります。') }");
      await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), project.windowId);
      const rejected = await poll("保存が済ませられないときに尋ねていません", async () => (await messages()).join("\n") || null, 10_000);
      // ダイアログ表示文言には内部例外テキストを露出させず、詳細理由はアプリのログファイルに記録されていることを確認
      if (!rejected.includes("保存が完了していません") || !rejected.includes("失われます")) throw new Error(`保存が済ませられないことを尋ねる文言が違います:\n${rejected}`);
      if (!readFileSync(logPath, "utf8").includes("合わせ直しが終わっていない変更があります。")) throw new Error("保存が済まない理由がアプリの記録に残っていません");
      await new Promise((r) => setTimeout(r, 500));
      if ((await projects(app)).length !== 1) throw new Error("「キャンセル」を選んだのに閉じました");
      ok("保存できなかった変更があると尋ね、理由は記録に残し、「キャンセル」で開いたままにしました");
    }

    step("閉じる（保存が終わらないとき）");
    // tsx の __name ヘルパー混入を避けるため文字列で evaluate して無応答の flush を差し込む
    await studio.evaluate("window.__liminaliaStudio = { ...window.__liminaliaStudio, flush: () => new Promise(() => {}) }");
    const started = Date.now();
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), project.windowId);
    await poll("作品のウィンドウが閉じません", async () => (await projects(app)).length === 0, 30_000);
    const waited = Date.now() - started;
    const closeText = (await messages()).join("\n");
    if (!closeText.includes("保存が完了していません")) throw new Error(`保存が終わらないときに尋ねていません:\n${closeText}`);
    ok(`保存を ${(waited / 1000).toFixed(1)} 秒待ち、閉じてよいかを尋ねてから閉じました`);
    if (serverPid !== null) await poll("開発サーバーのプロセスが止まりません", async () => !alive(serverPid!), 15_000);
    const after = await fetch(`${url}/project/cast.json`).then(
      () => "答えた",
      () => "止まった",
    );
    if (after !== "止まった") throw new Error("閉じたあとも開発サーバーが答えます");
    ok("開発サーバーが止まりました");
    const back = await pageOf(app, (u) => u.includes("welcome.html"));
    await back.locator(".recent-title", { hasText: "テスト作品" }).waitFor({ timeout: 15_000 });
    await back.screenshot({ path: join(o.shots, "5-welcome-recent.png") });
    ok("はじめの画面に戻り、最近の作品に出ました");

    // 8. 多重起動時のシングルインスタンス連携（引数で渡したプロジェクトを既存プロセス側で開く）
    step("二度目の起動で作品を渡す");
    const second = spawnSync(executable, [...args, "--mute-audio", root], { env, timeout: 30_000, encoding: "utf8" });
    if (second.status !== 0) throw new Error(`二度目の起動がすぐに終わりません（${second.status} ${second.signal ?? ""}）\n${second.stderr}`);
    const reopened = await poll("二度目の起動で渡した作品が、動いているアプリで開きません", async () => (await projects(app)).find((p) => p.url));
    serverPid = reopened.pid;
    if (reopened.url !== url) throw new Error(`開き直すと番号が変わりました（設定が引き継がれません）: ${url} → ${reopened.url}`);
    ok("二度目の起動は終わり、動いているアプリで作品が開きました");
    if (errors.length > 0) throw new Error(`画面でエラーが出ました\n${errors.join("\n")}`);
    // 9. アプリ終了処理（全プロジェクトウィンドウのクローズと開発サーバー停止を確認）
    step("アプリを終える");
    if (background) await assertBackground(app);
    await assertSilent(app);
    await app.close();
    if (serverPid !== null) await poll("アプリを終えても開発サーバーのプロセスが残っています", async () => !alive(serverPid!), 15_000);
    ok("作品を開いたまま終えても、開発サーバーは止まりました");
    if (existsSync(join(root, ".liminalia/studio-server.json"))) throw new Error("アプリを終えても、開いている制作画面の控えが残っています");
    ok("開いている制作画面の控えは消えました");

    // 10. 引数なしで再起動した際に前回開いていたプロジェクトが自動復元されることを確認
    step("起動し直すと前の作品を開く");
    const again = await launch();
    try {
      if (background) await watchBackground(again);
      const restored = await poll("起動し直しても前の作品が開きません", async () => (await projects(again)).find((p) => p.url && p.root === project.root));
      serverPid = restored.pid;
      ok(`前に開いていた作品を開き直しました（${restored.title}）`);
      if (background) await assertBackground(again);
      await assertSilent(again);
      await again.close();
      if (serverPid !== null) await poll("アプリを終えても開発サーバーのプロセスが残っています", async () => !alive(serverPid!), 15_000);
    } finally {
      await closeOrKill(again);
    }
  } catch (e) {
    // 失敗時はデバッグ用にアプリログ（開発サーバー出力を含む studio.log）の末尾を出力する（CI 環境でスクリーンショットを回収できない場合に備える）
    const log = await app.evaluate(({ app: a }) => a.getPath("logs")).catch(() => null);
    const file = log ? join(log, "studio.log") : null;
    if (file && existsSync(file)) console.error(`\n--- アプリの記録の終わり（${file}） ---\n${readFileSync(file, "utf8").split("\n").slice(-80).join("\n")}\n---`);
    throw e;
  } finally {
    await closeOrKill(app);
    if (serverPid !== null && alive(serverPid)) process.kill(serverPid);
    // Windows では終了直後のプロセスが一時ファイルをロックしている場合があるためリトライ付きで削除する
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
  console.log(`\n確かめ終わりました（画面写真: ${o.shots}）`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--shots");
  const shots = i >= 0 ? resolve(argv[i + 1]!) : join(PACKAGE_DIR, "out/smoke");
  const executable = argv.find((a, j) => !a.startsWith("--") && argv[j - 1] !== "--shots");
  try {
    if (!executable) await buildDesktop({ dev: true });
    await runSmoke({ shots, ...(executable ? { executable: resolve(executable) } : {}) });
  } catch (e) {
    console.error(`\n確かめに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
