import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";

/**
 * Studio の追加機能（S-F1 / S-F3 / S-F4 / S-F5）を lim studio と Chromium で E2E 検証する。
 * - キャラクター画面で Live2D / Spine モデルの表情、モーション、アニメーション、スキン、ループ設定をモデル定義から選択できること（S-F1）
 * - 同名マクロが複数ファイルに定義されている場合、リネーム時に対象ファイルを選択でき、該当 @define の呼び出し箇所のみ更新されること（S-F4）
 * - タッチ端末（pointer: coarse）ではレイアウト編集ハンドルのヒット領域が 44px 以上に拡大されること（S-F5）
 * Chromium が必要なため、LIMINALIA_E2E_BROWSER=1 のときのみ実行する。
 */

const ROOT = resolve(import.meta.dirname, "../../..");
const OFFICIAL_PLUGINS = resolve(ROOT, process.env.LIMINALIA_TEST_OFFICIAL_PLUGINS ?? "../liminalia-plugin", "plugins");
const TEMPLATE = join(ROOT, "templates/default");
const LIM = join(ROOT, "packages/cli/bin/lim.mjs");

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("制作画面の機能の残り（lim studio）", { timeout: 300_000 }, () => {
  let dir: string;
  let server: ChildProcess;
  let browser: Browser;
  let url: string;
  let page: Page;
  const contexts: BrowserContext[] = [];
  const errors: string[] = [];

  const app = <T>(code: string) => page.evaluate(`(async () => { const s = window.__liminaliaStudioApp; const ed = s.debug.editor; ${code} })()`) as Promise<T>;
  const showView = (id: string) => page.evaluate((v) => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView(v), id);
  const scenario = (file: string) => readFileSync(join(dir, "scenario", `${file}.lim`), "utf8");
  type Cast = { cast: Record<string, { appearances: Record<string, { variants: Record<string, { model?: Record<string, unknown> }> }> }> };
  const castJson = () => JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as Cast;
  const openQuick = async (text: string) => {
    await page.locator(".topbar-search").click();
    await page.locator(".quick-input").fill(text);
  };
  const quickItem = (text: string) => page.locator(".quick-list li", { hasText: text });

  async function open(o: { touch?: boolean } = {}): Promise<Page> {
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 }, ...(o.touch ? { hasTouch: true } : {}) });
    contexts.push(context);
    await context.addInitScript('localStorage.setItem("liminalia.studio.tourDone", "1")');
    const p = await context.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.waitForSelector(".cm-content", { state: "attached" });
    await p.waitForFunction(() => !!(window as unknown as { __liminaliaStudioApp?: { debug: { editor?: unknown } } }).__liminaliaStudioApp?.debug.editor);
    return p;
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-studio-gaps-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    // 同名のマクロ mark() を 2 つのファイルに定義し、それぞれを @use して呼び出すシナリオを用意する
    writeFileSync(join(dir, "scenario/parts-a.lim"), "@define mark()\n@wait 1s\n@end\n");
    writeFileSync(join(dir, "scenario/parts-b.lim"), "@define mark()\n@wait 2s\n@end\n");
    writeFileSync(join(dir, "scenario/use-a.lim"), "@use parts-a\n# ua\n@mark\n@stop\n");
    writeFileSync(join(dir, "scenario/use-b.lim"), "@use parts-b\n# ub\n@mark\n@stop\n");
    // 公式プラグインのテスト用フィクスチャから Live2D / Spine モデルをキャラクターアセットへコピーする
    cpSync(join(OFFICIAL_PLUGINS, "live2d/test/fixtures/model"), join(dir, "assets/characters/akari/model"), { recursive: true });
    mkdirSync(join(dir, "assets/characters/sou/spine"), { recursive: true });
    cpSync(join(OFFICIAL_PLUGINS, "spine/test/fixtures/model"), join(dir, "assets/characters/sou/spine"), { recursive: true });
    // ミリ秒未満の丸めが差し替えの検出理由にならないよう、初回から秒単位に揃える。
    const stamp = Math.floor(Date.now() / 1000) - 60;
    utimesSync(join(dir, "assets/characters/sou/spine/fake.json"), stamp, stamp);
    const cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { cast: Record<string, { model?: unknown }> };
    cast.cast["アカリ"]!.model = { type: "live2d", src: "akari/model/fake.model3.json" };
    cast.cast["ソウ"]!.model = { type: "spine", src: "sou/spine/fake.json" };
    writeFileSync(join(dir, "cast.json"), `${JSON.stringify(cast, null, 2)}\n`);
    server = spawn(process.execPath, [LIM, "studio", dir, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
    url = await new Promise<string>((resolve, reject) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const m = /Studio: (\S+)/.exec(out);
        if (m) resolve(m[1]!);
      });
      server.on("exit", (code) => reject(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
    page = await open();
  }, 120_000);

  afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => undefined);
    await browser?.close();
    server?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("同じ名前のマクロが二つあると、名前の変更でどちらの @define かを選び、それを呼ぶファイルだけを書き換える（S-F4）", async () => {
    await showView("desk");
    await app(`await s.open("use-a", 3); ed.view.dispatch({ selection: { anchor: ed.state.doc.line(3).from } })`);
    await openQuick("マクロの名前");
    await quickItem("マクロの名前を変更").click();
    const dialog = page.locator("dialog.ask-text");
    await dialog.waitFor();
    const pick = dialog.locator("select");
    // 現在開いているファイルが参照している定義元（@use parts-a）が初期選択されている
    expect(await pick.inputValue()).toBe("parts-a");
    expect(await pick.locator("option").allTextContents()).toEqual(["parts-a.lim", "parts-b.lim"]);
    await dialog.locator("input").fill("stamp");
    await dialog.locator("button.primary").click();
    await expect.poll(() => scenario("parts-a"), { timeout: 10_000 }).toContain("@define stamp()");
    await expect.poll(() => scenario("use-a"), { timeout: 10_000 }).toBe("@use parts-a\n# ua\n@stamp\n@stop\n");
    expect(scenario("parts-b")).toContain("@define mark()");
    expect(scenario("use-b")).toBe("@use parts-b\n# ub\n@mark\n@stop\n");
  });

  it("キャラクターの画面で、Live2D と Spine の差分の表情、モーション、動き、スキンをモデルの名前から選べる（S-F1）", async () => {
    const files: string[] = [];
    const saved = () => app("await s.flush()");
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (path.endsWith("/fake.model3.json") || path.endsWith("/spine/fake.json")) files.push(path);
    });
    await showView("cast");
    const cast = page.locator('.view-surface[data-view="cast"]');
    await cast.locator(".chars-list").getByText("アカリ", { exact: true }).first().click();
    await cast.locator(".chars-variant", { hasText: "smile" }).first().click();
    const model = cast.locator(".chars-model");
    await model.waitFor();
    const expression = model.locator('select[data-key="expression"]:enabled');
    await expression.waitFor();
    await expect.poll(() => expression.locator("option").allTextContents()).toEqual(["差分と同じ名前", "なし", "smile"]);
    const motion = model.locator('select[data-key="motion"]');
    expect(await motion.locator("option").allTextContents()).toEqual(["差分と同じ名前", "なし", "Idle", "surprised"]);
    await expression.selectOption("smile");
    await saved();
    expect(castJson().cast["アカリ"]!.appearances.default!.variants.smile!.model).toEqual({ type: "live2d", expression: "smile" });
    await cast.locator(".chars-model select[data-key='motion']").selectOption({ label: "なし" });
    await saved();
    expect(castJson().cast["アカリ"]!.appearances.default!.variants.smile!.model).toEqual({ type: "live2d", expression: "smile", motion: "" });
    // 「差分と同じ名前」に戻すと該当プロパティを省略し、type のみになった時点で model オブジェクト自体を削除する
    await cast.locator(".chars-model select[data-key='expression']").selectOption({ label: "差分と同じ名前" });
    await saved();
    expect(castJson().cast["アカリ"]!.appearances.default!.variants.smile!.model).toEqual({ type: "live2d", motion: "" });
    await cast.locator(".chars-model select[data-key='motion']").selectOption({ label: "差分と同じ名前" });
    await saved();
    expect(castJson().cast["アカリ"]!.appearances.default!.variants.smile!.model).toBeUndefined();

    await cast.locator(".chars-list").getByText("ソウ", { exact: true }).first().click();
    await cast.locator(".chars-variant", { hasText: "surprised" }).first().click();
    await model.waitFor();
    const animation = model.locator('select[data-key="animation"]:enabled');
    await animation.waitFor();
    await expect.poll(() => animation.locator("option").allTextContents()).toEqual(["差分と同じ名前", "なし", "idle", "smile", "mouth", "blink"]);
    expect(await model.locator('select[data-key="skin"] option').allTextContents()).toEqual(["差分と同じ名前", "default", "winter"]);
    await animation.selectOption("smile");
    await saved();
    expect(castJson().cast["ソウ"]!.appearances.default!.variants.surprised!.model).toEqual({ type: "spine", animation: "smile" });
    // スキンの書き込みを保留してループを変更する。保存完了は両方がディスクに届いた後に限る。
    const endpoint = "**/__liminalia/api/cast";
    let resume!: () => void;
    const blocked = new Promise<void>((resolve) => { resume = resolve; });
    let pending = false;
    await page.route(endpoint, async (route) => {
      if (route.request().method() === "POST") {
        pending = true;
        await blocked;
      }
      await route.continue();
    });
    try {
      await cast.locator(".chars-model select[data-key='skin']").selectOption("winter");
      await expect.poll(() => pending).toBe(true);
      await cast.locator(".chars-model input[data-key='loop']").uncheck();
      await page.evaluate("window.savingModels = window.__liminaliaStudioApp.flush().then(() => { window.savedModels = true; }); void 0");
      expect(await page.evaluate("!!window.savedModels")).toBe(false);
      resume();
      await page.evaluate("window.savingModels");
      expect(castJson().cast["ソウ"]!.appearances.default!.variants.surprised!.model).toEqual({ type: "spine", animation: "smile", skin: "winter", loop: false });
    } finally {
      resume();
      await page.unroute(endpoint);
    }

    const reload = () => app('await s.dispatch({ type: "view/reload", id: "cast" })');
    await reload();
    // ファイルの確定と描画は別のタイミング。再読み込みした選択値とチェック状態の両方を確認する。
    await expect.poll(() => model.evaluate((el) => ({
      skin: el.querySelector<HTMLSelectElement>('select[data-key="skin"]:enabled')?.value,
      loop: el.querySelector<HTMLInputElement>('input[data-key="loop"]')?.checked,
    }))).toEqual({ skin: "winter", loop: false });
    expect(files.filter((path) => path.endsWith("/spine/fake.json"))).toHaveLength(1);
    expect(files.filter((path) => path.endsWith("/fake.model3.json"))).toHaveLength(1);
    // 外部で同名のモデルが更新された場合は選択肢を取り直す。
    const path = join(dir, "assets/characters/sou/spine/fake.json");
    const { atime, mtimeMs, size } = statSync(path);
    const text = readFileSync(path, "utf8").replace('"winter"', '"spring"');
    writeFileSync(path, text);
    utimesSync(path, atime, mtimeMs / 1000);
    expect(statSync(path)).toMatchObject({ mtimeMs, size });
    await expect.poll(async () => {
      await reload();
      return model.locator('select[data-key="skin"] option').allTextContents();
    }, { timeout: 10_000 }).toEqual(["差分と同じ名前", "winter", "default", "spring"]);
  });

  it("指で使う端末では、配置の編集のハンドルの押せる所が 44px ある（S-F5）", async () => {
    const touch = await open({ touch: true });
    expect(await touch.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    await touch.evaluate(() => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView("game"));
    await touch.locator(".game-layout-toggle").click();
    const box = touch.locator('.layout-box[data-id="message"]');
    await box.waitFor({ timeout: 30_000 });
    await box.focus();
    const handle = touch.locator(".layout-handles .layout-handle.is-se");
    await handle.waitFor();
    const b = (await handle.boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(44);
    expect(b.height).toBeGreaterThanOrEqual(44);
    // マウス操作端末（pointer: fine）では従来どおり 20px のハンドルサイズになる
    await showView("game");
    await page.locator(".game-layout-toggle").click();
    await page.locator('.layout-box[data-id="message"]').waitFor({ timeout: 30_000 });
    await page.locator('.layout-box[data-id="message"]').focus();
    expect((await page.locator(".layout-handles .layout-handle.is-se").boundingBox())!.width).toBe(20);
    await page.locator(".game-layout-toggle").click();
  });

  it("ページの例外が出ていない", () => {
    expect(errors).toEqual([]);
  });
});
