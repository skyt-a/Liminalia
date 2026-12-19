import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { findChromium } from "../../../packages/cli/src/chromium.ts";
import { commitValue, openCategoryFirst } from "../shots/actions.ts";

/**
 * 撮影ヘルパーの再取得・リトライ処理（scripts/shots/actions.ts）のテスト。
 * Studio の「ゲーム設定」はフィールド保存のたびにフォームを再描画して DOM 要素を再生成するため、
 * 並列撮影などの高負荷時に次の欄への scrollIntoViewIfNeeded が再描画と競合し、
 * "Element is not attached to the DOM" で失敗することがあった（英語版の save-config や message-window）。
 * 保存ごとに DOM 要素を作り直すモックページでリトライ動作を検証する（Chromium が必要なため LIMINALIA_E2E_BROWSER=1 指定時のみ実行）。
 */

const PAGE = `<div style="height: 2000px"></div><div id="form"><label data-field="a"><input></label></div>
<script>
  // ms のあいだ、描き直しのたびに欄を作り直す（ゲームの設定の読み直しと同じく、form の中身を丸ごと替える）
  window.churn = (ms) => {
    const end = performance.now() + ms;
    const tick = () => {
      const label = document.createElement("label");
      label.dataset.field = "a";
      label.append(document.createElement("input"));
      document.getElementById("form").replaceChildren(label);
      if (performance.now() < end) requestAnimationFrame(tick);
    };
    tick();
  };
</script>`;

const churn = (page: Page, ms: number) => page.evaluate((m) => (window as unknown as { churn: (m: number) => void }).churn(m), ms);

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("撮り方の操作が、描き直しで外れた要素を探し直す", { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
    page = await browser.newPage();
    await page.setContent(PAGE);
  });
  afterAll(async () => {
    await browser?.close();
  });

  it("前提: Playwright の scrollIntoViewIfNeeded は、待つ間に要素が作り直されると止まる", async () => {
    await churn(page, 300);
    await expect(page.locator('[data-field="a"] input').scrollIntoViewIfNeeded({ timeout: 5000 })).rejects.toThrow(/not attached to the DOM/);
    await page.waitForTimeout(500);
  });

  it("前置きを足すと、作り直しが収まってから探し直して続ける", async () => {
    openCategoryFirst(page);
    await churn(page, 300);
    await page.locator('[data-field="a"] input').scrollIntoViewIfNeeded({ timeout: 5000 });
    await page.waitForTimeout(500);
  });

  it("入れた値が作り直しで消えたら、入れ直す", async () => {
    const input = page.locator('[data-field="a"] input');
    await churn(page, 300);
    await commitValue(input, "24", () => input.dispatchEvent("change"));
    expect(await input.inputValue()).toBe("24");
  });
});
