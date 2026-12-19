import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";

/**
 * Studio の各種一覧（素材一覧、キャラクター顔アイコン、差分グリッド）が原寸画像ではなく縮小サムネイル（thumbs.ts の blob: URL）を表示することを検証する E2E テスト。
 * 大量の背景画像があるフォルダを開いても原寸画像をデコードしたまま保持しないことを確認する（パフォーマンス改善 P3）。
 * Chromium が必要なため、LIMINALIA_E2E_BROWSER=1 のときのみ実行する。
 */

const ROOT = resolve(import.meta.dirname, "../../..");
const TEMPLATE = join(ROOT, "templates/default");
const LIM = join(ROOT, "packages/cli/bin/lim.mjs");

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("一覧の縮小画像（lim studio）", { timeout: 300_000 }, () => {
  let dir: string;
  let server: ChildProcess;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  const showView = (id: string) => page.evaluate((v) => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView(v), id);
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-thumbs-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    const backgrounds = join(dir, "assets", "backgrounds");
    mkdirSync(join(backgrounds, "album", "empty"), { recursive: true });
    cpSync(join(backgrounds, "hill_dusk.webp"), join(backgrounds, "album", "scene.webp"));
    server = spawn(process.execPath, [LIM, "studio", dir, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
    const url = await new Promise<string>((resolve, reject) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const m = /Studio: (\S+)/.exec(out);
        if (m) resolve(m[1]!);
      });
      server.on("exit", (code) => reject(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
    await context.addInitScript('localStorage.setItem("liminalia.studio.tourDone", "1")');
    page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForSelector(".cm-content", { state: "attached" });
    await page.waitForTimeout(1500);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    server?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("全素材の詳細と使用箇所がまだ届かなくてもフォルダと画像を開ける", async () => {
    const preview = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
    let sendList!: () => void;
    let sendUsage!: () => void;
    const list = new Promise<void>((resolve) => { sendList = resolve; });
    const usage = new Promise<void>((resolve) => { sendUsage = resolve; });
    try {
      await preview.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
      await preview.goto(page.url());
      await preview.waitForSelector(".cm-content", { state: "attached" });
      await preview.route("**/api/assets/list", async (r) => { await list; await r.continue(); });
      await preview.route("**/api/assets/usage", async (r) => { await usage; await r.continue(); });
      await preview.evaluate(() => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView("assets"));
      const assets = preview.locator('.view-surface[data-view="assets"]');
      await assets.locator('.asset-tile.is-dir[data-path="album"]').click();
      const tile = assets.locator('.asset-tile[data-path="album/scene.webp"]');
      await expect.poll(() => tile.locator("img").evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      await tile.click();
      await expect.poll(() => assets.locator(".assets-detail .assets-title").textContent()).toBe("scene.webp");
      sendList();
      await assets.locator('.asset-tile.is-dir[data-path="album/empty"]').waitFor();
      expect(await tile.getAttribute("class")).toContain("on");
      await assets.locator('[data-filter="unused"]').click();
      await assets.getByText("使用箇所を確認しています…", { exact: true }).first().waitFor();
      expect(await assets.locator(".assets-grid .asset-tile").count()).toBe(0);
      sendUsage();
      await tile.waitFor();
    } finally {
      sendList();
      sendUsage();
      await preview.close();
    }
  });

  it("背景の素材の一覧は、長辺 256px 以下の縮小画像を出す", async () => {
    await showView("assets");
    const assets = page.locator('.view-surface[data-view="assets"]');
    await assets.locator(".assets-kind", { hasText: "背景" }).click();
    const imgs = assets.locator("img[data-src]");
    await expect.poll(() => imgs.count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
    await expect.poll(() => imgs.evaluateAll((list) => list.every((i) => (i as HTMLImageElement).src.startsWith("blob:") && (i as HTMLImageElement).complete)), { timeout: 20_000 }).toBe(true);
    const sizes = await imgs.evaluateAll((list) => list.map((i) => Math.max((i as HTMLImageElement).naturalWidth, (i as HTMLImageElement).naturalHeight)));
    expect(sizes.every((n) => n > 0 && n <= 256)).toBe(true);
  });

  it("人物の一覧の顔は、縮小した立ち絵で描く", async () => {
    await showView("cast");
    const cast = page.locator('.view-surface[data-view="cast"]');
    const face = cast.locator(".chars-list .face").first();
    await face.waitFor({ timeout: 20_000 });
    await expect.poll(() => face.evaluate((el) => el.getAttribute("style") ?? ""), { timeout: 20_000 }).toContain("blob:");
    expect(errors).toEqual([]);
  });
});
