import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 表示人数に応じた立ち位置読み替え（autoLayout.byCount）のアニメーション挙動を検証する。
 * 前ページ時点で既に表示されていた立ち絵は読み替え後の位置へスライド移動し、同一ページの手前で同時に新規登場する立ち絵はスライドせず最初から読み替え後の位置に出現する。
 */

/** 2 人が同一ページの手前で同時に登場するシナリオ（2 人目の登場時点で 1 人目はまだ画面に表示されていない）。 */
const together = `@bg hill_dusk.webp
@window show
はじまり。
@chara アカリ at=left time=600ms
@chara ソウ at=right time=600ms
二人。
`;

/** 1 人目が表示されたページの後、次ページの手前で 2 人目が登場するシナリオ。 */
const later = `@bg hill_dusk.webp
@window show
@chara アカリ at=left time=0ms
一人。
@chara ソウ at=right time=600ms
二人。
`;

/** 1 人目の登場後、本文を挟まず @wait で待機してから 2 人目が登場するシナリオ（待機中に 1 人目は既に画面に見えている）。 */
const waited = `@bg hill_dusk.webp
@window show
はじまり。
@chara アカリ at=left time=0ms
@wait 1500ms
@chara ソウ at=right time=600ms
二人。
`;

/** 1 人目が即時表示（time=0ms）された直後に待機なしで 2 人目が登場するシナリオ（1 人目単独の表示フレームはない）。 */
const instant = `@bg hill_dusk.webp
@window show
はじまり。
@chara アカリ at=left time=0ms
@chara ソウ at=right time=600ms
二人。
`;

/** 本文の後に 1 人目が登場して選択肢表示中ずっと見えており、選択後に 2 人目が登場するシナリオ。 */
const chosen = `@bg hill_dusk.webp
@window show
はじまり。
@chara アカリ at=left time=0ms
@choice
- 進む -> #go
@end
# go
@chara ソウ at=right time=600ms
二人。
`;

/** 本文の後に 2 人が登場して待機後に 1 人が退場完了し、残った 1 人の人数読み替えが解除されるシナリオ。 */
const hidden = `@bg hill_dusk.webp
@window show
はじまり。
@chara アカリ at=left time=0ms
@chara ソウ at=right time=0ms
@wait 1500ms
@chara-hide ソウ time=600ms wait=true
一人。
`;

/** 1 人目の登場後、本文を挟まず完了待ちを伴う背景切り替え（@bg デフォルト）を経て 2 人目が登場するシナリオ。 */
const afterBg = `@bg hill_dusk.webp
@window show
はじまり。
@chara アカリ at=left time=0ms
@bg hill_night.webp time=1500ms
@chara ソウ at=right time=600ms
二人。
`;

/** cast.json 未登録の人物（立ち絵非表示）を含む 2 人状態。ステージ状態上の人数は 2 人となるため Studio のシーン情報と同様に位置を読み替える。 */
const missing = `@bg hill_dusk.webp
@window show
@chara 謎 at=right time=0ms
@chara アカリ at=left time=0ms
二人。
`;

/** 指定キャラクターの立ち絵の left 座標と、left を変化させる実行中アニメーションの有無を取得する。 */
const state = (p: Page, who: string) =>
  p.evaluate((who) => {
    const el = document.querySelector<HTMLElement>(`.sprite[data-who="${who}"]`)!;
    return {
      left: parseFloat(el.style.left),
      sliding: el.getAnimations().some((a) => (a.effect as KeyframeEffect).getKeyframes().some((f) => f.left !== undefined)),
    };
  }, who);

describe.skipIf(!e2e)("人数による立ち位置の読み替え（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { together, later, waited, instant, chosen, hidden, missing, afterBg },
      config: { entry: "together", autoLayout: { byCount: { "2": { left: "left-wide" } } } },
      // cast.json の立ち絵フレームに読み替え先ポジション（left-wide: left より 100px 左）を追加する
      before(dir) {
        const path = join(dir, "cast.json");
        const cast = JSON.parse(readFileSync(path, "utf8"));
        for (const entry of Object.values<{ appearances: Record<string, { variants: Record<string, { frame?: { positions?: Record<string, { left: number; top: number }> } }> }> }>(cast.cast)) {
          for (const appearance of Object.values(entry.appearances)) {
            for (const variant of Object.values(appearance.variants)) {
              const positions = variant.frame?.positions;
              if (positions?.left) positions["left-wide"] = { left: positions.left.left - 100, top: positions.left.top };
            }
          }
        }
        writeFileSync(path, JSON.stringify(cast));
      },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("同じ文の前でいっしょに出た立ち絵は、滑らずに読み替え先から出る", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=together`);
      await p.waitForFunction('document.querySelector(".message .text")?.textContent.includes("はじまり")');
      await p.waitForTimeout(300);
      await p.mouse.click(640, 80);
      await p.waitForSelector('.sprite[data-who="ソウ"]', { state: "attached" });
      const during = await state(p, "アカリ");
      expect(during.sliding, name).toBe(false);
      await p.waitForTimeout(900);
      expect((await state(p, "アカリ")).left, name).toBeCloseTo(during.left, 0);
      await p.close();
    }
  });

  it("前の文のときに見えていた立ち絵は、読み替え先へ滑る", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=later`);
      await p.waitForFunction('document.querySelector(".message .text")?.textContent.includes("一人")');
      await p.waitForTimeout(300);
      const before = await state(p, "アカリ");
      await p.mouse.click(640, 80);
      await p.waitForSelector('.sprite[data-who="ソウ"]', { state: "attached" });
      expect((await state(p, "アカリ")).sliding, name).toBe(true);
      await p.waitForTimeout(900);
      expect((await state(p, "アカリ")).left, name).toBeCloseTo(before.left - 100, 0);
      await p.close();
    }
  });

  /** 指定ラベルから開始し、対象テキストのページでクリックして立ち絵が描画されるまで待機する。 */
  const openAt = async (browser: Browser, start: string, text: string) => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await p.goto(`${project.url}?autostart=1&start=${start}`);
    await p.waitForFunction((t) => document.querySelector(".message .text")?.textContent?.includes(t), text);
    await p.waitForTimeout(300);
    return p;
  };

  it("立ち絵を出せない人物（キャストに無い）も、人数には状態のとおりに数える", async () => {
    for (const { name, browser } of list) {
      // 単独表示時の left 座標を取得する
      const one = await openAt(browser, "later", "一人");
      const left = (await state(one, "アカリ")).left;
      await one.close();
      const p = await openAt(browser, "missing", "二人");
      expect(await p.evaluate(() => Object.keys(window.__liminalia!.runtime()!.state.stage.sprites).sort()), name).toEqual(["アカリ", "謎"]);
      expect((await state(p, "アカリ")).left, name).toBeCloseTo(left - 100, 0);
      await p.close();
    }
  });

  it("文を挟まずに @wait で待つ間に見えていた立ち絵は、読み替え先へ滑る", async () => {
    for (const { name, browser } of list) {
      const p = await openAt(browser, "waited", "はじまり");
      await p.mouse.click(640, 80);
      await p.waitForSelector('.sprite[data-who="アカリ"]', { state: "attached" });
      await p.waitForTimeout(500);
      const before = await state(p, "アカリ");
      await p.waitForSelector('.sprite[data-who="ソウ"]', { state: "attached", timeout: 5000 });
      expect((await state(p, "アカリ")).sliding, name).toBe(true);
      await p.waitForTimeout(900);
      expect((await state(p, "アカリ")).left, name).toBeCloseTo(before.left - 100, 0);
      await p.close();
    }
  });

  it("終わるまで待つ命令（背景の切り替え）の間に見えていた立ち絵は、読み替え先へ滑る", async () => {
    for (const { name, browser } of list) {
      const p = await openAt(browser, "afterBg", "はじまり");
      await p.mouse.click(640, 80);
      await p.waitForSelector('.sprite[data-who="アカリ"]', { state: "attached" });
      await p.waitForTimeout(500);
      const before = await state(p, "アカリ");
      await p.waitForSelector('.sprite[data-who="ソウ"]', { state: "attached", timeout: 5000 });
      expect((await state(p, "アカリ")).sliding, name).toBe(true);
      await p.waitForTimeout(900);
      expect((await state(p, "アカリ")).left, name).toBeCloseTo(before.left - 100, 0);
      await p.close();
    }
  });

  it("すぐに出て見る間の無かった立ち絵（time=0ms の直後に次の人物）は、滑らずに読み替え先に置く", async () => {
    for (const { name, browser } of list) {
      const p = await openAt(browser, "instant", "はじまり");
      await p.mouse.click(640, 80);
      await p.waitForSelector('.sprite[data-who="ソウ"]', { state: "attached" });
      expect((await state(p, "アカリ")).sliding, name).toBe(false);
      await p.close();
    }
  });

  it("選択肢の間に見えていた立ち絵は、選んだあとに並べ方が変わると読み替え先へ滑る", async () => {
    for (const { name, browser } of list) {
      const p = await openAt(browser, "chosen", "はじまり");
      await p.mouse.click(640, 80);
      await p.waitForSelector(".choices button");
      await p.waitForTimeout(300);
      const before = await state(p, "アカリ");
      await p.locator(".choices button").first().click();
      await p.waitForSelector('.sprite[data-who="ソウ"]', { state: "attached" });
      expect((await state(p, "アカリ")).sliding, name).toBe(true);
      await p.waitForTimeout(900);
      expect((await state(p, "アカリ")).left, name).toBeCloseTo(before.left - 100, 0);
      await p.close();
    }
  });

  it("@wait の間に見えていた立ち絵は、ほかの人物が消えて読み替えが外れると元の位置へ滑る", async () => {
    for (const { name, browser } of list) {
      const p = await openAt(browser, "hidden", "はじまり");
      await p.mouse.click(640, 80);
      await p.waitForSelector('.sprite[data-who="ソウ"]', { state: "attached" });
      await p.waitForTimeout(500);
      const before = await state(p, "アカリ");
      // 退場フェード中にスライド移動が発生したかをフレーム単位で監視・記録する
      await p.evaluate(`window.__slid = false; (function watch() {
        const el = document.querySelector('.sprite[data-who="アカリ"]');
        if (el && el.getAnimations().some((a) => a.effect.getKeyframes().some((f) => f.left !== undefined))) window.__slid = true;
        requestAnimationFrame(watch);
      })()`);
      await p.waitForSelector('.sprite[data-who="ソウ"]', { state: "detached", timeout: 5000 });
      await p.waitForTimeout(300);
      expect(await p.evaluate("window.__slid"), name).toBe(true);
      expect((await state(p, "アカリ")).left, name).toBeCloseTo(before.left + 100, 0);
      await p.close();
    }
  });
});
