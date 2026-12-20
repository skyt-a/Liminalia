import { expect, it } from "vitest";
import { e2e } from "../../web/test/e2e/harness.ts";
import { serve } from "../scripts/serve.ts";
import { folderBrowsers, openTestFolder } from "./folder-e2e-setup.ts";

it.skipIf(!e2e)("初回の準備中にフォルダを選択でき、準備後に開いてオフラインでも復帰する", { timeout: 60_000 }, async () => {
  const server = await serve(0);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const browsers = await folderBrowsers();
  try {
    const context = await browsers[0]!.browser.newContext({ locale: "ja-JP" });
    const page = await context.newPage();
    // 実際のインストールを開始する直前で止める。通信の速さには依存しない。
    await page.addInitScript(() => {
      localStorage.setItem("liminalia.studio.tourDone", "1");
      const workers = navigator.serviceWorker;
      const register = workers.register.bind(workers);
      workers.register = async (...args) => {
        if (!workers.controller) await new Promise<void>(resolve => window.addEventListener("start-install", () => resolve(), { once: true }));
        return register(...args);
      };
    });
    const opening = openTestFolder(page, address.port);
    await page.getByText("初回起動に必要なファイルを保存しています…").waitFor({ timeout: 10_000 });
    expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("start-install")));
    await opening;
    await page.locator(".cm-content").first().waitFor();
    await context.setOffline(true);
    await page.goto(`http://localhost:${address.port}/app/`);
    await page.waitForURL("**/__liminalia/studio");
    await page.locator(".cm-content").first().waitFor();
  } finally {
    for (const { browser } of browsers) await browser.close();
    server.close();
  }
});
