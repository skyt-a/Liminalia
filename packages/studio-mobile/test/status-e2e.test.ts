import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Server } from "node:http";
import type { Browser } from "playwright-core";
import { e2e } from "../../web/test/e2e/harness.ts";
import { folderBrowsers, openTestFolder } from "./folder-e2e-setup.ts";
import { serve } from "../scripts/serve.ts";

describe.skipIf(!e2e)("スマホ版の診断の内訳", { timeout: 180_000 }, () => {
  let server: Server;
  let list: { name: string; browser: Browser }[];
  const port = 4301;
  beforeAll(async () => {
    server = await serve(port);
    list = await folderBrowsers();
  });
  afterAll(async () => { for (const b of list ?? []) await b.browser.close(); server?.close(); });
  it("タップで内訳を開き、戻る操作で閉じ、問題の行へ移れる", async () => {
    const context = await list[0]!.browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "allow", locale: "ja-JP" });
    const page = await context.newPage();
    await page.addInitScript(() => { localStorage.setItem("liminalia.studio.tourDone", "1"); });
    await openTestFolder(page, port, { "scenario/start.lim": "@unknown-mobile\n" + readFileSync(resolve(import.meta.dirname, "../../../templates/default/scenario/start.lim"), "utf8") });
    await expect.poll(() => page.locator(".ed-problems").textContent(), { timeout: 30_000 }).toMatch(/[1-9]/);
    await page.locator(".ed-problems").tap();
    await page.locator(".ed-status-popover:visible .ed-problem-item", { hasText: "unknown-mobile" }).waitFor();
    await page.goBack();
    await expect.poll(() => page.locator(".ed-status-popover:visible").count()).toBe(0);
    await page.locator(".ed-problems").tap();
    await page.locator(".ed-status-popover:visible .ed-problem-item", { hasText: "unknown-mobile" }).tap();
    await expect.poll(() => page.locator(".ed-status-popover:visible").count()).toBe(0);
    await expect.poll(() => page.locator(".ed-chars").textContent()).toMatch(/字/);
    await page.locator(".script-tools .ed-more").tap();
    await page.locator('.ctx-menu [role="menuitem"]', { hasText: /^[0-9,]+ 字$/ }).tap();
    await expect.poll(() => page.locator(".ed-status-popover:visible").innerText()).toContain("シーンマーカー");
    await page.goBack();
    await expect.poll(() => page.locator(".ed-status-popover:visible").count()).toBe(0);
    await context.close();
  });
});
