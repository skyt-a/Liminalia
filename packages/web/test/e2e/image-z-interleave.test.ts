import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/** layer=fg0 指定の @image が立ち絵レイヤーと同一のスタッキングコンテキストに配置され、zindex と @chara の z が相互に前後関係を構成できることを実ブラウザで検証する。 */

const BODY = resolve(import.meta.dirname, "fixtures/layer-body.png"); // 100×200 の赤色テスト画像
const TOP = resolve(import.meta.dirname, "fixtures/layer-top.png");

const cast = {
  speakers: ["ユイ", "カナ"],
  cast: {
    ユイ: { appearances: { default: { layers: [{ name: "body", options: { base: "yui/body.png" }, default: "base" }], variants: { normal: { image: "", parts: {} } } } } },
    カナ: { appearances: { default: { layers: [{ name: "body", options: { base: "yui/top.png" }, default: "base" }], variants: { normal: { image: "", parts: {} } } } } },
  },
};

// 背面から カナ(z=2) → @image(zindex=3) → ユイ(z=4) の順で重なるよう同一座標に配置する
const entry = `@window show
@chara カナ normal x=0 z=2
@image yui/body.png folder=characters layer=fg0 zindex=3 x=0 y=0 time=0ms wait=false
@chara ユイ normal x=0 z=4
重なりの確認。
`;

describe.skipIf(!e2e)("fg0 の画像と立ち絵の重なり順（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { a: entry },
      config: { entry: "a" },
      files: { "assets/characters/yui/body.png": BODY, "assets/characters/yui/top.png": TOP },
      before: (dir) => writeFileSync(join(dir, "cast.json"), JSON.stringify(cast)),
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("画像が z の小さい立ち絵の上・大きい立ち絵の下に入る", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1`);
      await p.waitForSelector(".lm-title");
      await p.locator('.lm-title-button[data-role="start"]').click();
      await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes("重なり")`);
      await p.waitForTimeout(500);
      const probe = await p.evaluate(`(() => {
        const sprites = document.querySelector(".layer.sprites");
        const img = sprites?.querySelector(".lim-img");
        const who = (el) => el?.dataset?.who ?? null;
        // 重なりの上から順に z-index の数値を並べる
        const items = [...(sprites?.children ?? [])].map((el) => ({
          kind: el.classList.contains("sprite") ? "sprite" : "image",
          who: who(el),
          z: el.style.zIndex || "auto",
        }));
        return { inSprites: !!img, items };
      })()`);
      const z = (probe as { items: { z: string }[] }).items.map((i) => Number(i.z));
      expect((probe as { inSprites: boolean }).inSprites, name).toBe(true);
      // z=2 の立ち絵、zindex=3 の画像、z=4 の立ち絵が同一の sprites レイヤー内に昇順の z-index で並んでいる
      expect(z.sort((a, b) => a - b), name).toEqual([2, 3, 4]);
      await p.close();
    }
  });
});
