import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { TERMS_VERSION } from "../src/shared/terms.ts";
import { buildDesktop, PACKAGE_DIR } from "./build.ts";
import { appEnv } from "./app-env.ts";

/**
 * デスクトップ版 Studio のメニュー「編集 → 元に戻す」「やり直す」が Studio 側の Undo/Redo（キャラクター画面での編集など）へ正しく連携されることを検証するスクリプト。
 * アプリがアクティブな状態（フォーカスウィンドウあり）と非アクティブな状態（アプリ非表示／最小化）の双方でメニュー実行をテストし、
 * テキスト入力欄にフォーカスがある場合は入力欄ネイティブの Undo になることも確認する。
 * あわせて、キャラクターの「差分を追加」およびアセットの「ファイルを追加」で開くファイル選択ダイアログの初期パスが
 * プロジェクトのアセットフォルダおよび前回選択フォルダになることを検証する。
 *
 *   tsx packages/studio-desktop/scripts/undo-check.ts [--shots フォルダ]
 *
 * dist/ を開発ビルドして Electron で起動し、デフォルトテンプレートのコピーを開いて検証する（利用規約は同意済み状態で開始）。
 */
const shotsAt = process.argv.indexOf("--shots");
const shots = resolve(shotsAt >= 0 ? process.argv[shotsAt + 1]! : join(tmpdir(), "liminalia-undo-check-shots"));
mkdirSync(shots, { recursive: true });
const work = realpathSync(mkdtempSync(join(tmpdir(), "liminalia-undo-check-")));
const project = join(work, "作品");
cpSync(resolve(PACKAGE_DIR, "../../templates/default"), project, { recursive: true });
// 差分追加テスト用の画像ファイルをプロジェクト外の別ディレクトリに用意する（ファイル選択ダイアログで選択されたものとして返す）
const outside = join(work, "持ち込み");
mkdirSync(outside, { recursive: true });
copyFileSync(join(project, "assets/characters/akari/smile.webp"), join(outside, "e2e_wink.webp"));
const userData = join(work, "user-data");
mkdirSync(userData, { recursive: true });
writeFileSync(join(userData, "terms.json"), JSON.stringify({ accepted: { [TERMS_VERSION]: new Date().toISOString() } }));

let failed = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (!cond) failed++;
  console.log(`${cond ? "OK  " : "NG  "} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
};
async function poll<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeout = 60_000): Promise<T | null> {
  const started = Date.now();
  for (;;) {
    const v = await Promise.resolve(fn()).catch(() => null);
    if (v) return v;
    if (Date.now() - started > timeout) {
      console.log(`  （${timeout / 1000} 秒たっても ${what}）`);
      return null;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}
const variants = () => Object.keys((JSON.parse(readFileSync(join(project, "cast.json"), "utf8")) as { cast: Record<string, { appearances: Record<string, { variants: Record<string, unknown> }> }> }).cast["アカリ"]!.appearances["default"]!.variants);
const hasWink = () => variants().includes("e2e_wink");

/** アプリケーションメニュー「編集」内の指定ラベル項目の click ハンドラを直接実行する（項目が見つかれば true）。 */
const clickEdit = (app: ElectronApplication, labels: [string, string]) =>
  app.evaluate(({ Menu }, labels) => {
    const item = Menu.getApplicationMenu()?.items.find((i) => i.label === "編集" || i.label === "Edit")?.submenu?.items.find((i) => labels.includes(i.label));
    if (!item) return false;
    item.click();
    return true;
  }, labels);
/** 現在フォーカスを持っている BrowserWindow の ID を返す（存在しない場合は null）。 */
const focused = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id ?? null);
/** プロジェクトウィンドウを前面化してフォーカスを当てる（環境により前面化できない場合があるため結果は focused() で確認）。 */
const bringFront = (app: ElectronApplication) =>
  app.evaluate(({ app: a, BrowserWindow }) => {
    if (process.platform === "darwin") a.show();
    a.focus({ steal: true });
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"));
    win?.show();
    win?.focus();
  });
/** アプリを非アクティブ化する（macOS は app.hide()、他 OS は全ウィンドウを最小化）。 */
const sendBack = (app: ElectronApplication) =>
  app.evaluate(({ app: a, BrowserWindow }) => {
    if (process.platform === "darwin") a.hide();
    else for (const w of BrowserWindow.getAllWindows()) w.minimize();
  });

await buildDesktop({ dev: true });
const electron = createRequire(import.meta.url)("electron") as string;
const app = await _electron.launch({ executablePath: electron, args: [PACKAGE_DIR, project, "--mute-audio"], env: appEnv({ LIMINALIA_STUDIO_USER_DATA: userData }), timeout: 60_000 });
try {
  // ファイル選択ダイアログをスタブ化し、渡された defaultPath を記録しつつ事前用意した外部画像パスを返す
  await app.evaluate(({ dialog }, file) => {
    const g = globalThis as unknown as { picks: { defaultPath?: string; title?: string }[] };
    g.picks = [];
    dialog.showOpenDialog = (async (...a: unknown[]) => {
      const options = (a.length > 1 ? a[1] : a[0]) as Electron.OpenDialogOptions;
      g.picks.push({ ...(options.defaultPath ? { defaultPath: options.defaultPath } : {}), ...(options.title ? { title: options.title } : {}) });
      return { canceled: false, filePaths: [file] };
    }) as typeof dialog.showOpenDialog;
  }, join(outside, "e2e_wink.webp"));
  const picks = () => app.evaluate(() => (globalThis as unknown as { picks: { defaultPath?: string }[] }).picks.splice(0));

  const page: Page | null = await poll("制作画面が開きません", async () => app.windows().find((p) => p.url().includes(STUDIO_PAGE)), 90_000);
  if (!page) throw new Error("制作画面が開きません");
  await page.waitForSelector(".cm-content", { state: "attached", timeout: 90_000 });
  await page.waitForTimeout(1500);
  if (await page.locator(".tour").isVisible()) await page.keyboard.press("Escape");
  ok("メニューの「編集」に「元に戻す」（⌘Z）と「やり直す」（⇧⌘Z）がある", await app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu()?.items.find((i) => i.label === "編集")?.submenu?.items ?? [];
    const undo = items.find((i) => i.label === "元に戻す");
    const redo = items.find((i) => i.label === "やり直す");
    return !!undo && !!redo && undo.role === null && String(undo.accelerator) === "CmdOrCtrl+Z" && String(redo.accelerator).includes("Z");
  }).catch(() => false));

  // ---- キャラクター画面で立ち絵差分を追加する ----
  await page.evaluate(() => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView("cast"));
  const view = page.locator('.view-surface[data-view="cast"]');
  await view.getByLabel("台詞のフォント").waitFor();
  await view.locator(".chars-variant.is-add:not(.is-pick)").first().click();
  ok("「差分を追加」で、選んだ画像が差分になる", (await poll("差分が増えません", () => hasWink(), 15_000)) === true, variants().join(","));
  const firstPick = (await picks())[0]?.defaultPath ?? "";
  ok("「差分を追加」のファイルを選ぶ画面は、そのキャラクターの立ち絵のフォルダで開く", firstPick === join(project, "assets/characters/akari"), firstPick);
  await page.waitForTimeout(800);

  // ---- アプリが前面（フォーカスあり）の状態でのメニュー Undo / Redo ----
  await bringFront(app);
  await page.waitForTimeout(500);
  const front = await focused(app);
  // テキスト入力欄からフォーカスを外す（入力欄フォーカス中は入力欄自体の Undo として動作するため）
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  ok("メニューの「元に戻す」を押せる（前にあるウィンドウ: " + (front === null ? "無し" : `あり ${front}`) + "）", await clickEdit(app, ["元に戻す", "Undo"]));
  ok("前に出ているとき、メニューの「元に戻す」で差分の追加を取り消す", (await poll("差分が消えません", () => !hasWink(), 15_000)) === true, variants().join(","));
  await page.waitForTimeout(800);
  await clickEdit(app, ["やり直す", "Redo"]);
  ok("前に出ているとき、メニューの「やり直す」で差分をまた追加する", (await poll("差分が戻りません", () => hasWink(), 15_000)) === true, variants().join(","));
  await page.waitForTimeout(800);

  // ---- ⌘Z キー送出（メニューを経由せずページ側が直接受け取る経路） ----
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"))!;
    const modifiers: ("meta" | "control")[] = [process.platform === "darwin" ? "meta" : "control"];
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Z", modifiers });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Z", modifiers });
  });
  ok("⌘Z で差分の追加を取り消す", (await poll("差分が消えません", () => !hasWink(), 15_000)) === true, variants().join(","));
  await page.waitForTimeout(800);
  await clickEdit(app, ["やり直す", "Redo"]);
  await poll("差分が戻りません", () => hasWink(), 15_000);
  await page.waitForTimeout(800);

  // ---- アプリが背面（フォーカスなし）の状態でのメニュー Undo / Redo ----
  await sendBack(app);
  await page.waitForTimeout(800);
  const back = await focused(app);
  ok("アプリを後ろへやると、前にあるウィンドウが無い", back === null, String(back));
  await clickEdit(app, ["元に戻す", "Undo"]);
  ok("前に出ていないとき、メニューの「元に戻す」で差分の追加を取り消す", (await poll("差分が消えません", () => !hasWink(), 15_000)) === true, variants().join(","));
  await page.waitForTimeout(800);
  await clickEdit(app, ["やり直す", "Redo"]);
  ok("前に出ていないとき、メニューの「やり直す」で差分をまた追加する", (await poll("差分が戻りません", () => hasWink(), 15_000)) === true, variants().join(","));
  await bringFront(app);
  await page.waitForTimeout(800);

  // ---- テキスト入力欄にフォーカスがある場合は入力テキストの Undo になることを確認 ----
  const memo = view.getByLabel("メモ");
  await memo.click();
  await memo.pressSequentially("あいう");
  const typed = await memo.inputValue();
  await clickEdit(app, ["元に戻す", "Undo"]);
  await page.waitForTimeout(800);
  ok("入力欄で打っているときは、メニューの「元に戻す」が入力欄の取り消しになる（差分はそのまま）", (await memo.inputValue()) !== typed && hasWink(), `${typed} → ${await memo.inputValue()}、${variants().join(",")}`);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.screenshot({ path: join(shots, "desktop-undo-cast.png") });

  // ---- アセット画面の「ファイルを追加」ダイアログの初期フォルダ確認 ----
  await page.evaluate(() => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView("assets"));
  const assets = page.locator('.view-surface[data-view="assets"]');
  await assets.getByRole("button", { name: "ファイルを追加" }).click();
  await page.waitForTimeout(1500);
  const assetPick = (await picks())[0]?.defaultPath ?? "";
  ok("素材の「ファイルを追加」のファイルを選ぶ画面は、プロジェクトの素材のフォルダ（背景）で開く", assetPick === join(project, "assets/backgrounds"), assetPick);
  // 前回選択したフォルダが記憶され、2 回目はそのフォルダが初期パスになることを確認
  await assets.getByRole("button", { name: "ファイルを追加" }).click();
  await page.waitForTimeout(1500);
  const again = (await picks())[0]?.defaultPath ?? "";
  ok("二度目の「ファイルを追加」は、前に選んだ場所で開く", again === outside, again);
} catch (e) {
  ok("途中で止まった", false, e instanceof Error ? (e.stack ?? e.message) : String(e));
} finally {
  await app.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed > 0 ? 1 : 0);
