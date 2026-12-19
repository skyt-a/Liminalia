import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Frame, Page } from "playwright-core";
import { fakeAcp, openScenarioTab, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * プレビュー画面の「要素を選択」E2E テスト（docs/design/ai-mode.md 第 10 章 4）。
 * プレビューツールバーの「要素を選択」からゲーム画面上の要素をクリックすると、該当行を対象にしたポップオーバー入力欄が開き、
 * その場での即時送信または「エージェントで開く」による AI タブへの引き継ぎができること（クリックでゲーム本文が進行しないこと）を検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("プレビューの要素を選択（制作画面。ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "pick-e2e", agents: [fakeAcp("consult", "Consult", "fake-acp-consult.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  /** URL マーカーに一致するプレイヤー iframe を取得する。 */
  async function playerFrame(page: Page, mark: string): Promise<Frame> {
    await expect.poll(() => page.frames().some((x) => x.url().includes(mark)), { timeout: 30_000 }).toBe(true);
    return page.frames().find((x) => x.url().includes(mark))!;
  }
  /** 縮小表示されている iframe 内の要素座標を Studio 親ページのビューポート座標へ変換する。 */
  async function pointOf(frame: Frame, selector: string, fy = 0.5): Promise<{ x: number; y: number }> {
    const inner = await frame.evaluate(
      ({ selector, fy }) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height * fy, width: innerWidth };
      },
      { selector, fy },
    );
    const box = (await (await frame.frameElement()).boundingBox())!;
    const scale = box.width / inner.width;
    return { x: box.x + inner.x * scale, y: box.y + inner.y * scale };
  }
  // 行末のクリック待ち記号（▼）の表示タイミングに左右されないよう除去して本文テキストを取得する
  const messageText = (frame: Frame) => frame.evaluate(() => (document.querySelector(".message .text")?.textContent ?? "").replace(/▼$/, ""));
  /** タイプライター文字送りが完了して本文が安定するまで待機し、確定テキストを返す。 */
  async function settledText(frame: Frame): Promise<string> {
    let last = "";
    await expect
      .poll(
        async () => {
          const now = await messageText(frame);
          const same = now === last && now !== "";
          last = now;
          return same;
        },
        { timeout: 30_000, interval: 400 },
      )
      .toBe(true);
    return last;
  }
  /** 「要素を選択」モードを有効化してプレビュー内のメッセージウィンドウをクリックし、ミニ入力欄を開く。 */
  async function pickMessage(page: Page, frame: Frame): Promise<void> {
    await page.locator(".stage-pick").click();
    expect(await page.locator(".stage-pick").getAttribute("aria-pressed")).toBe("true");
    await page.locator(".pick-layer.is-fixed").waitFor();
    await frame.waitForFunction(() => !!document.getElementById("lm-pick"));
    const spot = await pointOf(frame, ".message", 0.5);
    await page.mouse.move(spot.x, spot.y);
    // プレイヤー側でホバー中要素のハイライト枠と要素種別ラベルが表示されることを確認
    await frame.waitForFunction(() => [...document.querySelectorAll("#lm-pick div div")].some((d) => /メッセージウィンドウ/.test(d.textContent ?? "")));
    await page.mouse.click(spot.x, spot.y);
    await page.locator(".pick-ask").waitFor();
  }

  it("「要素を選択」で要素を押すと、小さな入力欄が開く。「エージェントで開く」で、対象と指示を持って「AI」のタブへ移り、その場の送信では相談が始まる", async () => {
    const { page, errors } = await run.open();
    const frame = await playerFrame(page, "studio=1");
    await frame.waitForSelector(".message[data-lim-source]", { timeout: 60_000 });
    const before = await settledText(frame);
    await pickMessage(page, frame);
    // 要素選択クリックによってゲーム本文が進行せず、選択モードが終了することを確認
    expect(await messageText(frame)).toBe(before);
    expect(await page.locator(".stage-pick").getAttribute("aria-pressed")).toBe("false");
    expect(await page.locator(".pick-layer.is-fixed").isVisible()).toBe(false);
    expect(await page.locator(".pick-ask-head .agents-chip").textContent()).toMatch(/start\.lim \d+ 行　メッセージウィンドウ/);
    // デフォルト種別が「相談」であり、指示文を入力するまで送信ボタンが無効であることを確認
    expect(await page.locator(".pick-ask-bar .agents-seg.on").textContent()).toBe("相談");
    expect(await page.locator(".pick-ask-send").isDisabled()).toBe(true);
    // 「エージェントで開く」で AI タブが開き、送信せずに選択対象タグと入力テキストがコンポーザーへ引き継がれることを確認
    await page.locator(".pick-ask-text").fill("この台詞を短くしてください");
    await page.locator(".pick-ask-open").click();
    const mid = page.locator(".desk.ai-wide .agents-pane.mid");
    await mid.locator(".agents-tgt").waitFor({ timeout: 10_000 });
    expect(await page.locator(".pick-ask").count()).toBe(0);
    expect(await mid.locator(".agents-tgt").count()).toBe(1);
    expect(await mid.locator(".agents-tgt .agents-tgt-text").textContent()).toMatch(/^start\.lim \d+ 行$/);
    expect(await mid.locator(".agents-prompt").inputValue()).toBe("この台詞を短くしてください");
    // AI タブには作業コピーで実行する新規依頼として引き継ぐ。その場での相談は下で別途検証する。
    expect(await mid.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
    expect(await page.locator(".agents-pane.list .agents-item").count()).toBe(0);
    // 「シナリオ」タブに戻って再度要素を選択し、ポップオーバーからその場で相談を即時送信する
    await openScenarioTab(page);
    await pickMessage(page, frame);
    await page.locator(".pick-ask-text").fill("この台詞の言い回しを相談したい");
    const count = async () => ((await (await run.get("agents")).json()) as { tasks: unknown[] }).tasks.length;
    const tasksBefore = await count();
    await page.locator(".pick-ask-send").click();
    await page.locator(".pick-ask").waitFor({ state: "detached" });
    expect(await count()).toBe(tasksBefore + 1);
    const { tasks } = (await (await run.get("agents")).json()) as { tasks: { consult?: { mode: string } }[] };
    expect(tasks.some((t) => t.consult?.mode === "chat")).toBe(true);
    // 送信完了トースト（「依頼を見る」アクション付き）が表示されることを確認
    const notice = page.locator(".notice", { hasText: "送信しました。依頼一覧で確認できます" });
    await notice.waitFor();
    expect(await notice.locator(".notice-action").textContent()).toBe("依頼を見る");
    // Esc キーで要素選択待機モードをキャンセルできることを確認
    await page.locator(".stage-pick").click();
    // オーバーレイ層にフォーカスが移った状態で Esc を押して解除されることを確認
    await page.waitForFunction(() => document.activeElement?.classList.contains("pick-layer") === true);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator(".stage-pick").getAttribute("aria-pressed")).toBe("false");
    expect(errors).toEqual([]);
    await page.close();
  });
});
