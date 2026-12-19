import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/** コンフィグ画面のウィンドウサイズ切り替え・確認ダイアログ省略・マウスカーソル自動非表示・色覚補正・UD フォント選択を実ブラウザで検証する。 */

describe.skipIf(!e2e)("コンフィグの画面まわり（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({ scenario: { a: "@window show\nはじまり。\nつぎ。\n" }, config: { entry: "a" } });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("デスクトップ版ではウィンドウの大きさを選べ、確認を省け、動かさないカーソルを隠す", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      // デスクトップ版ブリッジ API のうちウィンドウサイズ変更のみをモックする（画面解像度は 1920×1080 と仮定）
      await p.addInitScript(() => {
        Object.defineProperty(window.screen, "availWidth", { get: () => 1920 });
        Object.defineProperty(window.screen, "availHeight", { get: () => 1080 });
        (window as unknown as { liminaliaDesktop: unknown }).liminaliaDesktop = { platform: "test", setWindowScale: (k: number) => ((window as unknown as { __scales: number[] }).__scales ??= []).push(k) };
      });
      await p.goto(`${project.url}?autostart=1&start=a`);
      await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("はじまり")`);
      await p.evaluate("window.__liminalia.system.openConfig()");
      await p.locator(".lm-tab", { hasText: "画面" }).click();
      const row = p.locator(".lm-config-row", { hasText: "ウィンドウの大きさ" });
      // 1920×1080 の画面領域にウィンドウ枠ごと収まる解像度候補のみ表示される（1920×1080 や 2560×1440 は除外）
      expect(await row.locator(".lm-toggle").allTextContents(), name).toEqual(["標準", "640×360", "960×540", "1280×720", "1600×900"]);
      await row.locator(".lm-toggle", { hasText: "1600×900" }).click();
      expect(await p.evaluate("window.__scales"), name).toEqual([1.25]);
      // 「確認のメッセージ」をオフにすると、タイトルへ戻る際に確認ダイアログを出さず即座に遷移する
      await p.locator(".lm-config-row", { hasText: "確認のメッセージ" }).locator(".lm-toggle", { hasText: "オフ" }).click();
      await p.locator(".lm-config-row", { hasText: "カーソルを隠す" }).locator(".lm-toggle", { hasText: "5 秒" }).click();
      // 色覚補正フィルターがステージ全体に適用され、フォント選択肢に UD フォントが含まれる
      await p.locator(".lm-config-row", { hasText: "色覚の補正" }).locator(".lm-toggle", { hasText: "2 型" }).click();
      expect(await p.evaluate(`getComputedStyle(document.querySelector(".stage")).filter`), name).toMatch(/url\("?#lm-color-vision-deutan"?\)/);
      expect(await p.locator(".lm-config-row", { hasText: "フォント" }).locator(".lm-toggle", { hasText: "UD" }).count(), name).toBe(1);
      await p.locator(".lm-config-row", { hasText: "色覚の補正" }).locator(".lm-toggle", { hasText: "しない" }).click();
      expect(await p.evaluate(`getComputedStyle(document.querySelector(".stage")).filter`), name).toBe("none");
      await p.locator(".lm-config .lm-close").click();
      // マウス操作を 5 秒間止めるとカーソル非表示クラスが付与され、動かすと解除される
      await p.mouse.move(400, 300);
      await p.waitForTimeout(5300);
      expect(await p.evaluate(`document.querySelector(".stage").classList.contains("lm-cursor-idle")`), name).toBe(true);
      await p.mouse.move(420, 320);
      expect(await p.evaluate(`document.querySelector(".stage").classList.contains("lm-cursor-idle")`), name).toBe(false);
      await p.evaluate("window.__liminalia.system.act('title')");
      await p.waitForSelector(".lm-title");
      expect(await p.locator(".lm-dialog").count(), name).toBe(0);
      await p.close();
    }
  });
});
