import { writeFileSync } from "node:fs";
import { join } from "node:path";
// スマートフォン接続は LAN 共有プロキシ（studio-desktop の lan.ts）を経由するため、プロキシヘッダを付与して単一オリジン構成を再現する
import { expect, it } from "vitest";
import { browsers, e2e, startProject } from "../../web/test/e2e/harness.ts";

it.skipIf(!e2e)("スマホのプレビューは最初の場面を描き、作品の CSS と次の台詞をその場で反映する", async () => {
  const css = (value: string) => `:root { --phone-preview-test: ${value} }`;
  const project = await startProject({
    scenario: { start: "@bg hill_morning.webp time=0ms\n@chara アカリ normal time=0ms\nスマホで最初に見える本文。\n次の本文。\n@stop" },
    config: { entry: "start", ui: { css: ["work.css"] } },
    before: dir => writeFileSync(join(dir, "work.css"), css("first")),
  });
  const opened = await browsers();
  try {
    for (const { browser, name } of opened) {
      const page = await browser.newPage({ extraHTTPHeaders: { "x-liminalia-lan-proxy": "1" }, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
      let release!: () => void;
      const paused = new Promise<void>(resolve => { release = resolve; });
      await page.route(url => url.pathname === "/" && url.searchParams.get("lan") === "1" && url.searchParams.get("studio") === "1", async route => {
        await paused;
        await route.continue();
      });
      try {
        await page.goto(project.studioUrl + "__liminalia/studio?lan=1&file=start&line=3", { waitUntil: "commit" });
        await page.locator(".stage-overlay [role=status]").waitFor();
        expect(await page.locator(".stage-overlay [role=status]").innerText()).toMatch(/応答を待って|Waiting for/);
      } finally { release(); }
      const frame = page.frameLocator(".stage-frame");
      const text = frame.locator(".message .text");
      await expect.poll(() => text.textContent(), { timeout: 20000 }).toContain("スマホで最初に見える本文。");
      expect(await frame.locator(".background img").first().evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
      expect(await frame.locator(".sprites img").count()).toBeGreaterThan(0);
      const origin = await text.evaluate(() => performance.timeOrigin);
      expect(await text.evaluate(() => performance.getEntriesByType("resource").some(r => r.name.includes("/phone-preview/assets/")))).toBe(true);
      writeFileSync(join(project.dir, "work.css"), css(name));
      await expect.poll(() => text.evaluate(el => getComputedStyle(el).getPropertyValue("--phone-preview-test").trim()), { timeout: 10000 }).toBe(name);
      await page.evaluate(() => (window as any).__liminaliaStudioApp.open("start", 4));
      await expect.poll(() => text.textContent()).toContain("次の本文。");
      expect(await text.evaluate(() => performance.timeOrigin)).toBe(origin);
      await page.close();
    }
  } finally {
    for (const { browser } of opened) await browser.close();
    await project.close();
  }
}, 90_000);
