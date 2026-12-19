import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, openPlayer, startProject, type TestProject } from "./harness.ts";

/**
 * クリックによる演出の早送りスキップ（背景クロスフェード、ルールトランジション、カメラ移動、暗転、@wait）と、
 * skip=false 指定コマンドおよび ui.input.skipEffects: false 設定時のスキップ抑止を実ブラウザで検証する。
 */

const SCENARIO = `@bg hill_night.webp
@window show
はじめ。
@bg hill_morning.webp time=4s
背景。
@bg hill_dusk.webp time=4s pattern=wipe-right
ルール。
@camera zoom=1.5 time=4s
カメラ。
@mask time=4s
@mask-off time=4s
暗転。
@wait 4s
待ち。
@motion-text 見出しの文字 x=200 y=200 time=4s
文字の演出。
@wait 1500ms skip=false
止めない待ち。
`;

const text = (p: Page) => p.evaluate(`document.querySelector(".message .text")?.textContent.replace("▼", "") ?? ""`) as Promise<string>;

/** 現在ページを送り、次ページのテキストが表示されるまで 250ms 間隔でクリックを繰り返して経過時間（ミリ秒）を返す。 */
async function advanceAndPress(p: Page, next: string): Promise<number> {
  await p.waitForTimeout(300);
  const start = Date.now();
  await p.evaluate("window.__liminalia.host.advance()");
  const shown = () => p.evaluate(`document.querySelector(".message .text")?.textContent.startsWith(${JSON.stringify(next)}) === true`) as Promise<boolean>;
  while (!(await shown())) {
    if (Date.now() - start > 15_000) throw new Error(`${next} が出ません`);
    await p.waitForTimeout(250);
    if (!(await shown())) await p.evaluate("window.__liminalia.host.advance()");
  }
  return Date.now() - start;
}

describe.skipIf(!e2e)("クリックで演出を早送りする（ブラウザ）", { timeout: 240_000 }, () => {
  let on: TestProject;
  let off: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    on = await startProject({ scenario: { a: SCENARIO }, config: { entry: "a" } });
    off = await startProject({ scenario: { a: SCENARIO }, config: { entry: "a", ui: { input: { skipEffects: false } } } });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await on?.close();
    await off?.close();
  });

  it("背景、ルール、カメラ、暗転、@wait はクリックで終わりまで飛び、skip=false の待ちは飛ばない", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, on.url, "a");
      expect(await text(p), name).toBe("はじめ。");
      expect(await advanceAndPress(p, "背景。"), name).toBeLessThan(2500);
      // スキップ完了後の状態: 遷移後の新しい背景画像のみが残っている
      expect(await p.evaluate(`[...document.querySelectorAll(".background img")].map((i) => i.dataset.bg)`), name).toEqual(["hill_morning.webp"]);
      expect(await advanceAndPress(p, "ルール。"), name).toBeLessThan(2500);
      expect(await p.evaluate(`[...document.querySelectorAll(".background img")].map((i) => i.dataset.bg + ":" + (i.style.maskImage || ""))`), name).toEqual(["hill_dusk.webp:"]);
      expect(await advanceAndPress(p, "カメラ。"), name).toBeLessThan(2500);
      expect(await p.evaluate(`new DOMMatrix(getComputedStyle(document.querySelector(".camera")).transform).a`), name).toBeCloseTo(1.5, 2);
      // 暗転（フェードアウト）と明転（フェードイン）の 2 段階トランジション
      expect(await advanceAndPress(p, "暗転。"), name).toBeLessThan(3500);
      expect(await advanceAndPress(p, "待ち。"), name).toBeLessThan(2500);
      // 標準プラグインコマンド（@motion-text）: 表示・待機（ctx.delay）・消去の 3 フェーズがクリックで即座に完了までスキップされる
      expect(await advanceAndPress(p, "文字の演出。"), name).toBeLessThan(2000);
      // skip=false が指定された @wait はクリックしても短縮されず指定時間まで待機する
      expect(await advanceAndPress(p, "止めない待ち。"), name).toBeGreaterThanOrEqual(1400);
      await p.close();
    }
  });

  it("ui.input.skipEffects: false なら押しても飛ばない", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, off.url, "a");
      expect(await advanceAndPress(p, "背景。"), name).toBeGreaterThanOrEqual(3800);
      await p.close();
    }
  });
});
