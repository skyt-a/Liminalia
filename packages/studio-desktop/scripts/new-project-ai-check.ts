import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { buildDesktop, PACKAGE_DIR } from "./build.ts";
import { appEnv } from "./app-env.ts";

/**
 * デスクトップ版 Studio（Electron）の実機環境で、新規プロジェクト作成時の「AI を使う」トグル（docs/design/ai-mode.md 第 18 章）を検証するスクリプト。
 * - ON（既定）で作成すると ai 設定を書き込まず、OFF で作成するとプロジェクトの .liminalia/studio.json に ai.enabled=false のみを書き込む
 *   （プロジェクトを開いた後は lastOpen も同ファイルに記録されるため、ファイルの有無ではなく ai プロパティで判定する）。
 * - 直近の選択状態が次回新規作成時の初期値として userData の new-project.json に記憶される。
 * - OFF で作成したプロジェクトでは Studio 上に「AI」タブや右ペインの AI 開閉ボタンを表示せず、再オープン後も OFF が維持される。
 * - Studio の設定ダイアログから ON/OFF を切り替えると画面がリロードされ即時反映される。
 *
 *   tsx packages/studio-desktop/scripts/new-project-ai-check.ts [--shots フォルダ]
 *
 * ウィンドウを前面に出さず無音で実行する。macOS では一時プロファイル（LIMINALIA_STUDIO_USER_DATA）と LIMINALIA_STUDIO_BACKGROUND_CHECK=1 で
 * ウィンドウを非表示のまま描画し、--mute-audio で起動する（scripts/smoke.ts と共通）。途中でウィンドウ表示やフォーカス取得が発生していないかも最後に検証する。
 */

const shotsAt = process.argv.indexOf("--shots");
const shots = shotsAt >= 0 ? resolve(process.argv[shotsAt + 1]!) : null;
if (shots) mkdirSync(shots, { recursive: true });
const STUDIO_PAGE = "/__liminalia/studio";

const work = mkdtempSync(join(tmpdir(), "liminalia-new-project-ai-"));
const userData = join(work, "user-data");
const parent = join(work, "projects");
mkdirSync(userData, { recursive: true });
mkdirSync(parent, { recursive: true });
// 日本語 UI 文言を検証するため OS ロケールに依存せず日本語に設定し、新規プロジェクトの保存先は一時ディレクトリにする
writeFileSync(join(userData, "language.json"), '{"language":"ja"}\n');
writeFileSync(join(userData, "new-project.json"), `${JSON.stringify({ parent })}\n`);
/** 次回新規プロジェクト作成時の初期値を保持する設定ファイル（new-project.json）を読み取る。 */
const memory = () => JSON.parse(readFileSync(join(userData, "new-project.json"), "utf8")) as Record<string, unknown>;

const results: string[] = [];
const ok = (name: string, cond: boolean, detail = "") => {
  results.push(`${cond ? "OK  " : "NG  "} ${name}${detail ? ` — ${detail}` : ""}`);
  console.log(results.at(-1));
};

interface ProjectInfo {
  root: string;
  url: string | null;
  windowId: number;
}

async function poll<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeout = 120_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`${timeout / 1000} 秒たっても ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

const projects = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __liminaliaStudioDesktop: { projects(): ProjectInfo[] } }).__liminaliaStudioDesktop.projects());
/** メインプロセスのテスト用フック（main.ts の __liminaliaStudioDesktop）を呼び出す。 */
const hook = <T = unknown>(app: ElectronApplication, name: string, ...args: unknown[]): Promise<T> =>
  app.evaluate(async (_e, [n, a]) => (globalThis as unknown as { __liminaliaStudioDesktop: Record<string, (...x: unknown[]) => unknown> }).__liminaliaStudioDesktop[n]!(...a), [name, args] as [string, unknown[]]) as Promise<T>;
const pageOf = (app: ElectronApplication, test: (url: string) => boolean) => poll("ウィンドウが開きません", async () => app.windows().find((p) => test(p.url())));

/**
 * ウィンドウの表示（show）やフォーカス取得（focus）イベントを記録する（最後に foreground() で検証）。
 * evaluate に渡す関数内で名前付きアロー関数や function 宣言を使うと tsx が __name ヘルパーを挿入してページ側で未定義エラーになるため、
 * オブジェクトメソッド記法と無名アロー関数のみを使用する。
 */
async function watchBackground(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app, BrowserWindow }) => {
    const state = globalThis as unknown as { checkForeground?: string[] };
    state.checkForeground = [];
    const observer = {
      mark(why: string) {
        state.checkForeground!.push(why);
      },
      watch(win: Electron.BrowserWindow) {
        if (win.isVisible() || win.isFocused()) observer.mark("作ったときから表示かフォーカスがある");
        win.on("show", () => observer.mark("show"));
        win.on("focus", () => observer.mark("focus"));
      },
    };
    for (const win of BrowserWindow.getAllWindows()) observer.watch(win);
    app.on("browser-window-created", (_e, win) => observer.watch(win));
  });
}
const foreground = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { checkForeground?: string[] }).checkForeground ?? []);

/** 現在最前面にあるアプリケーション名を取得する（macOS 専用。実行前後でフォーカスを奪っていないことの確認用）。 */
function frontmost(): string | null {
  if (process.platform !== "darwin") return null;
  try {
    return execFileSync("osascript", ["-e", 'tell application "System Events" to get name of first application process whose frontmost is true'], { encoding: "utf8" }).trim();
  } catch {
    // System Events の権限不足等で前面アプリ名を取得できない環境では比較をスキップする
    return null;
  }
}

const studioJson = (root: string) => {
  const file = join(root, ".liminalia", "studio.json");
  if (!existsSync(file)) return null;
  // 前回開いていた位置（lastOpen）は Studio 起動時に自動記録されるため比較対象から除外する
  const { lastOpen: _lastOpen, ...rest } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  return rest;
};
/** ローカル設定（.liminalia/studio.json）内の ai プロパティを返す（未設定時は undefined）。 */
const aiMark = (root: string) => studioJson(root)?.ai;
/** ヘッダーバーの「AI」タブの要素数を返す（AI 有効時は 1、無効時は 0）。 */
const aiTab = (page: Page) => page.locator(".topbar .tab-ai").count();

const background = process.platform === "darwin";
const frontBefore = frontmost();
await buildDesktop({ dev: true });
const electron = createRequire(import.meta.url)("electron") as string;
const app = await _electron.launch({
  executablePath: electron,
  args: [PACKAGE_DIR, "--mute-audio"],
  env: appEnv({ LIMINALIA_STUDIO_USER_DATA: userData, LIMINALIA_STUDIO_BACKGROUND_CHECK: background ? "1" : "0" }),
  timeout: 60_000,
});
try {
  await watchBackground(app);
  // OS のネイティブ確認ダイアログは自動操作できないため、メインプロセスの dialog をスタブ化してキャンセル応答と記録を行う
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { checkDialogs: string[] };
    g.checkDialogs = [];
    dialog.showMessageBox = (async (...a: unknown[]) => {
      const options = (a.length > 1 ? a[1] : a[0]) as Electron.MessageBoxOptions;
      g.checkDialogs.push(options.message);
      return { response: options.cancelId ?? options.buttons!.length - 1, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    dialog.showMessageBoxSync = ((...a: unknown[]) => {
      const options = (a.length > 1 ? a[1] : a[0]) as Electron.MessageBoxOptions;
      g.checkDialogs.push(`sync:${options.message}`);
      return options.cancelId ?? options.buttons!.length - 1;
    }) as typeof dialog.showMessageBoxSync;
  });

  // 初回起動の一時プロファイルのため、最初にライセンス案内に同意する
  const first = await pageOf(app, (u) => u.includes("welcome.html"));
  await first.locator("#panel-terms").waitFor({ state: "visible" });
  await first.click("#terms-accept");
  await first.locator("#new").waitFor({ state: "visible" });

  /** スタート画面の新規プロジェクトフォームからプロジェクトを作成し、開いた Studio ページを返す。toggle: true の場合はスイッチを切り替えてから作成する。 */
  async function create(title: string, o: { expectOn: boolean; toggle: boolean }) {
    const welcome = await pageOf(app, (u) => u.includes("welcome.html"));
    if (await welcome.locator("#panel-start").isVisible()) await welcome.click("#new");
    await welcome.locator("#panel-new").waitFor({ state: "visible" });
    const initial = await welcome.locator("#use-ai").isChecked();
    ok(`${title}: スイッチの初期値は${o.expectOn ? "入（既定か、前の答え）" : "切（前の答え）"}`, initial === o.expectOn, `checked=${initial}`);
    if (shots) {
      // ウィンドウサイズ 1100×700 ではスイッチが画面下部にあるため、スクロールして表示領域に入れてからスクリーンショットを撮る
      await welcome.locator("#ai-field").scrollIntoViewIfNeeded();
      await welcome.screenshot({ path: join(shots, `welcome-new-${title.replace(/\s+/g, "-")}.png`) });
    }
    if (o.toggle) await welcome.locator(".ai-choice").click();
    const answer = await welcome.locator("#use-ai").isChecked();
    await welcome.fill("#title", title);
    await welcome.waitForTimeout(400);
    await welcome.click("#create");
    const info = await poll("作品のウィンドウで開発サーバーが立ちません", async () => (await projects(app)).find((p) => p.url));
    const studio = await pageOf(app, (u) => u.startsWith(`${info.url}${STUDIO_PAGE}`));
    await studio.waitForSelector(".cm-content", { state: "attached", timeout: 120_000 });
    await studio.waitForTimeout(1500);
    return { info, studio, answer };
  }

  async function closeProject(info: ProjectInfo) {
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), info.windowId);
    await poll("作品のウィンドウが閉じません", async () => !(await projects(app)).some((p) => p.root === info.root));
    // 最後のプロジェクトウィンドウを閉じるとスタート画面が自動的に再度開く
    await new Promise((r) => setTimeout(r, 800));
  }

  /** Studio の設定ダイアログを開く（「AI を使う」切り替えによるリロード後は設定ダイアログが自動で再度開かれるためそのまま返す）。 */
  async function openSettings(page: Page) {
    const dialog = page.locator("dialog.studio-settings[open]");
    if ((await dialog.count()) === 0) {
      await page.locator(".topbar-more").click();
      await page.locator(".ctx-menu [role=menuitem]", { hasText: "Studio 設定" }).click();
    }
    await dialog.waitFor({ state: "visible" });
    return dialog;
  }
  /** 設定ダイアログ内の「AI を使う」トグルスイッチ要素を返す。 */
  const aiSwitch = (dialog: ReturnType<Page["locator"]>) => dialog.locator(".agent-ai-switch input");

  /** 設定ダイアログで「AI を使う」を切り替える（画面がリロードされ、リロード後に設定ダイアログが再度開いた状態で完了する）。 */
  async function toggleAiInSettings(page: Page) {
    const dialog = await openSettings(page);
    await Promise.all([page.waitForEvent("load"), aiSwitch(dialog).click()]);
    await page.waitForSelector(".cm-content", { state: "attached", timeout: 120_000 });
    await page.locator("dialog.studio-settings[open] .agent-ai-switch input").waitFor({ timeout: 60_000 });
  }

  // A. 既定状態（ON）で作成: studio.json にも new-project.json にも ai 設定を書き込まず、次回初期値も ON のまま
  const a = await create("Alpha On", { expectOn: true, toggle: false });
  ok("A 入で作る: 手元の設定に ai の印を書かない（何も書かない）", aiMark(a.info.root) === undefined, JSON.stringify(studioJson(a.info.root)));
  ok("A 入で作る: 記録（new-project.json）に ai は書かない（保存先は残る）", !("ai" in memory()) && memory().parent === parent, JSON.stringify(memory()));
  ok("A 入で作る: 制作画面の上部のバーに「AI」のタブがある（AI が使える）", (await aiTab(a.studio)) === 1);
  // /api/project が正常応答しファイル一覧が含まれることを確認したうえで restricted フラグを検証する（エラー応答を非制限モードと誤認しないため）
  const projectInfo = (await a.studio.evaluate(`fetch('/__liminalia/studio/api/project').then((r) => r.json().then((p) => ({ ok: r.ok, files: Array.isArray(p.files), restricted: p.restricted === true })))`)) as { ok: boolean; files: boolean; restricted: boolean };
  ok("A 入で作る: 制限付きで開いていない（作った作品はふつうに開く。制限付きの区別は、はじめの画面の質問に要らない）", projectInfo.ok && projectInfo.files && !projectInfo.restricted, JSON.stringify(projectInfo));
  await closeProject(a.info);

  // B. OFF に切り替えて作成: studio.json に ai.enabled=false を書き込み、次回初期値も OFF になる
  const b = await create("Bravo Off", { expectOn: true, toggle: true });
  ok("B 切にして作る: 押したあとのスイッチは切", b.answer === false);
  ok("B 切にして作る: 作品の .liminalia/studio.json に ai.enabled=false だけを書く", JSON.stringify(studioJson(b.info.root)) === JSON.stringify({ ai: { enabled: false } }), JSON.stringify(studioJson(b.info.root)));
  ok("B 切にして作る: 共有する shared.json には何も書かない", !existsSync(join(b.info.root, ".liminalia", "shared.json")));
  ok("B 切にして作る: 記録（new-project.json）に ai: false を覚える", memory().ai === false && memory().parent === parent, JSON.stringify(memory()));
  ok("B 切にして作る: 制作画面に、「AI」のタブも、右の欄の AI を開閉するボタンも出ない", (await aiTab(b.studio)) === 0 && (await b.studio.locator(".topbar-ai, .right-tab-ai").count()) === 0);
  // Studio の設定ダイアログから ON に戻してリロード反映を確認し、再度 OFF に戻す
  const settings = await openSettings(b.studio);
  if (shots) await b.studio.screenshot({ path: join(shots, "studio-settings.png") });
  ok("B 実機の Studio の設定: 「AI を使う」は切で出て、AI の節は出ない", (await aiSwitch(settings).isChecked()) === false && (await settings.locator(".agents-set-item.sub").count()) === 0);
  await toggleAiInSettings(b.studio);
  ok("B 実機の Studio の設定: 入にすると画面を読み直し、「AI」のタブが出る（切の印は消える）", (await aiTab(b.studio)) === 1 && studioJson(b.info.root)?.ai === undefined, JSON.stringify(studioJson(b.info.root)));
  await toggleAiInSettings(b.studio);
  ok("B 実機の Studio の設定: また切にすると、読み直して「AI」のタブが消える", (await aiTab(b.studio)) === 0 && JSON.stringify(studioJson(b.info.root)) === JSON.stringify({ ai: { enabled: false } }));
  await closeProject(b.info);

  // C. 前回が OFF のため初期値は OFF。ON に切り替えて作成すると new-project.json から ai キーが削除される
  const c = await create("Charlie On", { expectOn: false, toggle: true });
  ok("C 入へ戻して作る: 手元の設定に ai の印を書かない", aiMark(c.info.root) === undefined, JSON.stringify(studioJson(c.info.root)));
  ok("C 入へ戻して作る: 記録の ai の鍵が消える（次の初期値は入）", !("ai" in memory()), JSON.stringify(memory()));
  ok("C 入へ戻して作る: 「AI」のタブがある", (await aiTab(c.studio)) === 1);
  await closeProject(c.info);

  // D. OFF で作成したプロジェクトを再度開いても OFF が維持されることを確認
  const reopened = await hook<boolean>(app, "openProject", b.info.root);
  const info = await poll("開き直した作品のウィンドウが立ちません", async () => (await projects(app)).find((p) => p.url && p.root === b.info.root));
  const again = await pageOf(app, (u) => u.startsWith(`${info.url}${STUDIO_PAGE}`));
  await again.waitForSelector(".cm-content", { state: "attached", timeout: 120_000 });
  await again.waitForTimeout(1500);
  ok("D 切にして作った作品を開き直しても、切のまま（「AI」のタブが無い）", (await aiTab(again)) === 0, `openProject=${String(reopened)}`);
  await closeProject(info);

  const shown = await foreground(app);
  ok(background ? "前面に出ていない: どのウィンドウも表示されず、フォーカスも取っていない" : "（Mac のほかはウィンドウを非表示にできない）", background ? shown.length === 0 : true, JSON.stringify(shown));
  const dialogs = await app.evaluate(() => (globalThis as unknown as { checkDialogs: string[] }).checkDialogs);
  ok("OS の確認ダイアログは出ていない", dialogs.length === 0, JSON.stringify(dialogs));
} finally {
  await app.close().catch(() => undefined);
  const frontAfter = frontmost();
  if (frontBefore !== null && frontAfter !== null) ok("前面のアプリは変わっていない", frontAfter === frontBefore, `${frontBefore} → ${frontAfter}`);
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((r) => r.startsWith("NG"));
console.log(`\n${failed.length === 0 ? "すべて OK" : `NG が ${failed.length} 件`}（${results.length} 項目）`);
process.exit(failed.length === 0 ? 0 : 1);
