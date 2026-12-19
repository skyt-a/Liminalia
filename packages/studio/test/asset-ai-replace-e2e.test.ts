import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, startStudio, type StudioRun } from "./ai-e2e.ts";

/** ファイル選択と画像添付のテストに使用する最小（1x1）の PNG バイト列。 */
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * 素材ビューおよびキャラクタービューからの「AIで差し替え」導線の E2E テスト:
 * 1. 素材ビューで背景を選び「AIで差し替え」から画像を渡すと、依頼モードで AI 欄が開き、対象素材のピン留め、画像添付、プロンプト入力が行われる
 * 2. キャラクタービューで既存の立ち絵差分を選び「AIで差し替え」から画像を渡すと、依頼モードで AI 欄が開き、立ち絵の配置調整を含むプロンプトが入力される
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("素材の AI で差し替え（ブラウザ）", { timeout: 120_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "asset-ai-replace-e2e",
      agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")],
    });
  }, 120_000);

  afterAll(async () => {
    await run?.close();
  });

  it("素材ビューとキャラクタービューの既存差分から AI で差し替えを開始できる", async () => {
    const { page, errors } = await run.open();
    try {
      // 1. 素材ビューで背景を選び「AIで差し替え」から画像を渡す
      await page.locator('.rail button[aria-label="素材"]').click();
      const tile = page.locator('.asset-tile[data-path="hill_dusk.webp"]');
      await tile.waitFor({ timeout: 20_000 });
      await tile.click();

      const detailTab = page.locator('.assets-detail-tabs button[data-tab="detail"]');
      if (await detailTab.isVisible()) await detailTab.click();

      const assetBtn = page.locator(".assets-ai-replace");
      await assetBtn.waitFor({ timeout: 10_000 });
      await page.locator('.assets-ai-replace + input[type="file"]').setInputFiles({
        name: "hill_dusk_new.png",
        mimeType: "image/png",
        buffer: TINY_PNG,
      });

      const assetPane = page.locator(".assets-detail .ai-col");
      await assetPane.locator('.agents-cmp[data-kind="task"]').waitFor({ timeout: 10_000 });
      await expect.poll(() => assetPane.locator(".agents-tgt-file .agents-tgt-text").textContent()).toBe("hill_dusk_new.png");
      await expect.poll(() => assetPane.locator('.agents-tgt-thing[data-target="thing"] .agents-tgt-text').textContent()).toContain("hill_dusk.webp");
      const assetPrompt = await assetPane.locator(".agents-prompt").inputValue();
      expect(assetPrompt).toContain("assets/backgrounds/hill_dusk.webp");
      expect(assetPrompt).toContain("hill_dusk_new.png");
      expect(assetPrompt).toContain("scenario/start.lim");

      // 2. キャラクタービューで既存の立ち絵差分を選び「AIで差し替え」から画像を渡す
      await page.locator('.rail button[aria-label="キャラクター"]').click();
      const charItem = page.locator(".chars-item").first();
      await charItem.waitFor({ timeout: 20_000 });
      await charItem.click();

      const charBtn = page.locator(".chars-ai-replace");
      await charBtn.waitFor({ timeout: 10_000 });
      await expect.poll(() => charBtn.isDisabled()).toBe(false);
      await page.locator('.chars-ai-replace + input[type="file"]').setInputFiles({
        name: "akari_normal_v2.png",
        mimeType: "image/png",
        buffer: TINY_PNG,
      });

      const charPane = page.locator(".ai-side .ai-col");
      await charPane.locator('.agents-cmp[data-kind="task"]').waitFor({ timeout: 10_000 });
      await expect.poll(() => charPane.locator(".agents-tgt-file .agents-tgt-text").textContent()).toBe("akari_normal_v2.png");
      // 右ペインの AI 列で二重枠（.agents-pane.list の外枠、角丸、影）が消え、入力欄との区切りが整っていることを確認する
      const listStyle = await charPane.locator(".ai-col-home > .agents-pane.list").evaluate((el) => {
        const cs = getComputedStyle(el);
        return { borderTopStyle: cs.borderTopStyle, borderRadius: cs.borderRadius, boxShadow: cs.boxShadow };
      });
      expect(listStyle).toEqual({ borderTopStyle: "none", borderRadius: "0px", boxShadow: "none" });
      const newPadTop = await charPane.locator(".ai-col-new").evaluate((el) => parseFloat(getComputedStyle(el).paddingTop));
      expect(newPadTop).toBeGreaterThanOrEqual(8);
      const charPrompt = await charPane.locator(".agents-prompt").inputValue();
      expect(charPrompt).toContain("akari_normal_v2.png");
      expect(charPrompt).toContain("cast.json");
      expect(charPrompt).toContain("frame");
      expect(charPrompt).toContain("scenario/*.lim");

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
