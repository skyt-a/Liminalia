import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";

/**
 * エディタペイン幅のクランプ処理（splitter.tsx）がウィンドウ幅内に収まることを lim studio + Chromium で検証する E2E テスト。
 * - 広いウィンドウで記憶した幅のまま狭いウィンドウで開いても右ペイン（プレビュー）が画面外へはみ出さないこと
 * - ウィンドウを再度広げると記憶していた幅に復帰すること
 * - 「拡大」プリセットの既定幅も狭いウィンドウ内に収まること
 * Chromium が必要なため LIMINALIA_E2E_BROWSER=1 指定時のみ実行する。
 */

const ROOT = resolve(import.meta.dirname, "../../..");
const LIM = join(ROOT, "packages/cli/bin/lim.mjs");

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("編集の欄の幅を窓に収める（lim studio）", { timeout: 300_000 }, () => {
  let dir: string;
  let server: ChildProcess;
  let browser: Browser;
  let url: string;

  type Box = { left: number; right: number };
  const boxes = (page: Page) =>
    page.evaluate(() => {
      const box = (s: string) => {
        const r = document.querySelector(s)!.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right) };
      };
      return { window: innerWidth, desk: box(".desk"), toc: box(".desk > .toc"), script: box(".desk > .script"), right: box(".desk > .right") };
    }) as Promise<{ window: number; desk: Box; toc: Box; script: Box; right: Box }>;

  async function open(width: number, widths: Record<string, number> = {}): Promise<Page> {
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width, height: 768 } });
    const saved = Object.entries(widths).map(([v, px]) => `localStorage.setItem("liminalia.studio.width${v}", "${px}");`);
    await context.addInitScript(`localStorage.setItem("liminalia.studio.tourDone", "1"); ${saved.join(" ")}`);
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForSelector(".cm-content", { state: "attached" });
    await page.waitForTimeout(1000);
    return page;
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-pane-width-"));
    cpSync(join(ROOT, "examples/lighthouse"), dir, { recursive: true });
    server = spawn(process.execPath, [LIM, "studio", dir, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
    url = await new Promise<string>((resolve, reject) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const m = /Studio: (\S+)/.exec(out);
        if (m) resolve(m[1]!);
      });
      server.on("exit", (code) => reject(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    server?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("1440px で覚えた幅のまま 1024px で開いても、欄が窓に収まり、窓を広げると覚えた幅に戻る", async () => {
    const page = await open(1024, { "--toc-w": 300, "--right-w": 610 });
    await page.locator(".ai-dock-close").click();
    await page.locator(".panel-toggles button").first().click();
    let b = await boxes(page);
    expect(b.desk.right).toBe(1014);
    expect(b.right.right).toBeLessThanOrEqual(1024);
    expect(b.script.right - b.script.left).toBeGreaterThanOrEqual(320);

    await page.setViewportSize({ width: 1440, height: 768 });
    await expect.poll(async () => {
      const { toc } = await boxes(page);
      return toc.right - toc.left;
    }).toBe(300);
    b = await boxes(page);
    expect(b.right.right - b.right.left).toBe(610);
    expect(b.right.right).toBe(b.desk.right);

    await page.setViewportSize({ width: 1024, height: 768 });
    await expect.poll(async () => (await boxes(page)).right.right).toBeLessThanOrEqual(1024);
    await page.context().close();
  });

  it("AI とシーン一覧の幅を別々に変え、狭い窓に戻しても境界が各欄に追従する", async () => {
    const page = await open(1800);
    await page.locator(".panel-toggles button").first().click();
    const dock = page.locator(".desk > .ai-dock");
    const bar = page.locator(".desk > .splitter-ai-dock");
    const before = (await dock.boundingBox())!;
    const handle = (await bar.boundingBox())!;
    expect(handle.x).toBeCloseTo(before.x + before.width, 0);
    await page.mouse.move(handle.x + 4, handle.y + 20);
    await page.mouse.down();
    await page.mouse.move(handle.x - 46, handle.y + 20, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await dock.boundingBox())!.width).toBeCloseTo(before.width - 50, 0);
    for (const width of [1440, 1280, 1024, 900, 1800]) {
      await page.setViewportSize({ width, height: 768 });
      await expect.poll(async () => {
        const b = await boxes(page);
        return b.right.right - b.desk.right;
      }).toBe(0);
      const after = (await dock.boundingBox())!;
      expect((await bar.boundingBox())!.x).toBeCloseTo(after.x + after.width, 0);
    }
    expect((await dock.boundingBox())!.width).toBeCloseTo(before.width - 50, 0);
    await page.context().close();
  });

  it("「拡大」の既定の幅も 1024px の窓に収まる", async () => {
    const page = await open(1024);
    await page.locator(".desk > .right .panel-tool").first().click();
    await expect.poll(() => page.evaluate(() => document.querySelector(".desk")!.classList.contains("stage-large"))).toBe(true);
    const b = await boxes(page);
    expect(b.right.right).toBeLessThanOrEqual(1024);
    expect(b.script.right - b.script.left).toBeGreaterThanOrEqual(320);
    await page.context().close();
  });
});
