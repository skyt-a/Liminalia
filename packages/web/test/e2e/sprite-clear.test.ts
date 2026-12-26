import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/** 全員退場と場面の復元のあとに、消えているはずの立ち絵が残らないことを確認する。 */
describe.skipIf(!e2e)("立ち絵の消し残り", () => {
  let project: TestProject;
  let opened: { name: string; browser: Browser }[] = [];

  beforeAll(async () => {
    project = await startProject({
      scenario: {
        start: "@window show\n@chara ソウ time=0ms\n@chara アカリ replace-who=ソウ time=0ms\n@wait 100ms\n@chara-hide-all time=0ms\n退場後の本文。\n@stop\n",
        plain: "@window show\n本文。\n@stop\n",
      },
    });
    opened = await browsers();
  }, 60_000);

  afterAll(async () => {
    for (const { browser } of opened) await browser.close();
    await project?.close();
  });

  const open = async (start: string, imageDelay = 0) => {
    const page = await opened[0]!.browser.newPage({ viewport: { width: 1280, height: 720 } });
    let served = 0;
    await page.route(/characters\/akari\//, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, imageDelay));
      await route.continue();
      served++;
    });
    await page.goto(`${project.url}?autostart=1&start=${start}`);
    await page.waitForSelector(".message .text .ch", { timeout: 60_000 });
    return { page, served: () => served, sprites: () => page.locator(".sprites .sprite").count() };
  };

  it("入れ替えで登場する途中の、画像の読み込みを待っている立ち絵も @chara-hide-all で消える", async () => {
    const { page, served, sprites } = await open("start", 1500);
    await expect.poll(served, { timeout: 10_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    expect(await sprites()).toBe(0);
    await page.close();
  }, 60_000);

  it("復元が途中で中断されても、元の場面へ戻すと描き直す", async () => {
    const { page, sprites } = await open("plain");
    await page.evaluate(async () => {
      const { host, runtime } = (window as unknown as { __liminalia: { host: { reconcile(s: { stage: unknown }, signal?: AbortSignal): Promise<void> }; runtime(): { state: { stage: { sprites: object } } } } }).__liminalia;
      const empty = structuredClone(runtime().state.stage);
      const shown = { ...structuredClone(empty), sprites: { アカリ: { appearance: "default", variant: "normal", at: "center" } } };
      await host.reconcile({ stage: empty });
      const abort = new AbortController();
      const running = host.reconcile({ stage: shown }, abort.signal);
      // 復元が始まってから中断する
      await new Promise((resolve) => setTimeout(resolve, 0));
      abort.abort();
      await running;
      await host.reconcile({ stage: empty });
    });
    expect(await sprites()).toBe(0);
    await page.close();
  }, 60_000);
});
