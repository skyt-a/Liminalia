import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { Browser } from "playwright-core";
import { e2e } from "../../web/test/e2e/harness.ts";
import { folderBrowsers, openTestFolder } from "./folder-e2e-setup.ts";
import { serve } from "../scripts/serve.ts";

describe.skipIf(!e2e)("ブラウザ版の話者補完", { timeout: 180_000 }, () => {
  let server: Server;
  let list: { name: string; browser: Browser }[];
  const port = 4302;
  beforeAll(async () => {
    server = await serve(port);
    list = await folderBrowsers();
  });
  afterAll(async () => { for (const b of list ?? []) await b.browser.close(); server?.close(); });
  it("ブラウザ版のキーボード操作でも会話候補と全台本の集計を使える", async () => {
    const context = await list[0]!.browser.newContext({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, serviceWorkers: "allow", locale: "ja-JP" });
    const page = await context.newPage();
    await page.addInitScript(() => { localStorage.setItem("liminalia.studio.tourDone", "1"); });
    await openTestFolder(page, port, { "scenario/start.lim": "ソウ「前」\nアカリ「続き」\n", "scenario/ranking.lim": "ラジオ「ニュース」\n".repeat(4) });
    await page.waitForFunction(() => !!(window as any).__liminaliaStudioApp?.debug?.editor && (window as any).__liminaliaStudioApp.debug.editor.text().includes("アカリ「続き」"));
    const project = await page.evaluate(async () => (await fetch("/__liminalia/studio/api/project")).json());
    expect(project.files.find((f: { file: string }) => f.file === "ranking").speakerCounts.ラジオ).toBe(4);
    await page.evaluate(() => { const ed = (window as any).__liminaliaStudioApp.debug.editor; ed.view.focus(); ed.view.dispatch({ selection: { anchor: ed.state.doc.line(2).to } }); });
    await page.keyboard.press("Enter");
    await expect.poll(() => page.locator(".cm-tooltip-autocomplete li .cm-completionLabel").allTextContents(), { timeout: 5000 }).toEqual(["アカリ", "ソウ"]);
    await page.waitForTimeout(120);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => (window as any).__liminaliaStudioApp.debug.editor.state.doc.line(3).text)).toBe("アカリ「」");
    await page.evaluate(() => {
      const ed = (window as any).__liminaliaStudioApp.debug.editor;
      ed.replaceAll("ソウ「前」\nアカリ「前半。後半」\n");
      const row = ed.state.doc.line(2);
      ed.view.focus();
      ed.view.dispatch({ selection: { anchor: row.from + row.text.indexOf("後半") } });
    });
    await page.keyboard.press("Enter");
    await expect.poll(() => page.locator(".cm-tooltip-autocomplete li .cm-completionLabel").allTextContents(), { timeout: 5000 }).toEqual(["アカリ", "ソウ"]);
    await page.waitForTimeout(120);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => { const ed = (window as any).__liminaliaStudioApp.debug.editor; return [ed.state.doc.line(2).text, ed.state.doc.line(3).text]; })).toEqual(["アカリ「前半。」", "アカリ「後半」"]);
    await context.close();
  });
});
