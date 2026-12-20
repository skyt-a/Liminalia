import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { Browser } from "playwright-core";
import { e2e } from "../../web/test/e2e/harness.ts";
import { serve } from "../scripts/serve.ts";
import { folderBrowsers, openTestFolder } from "./folder-e2e-setup.ts";

describe.skipIf(!e2e)("ブラウザ版のサンプル", { timeout: 90_000 }, () => {
  let server: Server;
  let list: { name: string; browser: Browser }[];
  const port = 4397;
  const entry = `http://localhost:${port}/app/`;
  beforeAll(async () => {
    server = await serve(port);
    list = await folderBrowsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    server?.close();
  });

  it("フォルダ選択なしで編集とプレビューができ、表紙から開き直しても変更が残る", async () => {
    const context = await list[0]!.browser.newContext({ locale: "ja-JP" });
    try {
      const page = await context.newPage();
      await page.addInitScript(() => {
        localStorage.setItem("liminalia.studio.tourDone", "1");
        Object.defineProperty(window, "showDirectoryPicker", { value: undefined });
      });
      await page.goto(entry);
      await page.getByRole("button", { name: "サンプルで試す" }).click();
      await page.locator(".error, .topbar").first().waitFor();
      expect(await page.locator(".error").allTextContents()).toEqual([]);
      await page.frameLocator(".stage-frame").locator("#viewport").waitFor();
      await page.locator(".cm-content").click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("Meta+ArrowUp");
      await page.keyboard.insertText("// サンプルを編集\n");
      const read = () => page.evaluate(async () => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("星を待つ丘");
        const dir = await root.getDirectoryHandle("scenario");
        return (await (await dir.getFileHandle("start.lim")).getFile()).text();
      });
      await expect.poll(read, { timeout: 10000 }).toContain("サンプルを編集");
      const client = await context.newCDPSession(page);
      await client.send("ServiceWorker.enable");
      await client.send("ServiceWorker.stopAllWorkers");
      await page.reload();
      await page.locator(".topbar").waitFor();
      await page.goto(entry);
      await context.setOffline(true);
      await page.getByRole("button", { name: "「星を待つ丘」を開く" }).click();
      await page.locator(".topbar").waitFor();
      expect(await read()).toContain("サンプルを編集");
    } finally {
      await context.close();
    }
  });

  it("サンプルをダウンロードでき、初回のプレビューとテストプレイは消音で始まる", async () => {
    const context = await list[0]!.browser.newContext({ locale: "ja-JP" });
    try {
      const page = await context.newPage();
      await page.goto(entry);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("link", { name: /サンプルプロジェクトをダウンロード/ }).click(),
      ]);
      expect(download.suggestedFilename()).toBe("liminalia-sample-ja.zip");
      expect(await download.failure()).toBeNull();
      await page.getByRole("button", { name: "サンプルで試す" }).click();
      const mute = page.locator(".stage-mute");
      await mute.waitFor();
      const muted = () => page.frameLocator(".stage-frame").locator("body").evaluate(() => window.__liminalia?.host.audio.isMuted);
      expect(await mute.getAttribute("aria-pressed")).toBe("true");
      await expect.poll(muted, { timeout: 15000 }).toBe(true);
      await mute.click();
      await expect.poll(muted).toBe(false);
      await page.reload();
      await mute.waitFor();
      expect(await mute.getAttribute("aria-pressed")).toBe("false");
      const [game] = await Promise.all([page.waitForEvent("popup"), page.locator(".topbar-play").click()]);
      await expect.poll(() => game.evaluate(() => window.__liminalia?.host.audio.volume.muted), { timeout: 15000 }).toBe(true);
    } finally {
      await context.close();
    }
  });

  it("キャラクター画面で OS のフォルダを開く操作を出さず、素材選択と設定保存ができる", async () => {
    const context = await list[0]!.browser.newContext({ locale: "ja-JP" });
    try {
      const page = await context.newPage();
      await page.goto(entry);
      await page.getByRole("button", { name: "サンプルで試す" }).click();
      const cast = page.locator('.rail button[aria-label="キャラクター"]');
      await cast.click();
      const pick = page.locator(".chars-variant-pick");
      await pick.waitFor();
      expect(await page.getByRole("button", { name: "フォルダを開く", exact: true }).count()).toBe(0);
      await pick.click();
      await page.locator(".pick-dialog .pick-tile").first().waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".chars-hero-row .chars-swatch").fill("#123456");
      await expect.poll(() => page.evaluate(async () => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("星を待つ丘");
        const file = await (await root.getFileHandle("cast.json")).getFile();
        return JSON.parse(await file.text()).cast.アカリ.color;
      }), { timeout: 10000 }).toBe("#123456");
      await page.reload();
      await cast.click();
      expect(await page.locator(".chars-hero-row .chars-swatch").inputValue()).toBe("#123456");
    } finally {
      await context.close();
    }
  });

  it("スマホの「その他」でプロジェクト名の下から作品選択に戻れる", async () => {
    const context = await list[0]!.browser.newContext({ locale: "en-US", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      const page = await context.newPage();
      await page.goto(entry);
      await page.getByRole("button", { name: "Try the sample" }).tap();
      await page.locator(".mb-tab").filter({ hasText: "More" }).tap();
      await page.locator(".mb-sheet").getByRole("button", { name: "Open another project" }).tap();
      await page.getByRole("button", { name: "Try the sample" }).waitFor();
    } finally {
      await context.close();
    }
  });

  it("作品名から設定を開けて、切り替え時はサンプルを保存し前回のフォルダに戻れる", async () => {
    const context = await list[0]!.browser.newContext({ locale: "ja-JP" });
    try {
      const page = await context.newPage();
      await openTestFolder(page, port);
      const title = page.locator(".topbar .proj");
      const change = page.getByRole("menuitem", { name: "別のプロジェクトを開く" });
      await title.click();
      await page.getByRole("menuitem", { name: "プロジェクト設定" }).click();
      await page.getByRole("heading", { name: "プロジェクト設定" }).waitFor();
      await title.click();
      await change.click();
      await page.getByRole("button", { name: "サンプルで試す" }).click();
      await page.locator(".cm-content").click();
      await page.keyboard.insertText("切替前の編集");
      await title.click();
      await change.click();
      await page.getByRole("button", { name: "フォルダ「novel」を開き直す" }).click();
      await page.locator(".topbar").waitFor();
      expect(await page.evaluate(async () => (await fetch("/__mobile/session")).json())).toMatchObject({ folder: "novel", sample: false });
      const [sample, own] = await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        return Promise.all(["星を待つ丘", "novel"].map(async (name) => {
          const dir = await (await root.getDirectoryHandle(name)).getDirectoryHandle("scenario");
          return (await (await dir.getFileHandle("start.lim")).getFile()).text();
        }));
      });
      expect(sample).toContain("切替前の編集");
      expect(own).not.toContain("切替前の編集");
    } finally {
      await context.close();
    }
  });
});
