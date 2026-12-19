import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { expect, it } from "vitest";
import { findChromium } from "../../cli/src/chromium.ts";
import { e2e } from "../../web/test/e2e/harness.ts";
import { serve } from "../scripts/serve.ts";

const port = 4318;
const home = `http://localhost:${port}/app/`;
const allow = (page: Page) => page.getByRole("button", { name: "実行する", exact: true });
const original = 'export const label = "first";';

async function fixture(page: Page, entries: Record<string, string>): Promise<void> {
  await page.evaluate(async (entries) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("approval-restart", { create: true });
    for (const [path, text] of Object.entries(entries)) {
      const parts = path.split("/");
      const name = parts.pop()!;
      let directory = root;
      for (const part of parts) directory = await directory.getDirectoryHandle(part, { create: true });
      const stream = await (await directory.getFileHandle(name, { create: true })).createWritable();
      await stream.write(text);
      await stream.close();
    }
  }, entries);
}

it.skipIf(!e2e)("プラグインの再確認は、元の内容に戻して Chrome を開き直しても必要", { timeout: 120_000 }, async () => {
  const profile = mkdtempSync(join(tmpdir(), "liminalia-plugin-restart-"));
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const executablePath = process.env.LIMINALIA_CHROME ?? process.env.LIMINALIA_CHROMIUM
    ?? (process.platform === "darwin" && existsSync(chrome) ? chrome : findChromium()!);
  const launch = () => chromium.launchPersistentContext(profile, {
    executablePath, args: ["--mute-audio"], locale: "ja-JP", viewport: { width: 1280, height: 800 },
  });
  const server = await serve(port);
  try {
    const before = await launch();
    try {
      const page = await before.newPage();
      await page.addInitScript(`
        localStorage.setItem("liminalia.studio.tourDone", "1");
        window.showDirectoryPicker = () => navigator.storage.getDirectory().then(root => root.getDirectoryHandle("approval-restart"));
      `);
      await page.goto(home);
      await fixture(page, {
        "liminalia.json": JSON.stringify({ id: "test-project", title: "Test", entry: "start", plugins: ["./plugins/t"] }),
        "scenario/start.lim": "# start\n短い本文です。\n",
        "plugins/t/package.json": JSON.stringify({ exports: { "./web": "./web.ts" } }),
        "plugins/t/web.ts": 'import { label } from "./helper.ts"; export default { name: "test", setup() { document.documentElement.dataset.reviewFixture = label; } };',
        "plugins/t/helper.ts": original,
      });
      await page.getByRole("button", { name: "PC のフォルダを開く" }).click();
      await allow(page).click();
      await page.waitForURL("**/__liminalia/studio");
      const running = () => page.frameLocator(".stage-frame").locator('html[data-review-fixture="first"]');
      await running().waitFor({ state: "attached" });
      await fixture(page, { "plugins/t/helper.ts": 'export const label = "new edition";' });
      await page.locator(".cm-content").waitFor();
      // 通常の台本読み込みで変更の再確認が行われる。
      expect(await page.evaluate(async () => (await fetch("/__liminalia/studio/api/file?file=start")).ok)).toBe(true);
      await expect.poll(() => page.getByRole("button", { name: "保存して開き直す" }).count(), { timeout: 15_000 }).toBe(1);
      await fixture(page, { "plugins/t/helper.ts": original });
    } finally {
      await before.close();
    }
    const after = await launch();
    try {
      const page = await after.newPage();
      await page.goto(home);
      await allow(page).waitFor();
      expect(await page.locator(".stage-frame").count()).toBe(0);
      await allow(page).click();
      await page.waitForURL("**/__liminalia/studio");
      await page.frameLocator(".stage-frame").locator('html[data-review-fixture="first"]').waitFor({ state: "attached" });
    } finally {
      await after.close();
    }
  } finally {
    server.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
