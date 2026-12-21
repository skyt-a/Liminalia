import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page, type Route } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";

/**
 * 全ファイル一括置換において、検索クエリ変更後に新しい検索結果が返るまでは前回の古い結果で置換が実行されないことを lim studio + Chromium で検証する E2E テスト。
 * Chromium が必要なため LIMINALIA_E2E_BROWSER=1 指定時のみ実行する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const LIM = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("全ファイルの置換と探し方の変更（lim studio）", { timeout: 240_000 }, () => {
  let dir: string;
  let server: ChildProcess;
  let browser: Browser;
  let page: Page;
  /** 現在エディタで開いている start.lim のテキストを取得する（置換はディスク保存前に編集中ドキュメントへ反映される）。 */
  const start = () => page.evaluate(() => (window as unknown as { __liminaliaStudioApp: { debug: { editor: { text(): string } } } }).__liminaliaStudioApp.debug.editor.text());
  /** 置換結果メッセージ欄のテキストを取得する（非表示時は空文字）。 */
  const report = () => page.locator(".replace-report").evaluate((el: HTMLElement) => (el.hidden ? "" : (el.textContent ?? "")));

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-studio-replace-"));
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
    await page.goto(url);
    await page.waitForSelector(".cm-content", { state: "attached" });
    await page.locator('.rail button[aria-label="シナリオ"]').click();
    await page.locator(".desk:not(.ai-wide) .cm-content").first().waitFor();
    if (await page.locator(".desk.toc-closed").count()) await page.locator(".script-tools .panel-toggles button").first().click();
    await page.locator(".desk .toc").waitFor();
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    server?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** query を replacement に置換するプレビューを開く（テスト間で干渉しないよう毎回異なる語句を使う）。 */
  const openReplace = async (query: string, replacement: string) => {
    await page.evaluate(([q, r]) => (window as unknown as { __liminaliaStudioApp: { toc: { openReplace(q: string, r: string, f: object): void } } }).__liminaliaStudioApp.toc.openReplace(q!, r!, { regex: false, body: false }), [query, replacement]);
    await expect.poll(() => page.locator(".replace-summary").textContent()).toMatch(/ファイルの [1-9]\d* か所を置換します/);
    expect(await page.locator(".replace-run").isEnabled()).toBe(true);
  };

  /** 「置換」ボタンをクリックする（disabled 時は何もしない）。 */
  const pressReplace = () => page.locator(".replace-run").evaluate((b: HTMLButtonElement) => b.click());

  it("新しい探し方の結果が届く前に置換を押しても、前の結果では置換しない", async () => {
    await openReplace("天文台", "灯台");
    const before = await start();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const routed: Promise<void>[] = [];
    const hold = (route: Route) => {
      const sent = held.then(() => route.continue());
      routed.push(sent);
      return sent;
    };
    await page.route("**/search", hold);
    const asked = page.waitForRequest("**/search");
    await page.locator(".toc-search").fill("どこにもない言葉");
    await asked;
    const disabled = await page.locator(".replace-run").isDisabled();
    await pressReplace();
    release();
    await Promise.all(routed);
    await page.unroute("**/search", hold);
    await expect.poll(() => page.locator(".replace-summary").textContent()).toBe("見つかりませんでした");
    expect(await report()).toBe("");
    expect(await start()).toBe(before);
    expect(disabled).toBe(true);
  });

  it("探す文字を打ってすぐ（探し直す前）に置換を押しても、前の結果では置換しない", async () => {
    await openReplace("ラジオ", "無線");
    const before = await start();
    await page.locator(".toc-search").fill("どこにもない言葉");
    const disabled = await page.locator(".replace-run").isDisabled();
    await pressReplace();
    await expect.poll(() => page.locator(".replace-summary").textContent()).toBe("見つかりませんでした");
    expect(await report()).toBe("");
    expect(await start()).toBe(before);
    expect(disabled).toBe(true);
  });

  it("探している途中で打ち足し、前の探し方の結果が先に届いても、その結果では置換しない", async () => {
    await openReplace("夜明け", "朝");
    const before = await start();
    let releaseFirst!: () => void;
    let releaseRest!: () => void;
    const first = new Promise<void>((r) => (releaseFirst = r));
    const rest = new Promise<void>((r) => (releaseRest = r));
    const routed: Promise<void>[] = [];
    const hold = (route: Route) => {
      const sent = (routed.length === 0 ? first : rest).then(() => route.continue());
      routed.push(sent);
      return sent;
    };
    await page.route("**/search", hold);
    const asked = page.waitForRequest("**/search");
    await page.locator(".toc-search").fill("夜明");
    await asked;
    await page.locator(".toc-search").fill("どこにもない言葉");
    const answered = page.waitForResponse("**/search");
    releaseFirst();
    await answered;
    await page.waitForTimeout(50);
    const disabled = await page.locator(".replace-run").isDisabled();
    await pressReplace();
    releaseRest();
    await Promise.all(routed);
    await page.unroute("**/search", hold);
    await expect.poll(() => page.locator(".replace-summary").textContent()).toBe("見つかりませんでした");
    expect(await report()).toBe("");
    expect(await start()).toBe(before);
    expect(disabled).toBe(true);
  });

  it("左右の原稿を一括置換し、両方のエディタと保存内容をまとめて戻す", async () => {
    await page.evaluate(() => (window as unknown as { __liminaliaStudioApp: { dispatch(action: object): Promise<void> } })
      .__liminaliaStudioApp.dispatch({ type: "split/open", file: "epilogue", line: 1 }));
    const split = page.locator(".split-pane .cm-content");
    await split.waitFor();
    const read = (file: string) => readFileSync(join(dir, "scenario", `${file}.lim`), "utf8");
    const before = [read("start"), read("epilogue")];
    await openReplace("夜明け", "夜明け前");
    await page.locator(".replace-run").click();
    await expect.poll(start).toContain("夜明け前");
    await expect.poll(() => split.textContent()).toContain("夜明け前");
    await expect.poll(() => read("epilogue")).toContain("夜明け前");
    await page.locator(".replace-undo").click();
    await expect.poll(() => split.textContent()).not.toContain("夜明け前");
    await expect.poll(start).not.toContain("夜明け前");
    await expect.poll(() => [read("start"), read("epilogue")]).toEqual(before);
  });

  it("結果が届けば、今の探し方の結果で置換する", async () => {
    await openReplace("望遠鏡", "遠眼鏡");
    await page.locator(".replace-run").click();
    await expect.poll(() => page.locator(".replace-report").textContent()).toMatch(/ファイルの \d+ か所を置換しました/);
    await expect.poll(() => start()).not.toContain("望遠鏡");
    await expect.poll(() => readFileSync(join(dir, "scenario", "start.lim"), "utf8")).not.toContain("望遠鏡");
  });
});
