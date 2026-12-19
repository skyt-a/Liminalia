import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Server } from "node:http";
import type { Browser } from "playwright-core";
import { e2e } from "../../web/test/e2e/harness.ts";
import { folderBrowsers, openTestFolder } from "./folder-e2e-setup.ts";
import { serve } from "../scripts/serve.ts";

/**
 * モバイル / ブラウザ版のボイス画面で「番号を固定」（POST /voice-lock）を実行した際、voice-lock.json の更新が VFS の書き込み通知経由で
 * 開発サーバーのファイル監視ハンドラへ伝わり、Studio 側の到達状態再計算（variables-changed）が発火することを検証する E2E テスト
 * （ブラウザ版には chokidar がなく Service Worker 内の VFS リスナーが代替するため）。
 */
describe.skipIf(!e2e)("スマホ版の番号を固定と現在地", { timeout: 180_000 }, () => {
  let server: Server;
  let list: { name: string; browser: Browser }[];
  const port = 4303;
  beforeAll(async () => {
    server = await serve(port);
    list = await folderBrowsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    server?.close();
  });

  it("番号を固定したら、制作画面に現在地を作り直させ、制作画面は現在地を取り直す", async () => {
    const context = await list[0]!.browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "allow", locale: "ja-JP" });
    const page = await context.newPage();
    await page.addInitScript(() => {
      localStorage.setItem("liminalia.studio.tourDone", "1");
      // Service Worker から Studio 画面へ送信される BroadcastChannel（HOT_CHANNEL）イベントを記録する
      const seen: unknown[] = [];
      (window as unknown as { __hot: unknown[] }).__hot = seen;
      new BroadcastChannel("liminalia-hot").addEventListener("message", (e) => seen.push(e.data));
    });
    await openTestFolder(page, port, { "scenario/start.lim": `@voice-auto アカリ pattern="akari/{n:3}.ogg"\n` + readFileSync(resolve(import.meta.dirname, "../../../templates/default/scenario/start.lim"), "utf8") });
    // 初回診断チェックが完了するまで待機する（プロジェクトのロード完了確認）
    await expect.poll(() => page.locator(".ed-problems").textContent(), { timeout: 30_000 }).toMatch(/\d|問題なし/);

    const sweeps: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/__liminalia/studio/api/sweep") sweeps.push(r.url());
    });
    const studioEvents = () => page.evaluate(() => (window as unknown as { __hot: { event?: string; data?: { type?: string } }[] }).__hot.filter((m) => m.event === "liminalia:studio").map((m) => m.data?.type ?? ""));
    const before = await studioEvents();
    const lock = await page.evaluate(async () => {
      const r = await fetch("/__liminalia/studio/api/voice-lock", { method: "POST", headers: { "Content-Type": "application/json", "X-Liminalia": "1" }, body: "{}" });
      return { status: r.status, body: (await r.json()) as { speakers?: string[]; total?: number } };
    });
    expect(lock.status).toBe(200);
    expect(lock.body.speakers).toEqual(["アカリ"]);
    expect(lock.body.total).toBeGreaterThan(0);
    await expect.poll(async () => (await studioEvents()).slice(before.length), { timeout: 15_000 }).toContain("variables-changed");
    await expect.poll(() => sweeps.length, { timeout: 15_000 }).toBeGreaterThan(0);
    await context.close();
  });
});
