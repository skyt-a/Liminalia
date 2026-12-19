import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 図鑑マップ（data/archive.json の map カテゴリ）およびマップ選択（data/investigation.json の maps[].background）の画像解決を実ブラウザで検証する。
 * いずれも backgrounds ディレクトリを優先して探索し、存在しない場合は旧配置の images ディレクトリへフォールバックすることを確認する。
 */

const FIXTURES = resolve(import.meta.dirname, "fixtures");

const SCENARIO = `@bg hill_night.webp
はじまり。
@set game.met = true
@archive
@map-choice now result=temp.where
@map-choice before result=temp.where
おわり。
@stop
`;

const ARCHIVE = {
  categories: [
    { id: "now", label: "今の置き場所", type: "map", map: "maps/now.png" },
    { id: "before", label: "前の置き場所", type: "map", map: "maps/before.png" },
  ],
  entries: [
    { id: "a", category: "now", title: "駅", x: 40, y: 30, if: "game.met" },
    { id: "b", category: "before", title: "丘", x: 60, y: 40, if: "game.met" },
  ],
};

const MAPS = {
  maps: {
    now: { background: "maps/now.png", spots: [{ id: "s", label: "駅", rect: { x: 100, y: 300, width: 120, height: 60 } }] },
    before: { background: "maps/before.png", spots: [{ id: "h", label: "丘", rect: { x: 400, y: 300, width: 120, height: 60 } }] },
  },
};

/** 指定した <img> 要素の読み込み完了を待ち、naturalWidth > 0 を満たした時点の src URL を返す。 */
const loaded = (p: Page, selector: string) =>
  p.waitForFunction((s) => {
    const img = document.querySelector<HTMLImageElement>(s);
    return img && img.complete && img.naturalWidth > 0 ? img.currentSrc || img.src : null;
  }, selector, { timeout: 10_000 }).then((h) => h.jsonValue() as Promise<string>);

describe.skipIf(!e2e)("図鑑の地図と地図の選択の絵を探すフォルダ（ブラウザ）", { timeout: 240_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    project = await startProject({
      scenario: { a: SCENARIO },
      config: { entry: "a" },
      // 現行配置（assets/backgrounds）と旧配置（assets/images）の双方にテスト画像を配置する
      files: { "assets/backgrounds/maps/now.png": join(FIXTURES, "stripes.png"), "assets/images/maps/before.png": join(FIXTURES, "layer-top.png") },
      before: (dir) => {
        mkdirSync(join(dir, "data"), { recursive: true });
        writeFileSync(join(dir, "data", "archive.json"), JSON.stringify(ARCHIVE));
        writeFileSync(join(dir, "data", "investigation.json"), JSON.stringify(MAPS));
      },
    });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("backgrounds にある地図も、前の images にある地図も出る", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      const until = async (selector: string) => {
        for (let i = 0; i < 20 && (await p.locator(selector).count()) === 0; i++) {
          await p.mouse.click(640, 650);
          await p.waitForTimeout(300);
        }
        await p.waitForSelector(selector, { timeout: 20_000 });
      };
      // 図鑑マップでの解決確認
      await until(".lm-archive");
      expect(await loaded(p, ".lm-archive-board-image"), name).toContain("/backgrounds/maps/now.png");
      await p.locator('.lm-tab[data-category="before"]').click();
      expect(await loaded(p, ".lm-archive-board-image"), name).toContain("/images/maps/before.png");
      await p.locator(".lm-archive .lm-close").click();
      // マップ選択画面での解決確認
      await until(".lm-map-choice");
      expect(await loaded(p, ".lm-map-choice-bg"), name).toContain("/backgrounds/maps/now.png");
      await p.locator('.lm-map-choice-spot[data-spot="s"]').click();
      await p.locator(".lm-map-choice-go").click();
      await p.waitForSelector('.lm-map-choice-spot[data-spot="h"]', { timeout: 20_000 });
      expect(await loaded(p, ".lm-map-choice-bg"), name).toContain("/images/maps/before.png");
      await p.close();
    }
  });
});
