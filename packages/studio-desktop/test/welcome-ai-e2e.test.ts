import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import type { NewProjectOptions } from "../src/shared/welcome-api.ts";

/**
 * ウェルカム画面の「新規プロジェクト」にある「AI を使う」トグルを Chromium 単体で検証する E2E テスト。
 * Electron は起動せず、window.liminaliaStudio をモックして呼び出し引数を記録し、前回の選択値からの初期表示、トグル切り替え、作成時オプション、英語 UI、キーボード操作を確認する。
 * 生成プロジェクトへの設定書き込み（OFF 時のみ ai.enabled=false）と選択状態の永続化は test/new-project-ai.test.ts で検証する。
 * Chrome が必要なため LIMINALIA_E2E_BROWSER=1 指定時のみ実行する。
 */
const SRC = resolve(import.meta.dirname, "../src/pages");

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("はじめの画面の「AI を使う」（ブラウザ。アプリの API は作り物）", { timeout: 120_000 }, () => {
  let out: string;
  let http: Server;
  let base: string;
  let browser: Browser;

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "liminalia-welcome-ai-"));
    // 配布ビルド（scripts/build.ts）と同じ設定でバンドルする。フォントファイル本体のみ空ローダーで除外する
    const common = { bundle: true, logLevel: "warning", charset: "utf8" } as const;
    await build({ ...common, entryPoints: [join(SRC, "welcome.ts")], outfile: join(out, "welcome.js"), platform: "browser", format: "iife", target: "chrome140" });
    await build({ ...common, entryPoints: [join(SRC, "pages.css")], outfile: join(out, "pages.css"), loader: { ".css": "css", ".woff2": "empty", ".woff": "empty" } });
    copyFileSync(join(SRC, "welcome.html"), join(out, "welcome.html"));
    const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
    http = createServer((req, res) => {
      const name = new URL(req.url ?? "/", "http://x").pathname.replace(/^\/+/, "") || "welcome.html";
      try {
        res.setHeader("Content-Type", types[extname(name)] ?? "application/octet-stream");
        res.end(readFileSync(join(out, name)));
      } catch {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
    const address = http.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/welcome.html`;
    browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
  }, 90_000);
  afterAll(async () => {
    await browser?.close();
    await new Promise<void>((done) => (http ? http.close(() => done()) : done()));
    rmSync(out, { recursive: true, force: true });
  });

  /** 新規プロジェクト作成フォームを開く。ai には state API が返す前回の選択値を渡す。 */
  async function openNew(ai: boolean, lang = "ja"): Promise<{ page: Page; errors: string[]; created: () => Promise<{ title: string; options: NewProjectOptions }[]> }> {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, locale: lang === "en" ? "en-US" : "ja-JP" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((initial: boolean) => {
      const calls: { title: string; options: unknown }[] = [];
      (window as unknown as { __created: typeof calls }).__created = calls;
      (window as unknown as { liminaliaStudio: unknown }).liminaliaStudio = {
        state: async () => ({ recent: [], defaultParent: "/Users/a/Liminalia", ai: initial, platform: "mac", version: "0.0.0", trusted: true, termsPending: false }),
        previewNew: async (title: string) => ({ folder: `/Users/a/Liminalia/${title}`, place: `~/Liminalia/${title}`, id: "title", idFrom: "title" }),
        create: async (title: string, _parent: string, options: unknown) => {
          calls.push({ title, options });
          return { ok: true };
        },
        look: async () => ({ cover: null, story: null }),
        // 最近開いたプロジェクトの更新など、メインプロセスからの状態変更イベントをテスト側から発火できるようにする
        onChange: (listener: unknown) => {
          (window as unknown as { __emit: unknown }).__emit = listener;
        },
      };
    }, ai);
    await page.goto(`${base}?lang=${lang}`);
    await page.locator("#new").click();
    await page.locator("#panel-new").waitFor({ state: "visible" });
    return { page, errors, created: () => page.evaluate(() => (window as unknown as { __created: { title: string; options: NewProjectOptions }[] }).__created) };
  }

  it("既定は入。画面サイズの下、詳細設定の上に、見出しと一行の補足と右のスイッチで出る", async () => {
    const { page, errors } = await openNew(true);
    try {
      const sw = page.locator("#use-ai");
      expect(await sw.getAttribute("role")).toBe("switch");
      expect(await sw.isChecked()).toBe(true);
      const field = page.locator("#ai-field");
      expect(await field.locator(".label").textContent()).toBe("AI");
      expect(await field.locator(".ai-text b").textContent()).toBe("AI を使う");
      // 補足説明が 1 行に収まることを確認する
      expect(await field.locator(".ai-text small").textContent()).toBe("AI への相談や依頼を利用できます。設定でいつでも切り替えられます");
      const small = await field.locator(".ai-text small").boundingBox();
      expect(small!.height).toBeLessThan(30);
      // 表示順: 画面サイズ → AI → 詳細設定
      const order = await page.evaluate(() => {
        const pos = (id: string) => document.getElementById(id)!;
        const before = (a: HTMLElement, b: HTMLElement) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        return { afterScreen: before(pos("screen"), pos("ai-field")), beforeAdvanced: before(pos("ai-field"), pos("new-advanced")) };
      });
      expect(order).toEqual({ afterScreen: true, beforeAdvanced: true });
      // 補足のサイズと、同じ画面のカードと共通の影を確認する
      const style = await page.evaluate(() => {
        const card = getComputedStyle(document.querySelector(".ai-choice")!);
        const hint = getComputedStyle(document.querySelector(".ai-text small")!);
        const probe = document.createElement("span");
        probe.style.boxShadow = "var(--shadow-card)";
        document.body.append(probe);
        const shadow = getComputedStyle(probe).boxShadow;
        probe.remove();
        return { shadow: card.boxShadow, expected: shadow, hint: hint.fontSize };
      });
      expect(style.hint).toBe("12px");
      expect(style.shadow).toBe(style.expected);
      expect(style.shadow).not.toBe("none");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("作成に、スイッチの答えが渡る（既定のまま作れば入、切にして作れば切）", async () => {
    const first = await openNew(true);
    try {
      await first.page.fill("#title", "星の見本");
      await first.page.locator("#create").click();
      await first.page.waitForFunction(() => (window as unknown as { __created: unknown[] }).__created.length === 1);
      expect((await first.created())[0]!.options.ai).toBe(true);
      expect(first.errors).toEqual([]);
    } finally {
      await first.page.close();
    }
    const second = await openNew(true);
    try {
      await second.page.fill("#title", "星の見本");
      await second.page.locator(".ai-choice").click();
      expect(await second.page.locator("#use-ai").isChecked()).toBe(false);
      await second.page.locator("#create").click();
      await second.page.waitForFunction(() => (window as unknown as { __created: unknown[] }).__created.length === 1);
      expect((await second.created())[0]!.options.ai).toBe(false);
      // プロジェクト作成後も現在の選択状態を維持する（次回起動時の初期値はアプリ側で保存される）
      expect(await second.page.locator("#use-ai").isChecked()).toBe(false);
      expect(second.errors).toEqual([]);
    } finally {
      await second.page.close();
    }
  });

  it("前の答えが切なら、次の初期値も切。自分で入に切り替えたあとは、アプリの知らせで戻さない", async () => {
    const { page, errors } = await openNew(false);
    try {
      expect(await page.locator("#use-ai").isChecked()).toBe(false);
      await page.locator(".ai-choice").click();
      expect(await page.locator("#use-ai").isChecked()).toBe(true);
      // 最近開いたプロジェクトの更新などで state を再取得しても、ユーザーが手動で切り替えた選択状態は上書きしない
      await page.evaluate(async () => {
        (window as unknown as { __emit(e: { refresh: boolean }): void }).__emit({ refresh: true });
        await new Promise((done) => setTimeout(done, 200));
        document.getElementById("cancel-new")!.click();
        document.getElementById("new")!.click();
      });
      expect(await page.locator("#use-ai").isChecked()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("キーボードで切り替えられる（スペース）。名前はスイッチに付く", async () => {
    const { page, errors } = await openNew(true);
    try {
      await page.locator("#use-ai").focus();
      await page.keyboard.press("Space");
      expect(await page.locator("#use-ai").isChecked()).toBe(false);
      await page.keyboard.press("Space");
      expect(await page.locator("#use-ai").isChecked()).toBe(true);
      expect(await page.getByRole("switch", { name: /AI を使う/ }).count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("英語の表示では、見出しと補足が英語になる", async () => {
    const { page, errors } = await openNew(true, "en");
    try {
      expect(await page.locator("#ai-field .ai-text b").textContent()).toBe("Use AI");
      expect(await page.locator("#ai-field .ai-text small").textContent()).toBe("You can use consultations and requests. You can change this anytime in Settings");
      expect(await page.getByRole("switch", { name: /Use AI/ }).count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
