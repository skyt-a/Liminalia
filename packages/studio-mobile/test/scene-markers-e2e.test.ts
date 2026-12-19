import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Server } from "node:http";
import type { Browser } from "playwright-core";
import { e2e } from "../../web/test/e2e/harness.ts";
import { folderBrowsers, openTestFolder } from "./folder-e2e-setup.ts";
import { serve } from "../scripts/serve.ts";

describe.skipIf(!e2e)("スマホ版の場面マーカー", { timeout: 180_000 }, () => {
  let server: Server;
  let list: { name: string; browser: Browser }[];
  const port = 4298;
  beforeAll(async () => {
    server = await serve(port);
    list = await folderBrowsers();
  });
  afterAll(async () => { for (const b of list ?? []) await b.browser.close(); server?.close(); });
  it("スマホの一覧をタップして、マーカーの行へ移る", async () => {
    const context = await list[0]!.browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "allow", locale: "ja-JP" });
    const page = await context.newPage();
    await page.addInitScript(() => { localStorage.setItem("liminalia.studio.tourDone", "1"); });
    await openTestFolder(page, port, { "scenario/start.lim": "// @scene date=8/27 event=奏の来訪\n" + readFileSync(resolve(import.meta.dirname, "../../../templates/default/scenario/start.lim"), "utf8") });
    await page.locator(".cm-content").waitFor({ state: "attached" });
    await page.locator(".mb-scene-btn").tap();
    await page.locator(".toc-markers-trigger").tap();
    const closeBox = await page.locator(".toc-marker-close").boundingBox();
    expect(closeBox && closeBox.width >= 44 && closeBox.height >= 44).toBe(true);
    const originalUrl = page.url();
    await page.goBack();
    await expect.poll(() => page.locator(".toc-markers").isVisible()).toBe(false);
    expect(page.url()).toBe(originalUrl);
    await page.locator(".toc-markers-trigger").tap();
    const marker = page.locator(".toc-marker", { hasText: "奏の来訪" });
    await marker.waitFor({ state: "visible" });
    const box = await marker.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 391).toBe(true);
    await marker.tap();
    await expect.poll(() => page.locator(".mb-tab.on").textContent()).toContain("シナリオ");
    await context.close();
  });
});
