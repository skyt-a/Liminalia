import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, pickAgents, setKind, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * タスク実行途中からの「すべて自動許可」への切り替え E2E テスト:
 * 1. 承認カード上の「以後はすべて自動許可」を押すと、現在の承認待ちと後続の承認リクエスト（ネットワーク・コマンド含む）がすべて自動通過して完了すること
 * 2. 会話ヘッダーのボタンから「編集を自動許可に戻す」／「すべて自動許可に変更」をトグル切り替えできること
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("依頼の途中からのすべて自動許可への切り替え（ブラウザ）", { timeout: 120_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "approval-switch-e2e",
      agents: [fakeAcp("approvals", "Approvals", "fake-acp-approvals.mjs")],
    });
  }, 120_000);

  afterAll(async () => {
    await run?.close();
  });

  it("承認カードの「以後はすべて自動許可」で後続も自動承認され、会話ヘッダーからもモードを切り替えられる", async () => {
    const { page, errors } = await run.open();
    try {
      await page.locator(".rail .rail-ai").click();
      const mid = page.locator(".desk.ai-wide .agents-pane.mid");
      await mid.waitFor();

      await setKind(mid, "task");
      await pickAgents(mid, ["local:approvals"], { approval: "" });

      const plan = JSON.stringify([
        [{ name: "c1", kind: "execute", title: "node check-1.js", rawInput: { command: "node check-1.js" } }],
        [{ name: "c2", kind: "execute", title: "curl https://example.com", rawInput: { command: "curl https://example.com" } }],
      ]);
      await mid.locator(".agents-prompt").fill(`順番に実行してください\n承認: ${plan}`);
      await mid.locator(".agents-send").click();

      // 1 回目のコマンド承認待ちで停止し、承認カードと会話ヘッダーの双方に切り替えボタンが表示されることを確認
      const apprBtn = mid.locator(".agents-appr-all");
      await apprBtn.waitFor({ timeout: 30_000 });
      expect(await apprBtn.textContent()).toBe("以後はすべて自動許可");
      expect(await mid.locator(".agents-approval-switch").textContent()).toBe("すべて自動許可に変更");

      // 「以後はすべて自動許可」を押すと 1 回目と 2 回目（ネットワーク）の承認が両方自動許可され、確認待ち（ready）まで完了することを確認
      await apprBtn.click();
      await mid.locator(".agent-card.is-ready").waitFor({ timeout: 30_000 });
      expect(await mid.locator(".agent-card.is-ready").textContent()).toContain("answers=c1:ok,c2:ok");
      expect(await mid.locator(".agents-thread-head").textContent()).toContain("承認 すべて自動許可");
      expect(await mid.locator(".agents-thread-head").textContent()).toContain("作業コピー外にもアクセス可能");

      // 会話ヘッダーのボタンから「編集を自動許可に戻す」および再度の「すべて自動許可に変更」が切り替えられることを確認
      const headerSwitch = mid.locator(".agents-approval-switch");
      expect(await headerSwitch.textContent()).toBe("編集を自動許可に戻す");
      await headerSwitch.click();
      await expect.poll(() => mid.locator(".agents-thread-head").textContent()).toContain("承認 編集を自動許可");
      expect(await headerSwitch.textContent()).toBe("すべて自動許可に変更");

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
