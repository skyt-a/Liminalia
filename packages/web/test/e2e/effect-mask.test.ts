import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { decodePng, encodePng, type Rgba } from "../../../cli/src/mobile/icon.ts";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * マスク範囲付き画面エフェクト（@effect の WebGL シェーダ系および @filter）を画面ピクセル値で検証する。
 * マスク内側にはエフェクトが適用され外側は無変化であること（radial-out はその逆）、およびマスク領域が黒抜けしないことを確認する
 * （DOM の style 属性のみの検証では描画欠落・黒抜けを検知できないためスクリーンショットのピクセル統計で判定する）。
 */

const W = 1280;
const H = 720;

/** 1 ピクセルごとに色が変化し暗部を含まないテスト用背景パターン（全 RGB チャンネル 64 以上）。 */
function pattern(): Rgba {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      data[i] = 64 + ((x * 7 + y * 3) % 192);
      data[i + 1] = 64 + ((y * 11 + x) % 192);
      data[i + 2] = 64 + (((x ^ y) * 5) % 192);
      data[i + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}

/** 楕円マスクの中心座標とサイズ。フェザー幅はデフォルト（短辺の 1/4）で、中心から半径の半分まではエフェクト 100% 領域となる。 */
const CX = 360;
const CY = 240;
const SIZE = 260;
const MASK = `${CX} ${CY} ${SIZE} ${SIZE}`;

const SCENARIO = `@bg pattern.png
@window show
はじまり。
@effect mosaic strength=16 mask="radial ${MASK}"
範囲の中のモザイク。
@effect-off
@effect ripple strength=14 mask="radial-out ${MASK}"
範囲の外の波紋。
@effect-off
@effect zoom-blur strength=20 layer=base mask="radial ${MASK}"
背景の層の範囲のぼかし。
@effect-off
@effect mosaic strength=16
全体のモザイク。
@effect-off
@filter grayscale=100 mask="radial ${MASK}"
範囲の中の白黒。
@filter-off
@filter grayscale=100 mask="radial-out ${MASK}"
範囲の外の白黒。
@filter-off
おわり。
`;

/** マスク内側（中心から半径の 0.4 倍以内）とマスク外側（メッセージ枠より上の右側領域）のサンプリング座標群。 */
const INSIDE: [number, number][] = [];
const OUTSIDE: [number, number][] = [];
for (let dy = -50; dy <= 50; dy += 5) for (let dx = -50; dx <= 50; dx += 5) if (dx * dx + dy * dy <= 52 * 52) INSIDE.push([CX + dx, CY + dy]);
for (let y = 40; y <= 420; y += 12) for (let x = 760; x <= 1240; x += 12) OUTSIDE.push([x, y]);
/** フェザー境界帯（半径の 0.6〜0.9 倍のリング領域、元画像とエフェクト画像がブレンドされる区間）のサンプリング座標群。 */
const BAND: [number, number][] = [];
for (let a = 0; a < 360; a += 6) for (const k of [0.6, 0.75, 0.9]) BAND.push([Math.round(CX + Math.cos((a * Math.PI) / 180) * k * (SIZE / 2)), Math.round(CY + Math.sin((a * Math.PI) / 180) * k * (SIZE / 2))]);

/** 指定座標群の平均輝度を計算する。 */
const brightness = (img: Rgba, points: [number, number][]) => points.reduce((sum, [x, y]) => sum + at(img, x, y).reduce((a, b) => a + b, 0) / 3, 0) / points.length;

interface Stats {
  /** ベース画像から色が変化したピクセルの割合。 */
  changed: number;
  /** 黒抜け（全 RGB チャンネルが 24 未満）したピクセルの割合。 */
  black: number;
  /** グレースケール化（RGB チャンネル間の最大差が 6 以下）したピクセルの割合。 */
  gray: number;
}

const at = (img: Rgba, x: number, y: number) => {
  const i = (y * img.width + x) * 4;
  return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!] as const;
};

function stats(shot: Rgba, base: Rgba, points: [number, number][]): Stats {
  let changed = 0;
  let black = 0;
  let gray = 0;
  for (const [x, y] of points) {
    const a = at(shot, x, y);
    const b = at(base, x, y);
    if (Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) > 24) changed++;
    if (Math.max(...a) < 24) black++;
    if (Math.max(...a) - Math.min(...a) <= 6) gray++;
  }
  const n = points.length;
  return { changed: changed / n, black: black / n, gray: gray / n };
}

const shot = async (p: Page): Promise<Rgba> => decodePng(await p.screenshot())!;

describe.skipIf(!e2e)("範囲を決めた画面効果の画素（ブラウザ）", { timeout: 240_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { a: SCENARIO },
      config: { entry: "a" },
      before: (dir) => writeFileSync(join(dir, "assets/backgrounds/pattern.png"), encodePng(pattern(), false)),
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("範囲の中だけが変わり、外は元のまま。radial-out はその逆。範囲の中は黒く抜けない", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: W, height: H } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      const page = async (text: string) => {
        await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes(${JSON.stringify(text)})`, undefined, { timeout: 30_000 });
        // エフェクト適用と文字送りが完了するまで待機する
        await p.waitForTimeout(700);
      };
      const next = () => p.mouse.click(1000, 600);
      await page("はじまり");
      const base = await shot(p);
      // 初期状態ではマスク内外ともに背景パターンが黒抜けせず描画されていることを確認する
      expect(stats(base, base, INSIDE).black, name).toBe(0);

      const check = async (text: string, inside: "changed" | "same", outside: "changed" | "same", kind: keyof Stats = "changed") => {
        await next();
        await page(text);
        const img = await shot(p);
        const i = stats(img, base, INSIDE);
        const o = stats(img, base, OUTSIDE);
        const label = `${name} ${text} 中 ${JSON.stringify(i)} 外 ${JSON.stringify(o)}`;
        expect(i.black, label).toBe(0);
        expect(o.black, label).toBe(0);
        if (inside === "changed") expect(i[kind], label).toBeGreaterThan(0.5);
        else expect(i.changed, label).toBeLessThan(0.02);
        if (outside === "changed") expect(o[kind], label).toBeGreaterThan(0.5);
        else expect(o.changed, label).toBeLessThan(0.02);
        // フェザー境界帯で輝度が落ち込まない（元画像とエフェクト画像のブレンド時に背面の下地黒が透けない）ことを確認する
        expect(brightness(img, BAND) / brightness(base, BAND), label).toBeGreaterThan(0.9);
      };
      await check("範囲の中のモザイク", "changed", "same");
      await check("範囲の外の波紋", "same", "changed");
      await check("背景の層の範囲のぼかし", "changed", "same");
      await check("全体のモザイク", "changed", "changed");
      // マスク付き @filter は backdrop-filter で描画されるが、Playwright の WebKit スクリーンショット撮影ではキャプチャされない制限があるため Chromium で検証する
      if (name === "chromium") {
        await check("範囲の中の白黒", "changed", "same", "gray");
        await check("範囲の外の白黒", "same", "changed", "gray");
      }
      await p.close();
    }
  });
});
