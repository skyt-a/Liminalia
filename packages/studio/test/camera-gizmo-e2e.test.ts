import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e } from "../../web/test/e2e/harness.ts";

const scenario = `@bg hill_dusk.webp
@chara アカリ normal at=left
@camera zoom=1.4 x=60 y=-20 time=600ms
アカリ「こんばんは。」
`;

describe.skipIf(!e2e)("@camera プレビューオーバーレイとプリセット編集", { timeout: 180_000 }, () => {
  let dir: string;
  let server: ChildProcess;
  let url: string;
  let list: { name: string; browser: Browser }[];

  beforeAll(async () => {
    list = await browsers();
    dir = mkdtempSync(join(tmpdir(), "liminalia-camera-gizmo-"));
    cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
    writeFileSync(join(dir, "scenario/start.lim"), scenario);
    server = spawn(process.execPath, [resolve(import.meta.dirname, "../../cli/bin/lim.mjs"), "studio", dir, "--port", "0"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" },
    });
    url = await new Promise<string>((done, reject) => {
      let output = "";
      server.stdout!.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const match = /Studio: (\S+)/.exec(output);
        if (match) done(match[1]!);
      });
      server.on("exit", (code) => reject(new Error(`lim studio exited: ${code}\n${output}`)));
    });
  }, 120_000);

  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    server?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("プリセット選択、枠のドラッグ編集、1回での元に戻す、仕上がり切替が動作する", async () => {
    for (const { browser } of list) {
      const page: Page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
      const consoleErrors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() !== "error") return;
        const text = msg.text();
        if (text.includes("[STRICT_READ_UNTRACKED]") && !text.includes("src/client/camera-gizmo") && !text.includes("src/client/panes/inspector")) return;
        consoleErrors.push(text);
      });
      page.on("pageerror", (err) => consoleErrors.push(err.message));
      await page.addInitScript(() => {
        localStorage.setItem("liminalia.studio.tourDone", "1");
      });
      await page.goto(url);
      await page.waitForSelector(".cm-content", { state: "attached" });
      await page.waitForFunction(() => !!(window as unknown as { __liminaliaStudioApp?: { debug?: { editor?: unknown } } }).__liminaliaStudioApp?.debug?.editor);

      // 開発サーバーの初回描画が終わる前にドラッグを始めない。
      await page.waitForFunction(() => {
        const debug = (window as unknown as { __liminaliaStudioApp: { debug: { stageShown(): unknown; stageStill(): boolean } } }).__liminaliaStudioApp.debug;
        return debug.stageShown() || debug.stageStill();
      });
      const goto = (line: number) =>
        page.evaluate((n) => (window as unknown as { __liminaliaStudioApp: { debug: { editor: { gotoLine(l: number): void } } } }).__liminaliaStudioApp.debug.editor.gotoLine(n), line);
      const scriptText = () =>
        page.evaluate(() => (window as unknown as { __liminaliaStudioApp: { debug: { editor: { text(): string } } } }).__liminaliaStudioApp.debug.editor.text());

      // 3行目の @camera へ移動すると、Inspector のプリセット・人物チップとプレビューオーバーレイが出る
      await goto(3);
      await expect.poll(() => page.locator(".inspector:not([hidden]) header .muted").textContent()).toBe("@camera");
      await expect.poll(() => page.locator(".camera-gizmo-wrap:not([hidden]) .camera-gizmo-svg").count()).toBe(1);
      await expect.poll(() => page.locator(".camera-inspector-tools .camera-chip").count()).toBeGreaterThanOrEqual(5);

      // キャラクターフォーカスチップ（アカリ）を押すと顔位置へフレーミングされる
      const akariChip = page.locator(".camera-inspector-tools .camera-chip", { hasText: "アカリ" });
      await akariChip.click();
      await expect.poll(scriptText).not.toContain("x=60");

      // アップ（1.7倍）プリセットを押す
      await page.locator(".camera-inspector-tools .camera-chip", { hasText: /^アップ$/ }).click();
      await expect.poll(scriptText).toContain("zoom=1.7");

      // プレビュー上のカメラ範囲をドラッグすると、連続移動が 1 回の編集としてコミットされる
      const beforeDrag = await scriptText();
      const hit = page.locator(".camera-gizmo-frame-hit");
      const box = await hit.boundingBox();
      expect(box).not.toBeNull();
      const startX = box!.x + box!.width / 2;
      const startY = box!.y + box!.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + 45, startY + 18, { steps: 6 });
      await page.mouse.up();
      await expect.poll(scriptText).not.toBe(beforeDrag);

      // 1 回の Undo でドラッグ前の行に戻る
      await page.locator(".cm-content").focus();
      await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await expect.poll(scriptText).toBe(beforeDrag);

      // 「仕上がり」モードへ切り替えると SVG 枠が隠れ、プレイヤー側のカメラ変形が適用される
      await page.locator(".camera-gizmo-mode", { hasText: "仕上がり" }).click();
      await expect.poll(() => page.locator(".camera-gizmo-svg").count()).toBe(0);
      const camera = page.frameLocator(".stage-frame").locator(".camera");
      await expect.poll(() => camera.evaluate((el) => (el as HTMLElement).style.transform)).toContain("scale(1.7)");

      // 本文行へ移るとオーバーレイが閉じる
      await goto(4);
      await expect.poll(() => page.locator(".camera-gizmo-wrap").count()).toBe(0);
      expect(consoleErrors).toEqual([]);
      await page.close();
    }
  });
});
