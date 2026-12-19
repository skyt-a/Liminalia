import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, startStudio, type StudioRun } from "./ai-e2e.ts";

/** 最小の 1x1 PNG（base64）。 */
const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/**
 * ドロップ追加モーダルからの「AIにおまかせ配置」:
 * 1. Studio 画面へ画像ファイルをドロップすると確認モーダルが開き、「AIにおまかせ配置」ボタンが表示される
 * 2. 「AIにおまかせ配置」を押すとモーダルが閉じ、AI 欄が依頼モードで開いてファイルが添付・プロンプトが入力される
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("ドロップ追加モーダルの AI おまかせ配置（ブラウザ）", { timeout: 120_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "drop-ai-import-e2e",
      agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")],
    });
  }, 120_000);

  afterAll(async () => {
    await run?.close();
  });

  it("画像をドロップして「AIにおまかせ配置」を押すと依頼モードで AI 欄が開く", async () => {
    const { page, errors } = await run.open();
    try {
      await page.locator(".desk .cm-editor").waitFor({ timeout: 20_000 });

      // 画面へ PNG ファイルをドロップする
      await page.evaluate((b64) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], "render-002-scene.png", { type: "image/png" });
        const dt = new DataTransfer();
        dt.items.add(file);
        const target = document.querySelector(".desk .cm-editor")!;
        target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      }, TINY_PNG_B64);

      const dialog = page.locator(".dialog.drop-import");
      await dialog.waitFor({ timeout: 10_000 });
      const aiBtn = dialog.locator(".drop-import-ai");
      await aiBtn.waitFor({ timeout: 10_000 });
      await aiBtn.click();

      // モーダルが閉じ、AI 欄が依頼モードで開いて添付とプロンプトが入っている
      await expect.poll(() => dialog.isVisible()).toBe(false);
      const cmp = page.locator('.ai-dock .agents-cmp[data-kind="task"]');
      await cmp.waitFor({ timeout: 10_000 });
      await expect.poll(() => cmp.locator(".agents-tgt-file .agents-tgt-text").textContent()).toBe("render-002-scene.png");
      const prompt = await cmp.locator(".agents-prompt").inputValue();
      expect(prompt).toContain("render-002-scene.png");
      expect(prompt).toContain("hill_dusk.webp");
      expect(prompt).toContain("liminalia.json");

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
