import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { openGameSection } from "./game-section.ts";

/**
 * Studio の各種 UI 操作を lim studio と Chromium で検証する E2E 回帰テスト。
 * - ゲームの設定: レイアウト編集の数値入力と画面外警告枠、エンディング名入力とプレビュー、プラグイン差し替え画面のバッジ表示
 * - キャラクター: プラグイン未導入の Live2D を選択しても cast.json を書き換えないこと、連続変更が欠落せず順次保存されること
 * Chromium が必要なため、LIMINALIA_E2E_BROWSER=1 のときのみ実行する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const LIM = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");

/** 選択肢画面のみを差し替えるテスト用プラグイン（差し替えバッジの表示を検証する）。 */
const PLUGIN = `import { defineWebPlugin } from "@liminalia/web";
export default defineWebPlugin({ name: "look",
  screens: {
    choice: (api) => {
      const el = document.createElement("div");
      for (const o of api.options) {
        const b = document.createElement("button");
        b.textContent = o.text;
        b.onclick = () => api.choose(o.index);
        el.append(b);
      }
      return el;
    },
  },
});
`;

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("制作画面の操作（lim studio）", { timeout: 240_000 }, () => {
  let dir: string;
  let server: ChildProcess;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  const showView = (id: string) => page.evaluate((v) => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView(v), id);
  const view = (id: string): Locator => page.locator(`.view-surface[data-view="${id}"]`);
  const readJson = (path: string) => JSON.parse(readFileSync(join(dir, path), "utf8")) as Record<string, unknown>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-studio-screens-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    const plugin = join(dir, "plugins", "look");
    mkdirSync(join(plugin, "src"), { recursive: true });
    writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "look", version: "0.0.0", type: "module", exports: { "./web": "./src/web.ts" } }));
    writeFileSync(join(plugin, "src", "web.ts"), PLUGIN);
    const cfg = readJson("liminalia.json");
    cfg.plugins = ["./plugins/look"];
    writeFileSync(join(dir, "liminalia.json"), `${JSON.stringify(cfg, null, 2)}\n`);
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

  describe("ゲームの設定", () => {
    const game = () => view("game");
    const frameBox = async () => (await game().locator(".game-frame").boundingBox())!;

    it("配置の編集を始めても、選んでも、プレビューの大きさは変わらず、選ぶまで空の数の欄を出さない", async () => {
      await showView("game");
      await game().locator(".game-layout-toggle").waitFor();
      await page.waitForTimeout(800);
      const before = await frameBox();
      await game().locator(".game-layout-toggle").click();
      await game().locator('.layout-box[data-kind="message"]').waitFor({ timeout: 30_000 });
      expect(await frameBox()).toEqual(before);
      expect(await game().locator(".game-layout-fields").isVisible()).toBe(false);
      await game().locator('.layout-box[data-kind="message"]').click();
      await game().locator(".game-layout-name").waitFor();
      expect(await frameBox()).toEqual(before);
    });

    it("配置の編集でメッセージウィンドウを画面の外まで引けない。数を入れて外へ出したら知らせる", async () => {
      const box = game().locator('.layout-box[data-kind="message"]');
      const b = (await box.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + 100, { steps: 5 });
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + 500, { steps: 5 });
      await page.mouse.up();
      await expect.poll(() => (readJson("liminalia.json").ui as { message?: { y?: number } } | undefined)?.message?.y, { timeout: 10_000 }).toBeTypeOf("number");
      const message = (readJson("liminalia.json").ui as { message: { y: number; height: number } }).message;
      expect(message.y + message.height).toBeLessThanOrEqual(720);
      expect(await box.evaluate((e) => e.classList.contains("is-outside"))).toBe(false);
      // 数値入力で要素を画面領域外へ移動させると、警告枠（is-outside）で通知する
      const y = game().locator('.game-layout-fields input[data-key="y"]');
      await y.fill("821");
      await y.press("Enter");
      await expect.poll(() => box.evaluate((e) => e.classList.contains("is-outside")), { timeout: 10_000 }).toBe(true);
      expect(await game().locator(".game-layout-outside").textContent()).toBe("画面の外です");
      await game().locator(".game-layout-toggle").click();
    });

    it("エンディングの名前の欄があり、エンディングの見本に効く", async () => {
      await showView("game");
      const section = await openGameSection(game(), "ending");
      await game().locator(".game-bar .seg", { hasText: "エンディング" }).click();
      const frame = page.frameLocator('.view-surface[data-view="game"] .game-frame');
      await frame.locator(".lm-ending").waitFor({ timeout: 30_000 });
      const size = section.locator('[data-field="ending.size"] input');
      await size.fill("64");
      await size.evaluate((e) => (e as HTMLElement).blur());
      await expect.poll(() => (readJson("liminalia.json").ui as { ending?: { size?: number } }).ending?.size, { timeout: 20_000 }).toBe(64);
      await expect.poll(() => frame.locator(".lm-ending-name").evaluate((e) => getComputedStyle(e).fontSize), { timeout: 20_000 }).toBe("64px");
    });

    it("章の扉と章末の欄があり、章タイトルの見本に効く", async () => {
      await showView("game");
      const section = await openGameSection(game(), "chapter");
      await game().locator(".game-bar .seg", { hasText: "章タイトル" }).click();
      const frame = page.frameLocator('.view-surface[data-view="game"] .game-frame');
      await frame.locator(".lim-chapter-title").waitFor({ timeout: 30_000 });
      const size = section.locator('[data-field="chapter.size"] input');
      await size.fill("61");
      await size.evaluate((e) => (e as HTMLElement).blur());
      await expect.poll(() => (readJson("liminalia.json").ui as { chapter?: { size?: number } }).chapter?.size, { timeout: 20_000 }).toBe(61);
      await expect.poll(() => frame.locator(".lim-chapter-title").evaluate((e) => getComputedStyle(e).fontSize), { timeout: 20_000 }).toBe("61px");
    });

    it("NVL の欄があり、NVL の見本に効く。名前を付けた見た目の行に入ると、その見た目の見本を出す", async () => {
      await showView("game");
      const section = await openGameSection(game(), "nvl");
      await game().locator(".game-bar .seg", { hasText: "NVL" }).click();
      const frame = page.frameLocator('.view-surface[data-view="game"] .game-frame');
      await frame.locator(".message.nvl").waitFor({ timeout: 30_000 });
      // NVL プレビューに 2 ページ分の段落が表示される
      await expect.poll(() => frame.locator(".message.nvl .nvl-page").count(), { timeout: 20_000 }).toBe(2);
      const size = section.locator('[data-field="nvl.size"] input');
      await size.fill("33");
      await size.evaluate((e) => (e as HTMLElement).blur());
      await expect.poll(() => (readJson("liminalia.json").ui as { nvl?: { size?: number } }).nvl?.size, { timeout: 20_000 }).toBe(33);
      await expect.poll(() => frame.locator(".message.nvl").evaluate((e) => getComputedStyle(e).fontSize), { timeout: 20_000 }).toBe("33px");
      // 名前付き NVL スタイルを追加し、その行の入力欄にフォーカスするとプレビューが該当スタイルに切り替わる
      const styles = section.locator('[data-field="nvlStyles"]');
      await styles.locator(".game-list-add").click();
      const row = styles.locator(".game-list-row").last();
      const name = row.locator(".game-sub-field input").first();
      await name.fill("letter");
      await name.press("Tab");
      const color = row.getByLabel("文字色", { exact: true });
      await color.fill("rgb(40, 30, 20)");
      await color.evaluate((e) => (e as HTMLElement).blur());
      await row.getByLabel("話者名の表示", { exact: true }).selectOption("false");
      await expect.poll(() => (readJson("liminalia.json").ui as { nvlStyles?: Record<string, unknown> }).nvlStyles?.letter, { timeout: 20_000 }).toEqual({ color: "rgb(40, 30, 20)", names: false });
      await expect.poll(() => frame.locator(".message.nvl").getAttribute("data-nvl-style"), { timeout: 20_000 }).toBe("letter");
      await expect.poll(() => frame.locator(".message.nvl .text").evaluate((e) => getComputedStyle(e).color), { timeout: 20_000 }).toBe("rgb(40, 30, 20)");
      // 標準 NVL の入力欄にフォーカスを戻すと、通常の ui.nvl スタイルのプレビューに戻る
      await size.focus();
      await expect.poll(() => frame.locator(".message.nvl").getAttribute("data-nvl-style"), { timeout: 20_000 }).toBeNull();
    });

    it("プラグインが差し替えた選択肢は、選択肢のまとまりに札を出す", async () => {
      await showView("game");
      await game().locator(".game-bar .seg", { hasText: "選択肢" }).click();
      await expect.poll(() => game().locator('[data-section="choice"] .game-flag').textContent(), { timeout: 30_000 }).toContain("look");
    });
  });

  it("キャラクター: プラグインの無い Live2D を選んでも cast.json に書かず、選びを戻す", async () => {
    await showView("cast");
    const select = view("cast").getByLabel("立ち絵の動き").first();
    await select.waitFor();
    const before = readFileSync(join(dir, "cast.json"), "utf8");
    await select.selectOption("live2d");
    await expect.poll(() => page.locator(".notice").textContent()).toContain("プラグインが入っていません");
    await page.waitForTimeout(800);
    expect(readFileSync(join(dir, "cast.json"), "utf8")).toBe(before);
    expect(await select.inputValue()).toBe("");
  });

  it("キャラクター: 二つの欄を続けて素早く変えても、あとの変更を落とさずに順に書く", async () => {
    await showView("cast");
    const font = view("cast").getByLabel("台詞のフォント", { exact: true }).first();
    const italic = view("cast").getByLabel("台詞を斜体にする", { exact: true }).first();
    await font.waitFor();
    const before = readFileSync(join(dir, "cast.json"), "utf8");
    // 1 つ目の保存完了を待たずに 2 つ目の入力欄を変更する
    const box = await italic.elementHandle();
    await font.evaluate(async (e, b) => {
      const input = e as HTMLInputElement;
      input.value = "serif";
      input.dispatchEvent(new Event("change", { bubbles: true }));
      // 1 つ目の保存リクエスト開始直後（cast.json の書き込み完了前）に次の変更を発火させる
      await new Promise((r) => setTimeout(r, 0));
      (b as HTMLInputElement).checked = true;
      b!.dispatchEvent(new Event("change", { bubbles: true }));
    }, box);
    const texts = () => Object.values((JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { cast: Record<string, { text?: { font?: string; italic?: boolean } }> }).cast).map((c) => c.text ?? {});
    await expect.poll(() => texts().some((t) => t.font === "serif" && t.italic === true), { timeout: 20_000 }).toBe(true);
    writeFileSync(join(dir, "cast.json"), before);
  });

  it("ページの例外が出ていない", () => {
    expect(errors).toEqual([]);
  });
});
