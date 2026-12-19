import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 揺れアニメーション付き立ち絵（cast.json の model.type: "sway"、WebGL キャンバス描画）も @chara の flip=true で通常の立ち絵と同様に反転し、
 * 差分フレームに反転軸（frame.flipAxis）があればその軸を中心に反転することを検証する。
 * プラグイン立ち絵（Live2D / Spine）の反転は model-plugins.test.ts で検証する。
 */

const flipped = `@bg hill_dusk.webp
@window show
@chara アカリ smile at=center flip=true time=0ms
@chara ソウ at=left flip=true time=0ms
反転。
`;

const plain = `@bg hill_dusk.webp
@window show
@chara アカリ smile at=center time=0ms
@chara ソウ at=left time=0ms
そのまま。
`;

// 反転状態を維持したまま、通常差分から揺れ差分へ同一フレーム内で切り替える（フレーム適用後にキャンバスが生成される順序を確認する）
const swap = `@bg hill_dusk.webp
@window show
@chara アカリ normal at=center flip=true time=0ms
いち。
@chara アカリ smile time=0ms
に。
`;

/** アカリの smile 差分の反転軸（画像左端からの px）。 */
const AXIS = 150;

/** 立ち絵フレーム、内部画像（直下の img）、揺れ立ち絵キャンバスの画面上の矩形と、キャンバスの水平スケール（反転時は負値）を計測する。 */
const measureParts = (p: Page, who: string, canvasClass: string) =>
  p.evaluate(
    ({ who, canvasClass }) => {
      const el = document.querySelector<HTMLElement>(`.sprite[data-who="${who}"]`)!;
      const img = el.querySelector<HTMLImageElement>(":scope > img")!;
      const canvas = el.querySelector<HTMLCanvasElement>(`:scope > canvas.${canvasClass}`);
      const rect = (e: Element) => {
        const r = e.getBoundingClientRect();
        return { left: r.left, width: r.width, center: r.left + r.width / 2 };
      };
      const t = canvas ? getComputedStyle(canvas).transform : "none";
      return { box: rect(el), pic: rect(img), natural: img.naturalWidth, canvas: canvas ? rect(canvas) : null, scaleX: t === "none" ? 1 : new DOMMatrixReadOnly(t).a };
    },
    { who, canvasClass },
  );

describe.skipIf(!e2e)("揺れる立ち絵の反転（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { flipped, plain, swap },
      config: { entry: "flipped" },
      before(dir) {
        const path = join(dir, "cast.json");
        const cast = JSON.parse(readFileSync(path, "utf8"));
        // アニメーションで描画範囲が変動しないよう揺れ強度を 0 に固定する
        const still = { type: "sway", strength: 0, hair: 0 };
        const akari = cast.cast["アカリ"].appearances.default.variants;
        akari.smile.model = still;
        akari.smile.frame.flipAxis = AXIS;
        cast.cast["ソウ"].model = still;
        writeFileSync(path, JSON.stringify(cast));
      },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  const open = async (browser: Browser, start: string, text: string) => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await p.goto(`${project.url}?autostart=1&start=${start}`);
    await p.waitForFunction((t) => document.querySelector(".message .text")?.textContent?.includes(t), text);
    await p.waitForTimeout(300);
    return p;
  };

  it("揺れる立ち絵のキャンバスを、軸のある差分は軸で、軸の無い差分は枠の中央で裏返す。反転しなければ裏返さない", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, "flipped", "反転");
      const akari = await measureParts(p, "アカリ", "sprite-sway");
      expect(akari.canvas, `${name} 揺れる立ち絵のキャンバス`).not.toBeNull();
      // 画像は指定軸を中心に反転する（sprite-flip-axis.test.ts と同様）
      const axis = (AXIS / akari.natural) * akari.box.width;
      expect(akari.pic.left, name).toBeCloseTo(akari.box.left + 2 * axis - akari.box.width, 0);
      // キャンバスも画像と同じ軸で反転する（キャンバスはフレームより左右均等に広いため中心が画像中心と一致し、サイズは変化しない）
      expect(akari.scaleX, name).toBeLessThan(0);
      expect(akari.canvas!.center, name).toBeCloseTo(akari.pic.center, 0);
      expect(akari.canvas!.width, name).toBeGreaterThan(akari.box.width);
      // 反転軸のない差分はフレーム中央で反転する（描画範囲は変わらない）
      const sou = await measureParts(p, "ソウ", "sprite-sway");
      expect(sou.scaleX, name).toBeLessThan(0);
      expect(sou.canvas!.center, name).toBeCloseTo(sou.box.center, 0);
      await p.close();

      const q = await open(browser, "plain", "そのまま");
      for (const who of ["アカリ", "ソウ"]) {
        const m = await measureParts(q, who, "sprite-sway");
        expect(m.scaleX, `${name} ${who}`).toBe(1);
        expect(m.canvas!.center, `${name} ${who}`).toBeCloseTo(m.box.center, 0);
      }
      await q.close();
    }
  });

  it("反転したまま揺れる差分に替えても、新しく作ったキャンバスを軸で裏返す", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, "swap", "いち");
      await p.waitForFunction(() => window.__liminalia!.host.waiting);
      await p.keyboard.press("Enter");
      await p.waitForFunction(() => document.querySelector(".message .text")?.textContent?.includes("に"));
      await p.waitForFunction(() => !!document.querySelector('.sprite[data-who="アカリ"] > canvas.sprite-sway'));
      const m = await measureParts(p, "アカリ", "sprite-sway");
      expect(m.scaleX, name).toBeLessThan(0);
      expect(m.canvas!.center, name).toBeCloseTo(m.pic.center, 0);
      expect(m.pic.center, name).not.toBeCloseTo(m.box.center, 0);
      await p.close();
    }
  });
});

/**
 * 非同期読み込み後にキャンバスを追加するテスト用プラグイン（生成から 300ms 後にフレームより左右 10% ずつ広いキャンバスを追加）でも、
 * 追加時点で反転状態と反転軸が即座に適用されることを検証する。
 */
const LATE_PLUGIN = `export default {
  name: "late-part",
  extensions: {
    spriteParts: {
      late: (ctx) => {
        let canvas = null;
        const timer = setTimeout(() => {
          canvas = document.createElement("canvas");
          canvas.className = "sprite-late";
          Object.assign(canvas.style, { position: "absolute", left: "-10%", top: "0", width: "120%", height: "100%", pointerEvents: "none" });
          ctx.el.append(canvas);
        }, 300);
        return { update() {}, dispose() { clearTimeout(timer); canvas?.remove(); } };
      },
    },
  },
};
`;

const late = `@bg hill_dusk.webp
@window show
@chara アカリ at=center flip=true time=0ms
@chara ソウ at=left flip=true time=0ms
あとから。
`;

describe.skipIf(!e2e)("あとからキャンバスを足す部品の反転（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { late },
      config: { entry: "late" },
      plugin: LATE_PLUGIN,
      before(dir) {
        const path = join(dir, "cast.json");
        const cast = JSON.parse(readFileSync(path, "utf8"));
        cast.cast["アカリ"].model = { type: "late" };
        cast.cast["アカリ"].appearances.default.variants.normal.frame.flipAxis = AXIS;
        cast.cast["ソウ"].model = { type: "late" };
        writeFileSync(path, JSON.stringify(cast));
      },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("あとから足したキャンバスも、軸のある差分は軸で、軸の無い差分は枠の中央で裏返す", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=late`);
      await p.waitForFunction(() => document.querySelector(".message .text")?.textContent?.includes("あとから"));
      await p.waitForFunction(() => document.querySelectorAll(".sprite > canvas.sprite-late").length === 2);
      await p.waitForTimeout(100);
      const akari = await measureParts(p, "アカリ", "sprite-late");
      expect(akari.scaleX, name).toBeLessThan(0);
      expect(akari.pic.center, name).not.toBeCloseTo(akari.box.center, 0);
      expect(akari.canvas!.center, name).toBeCloseTo(akari.pic.center, 0);
      const sou = await measureParts(p, "ソウ", "sprite-late");
      expect(sou.scaleX, name).toBeLessThan(0);
      expect(sou.canvas!.center, name).toBeCloseTo(sou.box.center, 0);
      await p.close();
    }
  });
});
