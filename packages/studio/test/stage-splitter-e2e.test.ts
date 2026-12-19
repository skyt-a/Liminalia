import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, openAiSide, startStudio, type StudioRun } from "./ai-e2e.ts";

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("右ペインのプレビュー高さスプリッター（ブラウザ）", { timeout: 180_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "stage-splitter-e2e", agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("右欄を広げても AI 欄が潰れず、境目のドラッグで上下の比率変更・折りたたみ・復元ができる", async () => {
    const { page, errors } = await run.open();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      const col = await openAiSide(page);
      await col.locator(".agents-prompt").waitFor();

      const stageBox = page.locator(".right > .right-stage > .stage .stage-box");
      const splitter = page.locator(".right > .right-split");
      await splitter.waitFor();

      // 1. 右ペインの幅を広げても、プレビューと独立した AI ドックの高さを確保する
      await page.locator(".desk").evaluate((el) => (el as HTMLElement).style.setProperty("--right-w", "720px"));
      await page.waitForTimeout(80);
      const initialStageH = (await stageBox.boundingBox())!.height;
      const initialAiH = (await col.boundingBox())!.height;
      expect(initialStageH).toBeGreaterThan(160);
      expect(initialStageH).toBeLessThan(720 * 9 / 16);
      expect(initialAiH).toBeGreaterThan(340);

      // 2. スプリッターを上へドラッグするとプレビュー領域が縮小し、AI ドックは変わらない
      const sBox = (await splitter.boundingBox())!;
      await page.mouse.move(sBox.x + sBox.width / 2, sBox.y + sBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(sBox.x + sBox.width / 2, sBox.y + sBox.height / 2 - 120, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(80);

      const shrunkStageH = (await stageBox.boundingBox())!.height;
      const expandedAiH = (await col.boundingBox())!.height;
      expect(shrunkStageH).toBeLessThan(initialStageH - 60);
      expect(shrunkStageH).toBeGreaterThanOrEqual(79);
      expect(expandedAiH).toBeCloseTo(initialAiH, 0);

      // 3. さらに上端までドラッグするとプレビュー領域が折りたたまれ、下へドラッグすると再び開く
      const sBox2 = (await splitter.boundingBox())!;
      await page.mouse.move(sBox2.x + sBox2.width / 2, sBox2.y + sBox2.height / 2);
      await page.mouse.down();
      await page.mouse.move(sBox2.x + sBox2.width / 2, sBox2.y + sBox2.height / 2 - shrunkStageH, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(80);
      expect(await page.locator(".desk").evaluate((el) => el.classList.contains("stage-folded"))).toBe(true);

      const sBox3 = (await splitter.boundingBox())!;
      await page.mouse.move(sBox3.x + sBox3.width / 2, sBox3.y + sBox3.height / 2);
      await page.mouse.down();
      await page.mouse.move(sBox3.x + sBox3.width / 2, sBox3.y + sBox3.height / 2 + 160, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(80);
      expect(await page.locator(".desk").evaluate((el) => el.classList.contains("stage-folded"))).toBe(false);
      expect((await stageBox.boundingBox())!.height).toBeGreaterThanOrEqual(120);

      // 4. スプリッターのダブルクリックで既定の高さに戻る
      await splitter.dblclick();
      await page.waitForTimeout(80);
      expect(await page.locator(".right").evaluate((el) => el.classList.contains("has-stage-h"))).toBe(false);

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("縦スクロールバーの有無を切り替える境界高さでも右ペイン幅とプレビューサイズが振動・変化しない", async () => {
    const { page, errors } = await run.open();
    try {
      await page.setViewportSize({ width: 1440, height: 600 });
      await page.evaluate(() => (window as unknown as { __liminaliaStudioApp: { open(f: string, l: number): Promise<void> } }).__liminaliaStudioApp.open("start", 33));
      await page.locator(".right .facts .fact").first().waitFor();
      await page.waitForTimeout(300);

      const base = await page.evaluate(() => {
        const r = document.querySelector<HTMLElement>(".desk > .right")!;
        return {
          ch: r.clientHeight,
          sh: r.scrollHeight,
          cw: r.clientWidth,
          sw: r.scrollWidth,
          gutter: getComputedStyle(r).scrollbarGutter,
        };
      });
      expect(base.gutter).toBe("stable");
      expect(base.sw).toBeLessThanOrEqual(base.cw);
      expect(base.sh).toBeGreaterThan(base.ch);

      const boundaryH = 600 + (base.sh - base.ch);
      const observedWidths = new Set<number>();
      const observedBoxHeights = new Set<number>();
      for (const dh of [-6, -2, 0, 2, 6, 20]) {
        await page.setViewportSize({ width: 1440, height: boundaryH + dh });
        await page.waitForTimeout(80);
        const res = await page.evaluate(async () => {
          const r = document.querySelector<HTMLElement>(".desk > .right")!;
          const box = document.querySelector<HTMLElement>(".right > .right-stage > .stage .stage-box")!;
          let roCount = 0;
          const ro = new ResizeObserver(() => {
            roCount++;
          });
          ro.observe(box);
          const widths: number[] = [];
          const heights: number[] = [];
          for (let i = 0; i < 10; i++) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            widths.push(r.clientWidth);
            heights.push(Math.round(box.getBoundingClientRect().height * 10) / 10);
          }
          ro.disconnect();
          return { roCount, widths, heights, cw: r.clientWidth, sw: r.scrollWidth };
        });
        expect(res.sw).toBeLessThanOrEqual(res.cw);
        expect(new Set(res.widths).size).toBe(1);
        expect(new Set(res.heights).size).toBe(1);
        expect(res.roCount).toBeLessThanOrEqual(1);
        observedWidths.add(res.widths[0]!);
        observedBoxHeights.add(res.heights[0]!);
      }
      expect(observedWidths.size).toBe(1);
      expect(observedBoxHeights.size).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
