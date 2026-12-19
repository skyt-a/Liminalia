import { fork } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { expect, it } from "vitest";
import { findChromium } from "@liminalia/studio/browser";
import { selectLanAddress } from "../src/engine/lan.ts";
import type { EngineMessage } from "../src/shared/engine-protocol.ts";

const enabled = process.env.LIMINALIA_E2E_BROWSER && selectLanAddress(networkInterfaces(), process.platform, undefined, true);

it.skipIf(!enabled)("Studio の共有リンクからスマホと PC が本編を別々に進められ、停止すると接続を閉じる", async () => {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-lan-play-test-"));
  const root = join(dir, "game");
  cpSync(resolve(import.meta.dirname, "../../../templates/default"), root, { recursive: true });
  const config = join(root, "liminalia.json");
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), titleScreen: false }));
  writeFileSync(join(root, "scenario/start.lim"), "@bg hill_morning.webp time=0ms\n最初のページ。\n次のページ。\n@stop\n");
  const child = fork(resolve(import.meta.dirname, "../src/engine/entry.mjs"), ["serve", root, join(dir, "cache")], {
    execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"], env: { ...process.env, LIMINALIA_AGENT_STORE: join(dir, "agents") },
  });
  let log = "";
  child.stderr!.on("data", bytes => { log = (log + String(bytes)).slice(-1500); });
  const exited = once(child, "exit");
  let browser: Browser | undefined;
  try {
    const local = await new Promise<string>((done, fail) => {
      child.on("message", (m: EngineMessage) => { if (m.type === "ready") done(m.url); if (m.type === "error") fail(Error(m.error.message)); });
      child.once("exit", () => fail(Error(log || "Studio ended")));
    });
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
    const host = await browser.newPage({ locale: "ja-JP" });
    await host.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
    await host.goto(`${local}/__liminalia/studio?desktop=1`);
    const openDialog = async () => {
      await host.locator(".topbar-more").click();
      await host.getByText("LANでテストプレイ…", { exact: true }).click();
    };
    await openDialog();
    const dialog = host.getByRole("dialog", { name: "LANでテストプレイ" });
    await dialog.getByRole("button", { name: "共有を開始" }).click();
    await dialog.getByRole("checkbox", { name: "信頼できるネットワークで使用します" }).check();
    await dialog.getByRole("button", { name: "暗号化せずに開始" }).click();
    await dialog.locator(".lan-url").waitFor({ timeout: 60_000 });
    const link = await dialog.locator(".lan-url").inputValue();
    expect(await dialog.locator(".lan-qr-code").getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    const origin = new URL(link).origin;
    expect((await fetch(origin)).status).toBe(403);
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await openDialog();
    expect(await dialog.locator(".lan-url").inputValue()).toBe(link);

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const pc = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    for (const page of [phone, pc]) {
      await page.goto(link);
      if (page === phone) {
        await phone.locator(".lm-rotate.is-cover").waitFor();
        await phone.setViewportSize({ width: 844, height: 390 });
      }
      await page.locator(".layer.start").click({ timeout: 20_000 });
      await expect.poll(() => page.locator(".message .text").textContent()).toContain("最初のページ。");
      expect(await page.locator(".background img").last().evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    }
    await phone.locator(".stage").tap({ position: { x: 20, y: 20 } });
    await expect.poll(() => phone.locator(".message .text").textContent()).toContain("次のページ。");
    expect(await pc.locator(".message .text").textContent()).toContain("最初のページ。");
    expect((await pc.request.get(origin + "/__liminalia/studio/api/project")).status()).toBe(404);
    expect((await pc.request.get(origin + "/@vite/client")).status()).toBe(404);
    expect((await pc.request.post(origin + "/__lan/control?action=start")).status()).toBe(405);
    const asset = origin + "/assets/backgrounds/hill_morning.webp";
    const range = await pc.request.get(asset, { headers: { Range: "bytes=0-15" } });
    expect(range.status()).toBe(206);
    expect((await range.body()).length).toBe(16);
    await dialog.getByRole("button", { name: "共有を停止" }).click();
    await dialog.getByText("共有を停止しました。").waitFor();
    await expect(fetch(asset)).rejects.toThrow();
  } finally {
    await browser?.close();
    if (child.connected) child.send({ type: "stop" });
    const timer = setTimeout(() => child.kill(), 8000);
    await exited;
    clearTimeout(timer);
    rmSync(dir, { recursive: true, force: true });
  }
}, 100_000);
