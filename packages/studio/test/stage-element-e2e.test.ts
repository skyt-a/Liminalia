import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Frame, Page } from "playwright-core";
import { fakeAcp, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * プレビュー上で状態復元された背景や立ち絵をコメント・AI 相談の対象要素として記録する E2E テスト（docs/design/ai-mode.md 第 10 章 4）。
 * シナリオの特定行へジャンプするとプレビューはステージ状態をスナップショットから再構築するため、背景や立ち絵の DOM 要素には発生元の行属性（data-lim-source）が付かない。
 * その場合、プレイヤー側は要素の種別と名前のみを返し、発生元のコマンド行は Studio 側が持続トラック状態から逆引きする。
 * - プレビュー上の立ち絵や背景をクリックしてコメントを追加すると、要素情報（種別と名前）が記録されること
 * - 「要素を選択」で立ち絵や背景をクリックすると、それを表示したコマンド行（@chara / @bg）が対象として選択されること
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("プレビューで復元した背景と立ち絵の要素（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "stage-element-e2e", agents: [fakeAcp("consult", "Consult", "fake-acp-consult.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  type Thread = { id: string; file: string; line: number; stage?: { x: number; y: number; element?: { kind: string; name?: string } }; comments: { body: string }[] };
  const threads = async () => ((await (await run.get("reviews")).json()) as { threads: Thread[] }).threads;
  async function stageFrame(page: Page): Promise<Frame> {
    await expect.poll(() => page.frames().some((x) => x.url().includes("studio=1")), { timeout: 30_000 }).toBe(true);
    return page.frames().find((x) => x.url().includes("studio=1"))!;
  }
  /** iframe 内要素の相対位置（fx, fy は 0〜1 の比率）を Studio メインページのスクリーン座標に変換する。 */
  async function pointOf(frame: Frame, selector: string, fx: number, fy: number): Promise<{ x: number; y: number }> {
    const inner = await frame.evaluate(
      ({ selector, fx, fy }) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        return { x: r.left + r.width * fx, y: r.top + r.height * fy, width: innerWidth };
      },
      { selector, fx, fy },
    );
    const box = (await (await frame.frameElement()).boundingBox())!;
    const scale = box.width / inner.width;
    return { x: box.x + inner.x * scale, y: box.y + inner.y * scale };
  }
  /** シナリオの指定行へジャンプし、プレビューがステージ状態を再構築して該当テキストを表示するまで待機する。 */
  async function jump(page: Page, frame: Frame, line: number, text: string): Promise<void> {
    await page.evaluate((l) => (window as any).__liminaliaStudioApp.debug.editor.gotoLine(l), line);
    await frame.waitForFunction((t) => document.querySelector(".message .text")?.textContent?.includes(t), text, { timeout: 30_000 });
    // 立ち絵のフェードイン完了まで待機する（状態から再構築された立ち絵には data-lim-source が付かない）
    await frame.waitForFunction(() => {
      const s = document.querySelector<HTMLElement>('.sprite[data-who="アカリ"]');
      return !!s && !s.dataset.limSource && Number(getComputedStyle(s).opacity) > 0.9;
    }, undefined, { timeout: 30_000 });
  }
  /** プレビューのコメントモードで指定座標をクリックしてコメントを投稿し、作成されたスレッドとカードのサブタイトル（要素名）を返す。 */
  async function comment(page: Page, at: { x: number; y: number }, body: string): Promise<Thread & { sub: string }> {
    const before = new Set((await threads()).map((t) => t.id));
    await page.locator(".stage-mark").click();
    await page.locator(".stage-mark-layer").waitFor();
    await page.waitForTimeout(400);
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(300);
    await page.mouse.click(at.x, at.y);
    const card = page.locator(".stage-mark-card");
    await card.waitFor();
    const sub = (await card.locator(".stage-mark-sub").textContent()) ?? "";
    const shot = card.locator(".stage-mark-shot .agents-cb");
    if ((await shot.count()) > 0 && (await shot.getAttribute("aria-checked")) === "true") await shot.click();
    await card.locator(".stage-mark-input").fill(body);
    await card.locator(".stage-mark-post").click();
    await card.waitFor({ state: "detached" });
    await expect.poll(async () => (await threads()).some((t) => !before.has(t.id)), { timeout: 10_000 }).toBe(true);
    return { ...(await threads()).find((t) => !before.has(t.id))!, sub };
  }

  it("行へ飛んだあとの立ち絵と背景を押してコメントを付けると、要素の種類と名前が記録される", async () => {
    const { page, errors } = await run.open();
    try {
      const frame = await stageFrame(page);
      await frame.waitForSelector(".message[data-lim-source]", { timeout: 60_000 });
      // 30 行目へジャンプする（26 行目の @chara で表示されたアカリがステージ上に存在する状態）
      await jump(page, frame, 30, "ちりんと鳴った");
      // 状態から再構築された背景要素にも data-lim-source 属性は付与されない
      expect(await frame.evaluate(() => [...document.querySelectorAll<HTMLElement>(".background > [data-bg]")].map((b) => [b.dataset.bg, b.dataset.limSource ?? null]))).toEqual([["hill_dusk.webp", null]]);

      // 立ち絵の上部（顔付近のメッセージウィンドウと重ならない位置）をクリックしてコメントする
      const sprite = await comment(page, await pointOf(frame, '.sprite[data-who="アカリ"]', 0.5, 0.2), "立ち絵が大きい");
      expect(sprite).toMatchObject({ file: "start", line: 30 });
      expect(sprite.stage?.element).toEqual({ kind: "sprite", name: "アカリ" });
      expect(sprite.sub).toContain("立ち絵 アカリ");
      // 背景の左上隅（立ち絵やメッセージウィンドウと重ならない位置）をクリックしてコメントする
      const bg = await comment(page, await pointOf(frame, ".background", 0.06, 0.08), "空の色を暗くしたい");
      expect(bg).toMatchObject({ file: "start", line: 30 });
      expect(bg.stage?.element).toEqual({ kind: "background", name: "hill_dusk.webp" });
      expect(bg.sub).toContain("背景 hill_dusk.webp");
      // メッセージウィンドウへのコメントも従来どおり記録される
      const message = await comment(page, await pointOf(frame, ".message", 0.5, 0.5), "言い回しがかたい");
      expect(message.stage?.element).toEqual({ kind: "message" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("「要素を選択」で、行へ飛んだあとの立ち絵と背景を押すと、それを出した行が対象になる", async () => {
    const { page, errors } = await run.open();
    try {
      const frame = await stageFrame(page);
      await frame.waitForSelector(".message[data-lim-source]", { timeout: 60_000 });
      await jump(page, frame, 30, "ちりんと鳴った");
      const pick = async (at: { x: number; y: number }, label: RegExp) => {
        await page.locator(".stage-pick").click();
        await page.locator(".pick-layer.is-fixed").waitFor();
        await frame.waitForFunction(() => !!document.getElementById("lm-pick"));
        await page.mouse.move(at.x, at.y);
        // プレイヤー側の選択オーバーレイがホバー中の要素をハイライトし、種別と名前を表示する
        await frame.waitForFunction((re) => [...document.querySelectorAll("#lm-pick div div")].some((d) => new RegExp(re).test(d.textContent ?? "")), label.source);
        await page.mouse.click(at.x, at.y);
        await page.locator(".pick-ask").waitFor();
        const chip = (await page.locator(".pick-ask-head .agents-chip").textContent()) ?? "";
        await page.locator(".pick-ask-close").click();
        await page.locator(".pick-ask").waitFor({ state: "detached" });
        return chip;
      };
      // 立ち絵をクリックすると発生元である 26 行目の @chara アカリ が選択される
      expect(await pick(await pointOf(frame, '.sprite[data-who="アカリ"]', 0.5, 0.2), /立ち絵\s+アカリ/)).toBe("start.lim 26 行　立ち絵");
      // 背景をクリックすると発生元である 19 行目の @bg hill_dusk.webp が選択される
      expect(await pick(await pointOf(frame, ".background", 0.06, 0.08), /背景\s+hill_dusk\.webp/)).toBe("start.lim 19 行　背景");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
