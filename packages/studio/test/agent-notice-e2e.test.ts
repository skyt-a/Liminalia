import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, openAiTab, openScenarioTab, request, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * 別アプリ作業中（ウィンドウ非フォーカス時）に完了した AI タスクの通知再表示 E2E テスト（`model/agent-missed.ts`）。
 * トースト通知が時間経過で消えて上部バーのバッジのみになった後、ウィンドウへフォーカスが戻った際に未対応の通知が再表示されることを検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("離れているあいだに届いた AI のお知らせ（ブラウザ）", { timeout: 180_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "agent-notice-e2e", agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("離れているあいだに出して消えたお知らせは、戻ってきたとき出し直す（バッジだけを残さない）", async () => {
    const { page, errors } = await run.open({
      init: () => {
        // ウィンドウがフォーカスを失っている（別アプリを閲覧中の）状態を模擬して開始する
        const w = window as unknown as { __focus: boolean };
        w.__focus = false;
        document.hasFocus = () => w.__focus;
      },
    });
    try {
      const mid = await openAiTab(page);
      await request(mid, { kind: "task", agents: ["local:alpha"], approval: "all", text: "足す: 戻ったときに知らせる台詞。" });
      // 「シナリオ」タブへ戻って AI ペインを閉じた状態でタスク完了を待ち、バッジ点灯と初回トースト表示を確認
      await openScenarioTab(page);
      if (await page.locator(".ai-dock-close").isVisible()) await page.locator(".ai-dock-close").click();
      expect(await page.locator(".ai-dock-toggle").getAttribute("aria-pressed")).toBe("false");
      const notice = page.locator(".notice:not([hidden])");
      await notice.waitFor({ timeout: 30_000 });
      expect(await notice.textContent()).toContain("の作業が完了しました");
      expect(await notice.locator(".notice-action").textContent()).toBe("開く");
      expect((await page.locator(".rail .rail-ai .rail-badge:not([hidden])").textContent())?.trim()).toBe("1");
      // 時間経過でトーストが非表示になりバッジのみ残るのを待つ
      await page.waitForFunction(() => document.querySelector(".notice")?.hasAttribute("hidden") === true, undefined, { timeout: 30_000 });
      expect(await page.locator(".notice:not([hidden])").count()).toBe(0);
      expect(await page.locator(".rail .rail-ai .rail-badge:not([hidden])").count()).toBe(1);
      // ウィンドウにフォーカスが戻ると同じ通知トーストが再表示されることを確認
      await page.evaluate(() => {
        (window as unknown as { __focus: boolean }).__focus = true;
        window.dispatchEvent(new Event("focus"));
      });
      await notice.waitFor({ timeout: 3000 });
      expect(await notice.textContent()).toContain("の作業が完了しました");
      // トーストの「開く」をクリックすると「AI」タブで該当タスクが開き、未読バッジが消えることを確認
      await notice.locator(".notice-action").click();
      await page.locator(".desk.ai-wide .agents-pane.mid .agent-card.is-ready").waitFor({ timeout: 10_000 });
      await page.locator(".rail .rail-ai .rail-badge[hidden]").waitFor({ state: "attached" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
