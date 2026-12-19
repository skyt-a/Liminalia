import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { browsers, e2e, startProject } from "../../web/test/e2e/harness.ts";

it.skipIf(!e2e)("コードの入力中に同じプレビューへ反映し、分割の欄や外の編集でも同じページのまま追う", async () => {
  const original = "@chara アカリ normal time=0ms\n@bg hill_morning.webp time=0ms\n編集前の本文。\n次の本文。\n@stop";
  const project = await startProject({ scenario: { start: original, side: "# side\n分割の本文。\n@stop" }, config: { entry: "start" } });
  const opened = await browsers();
  try {
    const page = await opened[0]!.browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(() => {
      localStorage.setItem("liminalia.studio.tourDone", "1");
    });
    await page.goto(project.studioUrl + "__liminalia/studio");
    await page.waitForFunction(() => !!(window as any).__liminaliaStudioApp?.debug.editor);
    await page.evaluate(async () => (window as any).__liminaliaStudioApp.open("start", 3));
    const stage = page.frameLocator(".stage-frame");
    const body = stage.locator("body");
    await expect.poll(() => body.textContent(), { timeout: 15_000 }).toContain("編集前の本文。");
    const origin = await body.evaluate(() => performance.timeOrigin);
    const disk = () => readFileSync(join(project.dir, "scenario/start.lim"), "utf8");
    // ファイル保存リクエストを保留中でも未保存テキストでプレビューが即時更新される（改行追加や背景コマンドも含めて検証）
    let release!: () => void;
    const save = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/file", async route => {
      if (route.request().method() === "PUT") await save;
      await route.continue();
    });
    try {
      await page.evaluate(() => {
        const ed = (window as any).__liminaliaStudioApp.debug.editor;
        ed.view.dispatch({ selection: { anchor: ed.state.doc.line(3).to } });
        ed.view.focus();
      });
      const background = await stage.locator(".background img").first().elementHandle();
      const sprite = await stage.locator(".sprites img").first().elementHandle();
      await body.evaluate(el => {
        el.dataset.blankFrames = "0";
        function sample() {
          if (!el.hasAttribute("data-blank-frames")) return;
          const pageText = el.querySelector(".message .text")?.textContent;
          if (!pageText?.includes("編集前の本文。")) el.dataset.blankFrames = String(Number(el.dataset.blankFrames) + 1);
          requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      });
      await page.keyboard.insertText("一");
      await expect.poll(() => body.textContent(), { interval: 20, timeout: 850 }).toContain("本文。一");
      const firstChar = await stage.locator(".message .text .ch").first().elementHandle();
      const glyph = await stage.locator(".message .text .glyph").first().elementHandle();
      for (const word of ["二", "三"]) {
        await page.keyboard.insertText(word);
        await expect.poll(() => body.textContent(), { interval: 20, timeout: 850 }).toContain(word);
      }
      expect(await body.getAttribute("data-blank-frames")).toBe("0");
      await body.evaluate(el => delete el.dataset.blankFrames);
      expect(await firstChar!.evaluate(el => el.isConnected)).toBe(true);
      expect(await glyph!.evaluate(el => el.isConnected)).toBe(true);
      expect(await background!.evaluate(el => el.isConnected)).toBe(true);
      expect(await sprite!.evaluate(el => el.isConnected)).toBe(true);
      await page.evaluate(() => {
        const ed = (window as any).__liminaliaStudioApp.debug.editor;
        const line = ed.state.doc.line(2);
        ed.view.dispatch({ changes: { from: line.from, to: line.to, insert: "@bg hill_night.webp time=0ms\n追加ページ。" }, selection: { anchor: line.from + "@bg hill_night.webp time=0ms\n追加ページ。".length } });
      });
      await expect.poll(() => body.textContent()).toContain("追加ページ。");
      await expect.poll(() => stage.locator('img[src*="hill_night.webp"]').count()).toBeGreaterThan(0);
      expect(disk()).toBe(original);
    } finally { release(); }
    await expect.poll(disk, { timeout: 10_000 }).toContain("追加ページ。");
    await page.evaluate(() => (window as any).__liminaliaStudioApp.dispatch({ type: "split/open", file: "side", line: 2 }));
    const split = page.locator(".split-pane .cm-content");
    await split.focus();
    await page.keyboard.press("End");
    await page.keyboard.insertText("分割追記");
    await expect.poll(() => body.textContent(), { interval: 20, timeout: 850 }).toContain("分割追記");
    const pause = () => page.evaluate(() => (window as any).__liminaliaStudioApp.dispatch({ type: "stage/act", action: "pause" }));
    await pause();
    await page.keyboard.insertText("再開後");
    expect(await body.textContent()).not.toContain("再開後");
    await pause();
    await expect.poll(() => body.textContent()).toContain("再開後");
    const side = join(project.dir, "scenario/side.lim");
    await expect.poll(() => readFileSync(side, "utf8"), { timeout: 10_000 }).toContain("再開後");
    writeFileSync(side, readFileSync(side, "utf8").replace("再開後", "外部編集済み"));
    await expect.poll(() => body.textContent(), { timeout: 5000 }).toContain("外部編集済み");
    expect(await body.evaluate(() => performance.timeOrigin)).toBe(origin);
  } finally {
    for (const {browser} of opened) await browser.close();
    await project.close();
  }
}, 60_000);
