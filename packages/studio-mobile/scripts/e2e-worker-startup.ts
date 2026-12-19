/** ブラウザ版の初回起動および制作中のデプロイ更新（Service Worker 切り替え）を検証するスクリプト。実行前に pnpm --filter @liminalia/studio-mobile run build が必要。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { serve } from "./serve.ts";

const dist = resolve(import.meta.dirname, "../dist");
const worker = readFileSync(resolve(dist, "sw.js"), "utf8");
const olderWorker = worker.replace(/liminalia-mobile-[a-f0-9]{12}/, "liminalia-mobile-previous-test")
  .replaceAll("Liminalia Studio</title>", "Previous Studio</title>");
assert.notEqual(olderWorker, worker);
const origin = "http://localhost:4199";
let servingUpdate = false;
let currentWorkerRequest = false;
const requestedChunks = new Set<string>();
const server = await serve(4199, (path) => {
  if (path === resolve(dist, "sw.js")) {
    if (!servingUpdate) return olderWorker;
    currentWorkerRequest = true;
  }
  if (servingUpdate && path.startsWith(resolve(dist, "m") + "/") && /\.(?:js|css)$/.test(path)) requestedChunks.add(path);
  // 新旧デプロイのアセットが混在した状態を再現する。Service Worker は自身のビルドに固定された HTML とプリキャッシュ一覧を使用する
  if (path === resolve(dist, "precache.json")) return "[]";
  if (path === resolve(dist, "studio.html")) return "<title>Wrong release</title>";
});
const browser = await chromium.launch({
  executablePath: process.env.LIMINALIA_CHROME ?? findChromium() ?? undefined,
  ...(process.env.LIMINALIA_CHROME ? { headless: true, args: ["--headless=new"] } : {}),
});

try {
  const stalledContext = await browser.newContext({ locale: "ja-JP" });
  const stalled = await stalledContext.newPage();
  await stalled.addInitScript(`
    Object.defineProperty(navigator.serviceWorker, "register", { value: () => new Promise(() => {}) });
    const schedule = window.setTimeout.bind(window);
    window.setTimeout = (run, delay, ...args) => schedule(run, delay === 20000 ? 100 : delay, ...args);
  `);
  let stalledNavigations = 0;
  stalled.on("framenavigated", (frame) => { if (frame === stalled.mainFrame()) stalledNavigations++; });
  await stalled.goto(origin + "/app/");
  await stalled.getByRole("heading", { name: "Studio を開けませんでした" }).waitFor({ timeout: 6000 });
  assert.equal(stalledNavigations, 1);
  await stalledContext.close();
  console.log("Worker の起動が止まっても、画面を自動で読み直さず再試行を案内する");

  const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1280, height: 800 } });
  await context.addInitScript(`window.showDirectoryPicker = () => navigator.storage.getDirectory().then((root) => root.getDirectoryHandle("startup", { create: true }));`);
  const page = await context.newPage();
  await page.goto(origin + "/app/");
  await page.getByRole("button", { name: "PC のフォルダを開く" }).waitFor();
  const stale = await context.newPage();
  await stale.addInitScript(`
    const original = window.fetch.bind(window);
    window.fetch = (path, init) => path === "/__mobile/session"
      ? Promise.resolve(Response.json({ folder: "stale", waitingFolder: null, skippedPlugins: [] }))
      : original(path, init);
  `);
  let openingAttempts = 0;
  stale.on("request", (request) => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === "/__liminalia/studio") openingAttempts++;
  });
  await stale.goto(origin + "/app/");
  await stale.waitForURL("**/app/?choose=1");
  await stale.getByRole("heading", { name: "プロジェクトを開く" }).waitFor();
  assert.equal(openingAttempts, 1);
  await stale.close();
  console.log("古いセッションから制作画面に入れないときは、選択画面で止まる");

  await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("startup", { create: true });
    const scenario = await root.getDirectoryHandle("scenario", { create: true });
    for (const [dir, name, contents] of [
      [root, "liminalia.json", '{"id":"startup","title":"Startup","entry":"start"}'],
      [scenario, "start.lim", "# start\n更新前の本文です。\n"],
    ] as const) {
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(contents);
      await writable.close();
    }
  });
  await page.getByRole("button", { name: "PC のフォルダを開く" }).click();
  await page.locator(".topbar").waitFor();
  assert.equal(await page.title(), "Previous Studio");
  await page.locator("dialog[open]").getByRole("button", { name: "閉じる", exact: true }).first().click({ timeout: 3000 }).catch((error: unknown) => {
    if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
  });
  const before = await page.evaluate(() => performance.timeOrigin);
  servingUpdate = true;
  await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update(); });
  const notice = page.locator(".studio-update-notice");
  await notice.waitFor({ timeout: 20_000 });
  assert.equal(await page.evaluate(() => performance.timeOrigin), before);
  assert(currentWorkerRequest);
  assert.deepEqual([...requestedChunks], []);
  console.log("編集中のタブを開いたまま新しい Worker を有効にし、同じハッシュの部品を再利用する");

  await page.locator(".script-tools .segmented button").nth(1).click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type("\n更新の直前に書いた行");
  await notice.getByRole("button", { name: "保存して再読み込み" }).click();
  await page.waitForFunction((start) => performance.timeOrigin !== start, before);
  await page.locator(".topbar").waitFor();
  assert.equal(await page.title(), "Liminalia Studio");
  assert(await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("startup");
    const scenario = await root.getDirectoryHandle("scenario");
    return (await (await (await scenario.getFileHandle("start.lim")).getFile()).text()).includes("更新の直前に書いた行");
  }));
  assert.equal(await notice.count(), 0);
  console.log("再読み込みを選んだときだけ、編集中の台本を保存して新しい画面に移る");
  await context.setOffline(true);
  await page.reload();
  await page.locator(".topbar").waitFor();
  console.log("オフラインでも有効になった版で作品を開き直せる");
} finally {
  await browser.close();
  server.close();
}
