import { expect, it } from "vitest";
import { e2e } from "../../web/test/e2e/harness.ts";
import { SAVE_DELAY } from "../../studio/src/client/sync.ts";
import type { Studio } from "../../studio/src/client/app.ts";
import { serve } from "../scripts/serve.ts";
import { folderBrowsers, openTestFolder } from "./folder-e2e-setup.ts";

it.skipIf(!e2e)("スマホ幅で変換中の日本語を保存せず、確定した本文を再起動しても表示する", async () => {
  const server = await serve(0);
  const list = await folderBrowsers();
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const context = await list[0]!.browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ja-JP" });
    const page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
    const original = "　朝。\n@stop\n";
    await openTestFolder(page, address.port, { "scenario/start.lim": original });
    const text = () => page.evaluate(() => (window as typeof window & { __liminaliaStudioApp?: Studio }).__liminaliaStudioApp?.editor?.text());
    const disk = () => page.evaluate(async () => {
      const handle = await (await navigator.storage.getDirectory()).getDirectoryHandle("novel");
      const file = await (await handle.getDirectoryHandle("scenario")).getFileHandle("start.lim");
      return (await file.getFile()).text();
    });
    await expect.poll(text, { timeout: 20000 }).toBe(original);
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().endsWith("/api/file")) writes.push(r.postDataJSON().text);
    });
    await page.locator(".cm-line", { hasText: "朝。" }).first().tap();
    await page.keyboard.press("End");
    const cdp = await context.newCDPSession(page);
    for (const value of ["あ", "あさ", "あさひ"]) {
      await cdp.send("Input.imeSetComposition", { text: value, selectionStart: value.length, selectionEnd: value.length });
    }
    await expect.poll(text).toContain("朝。あさひ");
    await page.waitForTimeout(SAVE_DELAY + 350);
    expect(writes).toEqual([]);
    expect(await disk()).toBe(original);
    await cdp.send("Input.insertText", { text: "朝日" });
    const saved = original.replace("朝。", "朝。朝日");
    await expect.poll(disk, { timeout: 15000 }).toBe(saved);
    expect(writes).toEqual([saved]);
    await page.reload();
    await expect.poll(text, { timeout: 20000 }).toBe(saved);
    await context.close();
  } finally {
    await Promise.all(list.map((b) => b.browser.close()));
    server.close();
  }
}, 90000);
