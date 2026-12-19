import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 横長プロジェクトを縦向き画面で開いた際の回転案内表示を実ブラウザで検証する。
 * - 収まるステージ幅が狭い（スマートフォン相当）場合は全画面オーバーレイで覆い、オート進行と選択肢タイマーを一時停止する（バックグラウンド遷移時と同様）
 * - 幅が広い（タブレット相当）場合は上部バナーのみを表示し、「このまま遊ぶ」で閉じて続行できる
 */

const state = (p: Page) =>
  p.evaluate(() => {
    const r = document.querySelector(".lm-rotate")!;
    return { cover: r.classList.contains("is-cover"), notice: r.classList.contains("is-notice"), paused: document.querySelector(".stage")!.classList.contains("lm-timers-paused") };
  });

describe.skipIf(!e2e)("縦持ちの知らせ（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    project = await startProject({ scenario: { a: "@window show\n一。\n二。\n" } });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  for (const [label, size, expected] of [
    ["スマホは覆って止める", { width: 390, height: 844 }, { cover: true, notice: false, paused: true }],
    ["タブレットは知らせだけ", { width: 820, height: 1180 }, { cover: false, notice: true, paused: false }],
  ] as const) {
    it(label, async () => {
      for (const { name, browser } of list) {
        const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: name === "chromium" });
        const p = await context.newPage();
        await p.goto(`${project.url}?autostart=1&start=a`);
        await p.waitForSelector(".message .text .ch", { timeout: 60_000 });
        await p.waitForTimeout(200);
        expect(await state(p), name).toEqual(expected);
        if (expected.notice) {
          // 「このまま遊ぶ」をクリックするとバナーが閉じ、リサイズしても再表示されない
          await p.locator(".lm-rotate-keep").click();
          expect(await state(p), name).toEqual({ cover: false, notice: false, paused: false });
          await p.setViewportSize({ width: 821, height: 1180 });
          await p.waitForTimeout(100);
          expect((await state(p)).notice, name).toBe(false);
        } else {
          // 横向き画面に回転するとオーバーレイが解除され一時停止も解除される
          await p.setViewportSize({ width: 844, height: 390 });
          await p.waitForTimeout(200);
          expect(await state(p), name).toEqual({ cover: false, notice: false, paused: false });
        }
        await context.close();
      }
    });
  }
});
