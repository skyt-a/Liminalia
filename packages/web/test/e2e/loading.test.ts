import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * ローディングインジケータの表示制御を実ブラウザで検証する。
 * - index.html の初期ブート表示（#lm-boot）はゲーム画面の初期化完了後に除去される
 * - アセット読み込みが 0.5 秒を超えて遅延した場合のみステージ隅にローディング表示を出し、読み込み完了で消去する（即時読み込み時は表示しない）
 */

describe.skipIf(!e2e)("読み込みの表示（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    project = await startProject({ scenario: { a: "@window show\n一。\n@bg hill_night.webp\n二。\n" } });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("起動の表示を外し、遅い素材を待つ間だけ待ちの印を出す", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      // 夜背景のリクエストのみ 1.5 秒遅延させてローディング表示を発生させる
      await p.route(/hill_night\.webp/, async (route) => {
        await new Promise((r) => setTimeout(r, 1500));
        await route.continue();
      });
      await p.goto(`${project.url}?autostart=1&start=a`);
      await p.waitForSelector(".message .text .ch", { timeout: 60_000 });
      expect(await p.evaluate(`!!document.getElementById("lm-boot")`), name).toBe(false);
      expect(await p.evaluate(`!!document.querySelector(".lm-busy:not([hidden])")`), name).toBe(false);
      await p.evaluate("window.__liminalia.host.advance()");
      await p.waitForTimeout(100);
      await p.evaluate("window.__liminalia.host.advance()");
      await p.waitForSelector(".lm-busy:not([hidden])", { timeout: 3000 });
      await p.waitForFunction(() => document.querySelector(".message .text")?.textContent?.includes("二"), null, { timeout: 10_000 });
      expect(await p.evaluate(`!!document.querySelector(".lm-busy:not([hidden])")`), name).toBe(false);
      await p.close();
    }
  });
});
