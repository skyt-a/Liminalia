import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browsers, e2e, startProject, type TestProject } from "../../web/test/e2e/harness.ts";
import type { Studio } from "../src/client/app.ts";

type StudioWindow = Window & { __liminaliaStudioApp: Studio };

/** 別のエディタや AI がシナリオを書き換えたときに、プレビューが新しい原稿の同じ行を表示し続けることを確認する。 */
describe.skipIf(!e2e)("外部編集とプレビューの同期", () => {
  let project: TestProject;
  let opened: Awaited<ReturnType<typeof browsers>>;
  const path = (file: string) => join(project.dir, "scenario", `${file}.lim`);

  beforeAll(async () => {
    const pages = "@chara アカリ normal time=0ms\n一ページ目。\n二ページ目。\n三ページ目。\n@stop\n";
    project = await startProject({
      scenario: {
        start: pages,
        slow: "最初の本文。\n@chara アカリ normal time=0ms\n差し替える本文。\n@stop\n",
        race: "本文。\n@stop\n",
        cast: "@chara アカリ normal time=0ms\n立ち絵のある本文。\n@chara-hide-all time=0ms\n立ち絵のない本文。\n@stop\n",
      },
      config: { entry: "start" },
    });
    opened = await browsers();
  }, 60_000);

  afterAll(async () => {
    for (const { browser } of opened ?? []) await browser.close();
    await project?.close();
  });

  async function studio(file: string, line: number) {
    const page: Page = await opened[0]!.browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(() => {
      localStorage.setItem("liminalia.studio.tourDone", "1");
      localStorage.setItem("liminalia.studio.stageFollow", "1");
    });
    await page.goto(`${project.studioUrl}__liminalia/studio`);
    await page.waitForFunction(() => !!(window as unknown as StudioWindow).__liminaliaStudioApp?.debug.editor);
    await page.evaluate(async ([f, l]) => (window as unknown as StudioWindow).__liminaliaStudioApp.open(f, l), [file, line] as const);
    const stage = page.frameLocator(".stage-frame");
    return {
      page,
      text: () => stage.locator(".message .text").first().textContent(),
      sprites: () => stage.locator(".sprites .sprite").count(),
      /** 文字送りを終えてから 1 ページ進める。 */
      click: async () => {
        await stage.locator(".message .glyph").first().waitFor();
        // 実際のクリックと同じくエディタからフォーカスを外す（フォーカス中はカーソルが追従しない）
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await stage.locator(".message .text").first().evaluate((el) => (el as HTMLElement).click());
      },
      script: () => page.evaluate(() => (window as unknown as StudioWindow).__liminaliaStudioApp.editor.text()),
      cursor: () => page.evaluate(() => (window as unknown as StudioWindow).__liminaliaStudioApp.editor.cursorLine()),
      goto: (line: number) => page.evaluate((l) => (window as unknown as StudioWindow).__liminaliaStudioApp.editor.gotoLine(l, false, true), line),
    };
  }

  it("プレビューを進めて追従した行でも、書き換え後の原稿で表示し直す", async () => {
    const s = await studio("start", 2);
    await expect.poll(s.text, { timeout: 15_000 }).toContain("一ページ目。");
    await s.click();
    await expect.poll(s.text).toContain("二ページ目。");
    await expect.poll(s.cursor).toBe(3);
    expect(await s.sprites()).toBe(1);
    writeFileSync(path("start"), readFileSync(path("start"), "utf8").replace("二ページ目。", "@chara-hide-all time=0ms\n// 追加\n二ページ目。").replace("三ページ目。", "書き換えた三ページ目。"));
    await expect.poll(s.cursor, { timeout: 5000 }).toBe(5);
    await expect.poll(s.sprites, { timeout: 5000 }).toBe(0);
    expect(await s.text()).toContain("二ページ目。");
    // 書き換え後の再計算が済むと表示し直されるため、落ち着いてから進める
    await s.page.waitForTimeout(1500);
    await s.click();
    await expect.poll(s.text).toContain("書き換えた三ページ目。");
    await expect.poll(s.cursor).toBe(6);
    await s.page.close();
  }, 60_000);

  it("行の状態を計算し直している間は、書き換え前の状態を新しい行に出さない", async () => {
    const s = await studio("slow", 1);
    await expect.poll(s.text, { timeout: 15_000 }).toContain("最初の本文。");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await s.page.route(/\/api\/(sweep|reach)/, async (route) => {
      await gate;
      await route.continue();
    });
    try {
      writeFileSync(path("slow"), "最初の本文。\n@chara アカリ normal time=0ms\n@chara-hide-all time=0ms\n// 追加\n新しい本文。\n@stop\n");
      await expect.poll(s.script, { timeout: 5000 }).toContain("新しい本文。");
      await s.page.waitForTimeout(500);
      await s.goto(5);
      // 書き換え前の「差し替える本文。」の状態（立ち絵あり）が、行番号だけずれて 5 行目として表示されないこと
      for (let i = 0; i < 12; i++) {
        await s.page.waitForTimeout(100);
        expect(await s.sprites()).toBe(0);
      }
    } finally {
      release();
    }
    await expect.poll(s.text, { timeout: 5000 }).toContain("新しい本文。");
    expect(await s.sprites()).toBe(0);
    await s.page.close();
  }, 60_000);

  it("Studio の保存と同時に外部から書き換えられても、変更を取りこぼさない", async () => {
    const s = await studio("race", 1);
    await expect.poll(s.text, { timeout: 15_000 }).toContain("本文。");
    for (const n of [1, 2, 3]) {
      await s.page.evaluate(async (n) => {
        const app = (window as unknown as StudioWindow).__liminaliaStudioApp;
        app.editor.view.dispatch({ changes: { from: app.editor.state.doc.line(1).to, insert: `内${n}` } });
        await app.flush();
      }, n);
      writeFileSync(path("race"), readFileSync(path("race"), "utf8").replace(`内${n}`, `外${n}`));
      await expect.poll(s.script, { timeout: 3000 }).toContain(`外${n}`);
      await expect.poll(s.text, { timeout: 3000 }).toContain(`外${n}`);
    }
    await s.page.close();
  }, 60_000);

  it("@chara-hide-all の直後を表示中に cast.json が変わっても、消した立ち絵を戻さない", async () => {
    const s = await studio("cast", 2);
    await expect.poll(s.text, { timeout: 15_000 }).toContain("立ち絵のある本文。");
    await expect.poll(s.sprites).toBe(1);
    await s.goto(3);
    await expect.poll(s.sprites).toBe(0);
    const cast = join(project.dir, "cast.json");
    const before = readFileSync(cast, "utf8");
    try {
      writeFileSync(cast, JSON.stringify({ ...JSON.parse(before) as object, 追加人物: { appearances: {} } }));
      await s.page.waitForTimeout(2000);
      expect(await s.sprites()).toBe(0);
    } finally {
      writeFileSync(cast, before);
    }
    await s.page.close();
  }, 60_000);
});
