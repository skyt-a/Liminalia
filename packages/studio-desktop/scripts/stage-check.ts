import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { withAcceptedTerms } from "../src/shared/terms.ts";
import { buildDesktop, PACKAGE_DIR } from "./build.ts";
import { appEnv } from "./app-env.ts";

/**
 * デスクトップ版 Studio におけるプレビュー操作（フルスクリーン切り替えと Esc 解除、⌘⇧P / ⌘⇧M / ⌘⇧B / ⌘⇧Enter ショートカット）および
 * 設定変更後の再読み込み時に開発サーバーを再起動して同じファイルの同じ行へ復帰する挙動を検証するスクリプト。
 *
 *   tsx packages/studio-desktop/scripts/stage-check.ts [--shots フォルダ]
 *
 * pnpm run studio:desktop と同様に dist/ を開発ビルドして Electron で起動し、デフォルトテンプレートのコピーを開く。
 * キー入力は実際のユーザー操作と同じくページ外部から届く webContents.sendInputEvent で送出する。
 */

const shotsAt = process.argv.indexOf("--shots");
const shots = resolve(shotsAt >= 0 ? process.argv[shotsAt + 1]! : join(tmpdir(), "liminalia-stage-check-shots"));
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "liminalia-stage-check-"));
const project = join(work, "作品");
cpSync(resolve(PACKAGE_DIR, "../../templates/default"), project, { recursive: true });
// 利用規約同意フローの検証は nav-check.ts で行うため、ここでは同意済みプロファイルで起動する
mkdirSync(join(work, "user-data"), { recursive: true });
writeFileSync(join(work, "user-data", "terms.json"), JSON.stringify(withAcceptedTerms(undefined, new Date())));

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

/** プロジェクトウィンドウへショートカットキーイベントを送出する（macOS は ⌘、他 OS は Ctrl を付与）。 */
async function press(app: ElectronApplication, keyCode: string, shift = true): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, { keyCode, shift }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"));
      if (!win) throw new Error("作品のウィンドウがありません");
      const mod: ("meta" | "control" | "shift")[] = keyCode === "Escape" ? [] : [process.platform === "darwin" ? "meta" : "control"];
      if (shift && keyCode !== "Escape") mod.push("shift");
      win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers: mod });
      if (keyCode.length === 1) win.webContents.sendInputEvent({ type: "char", keyCode, modifiers: mod });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers: mod });
    },
    { keyCode, shift },
  );
  await new Promise((r) => setTimeout(r, 700));
}

const controls = (page: Page) =>
  page.evaluate("window.__liminaliaStudioApp.debug.stageControls()") as Promise<{ paused: boolean; muted: boolean; large: boolean; fullscreen: boolean; player: { paused: boolean; muted: boolean } | null }>;
const windowFull = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/__liminalia/studio"))?.isFullScreen() ?? false);

await buildDesktop({ dev: true });
const electron = createRequire(import.meta.url)("electron") as string;
const app = await _electron.launch({ executablePath: electron, args: [PACKAGE_DIR, project, "--mute-audio"], env: appEnv({ LIMINALIA_STUDIO_USER_DATA: join(work, "user-data") }), timeout: 60_000 });
try {
  const page = await poll("制作画面が開きません", async () => app.windows().find((p) => p.url().includes(STUDIO_PAGE)), 90_000);
  await page.waitForSelector(".cm-content", { state: "attached", timeout: 90_000 });
  // 初回ツアーオーバーレイがプレビュー操作ボタンに重なるため閉じておく（一時プロファイル起動のため毎回表示される）
  await page.waitForTimeout(2000);
  if (await page.locator(".tour").isVisible()) await page.keyboard.press("Escape");
  await page.waitForSelector(".cm-content", { state: "visible", timeout: 10_000 });
  await page.evaluate("window.__liminaliaStudioApp.debug.editor.gotoLine(113)");
  await poll("舞台が 113 行を出しません", async () => (await page.evaluate("JSON.stringify(window.__liminaliaStudioApp.debug.stageShown())")) === JSON.stringify({ file: "start", line: 113 }), 60_000);

  // フルスクリーンボタンクリックと Esc キーによる解除
  await page.locator(".stage-btn.stage-fullscreen").click();
  await page.waitForTimeout(1200);
  const box = await page.evaluate(() => {
    const r = document.querySelector(".stage-box")!.getBoundingClientRect();
    return { element: document.fullscreenElement?.className ?? null, ratio: r.width / r.height, w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight };
  });
  ok("全画面（ボタン）: 舞台だけが全画面・16:9", box.element === "stage" && Math.abs(box.ratio - 16 / 9) < 0.01, `${JSON.stringify(box)}・ウィンドウの全画面 ${await windowFull(app)}`);
  await page.screenshot({ path: join(shots, "desktop-stage-fullscreen.png") });
  await press(app, "Escape");
  await page.waitForTimeout(800);
  ok("全画面: Esc で戻る", (await page.evaluate(() => document.fullscreenElement === null)) && !(await controls(page)).fullscreen, `ウィンドウの全画面 ${await windowFull(app)}`);

  // プレビュー iframe 内にフォーカスがある状態（プレビューをクリックした後）でも Esc キーでフルスクリーン解除できることを確認。
  // macOS のネイティブフルスクリーン遷移アニメーション完了を待ってから次の操作を行う（遷移途中に再要求すると競合するため）
  await page.waitForTimeout(1500);
  await page.locator(".stage-frame").click();
  await press(app, "Enter");
  await page.waitForTimeout(1500);
  ok("全画面（⌘⇧Enter・舞台が入力を持っているとき）", (await controls(page)).fullscreen);
  await press(app, "Escape");
  await page.waitForTimeout(1500);
  ok("全画面: 舞台が入力を持っていても Esc で戻る", !(await controls(page)).fullscreen);

  // シナリオエディタにフォーカスがある状態でのプレビュー操作ショートカット検証
  await page.evaluate("window.__liminaliaStudioApp.debug.editor.view.focus()");
  await press(app, "P");
  const paused = await controls(page);
  ok("⌘⇧P で止める", paused.paused && paused.player?.paused === true, JSON.stringify(paused));
  await page.screenshot({ path: join(shots, "desktop-stage-paused.png") });
  await press(app, "P");
  ok("⌘⇧P で再開", !(await controls(page)).paused);
  await press(app, "M");
  const muted = await controls(page);
  ok("⌘⇧M で音を消す", muted.muted && muted.player?.muted === true, JSON.stringify(muted));
  await press(app, "M");
  ok("⌘⇧M で音を出す", !(await controls(page)).muted);
  await press(app, "B");
  ok("⌘⇧B で大きく", (await controls(page)).large);
  await page.screenshot({ path: join(shots, "desktop-stage-large.png") });
  await press(app, "B");
  ok("⌘⇧B で元の大きさ", !(await controls(page)).large);
  await press(app, "Enter");
  await page.waitForTimeout(1500);
  ok("⌘⇧Enter で全画面", (await controls(page)).fullscreen);
  await press(app, "Enter");
  await page.waitForTimeout(1500);
  ok("⌘⇧Enter で戻る", !(await controls(page)).fullscreen);
  // ⌘⇧M が OS のウィンドウ最小化ショートカット（⌘M）と競合してウィンドウが最小化されていないことを確認
  ok("ウィンドウはしまわれていない", !(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isMinimized()))));

  // 再読み込み: liminalia.json が外部変更されていた場合、開発サーバーを再起動して同じシナリオの同じ行を開き直すことを確認
  await page.evaluate("window.__liminaliaStudioApp.debug.editor.gotoLine(60)");
  const configPath = join(project, "liminalia.json");
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace(/"title":\s*"[^"]*"/, '"title": "起動し直しの確かめ"'));
  const before = page.url();
  await page.evaluate("window.__liminaliaStudio.reload()").catch(() => undefined);
  const again = await poll("起動し直した制作画面が開きません", async () => {
    const p = app.windows().find((w) => w.url().includes(STUDIO_PAGE) && w.url().includes("desktop=1") && w.url() !== before);
    return p && (await p.locator(".cm-content").count()) > 0 ? p : null;
  }, 90_000);
  await again.waitForTimeout(1500);
  const title = (await again.locator(".topbar .proj").textContent()) ?? "";
  const where = (await again.evaluate("({ file: window.__liminaliaStudioApp.debug.file, line: window.__liminaliaStudioApp.debug.editor.cursorLine() })")) as { file: string; line: number };
  ok("更新: 設定が変わったら起動し直し、同じファイルの同じ行を開き直す", title === "起動し直しの確かめ" && where.file === "start" && where.line === 60, `${title}・${JSON.stringify(where)}・${again.url()}`);
  await again.screenshot({ path: join(shots, "desktop-restarted.png") });
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await app.close();
}
console.log(results.join("\n"));
console.log(`スクリーンショット: ${shots}`);
process.exit(results.some((r) => r.startsWith("NG")) ? 1 : 0);
