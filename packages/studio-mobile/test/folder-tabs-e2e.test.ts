import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { e2e } from "../../web/test/e2e/harness.ts";
import { folderBrowsers } from "./folder-e2e-setup.ts";
import { serve } from "../scripts/serve.ts";

const port = 4316;
const initial = "# start\n共通の本文です。\n";
const choose = "PC のフォルダを開く";

async function prepare(page: Page, name: string, id: string): Promise<void> {
  await page.addInitScript(`
    localStorage.setItem("liminalia.studio.tourDone", "1");
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(${JSON.stringify(name)});
  `);
  await page.goto(`http://localhost:${port}/app/?choose=1`);
  await page.getByRole("button", { name: choose }).waitFor();
  await page.evaluate(async ({ name, id, text }) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
    const scripts = await root.getDirectoryHandle("scenario", { create: true });
    for (const [dir, path, content] of [
      [root, "liminalia.json", JSON.stringify({ id, title: "Test", entry: "start" })],
      [scripts, "start.lim", text],
    ] as const) {
      const writer = await (await dir.getFileHandle(path, { create: true })).createWritable();
      await writer.write(content);
      await writer.close();
    }
  }, { name, id, text: initial });
}

const contents = (page: Page, name: string) => page.evaluate(async (name) => {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
  const scripts = await root.getDirectoryHandle("scenario");
  return (await (await scripts.getFileHandle("start.lim")).getFile()).text();
}, name);

async function open(page: Page): Promise<void> {
  await page.getByRole("button", { name: choose }).click();
  await page.locator(".cm-content").first().waitFor();
}

describe.skipIf(!e2e)("ブラウザ版の別タブへの切替", { timeout: 120_000 }, () => {
  let server: Server;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    server = await serve(port);
    list = await folderBrowsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    server?.close();
  });

  it("実ファイルに書けない間は VFS の成功を返さず、書き直せたら原稿の控えを消す", async () => {
    const context = await list[0]!.browser.newContext({ locale: "ja-JP", viewport: { width: 1280, height: 800 } });
    try {
      const page = await context.newPage();
      await prepare(page, "retry", "retry");
      await open(page);
      // テスト専用 OPFS の原稿だけを書き込み不能にする。控えの保存先には触れない。
      const sw = context.serviceWorkers()[0]!;
      await sw.evaluate(() => {
        const create = FileSystemFileHandle.prototype.createWritable;
        FileSystemFileHandle.prototype.createWritable = async function (options) {
          if (this.name === "start.lim") throw new DOMException("disk", "NoModificationAllowedError");
          return create.call(this, options);
        };
        self.addEventListener("message", (event) => {
          if (event.data === "writable") FileSystemFileHandle.prototype.createWritable = create;
        });
      });
      const backup = () => page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith("liminalia.studio.folder-unsaved:"))?.[1] ?? "");
      const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/file"));
      await page.locator(".cm-content").first().click();
      await page.keyboard.insertText("書きかけの本文");
      expect((await saved).status()).toBe(507);
      expect(await contents(page, "retry")).toBe(initial);
      expect(await page.evaluate(async () => (await fetch("/__liminalia/studio/api/file?file=start")).status)).toBe(507);
      await expect.poll(backup).toContain("書きかけの本文");
      await page.evaluate(() => navigator.serviceWorker.controller!.postMessage("writable"));
      await expect.poll(() => contents(page, "retry"), { timeout: 15_000 }).toContain("書きかけの本文");
      await expect.poll(backup, { timeout: 15_000 }).toBe("");
    } finally {
      await context.close();
    }
  });

  it("前のタブで保留された通常の保存は別のフォルダに書かず、編集を画面に残す", async () => {
    const context = await list[0]!.browser.newContext({ locale: "ja-JP", viewport: { width: 1280, height: 800 } });
    try {
      const old = await context.newPage();
      // 通常の自動保存の送信だけを切替後まで待たせる。本文・ヘッダーは変えない。
      await old.addInitScript(`
        const send = window.fetch.bind(window);
        window.fetch = async (url, init) => {
          if (init?.method === "PUT" && String(url).endsWith("/api/file") && !window.heldSave) {
            window.heldSave = true;
            await new Promise(resolve => window.addEventListener("resume-save", resolve, { once: true }));
          }
          return send(url, init);
        };
      `);
      await prepare(old, "first", "project-a");
      await open(old);
      const next = await context.newPage();
      await prepare(next, "second", "project-a");
      await old.bringToFront();
      await old.locator(".cm-content").first().click();
      await old.keyboard.insertText("前のタブの下書き");
      await old.waitForFunction(() => (window as Window & { heldSave?: boolean }).heldSave === true);
      await open(next);
      const notice = old.locator(".studio-update-notice");
      await expect.poll(() => notice.textContent(), { timeout: 15_000 }).toContain("未保存");
      expect(await notice.getByRole("button", { name: /保存して/ }).count()).toBe(0);
      const response = old.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/file"));
      await old.evaluate(() => { window.dispatchEvent(new Event("resume-save")); });
      expect((await response).status()).toBe(412);
      expect(await contents(next, "first")).toBe(initial);
      expect(await contents(next, "second")).toBe(initial);
      // 同じ作品 ID、ファイル名、本文でも他のフォルダには自動復元しない。控えは入口から手で回収できる。
      const picker = await context.newPage();
      await picker.goto(`http://localhost:${port}/app/?choose=1`);
      await picker.getByRole("button", { name: "未保存の原稿を確認" }).click();
      const saved = picker.getByRole("textbox", { name: "控えの本文" });
      expect(await saved.inputValue()).toContain("前のタブの下書き");
      expect(await saved.isEditable()).toBe(false);
      await picker.close();
      await next.bringToFront();
      await next.reload();
      await next.locator(".cm-content").first().waitFor();
      expect(await next.locator(".cm-content").first().innerText()).not.toContain("前のタブの下書き");
      await next.locator(".cm-content").first().click();
      await next.keyboard.insertText("次のタブの本文");
      await expect.poll(() => contents(next, "second"), { timeout: 15_000 }).toContain("次のタブの本文");
      const draft = await old.locator(".cm-content").first().innerText();
      expect(draft).toContain("前のタブの下書き");
      expect(draft).not.toContain("次のタブの本文");
      expect(await contents(next, "second")).not.toContain("前のタブの下書き");
    } finally {
      await context.close();
    }
  });

  it("Chrome を閉じて開き直しても別フォルダに原稿を自動復元せず、手動で回収できる", async () => {
    const profile = mkdtempSync(join(tmpdir(), "liminalia-draft-restart-"));
    const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const executablePath = process.env.LIMINALIA_CHROME ?? process.env.LIMINALIA_CHROMIUM
      ?? (process.platform === "darwin" && existsSync(chrome) ? chrome : findChromium()!);
    const launch = () => chromium.launchPersistentContext(profile, {
      executablePath, args: ["--mute-audio"], locale: "ja-JP", viewport: { width: 1280, height: 800 },
    });
    const draft = "再起動後も探せる原稿";
    const checkRecovery = async (page: Page) => {
      await page.goto(`http://localhost:${port}/app/?choose=1`);
      await page.getByRole("button", { name: "未保存の原稿を確認" }).click();
      const saved = page.getByRole("textbox", { name: "控えの本文" });
      expect(await saved.inputValue()).toContain(draft);
      expect(await saved.isEditable()).toBe(false);
    };
    try {
      const before = await launch();
      try {
        const old = await before.newPage();
        // 通常の自動保存をフォルダ切替まで待たせて、未保存の原稿を作る。
        await old.addInitScript(`
          const send = window.fetch.bind(window);
          window.fetch = async (url, init) => {
            if (init?.method === "PUT" && String(url).endsWith("/api/file")) {
              window.heldSave = true;
              await new Promise(resolve => window.addEventListener("resume-save", resolve, { once: true }));
            }
            return send(url, init);
          };
        `);
        await prepare(old, "restart-first", "same-id");
        await open(old);
        const next = await before.newPage();
        await prepare(next, "restart-second", "same-id");
        await old.bringToFront();
        await old.locator(".cm-content").first().click();
        await old.keyboard.insertText(draft);
        await old.waitForFunction(() => (window as Window & { heldSave?: boolean }).heldSave === true);
        await open(next);
        await expect.poll(() => old.locator(".studio-update-notice").textContent()).toContain("未保存");
        const response = old.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/file"));
        await old.evaluate(() => { window.dispatchEvent(new Event("resume-save")); });
        expect((await response).status()).toBe(412);
        await checkRecovery(await before.newPage());
      } finally {
        await before.close();
      }
      const after = await launch();
      try {
        const page = await after.newPage();
        await page.goto(`http://localhost:${port}/app/`);
        await page.locator(".cm-content").first().waitFor();
        expect(await page.locator(".cm-content").first().innerText()).not.toContain(draft);
        expect(await contents(page, "restart-second")).toBe(initial);
        expect(await contents(page, "restart-first")).toBe(initial);
        await checkRecovery(await after.newPage());
      } finally {
        await after.close();
      }
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});
