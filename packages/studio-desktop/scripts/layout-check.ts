import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication } from "playwright-core";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { withAcceptedTerms } from "../src/shared/terms.ts";
import { buildDesktop, PACKAGE_DIR } from "./build.ts";
import { appEnv } from "./app-env.ts";

/**
 * デスクトップ版 Studio で「ゲームの設定」タブの「配置を編集」（プレビュー上のドラッグによる UI・立ち絵レイアウト編集）が動作することを検証するスクリプト。
 *
 *   tsx packages/studio-desktop/scripts/layout-check.ts [--shots フォルダ]
 *
 * pnpm run studio:desktop と同様に dist/ を開発ビルドして Electron で起動し、デフォルトテンプレートのコピーを開く。
 * メッセージウィンドウおよび立ち絵のドラッグ結果が liminalia.json と cast.json に保存されること、およびアプリメニュー経由の ⌘Z で Undo できることを確認する
 * （詳細なレイアウト挙動の単体検証は packages/studio/dev/verify-layout.ts で実施）。
 */

const shotsAt = process.argv.indexOf("--shots");
const shots = resolve(shotsAt >= 0 ? process.argv[shotsAt + 1]! : join(tmpdir(), "liminalia-layout-check-shots"));
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "liminalia-layout-check-"));
const project = join(work, "作品");
cpSync(resolve(PACKAGE_DIR, "../../templates/default"), project, { recursive: true });
mkdirSync(join(work, "user-data"), { recursive: true });
writeFileSync(join(work, "user-data", "terms.json"), JSON.stringify(withAcceptedTerms(undefined, new Date())));

const results: string[] = [];
const ok = (name: string, cond: boolean, detail = "") => results.push(`${cond ? "OK  " : "NG  "} ${name}${detail ? ` — ${detail}` : ""}`);
const config = () => JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")) as { ui?: { message?: Record<string, number> } };
const cast = () => JSON.parse(readFileSync(join(project, "cast.json"), "utf8")) as { cast: Record<string, { appearances: Record<string, { variants: Record<string, { frame?: { positions?: Record<string, { left: number }> } }> }> }> };

async function poll<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeout = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`${timeout / 1000} 秒たっても ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Studio ウィンドウへ ⌘Z（macOS 以外は Ctrl+Z）キーイベントを送出する（ユーザー操作と同様にアプリメニューを経由して届く）。 */
async function undo(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"));
    if (!win) throw new Error("作品のウィンドウがありません");
    const modifiers: "meta"[] | "control"[] = process.platform === "darwin" ? ["meta"] : ["control"];
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Z", modifiers });
    win.webContents.sendInputEvent({ type: "char", keyCode: "z", modifiers });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Z", modifiers });
  });
}

await buildDesktop({ dev: true });
const electron = createRequire(import.meta.url)("electron") as string;
const app = await _electron.launch({ executablePath: electron, args: [PACKAGE_DIR, project, "--mute-audio"], env: appEnv({ LIMINALIA_STUDIO_USER_DATA: join(work, "user-data") }), timeout: 60_000 });
try {
  const page = await poll("制作画面が開きません", async () => app.windows().find((p) => p.url().includes(STUDIO_PAGE)), 90_000);
  await page.waitForSelector(".cm-content", { state: "attached", timeout: 90_000 });
  await page.waitForTimeout(2000);
  if (await page.locator(".tour").isVisible()) await page.keyboard.press("Escape");
  await page.locator(".topbar .tab, .tabs-main .tab", { hasText: "ゲームの設定" }).first().click();
  // 設定フォームの各項目はカテゴリごとに折りたたまれている（DOM には存在するが非表示）ため attached のみ待機する。「配置を編集」ボタンは上部バーにある
  await page.waitForSelector(".game-form [data-field]", { state: "attached", timeout: 30_000 });
  await page.locator(".game-layout-toggle").click();
  await page.waitForSelector('.layout-box[data-id="message"]', { timeout: 60_000 });
  await page.waitForTimeout(800);
  ok("配置を編集: プレビューの上に枠を出す", (await page.locator(".layout-box").count()) >= 4, String(await page.locator(".layout-box").count()));

  // メッセージウィンドウをドラッグして移動
  const b = (await page.locator('.layout-box[data-id="message"]').boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + 30);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(b.x + 20 + i * 8, b.y + 30 - i * 6);
  await page.mouse.up();
  const moved = await poll("ui.message が書かれません", async () => config().ui?.message?.x, 15_000).catch(() => undefined);
  ok("ドラッグ: メッセージウィンドウの位置を liminalia.json に書く", typeof moved === "number" && moved > 60, JSON.stringify(config().ui?.message));
  await page.screenshot({ path: join(shots, "desktop-layout.png") });
  await page.locator('.layout-box[data-id="message"]').focus();
  await undo(app);
  ok("⌘Z: アプリのメニューを通るキーでも元に戻す", await poll("元に戻りません", async () => config().ui?.message === undefined, 15_000).then(() => true, () => false), JSON.stringify(config().ui?.message));

  // 立ち絵をドラッグして移動
  const akari = () => cast().cast["アカリ"]!.appearances["default"]!.variants["normal"]!.frame!.positions!["left"]!.left;
  const s = (await page.locator('.layout-box[data-id="sprite:アカリ"]').boundingBox())!;
  await page.mouse.move(s.x + 30, s.y + 40);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(s.x + 30 + i * 10, s.y + 40);
  await page.mouse.up();
  ok("立ち絵: ドラッグで cast.json の立ち位置を書く", await poll("cast.json が書かれません", async () => akari() !== 60, 15_000).then(() => true, () => false), String(akari()));
  await page.locator('.layout-box[data-id="sprite:アカリ"]').focus();
  await undo(app);
  ok("立ち絵: ⌘Z で元に戻す", await poll("元に戻りません", async () => akari() === 60, 15_000).then(() => true, () => false), String(akari()));
  await page.screenshot({ path: join(shots, "desktop-layout-undone.png") });
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await app.close();
}
console.log(results.join("\n"));
console.log(`スクリーンショット: ${shots}`);
process.exit(results.some((r) => r.startsWith("NG")) ? 1 : 0);
