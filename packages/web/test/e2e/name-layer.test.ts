import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { decodePng } from "../../../cli/src/mobile/icon.ts";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 名前欄がメッセージウィンドウと同一の重なり階層に収まっており、メッセージ枠より前面のレイヤー（@flash, @movie, layer=overlay 画像）で
 * 名前欄も一緒に覆われること（z-index 漏れでフラッシュや動画の上に名前だけ浮き出ないこと）を画面ピクセル値で検証する。
 */

const MOVIE = resolve(import.meta.dirname, "fixtures/test-movie.webm");

const SCENARIO = `@window show
アカリ「はじまり」
@movie m.webm skip=true
アカリ「動画のあと」
@flash type=color color=#ff0000 time=60000 fade=0ms wait=false
アカリ「光の中」
`;

/** 名前欄の矩形内（境界 2px 内側）で指定 RGB 色に近いピクセルが占める割合を計算する。 */
async function nameCovered(p: Page, rgb: [number, number, number]): Promise<number> {
  const box = (await p.evaluate(`(() => { const r = document.querySelector(".message .name").getBoundingClientRect(); return { x: Math.ceil(r.left) + 2, y: Math.ceil(r.top) + 2, width: Math.floor(r.width) - 4, height: Math.floor(r.height) - 4 }; })()`)) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  const img = decodePng(await p.screenshot({ clip: box }))!;
  let near = 0;
  for (let i = 0; i < img.data.length; i += 4) if (Math.abs(img.data[i]! - rgb[0]) + Math.abs(img.data[i + 1]! - rgb[1]) + Math.abs(img.data[i + 2]! - rgb[2]) < 30) near++;
  return near / (img.data.length / 4);
}

const waitPage = (p: Page, text: string) =>
  p.waitForFunction(`window.__liminalia?.host.waiting === true && document.querySelector(".message .text")?.textContent.includes(${JSON.stringify(text)})`, null, { timeout: 60_000 });

describe.skipIf(!e2e)("名前欄と枠の上の層（ブラウザ）", { timeout: 240_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    // デフォルトではページ送り直後のコマンド（@movie）で名前欄と本文がクリアされるため（after-page.test.ts 参照）、
    // 名前欄を表示したまま前面レイヤーとの重なり順を検証できるよう ui.message.keepText: true を有効にする
    project = await startProject({ scenario: { a: SCENARIO }, config: { entry: "a", ui: { message: { keepText: true } } }, files: { "assets/video/m.webm": MOVIE } });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("@movie と @flash が枠を覆う間は、名前欄も覆う", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      await waitPage(p, "はじまり");
      const advance = () => p.evaluate("window.__liminalia.host.advance()");
      // @movie 再生中: 再生開始した動画を一時停止して CSS フィルターで純白化し、名前欄領域が 100% 白で覆われていることを確認する
      await advance();
      expect(await p.evaluate(`document.querySelector(".message .name").textContent`), name).toBe("アカリ");
      await p.waitForFunction(`(() => { const v = document.querySelector("video.lim-movie"); return !!v && getComputedStyle(v).display !== "none" && getComputedStyle(v).opacity === "1" && !v.paused && v.currentTime > 0; })()`, null, { timeout: 60_000 });
      await p.evaluate(`(() => { const v = document.querySelector("video.lim-movie"); v.pause(); v.style.filter = "brightness(0) invert(1)"; })()`);
      expect(await nameCovered(p, [255, 255, 255]), name).toBe(1);
      // スキップ可能な動画のため advance() で終了させる（一時停止した動画を再開すると WebKit で時刻が進まない場合があるため）
      await advance();
      await waitPage(p, "動画のあと");
      expect(await nameCovered(p, [255, 0, 0]), name).toBe(0);
      // 赤色フラッシュ（@flash）中も名前欄領域がフラッシュ色で覆われることを確認する
      await advance();
      await waitPage(p, "光の中");
      await p.waitForFunction(`getComputedStyle(document.querySelector(".lim-flash")).opacity === "1"`, null, { timeout: 60_000 });
      expect(await nameCovered(p, [255, 0, 0]), name).toBe(1);
      await p.close();
    }
  });
});
