import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/** メッセージウィンドウ内の顔グラフィック表示（ui.face）を実ブラウザで検証する。 */

const BODY = resolve(import.meta.dirname, "fixtures/layer-body.png"); // 100×200 の赤色テスト画像
const TOP = resolve(import.meta.dirname, "fixtures/layer-top.png"); // 上半分が青色、下半分が透明のテスト画像

const cast = {
  speakers: ["ユイ", "ソウ"],
  cast: {
    // 差分ごとに専用の顔画像ファイルを指定するキャラクター
    ユイ: { appearances: { default: { variants: { normal: { image: "yui/body.png", face: "yui/face.png" } } } } },
    // レイヤー合成立ち絵から上半分を自動切り出しするキャラクター
    ソウ: {
      appearances: {
        default: {
          face: { x: 0, y: 0, width: 100, height: 100 },
          layers: [
            { name: "body", options: { base: "sou/body.png" }, default: "base" },
            { name: "top", options: { blue: "sou/top.png" } },
          ],
          variants: { normal: { image: "", parts: {} }, blue: { image: "", parts: { top: "blue" } } },
        },
      },
    },
  },
};

const scenario = `@window show
ユイ「いち」
@chara ユイ normal
ユイ「に」
地の文。
@face ソウ blue
ソウ「さん」
`;

/** 顔ウィンドウの表示状態（表示有無、画像種別、サイズ、上部中央の色、本文左余白の有無）を取得する。 */
const look = (p: Page) =>
  p.evaluate(`(async () => {
    const m = document.querySelector(".message");
    const img = m.querySelector(".face");
    const shown = m.classList.contains("has-face") && getComputedStyle(img).display !== "none";
    let color = null;
    if (shown) {
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const [r, , b] = g.getImageData(50, 50, 1, 1).data;
      color = r > 200 && b < 50 ? "red" : b > 200 && r < 50 ? "blue" : "other";
    }
    return { shown, src: shown ? (img.src.startsWith("blob:") ? "blob" : img.src.split("/").pop().split("?")[0]) : null, size: shown ? [img.naturalWidth, img.naturalHeight] : null, color, padded: parseFloat(getComputedStyle(m).paddingLeft) > 200 };
  })()`) as Promise<{ shown: boolean; src: string | null; size: number[] | null; color: string | null; padded: boolean }>;

describe.skipIf(!e2e)("顔ウィンドウ（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { a: scenario },
      config: { entry: "a", ui: { face: { show: "offstage" } } },
      files: { "assets/characters/yui/body.png": BODY, "assets/characters/yui/face.png": TOP, "assets/characters/sou/body.png": BODY, "assets/characters/sou/top.png": TOP },
      before: (dir) => writeFileSync(join(dir, "cast.json"), JSON.stringify(cast)),
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("話者の顔を出し、立ち絵を表示中（offstage）と地の文では隠す", async () => {
    for (const { browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      const page = async (text: string) => {
        await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes(${JSON.stringify(text)})`);
        await p.waitForTimeout(500);
        return look(p);
      };
      expect(await page("いち")).toEqual({ shown: true, src: "face.png", size: [100, 200], color: "blue", padded: true });
      await p.mouse.click(640, 360);
      expect(await page("に")).toMatchObject({ shown: false, padded: false });
      await p.mouse.click(640, 360);
      expect(await page("地の文")).toMatchObject({ shown: false });
      await p.mouse.click(640, 360);
      // ステージ上に立ち絵を表示していないキャラクターは @face 指定の表情を使い、合成立ち絵の上半分（青色）が切り出される
      expect(await page("さん")).toEqual({ shown: true, src: "blob", size: [100, 100], color: "blue", padded: true });
      await p.close();
    }
  });
});
