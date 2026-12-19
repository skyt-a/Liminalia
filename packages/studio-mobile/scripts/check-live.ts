/**
 * デプロイ済み URL を実機の Chrome で開いてスモークテストを行う。フォルダ選択ダイアログは OPFS に差し替える（ブラウザ内で完結しサーバーへは送信しない）。
 *   LIMINALIA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npx tsx packages/studio-mobile/scripts/check-live.ts <URL> [スクリーンショット保存先]
 */
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { chromium } from "playwright-core";

const base = process.argv[2]!;
const shots = resolve(process.argv[3] ?? "live-shots");
mkdirSync(shots, { recursive: true });
const template = resolve(import.meta.dirname, "../../../templates/default");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
const files = walk(template).map((f) => ({ path: relative(template, f), data: readFileSync(f).toString("base64") }));
const browser = await chromium.launch({ executablePath: process.env.LIMINALIA_CHROME!, args: ["--headless=new", "--mute-audio"] });
const problems: string[] = [];
let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok" : "NG"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) failed++;
};
try {
  // デスクトップ表示での検証
  const pc = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "ja-JP" });
  await pc.addInitScript(`window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("novel", { create: true });`);
  const page = await pc.newPage();
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 400 && !/seed-saves|\/icon$/.test(r.url())) problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  await page.goto(`${base}/app/`);
  const open = page.getByRole("button", { name: "PC のフォルダを開く" });
  await open.waitFor({ timeout: 30_000 });
  await page.screenshot({ path: join(shots, "pc-entry.png") });
  await page.evaluate(async (list) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("novel", { create: true });
    for (const f of list) {
      let d = root;
      const parts = f.path.split("/");
      const name = parts.pop()!;
      for (const part of parts) d = await d.getDirectoryHandle(part, { create: true });
      const w = await (await d.getFileHandle(name, { create: true })).createWritable();
      await w.write(Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)));
      await w.close();
    }
  }, files);
  await open.click();
  await page.waitForURL("**/__liminalia/studio", { timeout: 60_000 });
  await page.locator(".topbar").waitFor({ timeout: 60_000 });
  check("制作画面が開く（3 列）", await page.locator(".desk > .right").isVisible());
  await page.getByRole("button", { name: /閉じる/ }).first().click({ timeout: 3000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
  await page.locator(".cm-line", { hasText: "坂をのぼりきった" }).first().click();
  await page.waitForTimeout(3500);
  await page.screenshot({ path: join(shots, "pc-studio.png") });
  check("舞台のプレイヤーが動く", await page.frameLocator(".stage-frame").locator("#viewport").isVisible());
  check("背景が届く", await page.evaluate(async () => (await fetch("/assets/backgrounds/hill_dusk.webp")).status === 200));
  await page.reload();
  await page.locator(".topbar").waitFor({ timeout: 30_000 });
  check("読み直しても開く（転送の扱い）", true);

  // スマートフォン画面サイズでのエントリ画面検証
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ja-JP" });
  const p2 = await phone.newPage();
  await p2.goto(`${base}/`);
  await p2.waitForURL("**/app/**", { timeout: 30_000 });
  await p2.waitForTimeout(2500);
  await p2.screenshot({ path: join(shots, "phone-entry.png") });
  check("トップから入口へ移る", p2.url().includes("/app/"), p2.url());
  // Service Worker のプリキャッシュ完了時間は回線速度に依存するため、キャッシュが揃うまで待機する（最大30秒でタイムアウト）
  const cached = await p2
    .waitForFunction(
      async () => {
        const name = (await caches.keys()).find((n) => n.startsWith("liminalia-mobile-"));
        if (!name) return false;
        const c = await caches.open(name);
        return !!(await c.match("/studio.html")) && !!(await c.match("/player.html"));
      },
      undefined,
      { timeout: 30_000, polling: 500 },
    )
    .then(() => true)
    .catch(() => false);
  check("オフライン用の控えが揃う", cached);
} finally {
  console.log([...new Set(problems)].slice(0, 12).join("\n"));
  await browser.close();
}
process.exit(failed > 0 ? 1 : 0);
