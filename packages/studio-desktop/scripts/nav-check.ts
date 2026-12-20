import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { hasAcceptedTerms, TERMS_URL, TERMS_VERSION, withAcceptedTerms } from "../src/shared/terms.ts";
import { serializeRecent } from "../src/shared/recent.ts";
import { buildDesktop, PACKAGE_DIR } from "./build.ts";
import { appEnv } from "./app-env.ts";

/**
 * デスクトップ版 Studio の画面遷移・ウィンドウ連携・未保存ガードを総合検証する E2E スクリプト。
 * - 初回起動時のライセンス案内表示（同意するまでプロジェクト起動を保留、同意後の再起動時スキップ、規約バージョン更新時の再表示）
 * - Studio の「ここからテストプレイ」による指定行からのテストプレイウィンドウ起動と preload ブリッジ連携
 * - メニューからのテストプレイ起動（未保存データの flush 完了待機）とテストプレイ用セーブデータの消去
 * - スタート画面（背景クリックで閉じない挙動、タイトルからのプロジェクト ID 自動生成、最近使ったプロジェクトの横スクロール）
 * - TyranoScript / Ren'Py プロジェクトを開いた際のインポート新規作成フロー
 * - エクスポート画面（バージョン・アイコン・署名欄、事前チェック警告数、エクスポート中のクローズ／終了確認、ブラウザ起動、通しプレイ検証）
 * - 準備中画面からの再起動、および保存失敗時のリロード／クローズ前確認ダイアログ
 *
 *   tsx packages/studio-desktop/scripts/nav-check.ts [--shots フォルダ]
 *
 * ネイティブメニュー操作は非アクティブ環境でも確実に動作するよう main.ts の __liminaliaStudioDesktop フック経由で呼び出す。
 * OS ネイティブダイアログはメインプロセスの dialog をスタブ化して呼び出し履歴と応答を制御し、保存失敗は PUT /file を拒否させて再現する。
 */

const shotsAt = process.argv.indexOf("--shots");
const shots = resolve(shotsAt >= 0 ? process.argv[shotsAt + 1]! : join(tmpdir(), "liminalia-nav-check-shots"));
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "liminalia-nav-check-"));
const project = join(work, "作品");
cpSync(resolve(PACKAGE_DIR, "../../templates/default"), project, { recursive: true });
/** インポート作成の検証に使用する TyranoBuilder プロジェクトのテストフィクスチャ。 */
const TYRANO_FIXTURE = resolve(PACKAGE_DIR, "../ks-import/test/fixtures/builder-project");
/** インポート作成の検証に使用する Ren'Py プロジェクト（アセット・翻訳付き）のテストフィクスチャ。 */
const RENPY_FIXTURE = resolve(PACKAGE_DIR, "../story-import/test/fixtures/renpy-game");

const results: string[] = [];
const ok = (name: string, cond: boolean, detail = "") => results.push(`${cond ? "OK  " : "NG  "} ${name}${detail ? ` — ${detail}` : ""}`);

async function poll<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeout = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`${timeout / 1000} 秒たっても ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** メインプロセスのネイティブ dialog をスタブ化する。sync は will-prevent-unload 確認用、async はクローズ前保存確認等の応答ボタン番号。 */
async function stubDialogs(app: ElectronApplication, answer: { sync: number; async: number }): Promise<void> {
  await app.evaluate(({ dialog }, answer) => {
    const g = globalThis as unknown as { navDialogs: string[] };
    g.navDialogs = [];
    dialog.showMessageBoxSync = ((...args: unknown[]) => {
      const o = args.find((a) => a && typeof a === "object" && "message" in (a as object)) as { message: string };
      g.navDialogs.push(`sync:${o.message}`);
      return answer.sync;
    }) as typeof dialog.showMessageBoxSync;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const o = args.find((a) => a && typeof a === "object" && "message" in (a as object)) as { message: string };
      g.navDialogs.push(`async:${o.message}`);
      return { response: answer.async, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, answer);
}
const dialogs = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { navDialogs: string[] }).navDialogs);
/** メインプロセスのテスト用フック（main.ts の __liminaliaStudioDesktop）を呼び出す。 */
const hook = <T = unknown>(app: ElectronApplication, name: string, ...args: unknown[]): Promise<T> =>
  app.evaluate(async (_e, [n, a]) => (globalThis as unknown as { __liminaliaStudioDesktop: Record<string, (...x: unknown[]) => unknown> }).__liminaliaStudioDesktop[n]!(...a), [name, args] as [string, unknown[]]) as Promise<T>;

/** Studio のファイル保存リクエスト（PUT /api/file）を失敗させ、エディタに 1 文字入力して「保存できませんでした」状態を再現する。 */
async function failSave(page: Page): Promise<string> {
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => (init?.method === "PUT" && String(input).includes("/api/file") ? Promise.reject(new TypeError("断った書き込み")) : original(input, init));
  });
  // アプリ側でナビゲーション（STUDIO_PLAY 等）をインターセプトした後は Playwright が遷移完了を待ち続けることがあるため、エディタ操作は evaluate 経由で行う
  // （userEvent: 'input.type' を付与して通常のキー入力と同様に自動保存を発火させる）
  await page.evaluate("(() => { const ed = window.__liminaliaStudioApp.debug.editor; const to = ed.state.doc.line(23).to; ed.view.dispatch({ changes: { from: to, insert: 'あ' }, userEvent: 'input.type' }); })()");
  await page.waitForTimeout(2500);
  return (await page.evaluate("document.querySelector('.save-status').textContent")) as string;
}

const studioWindow = (app: ElectronApplication) => app.windows().find((p) => p.url().includes(STUDIO_PAGE));

const userData = join(work, "user-data");
const termsFile = join(userData, "terms.json");
const desktop = (app: ElectronApplication) =>
  app.evaluate(() => {
    const d = (globalThis as unknown as { __liminaliaStudioDesktop: { projects(): unknown[]; welcomeId(): number | null } }).__liminaliaStudioDesktop;
    return { projects: d.projects().length, welcome: d.welcomeId() };
  });
const welcomeWindow = (app: ElectronApplication) => poll("はじめの画面が開きません", async () => app.windows().find((p) => p.url().includes("welcome.html")), 60_000);
const launch = () => _electron.launch({ executablePath: electron, args: [PACKAGE_DIR, project, "--mute-audio"], env: appEnv({ LIMINALIA_STUDIO_USER_DATA: userData }), timeout: 60_000 });

await buildDesktop({ dev: true });
const electron = createRequire(import.meta.url)("electron") as string;
const app = await launch();
try {
  // ライセンス案内: 初回起動時は引数で渡したプロジェクトを開く前にスタート画面で規約を表示する
  const terms = await welcomeWindow(app);
  await terms.locator("#panel-terms").waitFor({ state: "visible", timeout: 30_000 });
  await terms.waitForTimeout(500);
  await terms.screenshot({ path: join(shots, "terms-ja.png") });
  const first = await desktop(app);
  ok("ライセンスの案内: はじめて起動したら、プロジェクトを開く前に示す", first.projects === 0 && !existsSync(termsFile) && (await terms.getAttribute("#terms-link", "href")) === TERMS_URL && (await terms.locator("#show-help").isHidden()), JSON.stringify(first));
  // Escape キーやメニューの「新規プロジェクト…」では規約画面を抜けられないことを確認
  await terms.keyboard.press("Escape");
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.find((i) => i.label === "ファイル")?.submenu?.items.find((i) => i.label === "新規プロジェクト…")?.click());
  await terms.waitForTimeout(500);
  ok("ライセンスの案内: Escape やメニューでは、ほかの欄に移らない", (await terms.locator("#panel-terms").isVisible()) && (await terms.locator("#panel-new").isHidden()));
  await terms.click("#terms-accept");

  let page = await poll("制作画面が開きません", async () => studioWindow(app), 90_000);
  const record = JSON.parse(readFileSync(termsFile, "utf8")) as { accepted: Record<string, string> };
  ok("ライセンスの案内: 確認したら版ごとに覚え、預かったプロジェクトを開く", hasAcceptedTerms(record) && !Number.isNaN(Date.parse(record.accepted[TERMS_VERSION] ?? "")), JSON.stringify(record));
  await page.waitForSelector(".cm-content", { state: "attached", timeout: 90_000 });
  await page.waitForTimeout(2000);
  // 初回ツアーを閉じ、エディタをコード表示モードに切り替える
  if (await page.locator(".tour").isVisible()) await page.keyboard.press("Escape");
  await page.locator(".segmented .seg").nth(1).click();

  // ここからテストプレイ: 指定行を実行する直前の状態からテストプレイウィンドウを開く
  await page.evaluate("window.__liminaliaStudioApp.playFrom('start', 97)");
  const player = await poll("遊ぶウィンドウが開きません", async () => app.windows().find((p) => p.url().includes("play=1")), 60_000);
  await player.waitForLoadState();
  await player.locator(".layer.start").click({ timeout: 30_000 });
  await poll("遊ぶウィンドウがページを出しません", async () => player.evaluate("window.__liminalia.host.waiting"), 30_000);
  await player.waitForTimeout(800);
  await player.screenshot({ path: join(shots, "desktop-play-from.png") });
  const state = (await player.evaluate("(() => { const rt = window.__liminalia.runtime(); return { line: rt.at && rt.at.line, bg: rt.state.stage.background, sprites: Object.keys(rt.state.stage.sprites).sort().join(','), looked: rt.state.game.looked }; })()")) as { line: number; bg: string; sprites: string; looked: boolean };
  ok("ここから遊ぶ: 遊ぶウィンドウをその行の前の背景・立ち絵・変数から開く", /from=/.test(player.url()) && state.line === 159 && state.bg === "hill_night.webp" && state.sprites === "アカリ,ソウ" && state.looked === true, `${player.url()}・${JSON.stringify(state)}`);

  // テストプレイ連携 API: 「このページをシナリオで開く」（⇧E / メニュー）と実行時診断を preload → メインプロセス → Studio ウィンドウへ転送する
  const cursor = () => page.evaluate("(() => { const s = window.__liminaliaStudioApp; return { file: s.debug.file, line: s.debug.editor.cursorLine() }; })()") as Promise<{ file: string | null; line: number }>;
  const globals = (await player.evaluate("[typeof window.liminaliaTestPlay, typeof window.liminaliaDesktop]")) as string[];
  ok("テストプレイの道具: テストプレイのウィンドウにだけ口を置き、書き出したデスクトップ版の口は置かない", globals.join(",") === "object,undefined", globals.join(","));
  await page.evaluate("window.__liminaliaStudioApp.debug.editor.gotoLine(1)");
  await player.keyboard.press("Shift+E");
  const testPlayOpened = await poll(
    "⇧E で制作画面がその行を開きません",
    async () => {
      const at = await cursor();
      return at.file === "start" && at.line === 159 ? at : null;
    },
    15_000,
  ).catch(() => null);
  ok("テストプレイの道具: ⇧E で今のページの行を制作画面のウィンドウで開く", testPlayOpened !== null, JSON.stringify(await cursor()));
  await page.evaluate("window.__liminaliaStudioApp.debug.editor.gotoLine(1)");
  await hook(app, "testPlayCommand", project, "open");
  const byMenu = await poll("メニューで制作画面がその行を開きません", async () => ((await cursor()).line === 159 ? true : null), 15_000).catch(() => false);
  ok("テストプレイの道具: メニューの「このページをシナリオで開く」でも開く", byMenu === true, JSON.stringify(await cursor()));
  const sent = await player.evaluate("window.liminaliaTestPlay.send({ type: 'test-play-diagnostic', session: 'nav', diagnostic: { severity: 'warning', code: 'unknown-screen', message: '@open-screen x の画面がありません', file: 'start', line: 12 } })");
  await page.waitForTimeout(500);
  const counted = (await page.evaluate(`document.querySelector('.check-surface .check-pill[data-category="testplay"]')?.textContent ?? ""`)) as string;
  ok("テストプレイの道具: 実行時の問題を制作画面のチェックの「テストプレイで出たもの」に並べる", sent === true && counted.includes("1"), `${String(sent)} ${counted}`);
  const refused = await player.evaluate("window.liminaliaTestPlay.send({ type: 'studio:open', file: '../x' }).then(() => 'sent', () => 'refused')");
  ok("テストプレイの道具: 形の違う知らせはアプリが受けない", refused === "refused", String(refused));
  await hook(app, "testPlayCommand", project, "reload");
  await player.waitForTimeout(1500);
  ok("テストプレイの道具: メニューの「この場所から読み直す」で、同じページから続ける", ((await player.evaluate("window.__liminalia.runtime().at.line")) as number) === 159);

  // メニューの「テストプレイ」（⌘R）: Studio の未保存データの保存完了（flush）を待ってから開く（flush を 1.2 秒遅延させて順序を検証）
  await page.evaluate("(() => { const s = window.__liminaliaStudio; window.__navFlush = s.flush; window.__liminaliaStudio = { ...s, flush: () => new Promise((r) => setTimeout(() => { window.__flushedAt = Date.now(); r(window.__navFlush()); }, 1200)) }; })()");
  const playAsked = Date.now();
  const playedAt = await hook<number>(app, "playAfterSaving", project);
  const flushedAt = (await page.evaluate("window.__flushedAt")) as number | undefined;
  await page.evaluate("window.__liminaliaStudio = { ...window.__liminaliaStudio, flush: window.__navFlush }");
  ok("メニューのテストプレイ: 保存待ちを済ませてから開く", typeof flushedAt === "number" && flushedAt <= playedAt && playedAt - playAsked >= 1100, `${flushedAt ?? "-"} ≤ ${playedAt}（頼んでから ${playedAt - playAsked}ms）`);
  // スペルチェック: Studio ウィンドウにスペル候補のコンテキストメニューを登録し、日本語プロジェクトのシナリオでは誤字下線を出さない
  const spell = await app.evaluate(({ BrowserWindow }) => {
    const studio = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"));
    return { menu: studio?.webContents.listenerCount("context-menu") ?? 0, marked: null as number | null };
  });
  spell.marked = (await page.evaluate("document.querySelectorAll('.cm-content [spellcheck=\"true\"]').length")) as number;
  ok("綴りの確認: 作品のウィンドウに綴りの候補のメニューを付け、日本語の作品の台本には印を付けない", spell.menu > 0 && spell.marked === 0, JSON.stringify(spell));

  // スタート画面: 背後のプロジェクトウィンドウをクリックしても新規作成フォームの入力途中で閉じない（新規プロジェクトを開き終えた時点でのみ閉じる）
  await page.locator(".topbar .proj").click();
  const settings = page.getByRole("menuitem", { name: "プロジェクト設定", exact: true });
  ok("プロジェクト名から設定も選べる", await settings.isVisible());
  await page.getByRole("menuitem", { name: "別のプロジェクトを開く" }).click();
  const start = await welcomeWindow(app);
  ok("プロジェクト選択中も元の編集画面が残る", !page.isClosed() && (await desktop(app)).projects === 1);
  await start.locator("#new").click();
  await start.fill("#title", "入力中の題名");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"))?.emit("focus"));
  await start.waitForTimeout(800);
  ok("スタート画面: 作品のウィンドウを押しても、入力ごと閉じない", (await desktop(app)).welcome !== null && (await start.inputValue("#title")) === "入力中の題名");
  // 新規プロジェクト作成欄: タイトルからプロジェクト ID が自動生成され、サンプルテンプレート選択時は原文言語が日本語で固定される
  await start.fill("#title", "Star Hill");
  await poll("プロジェクト ID が題名から作られません", async () => (await start.inputValue("#project-id")) === "star_hill", 10_000).catch(() => false);
  const sampleLanguage = { value: await start.inputValue("#source-language"), disabled: await start.locator("#source-language").isDisabled() };
  await start.check('input[name="start"][value="blank"]');
  const blankLanguage = await start.locator("#source-language").isDisabled();
  await start.fill("#project-id", "星");
  await start.waitForTimeout(200);
  const idError = await start.locator("#project-id-hint.is-error").count();
  await start.locator("#where").scrollIntoViewIfNeeded();
  await start.screenshot({ path: join(shots, "desktop-new-project.png") });
  ok("新規プロジェクト: プロジェクト ID と原文の言語を見せて選べる", (await start.inputValue("#title")) === "Star Hill" && sampleLanguage.value === "ja" && sampleLanguage.disabled && !blankLanguage && idError === 1, JSON.stringify({ sampleLanguage, blankLanguage, idError }));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("welcome.html"))?.close());

  // TyranoScript プロジェクト: 「プロジェクトを開く」で指定するとインポート確認ダイアログを出し、新規プロジェクト作成欄にインポート元をセットして開く。
  // 作成を実行するとシナリオとアセットをインポートして Studio で開き、結果ダイアログを表示する
  writeFileSync(join(userData, "new-project.json"), `${JSON.stringify({ parent: work })}\n`);
  await stubDialogs(app, { sync: 0, async: 0 });
  const openedTyrano = await hook<boolean>(app, "openProject", TYRANO_FIXTURE);
  const fromTyrano = await welcomeWindow(app);
  await fromTyrano.locator("#import-field").waitFor({ state: "visible", timeout: 30_000 });
  await poll("インポート元の題名が入りません", async () => (await fromTyrano.inputValue("#title")) === "雨の日の部屋", 10_000).catch(() => false);
  const prefilled = {
    asked: (await dialogs(app)).includes("async:TyranoScript のプロジェクトです"),
    checked: (await fromTyrano.isChecked("#start-import")) && (await fromTyrano.inputValue("#import-kind")) === "tyrano",
    source: await fromTyrano.textContent("#import-source"),
    title: await fromTyrano.inputValue("#title"),
    screen: await fromTyrano.inputValue("#screen"),
    styleHidden: await fromTyrano.locator("#style-field").isHidden(),
  };
  await fromTyrano.screenshot({ path: join(shots, "desktop-new-from-tyrano.png") });
  ok("TyranoScript の作品: 開くとインポートして作るかを尋ね、新規プロジェクトの欄にインポート元と題名と画面の大きさを入れる", !openedTyrano && prefilled.asked && prefilled.checked && (prefilled.source ?? "").includes("builder-project") && prefilled.title === "雨の日の部屋" && prefilled.screen === "1024x768" && prefilled.styleHidden, JSON.stringify(prefilled));
  await stubDialogs(app, { sync: 0, async: 1 });
  await fromTyrano.locator("#create").click();
  const imported = join(work, "雨の日の部屋");
  await poll("インポートした作品が開きません", async () => (await hook<{ root: string }[]>(app, "projects")).some((p) => p.root === imported), 180_000).catch(() => false);
  await poll("インポートの結果を知らせません", async () => (await dialogs(app)).includes("async:TyranoScript のプロジェクトをインポートしました"), 30_000).catch(() => false);
  const importedConfig = existsSync(join(imported, "liminalia.json")) ? (JSON.parse(readFileSync(join(imported, "liminalia.json"), "utf8")) as { entry?: string }) : {};
  ok(
    "TyranoScript の作品: 作成でシナリオと素材をインポートして開き、結果を知らせる",
    importedConfig.entry === "room" && existsSync(join(imported, "scenario/room.lim")) && existsSync(join(imported, "assets/backgrounds/room.png")) && existsSync(join(imported, "import-report.md")) && (await dialogs(app)).includes("async:TyranoScript のプロジェクトをインポートしました"),
    JSON.stringify({ importedConfig, dialogs: await dialogs(app) }),
  );
  await app.evaluate(async ({ BrowserWindow }, root) => {
    const d = (globalThis as unknown as { __liminaliaStudioDesktop: { projects(): { root: string; windowId: number }[] } }).__liminaliaStudioDesktop;
    const id = d.projects().find((p) => p.root === root)?.windowId;
    if (id !== undefined) BrowserWindow.fromId(id)?.close();
  }, imported);
  await poll("インポートした作品が閉じません", async () => !(await hook<{ root: string }[]>(app, "projects")).some((p) => p.root === imported), 30_000).catch(() => false);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("welcome.html"))?.close());

  // Ren'Py プロジェクト: 「プロジェクトを開く」で指定するとインポート確認ダイアログを出し、形式「Ren'Py」とインポート元をセットして開く。
  // 作成を実行するとシナリオ・アセット・翻訳をインポートして Studio で開き、結果ダイアログを表示する
  await stubDialogs(app, { sync: 0, async: 0 });
  const openedRenpy = await hook<boolean>(app, "openProject", RENPY_FIXTURE);
  const fromRenpy = await welcomeWindow(app);
  await fromRenpy.locator("#import-field").waitFor({ state: "visible", timeout: 30_000 });
  await poll("インポート元の題名が入りません", async () => (await fromRenpy.inputValue("#title")) === "renpy-game", 10_000).catch(() => false);
  const renpyFilled = {
    asked: (await dialogs(app)).includes("async:Ren'Py のプロジェクトです"),
    checked: (await fromRenpy.isChecked("#start-import")) && (await fromRenpy.inputValue("#import-kind")) === "renpy",
    source: await fromRenpy.textContent("#import-source"),
    title: await fromRenpy.inputValue("#title"),
    language: await fromRenpy.inputValue("#source-language"),
    styleHidden: await fromRenpy.locator("#style-field").isHidden(),
  };
  await fromRenpy.screenshot({ path: join(shots, "desktop-new-from-renpy.png") });
  ok("Ren'Py の作品: 開くとインポートして作るかを尋ね、新規プロジェクトの欄にインポート元と題名と原文の言語を入れる", !openedRenpy && renpyFilled.asked && renpyFilled.checked && (renpyFilled.source ?? "").includes("renpy-game") && renpyFilled.title === "renpy-game" && renpyFilled.language === "ja" && renpyFilled.styleHidden, JSON.stringify(renpyFilled));
  await stubDialogs(app, { sync: 0, async: 1 });
  await fromRenpy.locator("#create").click();
  const fromRenpyRoot = join(work, "renpy-game");
  await poll("インポートした作品が開きません", async () => (await hook<{ root: string }[]>(app, "projects")).some((p) => p.root === fromRenpyRoot), 180_000).catch(() => false);
  await poll("インポートの結果を知らせません", async () => (await dialogs(app)).includes("async:Ren'Py のプロジェクトをインポートしました"), 30_000).catch(() => false);
  const renpyConfig = existsSync(join(fromRenpyRoot, "liminalia.json")) ? (JSON.parse(readFileSync(join(fromRenpyRoot, "liminalia.json"), "utf8")) as { entry?: string; languages?: string[] }) : {};
  ok(
    "Ren'Py の作品: 作成でシナリオと素材と翻訳をインポートして開き、結果を知らせる",
    renpyConfig.entry === "script" &&
      existsSync(join(fromRenpyRoot, "scenario/script.lim")) &&
      !existsSync(join(fromRenpyRoot, "scenario/start.lim")) &&
      existsSync(join(fromRenpyRoot, "assets/backgrounds/bg room.png")) &&
      existsSync(join(fromRenpyRoot, "lang/en.json")) &&
      existsSync(join(fromRenpyRoot, "renpy-import-report.md")) &&
      (await dialogs(app)).includes("async:Ren'Py のプロジェクトをインポートしました"),
    JSON.stringify({ renpyConfig, dialogs: await dialogs(app) }),
  );
  await app.evaluate(async ({ BrowserWindow }, root) => {
    const d = (globalThis as unknown as { __liminaliaStudioDesktop: { projects(): { root: string; windowId: number }[] } }).__liminaliaStudioDesktop;
    const id = d.projects().find((p) => p.root === root)?.windowId;
    if (id !== undefined) BrowserWindow.fromId(id)?.close();
  }, fromRenpyRoot);
  await poll("インポートした作品が閉じません", async () => !(await hook<{ root: string }[]>(app, "projects")).some((p) => p.root === fromRenpyRoot), 30_000).catch(() => false);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("welcome.html"))?.close());

  // 読み込み不能なプラグイン（未インストールパッケージ等）を含むプロジェクトも、lim studio と同様に該当プラグインをスキップして開きヘッダーバーに警告を表示する
  const broken = join(work, "プラグインの壊れた作品");
  cpSync(resolve(PACKAGE_DIR, "../../templates/default"), broken, { recursive: true });
  const brokenConfig = JSON.parse(readFileSync(join(broken, "liminalia.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(broken, "liminalia.json"), JSON.stringify({ ...brokenConfig, plugins: ["no-such-package-xyz"] }));
  await stubDialogs(app, { sync: 0, async: 1 });
  const openedBroken = await hook<boolean>(app, "openProject", broken);
  const brokenPage = await poll("プラグインの壊れた作品の制作画面が開きません", async () => {
    const id = (await hook<{ root: string; windowId: number }[]>(app, "projects")).find((p) => p.root === broken)?.windowId;
    return id === undefined ? null : app.windows().find((p) => p.url().includes(STUDIO_PAGE) && !p.isClosed() && p !== page);
  }, 120_000).catch(() => null);
  const banner = brokenPage ? await poll("プラグインの帯が出ません", async () => brokenPage.evaluate("(() => { const b = [...document.querySelectorAll('.app-banner')].find((x) => !x.hidden && x.textContent.includes('no-such-package-xyz')); return b ? b.textContent : null; })()") as Promise<string | null>, 30_000).catch(() => null) : null;
  ok("読み込めないプラグインのある作品も、外して開き、帯に理由を出す", openedBroken && !!banner, JSON.stringify({ openedBroken, banner, dialogs: await dialogs(app) }));
  await app.evaluate(async ({ BrowserWindow }, root) => {
    const d = (globalThis as unknown as { __liminaliaStudioDesktop: { projects(): { root: string; windowId: number }[] } }).__liminaliaStudioDesktop;
    const id = d.projects().find((p) => p.root === root)?.windowId;
    if (id !== undefined) BrowserWindow.fromId(id)?.close();
  }, broken);
  await poll("プラグインの壊れた作品が閉じません", async () => !(await hook<{ root: string }[]>(app, "projects")).some((p) => p.root === broken), 30_000).catch(() => false);

  // テストプレイのセーブデータを削除（プロジェクトメニュー）: ゲーム側ストレージのセーブのみ消去し、Studio 側の設定は保持する
  const projectId = (JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")) as { id: string }).id;
  await player.waitForFunction(() => !!(window as unknown as { __liminalia?: { saves?: unknown } }).__liminalia?.saves, null, { timeout: 60_000 });
  await player.evaluate(`window.__liminalia.saves.set("liminalia:${projectId}:slot:9", "{}")`);
  await player.waitForTimeout(800);
  // テストプレイのセーブデータはゲーム側オリジン（Studio とは別ポート）にある。削除後はテストプレイウィンドウが閉じるため、同一オリジンの非表示ウィンドウで残件数を確認する
  const gameOrigin = new URL(player.url()).origin;
  const counter = await app.evaluate(async ({ BrowserWindow }, url) => {
    const w = new BrowserWindow({ show: false });
    await w.loadURL(url);
    return w.id;
  }, `${gameOrigin}/manifest.webmanifest`);
  const counterPage = await poll("数える窓が開きません", async () => app.windows().find((p) => p.url().startsWith(`${gameOrigin}/manifest.webmanifest`)), 30_000);
  const savedKeys = () => counterPage.evaluate(`(async () => {
    const list = await indexedDB.databases();
    if (!list.some((d) => d.name === "liminalia")) return 0;
    return await new Promise((resolve) => {
      const r = indexedDB.open("liminalia");
      r.onsuccess = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains("saves")) { db.close(); resolve(0); return; }
        const q = db.transaction("saves").objectStore("saves").getAllKeys();
        q.onsuccess = () => { db.close(); resolve(q.result.filter((k) => String(k).startsWith("liminalia:${projectId}:")).length); };
      };
      r.onerror = () => resolve(-1);
    });
  })()`) as Promise<number>;
  const studioKeys = () => page.evaluate("Object.keys(localStorage).filter((k) => k.startsWith('liminalia.studio')).length") as Promise<number>;
  const keysBefore = await savedKeys();
  const studioBefore = await studioKeys();
  await stubDialogs(app, { sync: 0, async: 1 });
  await hook(app, "clearPlayData", project);
  const keysAfter = await savedKeys();
  const playerGone = (await hook<{ playerId: number | null }[]>(app, "projects"))[0]?.playerId === null;
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), counter);
  ok(
    "テストプレイのセーブデータを削除: 確認してからテストプレイを閉じて消し、制作画面の設定は残す",
    keysBefore > 0 && keysAfter === 0 && playerGone && (await studioKeys()) === studioBefore && (await dialogs(app)).includes("async:テストプレイのセーブデータを削除しますか？"),
    JSON.stringify({ keysBefore, keysAfter, playerGone, studioBefore, dialogs: await dialogs(app) }),
  );

  // エクスポート画面: バージョン・アイコン・署名欄の表示、実行中のクローズ確認、完了後の「ブラウザで開く」「通しプレイで確認」を検証
  await stubDialogs(app, { sync: 0, async: 0 });
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { navOpened: string[] };
    g.navOpened = [];
    shell.openExternal = (async (url: string) => void g.navOpened.push(url)) as typeof shell.openExternal;
  });
  // エクスポート前チェックで警告が 2 件出るシナリオを追加（閉じ括弧欠落。どのルートからも参照されないため通しプレイ進行には影響しない）
  writeFileSync(join(project, "scenario/warn-check.lim"), "*warn_check\n「あ\n「い\n");
  await hook(app, "openExport", project);
  const exp = await poll("書き出しの画面が開きません", async () => app.windows().find((p) => p.url().includes("export.html")), 30_000);
  await exp.waitForSelector("#settings .export-row");
  await exp.evaluate(() => {
    for (const i of document.querySelectorAll<HTMLInputElement>("#targets input[data-target-id]")) i.checked = i.value === "browser";
    document.querySelector<HTMLInputElement>("#targets input[value=browser]")!.dispatchEvent(new Event("change"));
  });
  await exp.waitForTimeout(300);
  await exp.screenshot({ path: join(shots, "desktop-export-form.png") });
  const rows = await exp.locator("#settings .export-row-name").allTextContents();
  const visibleRows = await exp.locator("#settings .export-row:visible .export-row-name").allTextContents();
  ok(
    "書き出しの画面: バージョン、アイコン、署名の行を出し、署名は選んだプラットフォームの分だけ見せる",
    ["バージョン", "アイコン", "Windows 版の署名"].every((r) => rows.includes(r)) && (process.platform !== "darwin" || rows.includes("Mac 版の署名")) && !visibleRows.includes("Windows 版の署名"),
    JSON.stringify({ rows, visibleRows }),
  );
  await exp.click("#start");
  await exp.waitForTimeout(500);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("export.html"))?.close());
  await exp.waitForTimeout(800);
  const stillOpen = app.windows().some((p) => p.url().includes("export.html"));
  ok("書き出しの途中に閉じようとすると、中止するかを尋ねる（キャンセルなら続ける）", stillOpen && (await dialogs(app)).includes("async:書き出しを中止しますか？") && (await hook<string[]>(app, "runningExports")).length === 1, JSON.stringify(await dialogs(app)));
  await poll("書き出しが終わりません", async () => (await exp.locator("#cancel").isHidden()) && (await exp.locator("#progress").isVisible()), 300_000);
  const exportStatus = await exp.textContent("#status");
  await exp.waitForTimeout(500);
  await exp.screenshot({ path: join(shots, "desktop-export-done.png") });
  const actions = await exp.locator("#outputs .export-row-action").allTextContents();
  ok("書き出しが終わったら、ブラウザ版の行に「ブラウザで開く」「通しプレイで確認」を出す", exportStatus === "書き出しが完了しました" && actions.includes("ブラウザで開く") && actions.includes("通しプレイで確認"), JSON.stringify({ exportStatus, actions }));
  const warnings = { count: await exp.textContent("#warnings-count"), items: await exp.locator("#warnings-list li").allTextContents(), shown: await exp.locator("#warnings").isVisible() };
  ok("書き出しが終わったら、うまくいっても「警告 N 件」と中身を出す", warnings.shown && warnings.count === "警告 2 件" && warnings.items.length === 2 && warnings.items.every((t) => t.includes("bracket-mismatch")), JSON.stringify(warnings));
  await exp.click("#outputs .is-open");
  const opened = await poll("ブラウザで開きません", async () => (await app.evaluate(() => (globalThis as unknown as { navOpened: string[] }).navOpened))[0], 10_000);
  const served = await fetch(opened).then(async (r) => ({ status: r.status, html: (await r.text()).includes("<html") }));
  ok("ブラウザで開く: 127.0.0.1 の一時の配信に載せて既定のブラウザで開く", /^http:\/\/127\.0\.0\.1:\d+\/$/.test(opened) && served.status === 200 && served.html, `${opened} ${JSON.stringify(served)}`);
  await exp.click("#outputs .is-playtest");
  await poll("通しプレイが終わりません", async () => (await exp.locator("#cancel").isHidden()) && (await exp.locator("#progress").isVisible()), 600_000);
  const playtestStatus = await exp.textContent("#status");
  await exp.waitForTimeout(300);
  await exp.screenshot({ path: join(shots, "desktop-export-playtest.png") });
  ok("通しプレイで確認: 書き出したブラウザ版を最後まで流す（lim playtest と同じ）", playtestStatus === "通しプレイで最後まで進みました", `${playtestStatus}\n${(await exp.textContent("#log"))?.split("\n").slice(-8).join("\n")}`);
  // 公開ガイド導線: 「Web で公開する」ガイドページを既定ブラウザで開けることを確認
  await exp.click('#outputs .export-guide[data-guide="web"]');
  const guide = await poll("公開の手順を開きません", async () => (await app.evaluate(() => (globalThis as unknown as { navOpened: string[] }).navOpened)).find((u) => u.includes("/howto/export-web/")), 10_000);
  ok("書き出しが終わったら、公開の手順（サイトの「Web で公開する」）を開ける", guide === "https://liminalia.skyta.dev/howto/export-web/", guide);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("export.html"))?.close());

  // 準備中画面: 理由メッセージと「開き直す」ボタンを表示し、クリックで開発サーバーを再起動して Studio を開く
  await hook(app, "showPending", project, "確かめのための理由");
  const pending = await poll("準備中の画面が開きません", async () => app.windows().find((p) => p.url().includes("pending.html")), 30_000);
  await pending.waitForLoadState();
  await pending.screenshot({ path: join(shots, "desktop-pending.png") });
  const reason = await pending.textContent("#reason");
  await pending.click("#restart").catch(() => undefined);
  page = await poll("開き直した制作画面が開きません", async () => {
    const p = studioWindow(app);
    return p && (await p.locator(".cm-content").count()) > 0 ? p : null;
  }, 90_000);
  ok("準備中の画面: 理由と「開き直す」を出し、押すと開き直す", reason === "確かめのための理由", reason ?? "");
  await page.waitForTimeout(2000);
  await page.locator(".segmented .seg").nth(1).click();

  // 設定変更に伴う開発サーバー再起動（STUDIO_RESTART）では未保存確認ダイアログを出さない
  await stubDialogs(app, { sync: 0, async: 0 });
  const configPath = join(project, "liminalia.json");
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace(/"title":\s*"[^"]*"/, '"title": "起動し直しの確かめ"'));
  const before = page.url();
  await page.evaluate("window.__liminaliaStudio.reload()").catch(() => undefined);
  const again = await poll("起動し直した制作画面が開きません", async () => {
    const p = app.windows().find((w) => w.url().includes(STUDIO_PAGE) && w.url() !== before);
    return p && (await p.locator(".cm-content").count()) > 0 ? p : null;
  }, 90_000);
  await again.waitForTimeout(2000);
  ok("離れる前の確かめ: 更新で起動し直すときは出さない", (await dialogs(app)).length === 0, JSON.stringify(await dialogs(app)));
  page = again;
  await page.locator(".segmented .seg").nth(1).click();

  // 保存失敗中の未保存変更がある状態のガード検証
  await stubDialogs(app, { sync: 0, async: 0 });
  const status = await failSave(page);
  ok("保存の失敗を作る", status.includes("保存できません"), status);
  await page.evaluate("window.__marker = 1");
  // リロード（表示 → 再読み込み）時に確認ダイアログを表示し、キャンセル時は画面を維持する
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"))!.webContents.reload());
  await page.waitForTimeout(1500);
  const kept = await page.evaluate("window.__marker").catch(() => null);
  ok("離れる前の確かめ: 再読み込みの前に確かめのダイアログを出し、キャンセルなら残る", kept === 1 && (await dialogs(app)).some((d) => d.startsWith("sync:")), JSON.stringify(await dialogs(app)));
  // テストプレイ起動（STUDIO_PLAY ナビゲーション）では離脱確認ダイアログを出さない
  await stubDialogs(app, { sync: 0, async: 0 });
  await page.evaluate("document.querySelector('.topbar-play').click()");
  await page.waitForTimeout(1500);
  ok("離れる前の確かめ: テストプレイ（アプリへの頼み）では出さない", !(await dialogs(app)).some((d) => d.startsWith("sync:")) && (await page.evaluate("window.__marker").catch(() => null)) === 1, JSON.stringify(await dialogs(app)));
  // 確認ダイアログで「保存せずに続ける」を選択した場合はリロードを実行する
  await stubDialogs(app, { sync: 1, async: 0 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"))!.webContents.reload());
  const reloaded = await poll("再読み込みしません", async () => (await page.evaluate("window.__marker === undefined && !!document.querySelector('.cm-content')").catch(() => false)) === true, 60_000).catch(() => false);
  ok("離れる前の確かめ: 「保存せずに続ける」なら再読み込みする", reloaded === true && (await dialogs(app)).length === 1, JSON.stringify(await dialogs(app)));
  await page.waitForTimeout(2500);
  ok(
    "離れる前の確かめ: 「保存せずに続ける」で捨てた変更はバックアップから戻さず、書かない",
    !readFileSync(join(project, "scenario/start.lim"), "utf8").includes("天文台がある。あ") && !(await page.evaluate("window.__liminaliaStudioApp.debug.editor.text().includes('天文台がある。あ')")),
  );
  await failSave(page);
  // ウィンドウクローズ: 保存確認ダイアログで「保存せずに閉じる」を選択したら、二重に確認せずそのまま閉じる
  await stubDialogs(app, { sync: 0, async: 1 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"))!.close());
  const closed = await poll("作品のウィンドウが閉じません", async () => !studioWindow(app), 20_000).catch(() => false);
  const asked = await dialogs(app);
  ok("離れる前の確かめ: 閉じる前の確かめで閉じると決めたら、二度は尋ねずに閉じる", closed === true && asked.filter((d) => d.startsWith("async:")).length === 1 && !asked.some((d) => d.startsWith("sync:")), JSON.stringify(asked));
  ok("離れる前の確かめ: 保存せずに閉じたので書いていない", !readFileSync(join(project, "scenario/start.lim"), "utf8").includes("天文台がある。あ"));
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await app.close();
}

// ライセンス案内: 一度同意した後は次回起動時に規約画面を出さず直接プロジェクトを開く
const second = await launch();
try {
  const page = await poll("制作画面が開きません", async () => studioWindow(second), 90_000);
  await page.waitForTimeout(1000);
  const state = await desktop(second);
  ok("ライセンスの案内: 確認したあとの起動では出さない", state.projects === 1 && !second.windows().some((p) => p.url().includes("welcome.html")), JSON.stringify(state));
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await second.close();
}

// ライセンス案内: 規約バージョンが上がった場合（旧バージョン同意記録で起動）は再表示する。あわせて英語 UI 表示も確認する
writeFileSync(termsFile, JSON.stringify(withAcceptedTerms(undefined, new Date("2026-01-01T00:00:00Z"), "0")));
writeFileSync(join(userData, "language.json"), '{"language":"en"}\n');
const third = await launch();
try {
  const again = await welcomeWindow(third);
  await again.locator("#panel-terms").waitFor({ state: "visible", timeout: 30_000 });
  await again.waitForTimeout(500);
  await again.screenshot({ path: join(shots, "terms-en.png") });
  const state = await desktop(third);
  ok("ライセンスの案内: 版が上がったら、もう一度示す（英語）", state.projects === 0 && (await again.locator("#panel-terms h1").textContent()) === "License and game distribution" && (await again.locator("#terms-accept").textContent()) === "Continue", JSON.stringify(state));
  // 「終了」を選択した場合は同意バージョンを記録せずアプリを終了する
  const exited = new Promise<boolean>((r) => third.process().once("exit", () => r(true)));
  await again.click("#terms-quit").catch(() => undefined);
  const quit = await Promise.race([exited, new Promise<boolean>((r) => setTimeout(() => r(false), 20_000))]);
  ok("ライセンスの案内: 「終了」なら確認した版を記録せずに終える", quit && !hasAcceptedTerms(JSON.parse(readFileSync(termsFile, "utf8"))));
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await third.close().catch(() => undefined);
}
// エクスポート実行中にプロジェクトウィンドウを閉じてもエクスポートウィンドウは継続し、アプリ終了時は中断確認ダイアログを出す
writeFileSync(termsFile, JSON.stringify(withAcceptedTerms(undefined, new Date())));
writeFileSync(join(userData, "language.json"), '{"language":"ja"}\n');
// 最近使ったプロジェクトを 8 件登録しておく（5 件目以降が横スクロール領域外になる状態を作る）
writeFileSync(join(userData, "recent.json"), serializeRecent(Array.from({ length: 8 }, (_, i) => ({ root: join(work, `過去の作品${i + 1}`), title: `過去の作品 ${i + 1}`, openedAt: new Date(Date.UTC(2026, 9, 20 - i)).toISOString() }))));
const fourth = await launch();
try {
  const studio = await poll("制作画面が開きません", async () => studioWindow(fourth), 90_000);
  await studio.waitForSelector(".cm-content", { state: "attached", timeout: 90_000 });
  // スタート画面の最近使ったプロジェクト一覧: 縦ホイール操作で横スクロールし、5 件目以降の項目も表示できることを確認
  await fourth.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.find((i) => i.label === "ファイル")?.submenu?.items.find((i) => i.label === "スタート画面")?.click());
  const startScreen = await welcomeWindow(fourth);
  await startScreen.locator(".recent-item").nth(7).waitFor({ state: "attached", timeout: 30_000 });
  await startScreen.waitForTimeout(1200);
  const wheeled = (await startScreen.evaluate(`(() => {
    const list = document.getElementById("recent-list");
    const before = list.scrollLeft;
    for (let i = 0; i < 20; i++) list.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true }));
    const last = list.lastElementChild.getBoundingClientRect();
    return { before, after: list.scrollLeft, overflow: list.scrollWidth > list.clientWidth, lastInside: last.right <= list.getBoundingClientRect().right + 1 };
  })()`)) as { before: number; after: number; overflow: boolean; lastInside: boolean };
  await startScreen.screenshot({ path: join(shots, "desktop-recent-wheel.png") });
  ok("スタート画面: 最近使ったプロジェクトを縦のホイールで横に送り、最後まで届く", wheeled.overflow && wheeled.after > wheeled.before && wheeled.lastInside, JSON.stringify(wheeled));
  await fourth.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("welcome.html"))?.close());
  await stubDialogs(fourth, { sync: 0, async: 0 });
  await hook(fourth, "openExport", project);
  const exp = await poll("書き出しの画面が開きません", async () => fourth.windows().find((p) => p.url().includes("export.html")), 30_000);
  await exp.waitForSelector("#settings .export-row");
  await exp.evaluate(() => {
    for (const i of document.querySelectorAll<HTMLInputElement>("#targets input[data-target-id]")) i.checked = i.value === "browser";
    document.querySelector<HTMLInputElement>("#targets input[value=browser]")!.dispatchEvent(new Event("change"));
  });
  await exp.click("#start");
  await exp.waitForTimeout(500);
  await fourth.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"))?.close());
  await poll("作品のウィンドウが閉じません", async () => (await desktop(fourth)).projects === 0, 30_000);
  await exp.waitForTimeout(500);
  const kept = fourth.windows().some((p) => p.url().includes("export.html")) && (await hook<string[]>(fourth, "runningExports")).length === 1;
  ok("書き出しの途中に作品を閉じても、書き出しの画面は残って書き出しを続ける", kept);
  // 既にエクスポートが完了していた場合は再実行し、アプリ終了時点でエクスポート実行中の状態にする
  const ensureRunning = async () => {
    if ((await hook<string[]>(fourth, "runningExports")).length > 0) return;
    if (await exp.locator("#back").isVisible()) await exp.click("#back");
    await exp.click("#start");
    await poll("書き出しが始まりません", async () => (await hook<string[]>(fourth, "runningExports")).length > 0, 10_000);
  };
  // エクスポート実行中にアプリ終了を要求すると確認ダイアログを出し、キャンセル時は終了しない
  await ensureRunning();
  await fourth.evaluate(({ app: a }) => a.quit());
  await exp.waitForTimeout(1000);
  const alive = await fourth.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length).catch(() => 0);
  ok("書き出しの途中に終了しようとすると、中止するかを尋ねる（キャンセルなら終了しない）", (await dialogs(fourth)).includes("async:書き出しの途中です") && alive > 0, JSON.stringify(await dialogs(fourth)));
  // 「中止して終了」を選択した場合はエクスポートを中断してアプリを終了する
  await ensureRunning();
  await stubDialogs(fourth, { sync: 0, async: 1 });
  const exited = new Promise<boolean>((r) => fourth.process().once("exit", () => r(true)));
  await fourth.evaluate(({ app: a }) => a.quit()).catch(() => undefined);
  ok("書き出しの途中に「中止して終了」を選ぶと、書き出しを止めて終わる", await Promise.race([exited, new Promise<boolean>((r) => setTimeout(() => r(false), 30_000))]));
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await fourth.close().catch(() => undefined);
}
console.log(results.join("\n"));
console.log(`スクリーンショット: ${shots}`);
process.exit(results.some((r) => r.startsWith("NG")) ? 1 : 0);
