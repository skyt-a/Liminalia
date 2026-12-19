import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { decodePng } from "../../../cli/src/mobile/icon.ts";
import { colorVisionMatrix } from "../../src/system/color-vision.ts";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 色覚サポートフィルター（コンフィグの「色覚の補正」）を画面ピクセル値で検証する。
 * ステージ内の要素（背景塗りと毎フレーム再描画される Canvas）に同一のカラーマトリクスが適用されることを確認する。
 * また、補正有効中はステージ内の Canvas を独立コンポジットレイヤーに分離する（WebKit で SVG フィルター適用下の Canvas が更新されるたびに
 * ステージ全体が再ラスタライズされてパーティクル等でフレームレートが低下するのを防ぐため）。
 */

const BG: [number, number, number] = [200, 60, 40];
const CANVAS: [number, number, number] = [40, 160, 90];

/** RGB 値に色覚補正マトリクスを適用した期待値（0〜255 クランプ）を計算する。 */
function corrected(kind: "protan" | "deutan" | "tritan", c: [number, number, number]): number[] {
  const m = colorVisionMatrix(kind);
  return [0, 1, 2].map((r) => Math.round(Math.min(1, Math.max(0, m[r * 5]! * (c[0] / 255) + m[r * 5 + 1]! * (c[1] / 255) + m[r * 5 + 2]! * (c[2] / 255))) * 255));
}

/** スクリーンショットから指定座標 (x, y) の RGB ピクセル値を取得する。 */
async function pixel(p: Page, x: number, y: number): Promise<number[]> {
  const img = decodePng(await p.screenshot({ clip: { x, y, width: 1, height: 1 }, scale: "css" }));
  if (!img) throw new Error("画面写真を読めません");
  return Array.from(img.data.slice(0, 3));
}

const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 4);

describe.skipIf(!e2e)("色覚の補正（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { a: `@bg color=#${BG.map((v) => v.toString(16).padStart(2, "0")).join("")} time=0ms\n@window show\nはじまり。\n` },
      config: { entry: "a" },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("背景と毎コマ描き直すキャンバスに同じ行列がかかり、かけている間はキャンバスを別の層にする", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("はじまり")`);
      // エフェクトレイヤー上に毎フレーム単色で再描画する Canvas を配置する（パーティクル演出と同等の構成）
      await p.evaluate(`(() => {
        const c = document.createElement("canvas");
        c.className = "t-canvas";
        c.width = 400; c.height = 200;
        Object.assign(c.style, { position: "absolute", left: "600px", top: "100px", width: "400px", height: "200px" });
        document.querySelector(".layer.fx").append(c);
        const g = c.getContext("2d");
        const draw = () => { if (!c.isConnected) return; g.clearRect(0, 0, 400, 200); g.fillStyle = "rgb(${CANVAS.join(",")})"; g.fillRect(0, 0, 400, 200); requestAnimationFrame(draw); };
        draw();
      })()`);
      const willChange = () => p.evaluate(`getComputedStyle(document.querySelector(".t-canvas")).willChange`);
      await p.waitForTimeout(300);
      expect(await pixel(p, 200, 150), name).toEqual(BG);
      expect(await pixel(p, 800, 200), name).toEqual(CANVAS);
      expect(await willChange(), name).toBe("auto");
      for (const kind of ["deutan", "protan", "tritan"] as const) {
        await p.evaluate(`window.__liminalia.system.updateSettings({ colorVision: "${kind}" })`);
        await p.waitForTimeout(300);
        const bg = await pixel(p, 200, 150);
        const canvas = await pixel(p, 800, 200);
        expect(near(bg, corrected(kind, BG)), `${name} ${kind} 背景 ${bg} / ${corrected(kind, BG)}`).toBe(true);
        expect(near(canvas, corrected(kind, CANVAS)), `${name} ${kind} キャンバス ${canvas} / ${corrected(kind, CANVAS)}`).toBe(true);
        expect(await willChange(), `${name} ${kind}`).toBe("transform");
      }
      // 色覚補正をオフに戻すと元のピクセル色に戻り、Canvas のコンポジットレイヤー指定も解除される
      await p.evaluate(`window.__liminalia.system.updateSettings({ colorVision: "" })`);
      await p.waitForTimeout(300);
      expect(await pixel(p, 200, 150), name).toEqual(BG);
      expect(await pixel(p, 800, 200), name).toEqual(CANVAS);
      expect(await willChange(), name).toBe("auto");
      await p.close();
    }
  });
});
