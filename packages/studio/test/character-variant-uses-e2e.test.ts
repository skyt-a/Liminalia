import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * キャラクター画面の各差分の使用箇所一覧とシナリオジャンプ:
 * 1. 差分を選ぶと、その差分を使っているシナリオのファイルと行の一覧（.chars-variant-uses）が出る
 * 2. 一覧の項目を押すと、シナリオ画面へ切り替わって該当の行へジャンプする
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("キャラクター差分の使用箇所一覧とジャンプ（ブラウザ）", { timeout: 120_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "char-variant-uses-e2e" });
  }, 120_000);

  afterAll(async () => {
    await run?.close();
  });

  it("選んだ差分のシナリオ使用箇所一覧が表示され、クリックでシナリオへジャンプできる", async () => {
    const { page, errors } = await run.open();
    try {
      await page.locator('.rail button[aria-label="キャラクター"]').click();
      const charItem = page.locator(".chars-item").first();
      await charItem.waitFor({ timeout: 20_000 });
      await charItem.click();

      // 使用されている差分カード（smile）を選ぶ
      const smileCard = page.locator(".chars-variant", { hasText: "smile" }).first();
      await smileCard.waitFor({ timeout: 10_000 });
      if (!(await smileCard.evaluate((el) => el.classList.contains("on")))) {
        await smileCard.click();
      }

      const usesBox = page.locator(".chars-variant-uses");
      await usesBox.waitFor({ timeout: 10_000 });
      expect(await usesBox.locator(".chars-variant-uses-key").textContent()).toBe("smile");
      const firstLink = usesBox.locator(".chars-variant-use-link").first();
      await firstLink.waitFor({ timeout: 10_000 });
      const linkText = (await firstLink.textContent()) ?? "";
      expect(linkText).toMatch(/\d+ 行目/);
      // 直後の台詞または地の文の 1 行プレビューが併記される
      const preview = (await firstLink.locator(".chars-variant-use-preview").textContent()) ?? "";
      expect(preview.trim().length).toBeGreaterThan(0);

      // クリックするとシナリオ画面へ切り替わって開く
      await firstLink.click();
      await page.locator(".desk .cm-editor").waitFor({ timeout: 10_000 });
      expect(await page.locator(".desk").isVisible()).toBe(true);

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
