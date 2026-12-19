import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "../../web/test/e2e/harness.ts";

describe.skipIf(!e2e)("スマホの台本編集", { timeout: 180_000 }, () => {
  let project: TestProject;
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    project = await startProject({ scenario: { start: `# scene\n最初の本文。\n二行目の本文。\n@wait 1s\n${Array.from({ length: 250 }, (_, i) => `# scene_${i}\n本文 ${i}。`).join("\n")}\n@stop` } });
    browser = (await browsers())[0]!.browser;
    const context = await browser.newContext({ extraHTTPHeaders: { "x-liminalia-lan-proxy": "1" }, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ja-JP" });
    await context.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
    page = await context.newPage();
    await page.goto(`${project.studioUrl}__liminalia/studio?lan=1`);
    await page.locator(".cm-line", { hasText: "二行目の本文。" }).waitFor();
  });
  afterAll(async () => { await browser?.close(); await project?.close(); });
  it("行を押して入力と改行ができ、下まで移った行でも続けて入力でき、保存される", async () => {
    const text = () => page.evaluate(() => (window as any).__liminaliaStudioApp.debug.editor.text() as string);
    const content = page.locator('.cm-content[contenteditable="true"]');
    await page.locator(".cm-line", { hasText: "二行目の本文。" }).tap();
    await page.waitForSelector(".studio.kb-open");
    await expect.poll(() => content.evaluate(el => el === document.activeElement)).toBe(true);
    // iOS Safari の自動ズームを防ぐ 16px 以上のフォントサイズを維持し、長大なシナリオでも可視範囲の行のみ DOM 描画する
    expect(await content.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    expect(await page.evaluate(() => visualViewport?.scale)).toBe(1);
    expect(await page.locator(".cm-line").count()).toBeLessThan(100);
    let draftRequests = 0;
    page.on("request", req => { if (req.url().includes("/sweep/draft")) draftRequests++; });
    await page.keyboard.press("End");
    await page.keyboard.insertText("追記");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("新しい行");
    await expect.poll(text).toContain("二行目の本文。追記\n新しい行");
    expect(draftRequests).toBe(0);
    // 入力直後は CodeMirror が次の計測でカーソルを可視範囲に戻す。描画後にスクロールを開始する。
    await page.evaluate(() => new Promise<void>((resolve) => {
      const view = (window as any).__liminaliaStudioApp.debug.editor.view;
      view.requestMeasure({ read: () => null, write: () => requestAnimationFrame(() => resolve()) });
    }));
    // 末尾まで一気にスクロールした直後でも、新しく描画された行をタップしてそのまま入力を継続できる
    await page.locator(".script .cm-scroller").evaluate(el => { el.scrollTop = el.scrollHeight; });
    const last = page.locator(".cm-line", { hasText: "本文 249。" });
    await last.waitFor();
    await last.tap();
    await expect.poll(() => content.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press("End");
    await page.keyboard.insertText("末尾");
    await expect.poll(text).toContain("本文 249。末尾");
    await expect.poll(async () => (await (await page.request.get(`${project.studioUrl}__liminalia/studio/api/file?file=start`)).json()).text, { timeout: 15000 }).toContain("本文 249。末尾");
    expect(await page.evaluate(() => (window as any).__liminaliaStudioApp.debug.editor.text())).toContain("追記\n新しい行");
  });

  it("日本語の変換確定で入力欄にフォーカスが戻っても、閉じるを一度押せば入力を終えられる", async () => {
    const content = page.locator('.cm-content[contenteditable="true"]');
    await content.focus();
    await page.waitForSelector(".studio.kb-open");
    await content.evaluate((el) => {
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      // iOS Safari が変換を確定するときのフォーカス復帰を再現する。
      el.addEventListener("blur", () => {
        setTimeout(() => {
          el.focus();
          el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
          el.dataset.compositionEnded = "true";
        }, 0);
      }, { once: true });
    });
    await page.locator(".mb-key-done").tap();
    await expect.poll(() => content.getAttribute("data-composition-ended")).toBe("true");
    await expect.poll(() => content.evaluate(el => el === document.activeElement)).toBe(false);
    await page.waitForSelector(".studio.kb-open", { state: "hidden" });
  });

  it("補助バーの中括弧キーで本文にタグ候補を出せる", async () => {
    await page.evaluate(() => {
      const app = (window as any).__liminaliaStudioApp;
      const { view } = app.debug.editor;
      view.dispatch({ selection: { anchor: view.state.doc.line(2).to } });
    });
    const content = page.locator('.cm-content[contenteditable="true"]');
    await content.focus();
    await page.locator(".mb-key-tag").tap();
    await expect.poll(() => content.evaluate(el => el === document.activeElement)).toBe(true);
    await page.locator(".cm-tooltip-autocomplete .cm-completionLabel").getByText("{size", { exact: true }).waitFor();
  });
});
