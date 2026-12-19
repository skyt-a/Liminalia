import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { browsers, e2e, openPlayer, startProject, type TestProject } from "./harness.ts";

/**
 * オート進行中に確認パネルの OK ボタンや選択肢ボタンをクリックした際、1 回のクリックで反応することを検証する
 * （ステージ側のハンドラがオート解除だけでクリックイベントを消費してしまう回帰の防止）。
 * ボタン以外の領域（メッセージ本文上など）をクリックした場合は、従来どおりオートを解除するだけでページ送りは行わない。
 */

const SCENARIO = `@bg hill_night.webp
はじまり。
@dialog "確かめます"
後の文。
@choice
- 一つ目 -> #one
- 二つ目 -> #two
@end
# one
一つ目だ。
@stop
# two
二つ目だ。
@stop
`;

describe.skipIf(!e2e)("オート中のボタン（ブラウザ）", { timeout: 240_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    project = await startProject({ scenario: { a: SCENARIO }, config: { entry: "a" } });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  const autoOn = (p: import("playwright-core").Page) => p.evaluate(() => (window as unknown as { __liminalia: { system: { status: { auto: boolean } } } }).__liminalia.system.status.auto);

  it("オートのまま確かめの枠の OK と選択肢を一度押せば進み、オートは切れない", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      await p.evaluate(() => (window as unknown as { __liminalia: { system: { perform(a: string): void } } }).__liminalia.system.perform("auto"));
      expect(await autoOn(p), name).toBe(true);
      // 確認パネルが表示されたら OK ボタンを 1 回だけクリックする
      const ok = p.locator(".lm-panel .lm-panel-buttons button").first();
      await ok.waitFor({ timeout: 30_000 });
      await ok.click();
      await p.waitForFunction(() => !document.querySelector(".lm-panel"), null, { timeout: 5_000 });
      expect(await autoOn(p), name).toBe(true);
      // 選択肢ボタンも 1 回のクリックで選択できる
      const second = p.locator(".choices button", { hasText: "二つ目" });
      await second.waitFor({ timeout: 30_000 });
      await second.click();
      await p.waitForFunction(() => document.querySelector(".message .text")?.textContent?.includes("二つ目だ"), null, { timeout: 10_000 });
      await p.close();
    }
  });

  it("ボタンでない所を押すと、今までどおりオートを切るだけ", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      await p.evaluate(() => (window as unknown as { __liminalia: { system: { perform(a: string): void } } }).__liminalia.system.perform("auto"));
      const pages = await p.evaluate(() => (window as unknown as { __liminalia: { pages(): number } }).__liminalia.pages());
      await p.mouse.click(640, 200);
      await p.waitForTimeout(200);
      expect(await autoOn(p), name).toBe(false);
      expect(await p.evaluate(() => (window as unknown as { __liminalia: { pages(): number } }).__liminalia.pages()), name).toBe(pages);
      await p.close();
    }
  });
});
