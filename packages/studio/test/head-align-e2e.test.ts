import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";

/**
 * 立ち絵サイズ揃えダイアログにおける保存済み測定点（.liminalia/shared.json の heads）と画像差し替え検知の E2E テスト。
 * 測定点は画像パスをキーに保存されるため、同一パスかつ同一解像度のまま別内容の画像に差し替えられた場合は、旧測定点を「確認済み」として扱わないことを Chromium 上で検証する。
 */

const ROOT = resolve(import.meta.dirname, "../../..");
const TEMPLATE = join(ROOT, "templates/default");
const LIM = join(ROOT, "packages/cli/bin/lim.mjs");

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("頭の大きさを揃える画面の覚えた測定点（lim studio）", { timeout: 300_000 }, () => {
  let dir: string;
  let server: ChildProcess;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  const showView = (id: string) => page.evaluate((v) => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView(v), id);
  const heads = () => {
    const path = join(dir, ".liminalia", "shared.json");
    return existsSync(path) ? ((JSON.parse(readFileSync(path, "utf8")) as { heads?: Record<string, { imageHash?: string }> }).heads ?? {}) : {};
  };
  /** アカリのサイズ揃えダイアログを開き、各立ち絵画像の「確認済み」状態マップを返す。 */
  async function openHead(): Promise<Record<string, boolean>> {
    await showView("cast");
    const cast = page.locator('.view-surface[data-view="cast"]');
    await cast.locator(".chars-list").getByText("アカリ", { exact: true }).first().click();
    await cast.getByRole("button", { name: "頭の大きさを揃える" }).first().click();
    const cards = page.locator(".dialog.head .head-card");
    await cards.first().waitFor({ timeout: 20_000 });
    await expect.poll(() => cards.count()).toBe(3);
    const out: Record<string, boolean> = {};
    for (const card of await cards.all()) out[(await card.locator(".head-name").textContent())!] = await card.locator(".head-badge.on").isVisible();
    return out;
  }

  /** ダイアログが開いていればキャンセルで閉じる（「揃える」実行後は自動で閉じている）。 */
  async function closeHead(): Promise<void> {
    const cancel = page.locator(".dialog.head").getByRole("button", { name: "キャンセル" });
    if (await cancel.isVisible()) await cancel.click();
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-head-align-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    server = spawn(process.execPath, [LIM, "studio", dir, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
    const url = await new Promise<string>((resolve, reject) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const m = /Studio: (\S+)/.exec(out);
        if (m) resolve(m[1]!);
      });
      server.on("exit", (code) => reject(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
    await context.addInitScript('localStorage.setItem("liminalia.studio.tourDone", "1")');
    page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForSelector(".cm-content", { state: "attached" });
    await page.waitForTimeout(1500);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    server?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("確かめた測定点は絵の中身の印と一緒に覚え、開き直すと確認済み。同じパス、同じ大きさの違う絵に差し替えると確認済みでなくなる", async () => {
    expect(Object.values(await openHead())).toEqual([false, false, false]);
    await page.getByRole("button", { name: "すべて確定" }).click();
    await page.locator(".dialog.head .primary").click();
    await expect.poll(() => Object.keys(heads()).sort()).toEqual(["akari/normal.webp", "akari/smile.webp", "akari/surprised.webp"]);
    for (const mark of Object.values(heads())) expect(mark.imageHash).toMatch(/^sha256-[0-9a-f]{64}$/);
    await closeHead();
    expect(await openHead()).toEqual({ "akari/normal.webp": true, "akari/smile.webp": true, "akari/surprised.webp": true });
    await closeHead();
    // 外部で同一ファイル名かつ同一解像度（600×900）の別画像に上書き差し替えを行う
    copyFileSync(join(dir, "assets/characters/akari/smile.webp"), join(dir, "assets/characters/akari/surprised.webp"));
    expect(await openHead()).toEqual({ "akari/normal.webp": true, "akari/smile.webp": true, "akari/surprised.webp": false });
    await closeHead();
    expect(errors).toEqual([]);
  });
});
