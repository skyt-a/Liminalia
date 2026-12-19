import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, openAiTab, request, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * 「この案について質問」E2E テスト（docs/design/ai-mode.md 第 6 章「行き来」）。
 * タスク提案のフォローアップ入力欄から当該提案の変更差分を添付した読み取り専用の質問に切り替えられ、送信先エージェントもその提案のエージェントに絞られることを検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("案について質問（ブラウザ）", { timeout: 180_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "agent-ask-e2e", agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs"), fakeAcp("consult", "Consult", "fake-acp-consult.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("依頼の案の入力欄から、その案の変更を添えて、読み取りだけで質問する", async () => {
    const { page, errors } = await run.open();
    try {
      // 「AI」タブで Alpha に「すべて自動許可」で依頼を送り、承認待ちなしで確認待ちの提案を作成する
      const mid = await openAiTab(page);
      await request(mid, { kind: "task", agents: ["local:alpha"], approval: "all", text: "足す: アカリ「あ、流れ星」" });
      await mid.locator(".agent-card.is-ready").waitFor({ timeout: 60_000 });

      // 追加依頼コンポーザー上の「この案について質問」を押すと相談モードに切り替わり、対象提案タグ・担当エージェント・対象ファイルがセットされることを確認
      const wrap = mid.locator(".agents-cmp-wrap");
      expect(await wrap.locator(".agents-cmp").getAttribute("data-kind")).toBe("follow-up");
      await wrap.locator(".agents-ask").click();
      await wrap.locator(".agents-about").waitFor({ timeout: 30_000 });
      expect(await wrap.locator(".agents-about").textContent()).toContain("案 A の変更について");
      expect(await wrap.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
      expect(await wrap.locator(".agents-agent-chip").textContent()).toContain("Alpha");
      expect(await wrap.locator('.agents-tgt[data-target="fixed"]').count()).toBe(1);
      // 質問モード中は「この案について質問」ボタンが非表示になることを確認
      expect(await wrap.locator(".agents-ask").count()).toBe(0);

      // 送信すると質問文の下に提案の変更差分が添付され、送信完了後に提案タグが解除されることを確認
      let sent: { prompt?: string; target?: { file?: string }; agents?: ({ id: string } | string)[] } | null = null;
      await page.route("**/agents/tasks", async (route) => {
        sent = route.request().postDataJSON() as typeof sent;
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tasks: [] }) });
      });
      await wrap.locator(".agents-prompt").fill("この台詞は、アカリらしいですか？");
      await wrap.locator(".agents-prompt").press("ControlOrMeta+Enter");
      await expect.poll(() => sent, { timeout: 10_000 }).not.toBeNull();
      const body = sent!;
      expect(body.prompt).toMatch(/^この台詞は、アカリらしいですか？\n\n---\n以下は、案 A の変更です。この案について質問します。/);
      expect(body.prompt).toContain("[scenario/start.lim]");
      expect(body.prompt).toMatch(/\n\+ *アカリ「あ、流れ星」/);
      expect(body.agents?.map((a) => (typeof a === "string" ? a : a.id))).toEqual(["local:alpha"]);
      expect(body.target?.file).toBe("start");
      await wrap.locator(".agents-about").waitFor({ state: "detached" });

      // 質問対象の提案タグが × ボタンで手動解除できることを確認
      await page.unroute("**/agents/tasks");
      await wrap.locator(".agents-ask").click();
      await wrap.locator(".agents-about").waitFor({ timeout: 30_000 });
      await wrap.locator(".agents-about .agents-tgt-x").click();
      await wrap.locator(".agents-about").waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
