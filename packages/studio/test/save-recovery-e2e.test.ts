import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { startStudio } from "./ai-e2e.ts";

const editFirstLine = (page: Page, text: string) =>
  page.evaluate((insert) => {
    const editor = (window as any).__liminaliaStudioApp.debug.editor;
    const line = editor.state.doc.line(1);
    editor.view.dispatch({ changes: { from: line.from, to: line.to, insert }, userEvent: "input.type" });
  }, text);

it.skipIf(!process.env.LIMINALIA_E2E_BROWSER)(
  "自動保存と外部変更の競合を解決し、保存失敗後に画面が異常終了しても本文を復元する",
  async () => {
    const run = await startStudio({
      tag: "save-recovery",
      before: (dir) => writeFileSync(join(dir, "scenario/start.lim"), "最初の行。\n次の行。\n@stop\n"),
    });
    const file = join(run.root, "scenario/start.lim");
    const disk = () => readFileSync(file, "utf8");
    try {
      const context = await run.browser.newContext({ locale: "ja-JP" });
      await context.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
      const page = await context.newPage();
      await page.goto(run.url);
      await page.waitForFunction(() => (window as any).__liminaliaStudioApp.debug.editor?.text().startsWith("最初の行。"));
      await editFirstLine(page, "自動保存。");
      await expect.poll(disk, { timeout: 10000 }).toContain("自動保存。");
      await editFirstLine(page, "編集中の行。");
      writeFileSync(file, "外部の変更。\n外部で追記。\n@stop\n");
      const dialog = page.locator(".dialog.merge");
      await dialog.waitFor({ timeout: 10000 });
      expect(await dialog.locator(".merge-side.ours").innerText()).toContain("編集中の行。");
      expect(await dialog.locator(".merge-side.theirs").innerText()).toContain("外部の変更。");
      await dialog.locator(".merge-both").click();
      await dialog.locator("footer .primary").click();
      await expect.poll(disk, { timeout: 10000 }).toContain("編集中の行。");
      expect(disk()).toContain("外部で追記。");

      await page.route("**/studio/api/file", (route) => (route.request().method() === "PUT" ? route.abort() : route.continue()));
      await editFirstLine(page, "復元する行。");
      await page.waitForFunction(
        () => Object.keys(localStorage).some((key) => key.startsWith("liminalia.studio.unsaved:") && localStorage.getItem(key)?.includes("復元する行。")),
        null,
        { timeout: 10000 },
      );
      expect(disk()).not.toContain("復元する行。");
      // 通常の終了確認や pagehide を経由せずタブクラッシュさせ、同一プロファイルから Studio を開き直して未保存テキストの復元を確認する
      const reopened = await page.context().newPage();
      const session = await page.context().newCDPSession(page);
      const crashed = page.waitForEvent("crash", { timeout: 10000 });
      const crash = session.send("Page.crash").catch((error: unknown) => error);
      await crashed;
      await page.close();
      await crash;
      await reopened.goto(run.url);
      await expect.poll(disk, { timeout: 15000 }).toContain("復元する行。");
      expect(disk()).toContain("外部で追記。");
      expect(await reopened.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("liminalia.studio.unsaved:")))).toEqual([]);
    } finally {
      await run.close();
    }
  },
  90000,
);
