import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { UI_THEMES, applyUiTheme } from "@liminalia/lang";
import { copyUiThemeAssets } from "@liminalia/project";
import { browsers, e2e, openPlayer, startProject, type TestProject } from "./harness.ts";

/**
 * テーマ（ui 設定とアセット）が実際の画面に反映されることと、プラグインの themes が ui.system.preset で切り替えられることを実ブラウザで検証する。
 * 9 スライス枠の画像は読み込めないと描画されないため、アセット URL の取得成功まで確認する。
 */

const SCENARIO = `@window show
本文。
@choice
- 甲 -> #a
- 乙 -> #a
@end
# a
終わり。
`;

const PLUGIN = `
export default {
  name: "t",
  themes: {
    mine: {
      rootClass: "mine-root",
      screens: { backlog: () => { const el = document.createElement("div"); el.id = "mine-log"; return el; } },
    },
  },
};
`;

const toChoice = async (p: Page) => {
  // 1 回目のクリックで文字送りを完了し、2 回目のクリックで次のコマンドへ進む
  for (let i = 0; i < 10 && (await p.locator(".choices button").count()) === 0; i++) {
    await p.click(".stage");
    await p.waitForTimeout(300);
  }
};

describe.skipIf(!e2e)("テーマ（ブラウザ）", { timeout: 180_000 }, () => {
  let list: { name: string; browser: Browser }[] = [];
  const projects: TestProject[] = [];
  beforeAll(async () => {
    list = await browsers();
  });
  afterAll(async () => {
    for (const p of projects) await p.close();
    for (const b of list) await b.browser.close();
  });

  const start = async (ui: object, plugin?: string, id?: string) => {
    const project = await startProject({
      scenario: { a: SCENARIO },
      config: { ui },
      ...(plugin ? { plugin } : {}),
      before: (dir) => {
        if (id) copyUiThemeAssets(dir, UI_THEMES.find((t) => t.id === id)!);
      },
    });
    projects.push(project);
    return project;
  };

  for (const id of ["washi", "mansion"]) {
    it(`${id}: 枠・名前・選択肢・システム画面の見た目が変わる`, async () => {
      const theme = UI_THEMES.find((t) => t.id === id)!;
      const project = await start(applyUiTheme({}, theme), undefined, id);
      for (const { browser } of list) {
        const page = await openPlayer(browser, project.url, "a");
        const l = await page.evaluate(() => {
          const css = (selector: string) => getComputedStyle(document.querySelector(selector)!);
          return { font: css(".message .text").fontFamily, source: css(".message-frame").borderImageSource };
        });
        if (id === "mansion") {
          expect(l.source).toContain("themes/mansion/frame.svg");
          // 枠画像がプロジェクト側へコピーされ、HTTP 経由で取得できることを確認する
          expect((await page.request.get(l.source.match(/url\("(.+)"\)/)![1]!)).ok()).toBe(true);
        } else {
          expect(l.source).toBe("none");
          expect(l.font).toContain("Hiragino Mincho");
        }
        await toChoice(page);
        const radius = await page.evaluate(() => getComputedStyle(document.querySelector(".choices button")!).borderRadius);
        expect(radius).toBe(`${theme.ui.choice?.radius ?? 0}px`);
        await page.close();
      }
    });
  }

  it("システム画面の見本は準備中の本文を見せずに開く", async () => {
    const project = await start({ defaults: { textSpeed: 80 } });
    for (const { browser } of list) {
      const page = await browser.newPage();
      await page.addInitScript(() => {
        (window as any).__previewFlash = false;
        (window as any).__previewStageAt = 0;
        (window as any).__previewScreenAt = 0;
        const check = () => {
          const stage = document.querySelector<HTMLElement>(".stage");
          if (stage && !(window as any).__previewStageAt) (window as any).__previewStageAt = performance.now();
          if (stage?.querySelector(".lm-sys > .lm-screen") && !(window as any).__previewScreenAt) (window as any).__previewScreenAt = performance.now();
          if (stage && getComputedStyle(stage).visibility === "visible" && stage.querySelector(".message .text .ch") && !stage.querySelector(".lm-sys > .lm-screen")) {
            (window as any).__previewFlash = true;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      });
      for (const preview of ["menu", "save", "load", "config", "log"]) {
        await page.goto(`${project.url}?ui-preview=${preview}`);
        await page.waitForSelector(".lm-sys > .lm-screen", { state: "visible", timeout: 60_000 });
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
        expect(await page.evaluate(() => (window as any).__previewFlash), preview).toBe(false);
        expect(await page.evaluate(() => (window as any).__previewScreenAt - (window as any).__previewStageAt), preview).toBeLessThan(2500);
      }
      await page.close();
    }
  });

  it("プラグインの画面は preset が合うときだけ使い、rootClass を付ける", async () => {
    const on = await start({ system: { preset: "mine" } }, PLUGIN);
    const off = await start({ system: { preset: "washi" } }, PLUGIN);
    for (const { browser } of list) {
      const a = await openPlayer(browser, on.url, "a");
      expect(await a.evaluate(() => document.querySelector(".stage")!.classList.contains("mine-root"))).toBe(true);
      await a.evaluate(() => void window.__liminalia!.system.perform?.("backlog"));
      await a.waitForSelector("#mine-log", { state: "attached" });
      await a.close();
      const b = await openPlayer(browser, off.url, "a");
      expect(await b.evaluate(() => document.querySelector(".stage")!.classList.contains("mine-root"))).toBe(false);
      await b.evaluate(() => void window.__liminalia!.system.perform?.("backlog"));
      await b.waitForTimeout(400);
      expect(await b.locator("#mine-log").count()).toBe(0);
      await b.close();
    }
  });

  it("座標・サイズ指定のあるメッセージ枠でも下地グラデーション（backdrop）をステージ全幅に描く", async () => {
    const gradient = "linear-gradient(180deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, 0.9))";
    const full = await start({
      message: { x: 0, y: 450, width: 1280, height: 270, background: "transparent", borderColor: "none", backdrop: gradient, backdropHeight: 300 },
    });
    const inset = await start({
      message: { x: 80, y: 500, width: 1120, height: 180, background: "transparent", borderColor: "none", backdrop: gradient },
    });
    const bordered = await start({
      message: { x: 80, y: 500, width: 1120, height: 180, backdrop: gradient },
    });
    const vertical = await start({
      message: { vertical: true, background: "transparent", borderColor: "none", backdrop: gradient },
    });
    const reader = await start({
      screen: { portraitReader: true },
      message: { x: 80, y: 500, width: 1120, height: 180, background: "transparent", borderColor: "none", backdrop: gradient },
    });
    const readBackdrop = (page: Page) =>
      page.evaluate(() => {
        const before = getComputedStyle(document.querySelector(".message")!, "::before");
        return {
          content: before.content,
          width: before.width,
          height: before.height,
          left: before.left,
          right: before.right,
          bottom: before.bottom,
        };
      });
    for (const { name, browser } of list) {
      const a = await openPlayer(browser, full.url, "a");
      expect(await readBackdrop(a), `${name} full`).toEqual({
        content: '""',
        width: "1280px",
        height: "300px",
        left: "0px",
        right: "0px",
        bottom: "0px",
      });
      await a.close();
      const b = await openPlayer(browser, inset.url, "a");
      expect(await readBackdrop(b), `${name} inset`).toEqual({
        content: '""',
        width: "1280px",
        height: "276px",
        left: "-80px",
        right: "-80px",
        bottom: "-40px",
      });
      await b.close();
      const c = await openPlayer(browser, bordered.url, "a");
      expect(await readBackdrop(c), `${name} bordered`).toEqual({
        content: '""',
        width: "1280px",
        height: "276px",
        left: "-81px",
        right: "-81px",
        bottom: "-41px",
      });
      await c.close();
      const d = await openPlayer(browser, vertical.url, "a");
      expect((await readBackdrop(d)).content, `${name} vertical`).toBe("none");
      await d.close();
      const e = await openPlayer(browser, reader.url, "a");
      await e.setViewportSize({ width: 390, height: 844 });
      await e.locator(".stage.lm-portrait-reader").waitFor();
      const layout = await e.evaluate(() => {
        const msg = document.querySelector(".message")!;
        const box = getComputedStyle(msg);
        const before = getComputedStyle(msg, "::before");
        return {
          boxWidth: Math.round(parseFloat(box.width)),
          width: Math.round(parseFloat(before.width)),
          left: before.left,
          right: before.right,
          bottom: before.bottom,
        };
      });
      expect(layout, `${name} portraitReader`).toEqual({
        boxWidth: 672,
        width: 720,
        left: "-24px",
        right: "-24px",
        bottom: "-64px",
      });
      // 横向きへ戻すと元の座標指定と下地グラデーションへ復帰すること
      await e.setViewportSize({ width: 1280, height: 720 });
      await e.locator(".stage.lm-portrait-reader").waitFor({ state: "detached" });
      expect(await readBackdrop(e), `${name} portraitReader -> landscape`).toEqual({
        content: '""',
        width: "1280px",
        height: "276px",
        left: "-80px",
        right: "-80px",
        bottom: "-40px",
      });
      await e.close();
    }
  });
});
