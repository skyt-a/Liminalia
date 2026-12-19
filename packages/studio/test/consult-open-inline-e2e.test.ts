import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * シナリオツールバーの AI 相談ボタン（.consult-open）:
 * 1. 未選択時は光らず、行・テキストを選択すると .has-selection が付いて光る
 * 2. クリックすると左の AI ドックではなくエディタ内のインライン入力（.agents-inline-ask）が開く
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("シナリオツールバーのインライン AI 相談ボタン（ブラウザ）", { timeout: 120_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "consult-open-inline-e2e",
      agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")],
    });
  }, 120_000);

  afterAll(async () => {
    await run?.close();
  });

  it("行選択でボタンが光り、クリックするとインライン AI 入力が開く", async () => {
    const { page, errors } = await run.open();
    try {
      const btn = page.locator(".script-tools .consult-open");
      await btn.waitFor({ timeout: 20_000 });

      // 左 AI ドックが開いていれば閉じておく
      const aiDock = page.locator(".ai-dock");
      if (await aiDock.isVisible()) {
        await page.locator('.script-tools button[aria-label="AI"]').click();
        await expect.poll(() => aiDock.isVisible()).toBe(false);
      }

      // 未選択時は has-selection が付かない
      expect(await btn.evaluate((el) => el.classList.contains("has-selection"))).toBe(false);

      // エディタの行をクリックして Shift+ArrowDown で複数行選択する
      const firstLine = page.locator(".cm-content .cm-line").nth(4);
      await firstLine.click();
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Shift+ArrowDown");

      await expect.poll(() => btn.evaluate((el) => el.classList.contains("has-selection"))).toBe(true);

      // ボタンを押すとインライン AI 入力が開き、左 AI ドックは開かない
      await btn.click();
      await page.locator(".blk-ask").waitFor({ timeout: 10_000 });
      expect(await aiDock.isVisible()).toBe(false);

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
