import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * @image で表示する SVG アセットのブラウザ動作を検証する。内部スクリプトがゲームページのオリジンで実行されず、画像が従来と同じサイズで描画されることを確認する。
 * 開発サーバーは .svg レスポンスにスクリプト実行を禁止する Content-Security-Policy を付与する（直接開いた場合も実行されない）。
 */

/** width / height 属性を持つ SVG。 */
const SIZED = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#c00"/></svg>`;
/** viewBox のみを持つ SVG（固有サイズを持たず、アスペクト比のみを持つ）。 */
const VIEWBOX = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#0c0"/></svg>`;
/** 内部スクリプトから親ページの DOM 属性を書き換えようとするテスト用 SVG。 */
const SCRIPTED = `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><rect width="50" height="50" fill="#00c"/><script>try { (window.parent || window).document.documentElement.dataset.svgRan = "1" } catch (e) {} try { window.top.document.documentElement.dataset.svgRan = "1" } catch (e) {}</script></svg>`;

const scenario = `@image sized.svg name=sized x=0 y=0 time=0ms
@image viewbox.svg name=viewbox x=200 y=0 time=0ms
@image sized.svg name=wide x=0 y=200 width=240 time=0ms
@image scripted.svg name=scripted x=400 y=0 time=0ms
@window show
出した。
@stop
`;

describe.skipIf(!e2e)("SVG の画像（ブラウザ）", { timeout: 120_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { a: scenario },
      config: { entry: "a" },
      before: (dir) => {
        const folder = join(dir, "assets", "characters");
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, "sized.svg"), SIZED);
        writeFileSync(join(folder, "viewbox.svg"), VIEWBOX);
        writeFileSync(join(folder, "scripted.svg"), SCRIPTED);
      },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("中のスクリプトは動かず、絵は今までと同じ大きさで出る", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("出した")`);
      // 読み込み完了後に遅延実行されるスクリプトの待機時間を確保する
      await p.waitForTimeout(1_000);
      expect.soft(await p.evaluate(() => document.documentElement.dataset.svgRan ?? null), name).toBeNull();
      const boxes = await p.evaluate(() =>
        Object.fromEntries(
          ["sized", "viewbox", "wide", "scripted"].map((n) => {
            const el = document.querySelector<HTMLElement>(`.lim-img[data-name="${n}"]`);
            const r = el?.getBoundingClientRect();
            return [n, r ? { tag: el!.tagName.toLowerCase(), width: Math.round(r.width), height: Math.round(r.height) } : null];
          }),
        ),
      );
      // 描画サイズは従来の <object> 読み込み時と一致する（ステージが 1280×720 のため画面座標と一致）。
      // viewBox のみの SVG は、Chromium では配置位置からステージ右端までの幅（1280 - 200）、WebKit ではステージ全幅に合わせてアスペクト比を維持する
      expect.soft(boxes, name).toMatchObject({
        sized: { width: 120, height: 80 },
        viewbox: name === "webkit" ? { width: 1280, height: 640 } : { width: 1080, height: 540 },
        wide: { width: 240, height: 160 },
        scripted: { width: 50, height: 50 },
      });
      // 画像が正常にデコード・描画されていることを確認する（読み込み失敗時の <img> は naturalWidth が 0 になる）
      const drawn = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>(".lim-img")].map((el) => (el instanceof HTMLImageElement ? el.complete && el.naturalWidth > 0 : el.tagName)));
      expect.soft(drawn, name).toEqual([true, true, true, true]);
      await p.close();
    }
  });

  it("開発サーバーは .svg にスクリプトを止める Content-Security-Policy を付ける", async () => {
    const r = await fetch(`${project.url}assets/characters/scripted.svg`);
    expect(r.headers.get("content-type")).toContain("image/svg+xml");
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    const ranged = await fetch(`${project.url}assets/characters/scripted.svg`, { headers: { range: "bytes=0-9" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-security-policy")).toContain("sandbox");
  });
});
