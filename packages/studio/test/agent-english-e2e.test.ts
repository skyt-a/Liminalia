import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, openAiTab, request, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * 英語 UI 表示時のタスク履歴メッセージ翻訳 E2E テスト（`model/record-text.ts` → `client/record-text.ts`）。
 * 日本語で記録された失敗理由・進捗メッセージ・承認レベルラベル・失敗カードの操作ボタンが英語 UI 上で英語表示されることを検証する。
 */
/** 英語 UI 上に未翻訳の日本語文字（かな・漢字）が残っていないか判定する正規表現。 */
const JAPANESE = /[぀-ヿ㐀-鿿]/;

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("英語の表示で、記録の文（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "english-e2e",
      agents: [
        // 起動直後に終了コード 3 で異常終了するテスト用エージェント定義
        { id: "local:broken", name: "Broken", protocol: "acp", command: process.execPath, args: ["-e", "process.exit(3)"] },
        fakeAcp("alpha", "Alpha", "fake-acp.mjs"),
      ],
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("失敗の理由が英語で出る（日本語の表示では、記録のままの日本語）", async () => {
    const reasons: Record<string, string> = {};
    const retry: Record<string, string> = {};
    for (const lang of ["en", "ja"]) {
      const { page, errors } = await run.open({ locale: lang === "en" ? "en-US" : "ja-JP", query: `?lang=${lang}` });
      try {
        // 「AI」タブで Broken エージェントにタスク依頼を送信する
        const mid = await openAiTab(page);
        await request(mid, { kind: "task", agents: ["local:broken"], text: lang === "en" ? "Add a line" : "一行足す" });
        const card = mid.locator(".agent-card.is-failed");
        await card.locator(".agent-error").first().waitFor({ timeout: 60_000 });
        reasons[lang] = (await card.locator(".agent-error").first().textContent()) ?? "";
        retry[lang] = (await card.locator(".agent-retry").textContent()) ?? "";
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
    expect(reasons.en).toBe("The agent exited (3)");
    expect(reasons.ja).toBe("エージェントが終わりました（3）");
    // 失敗カードの「再実行」ボタンも UI 言語に応じて表示されることを確認
    expect(retry.ja).toBe("再実行");
    expect(retry.en).not.toMatch(JAPANESE);
  });

  it("案の名前に添える、選んだ設定の名前（承認の段階）が、英語で出る", async () => {
    const { page, errors } = await run.open({ locale: "en-US", query: "?lang=en" });
    try {
      // 承認レベルを「毎回確認」に設定してタスク依頼を送信する
      const mid = await openAiTab(page);
      await request(mid, { kind: "task", agents: ["local:alpha"], approval: "ask", text: "Add a line" });
      // 承認待ちタスクのヘッダーチップに付く承認レベル名が英語化され、日本語が残らないことを確認
      await mid.locator(".agent-approval button.primary").waitFor({ timeout: 30_000 });
      const chips = await mid.locator(".agents-thread-head .agents-chip").allTextContents();
      expect(chips.join(" | ")).toContain("Alpha Ask every time");
      expect(chips.join(" ")).not.toMatch(JAPANESE);
      // 承認カード本体およびコンポーザーにも未翻訳の日本語が含まれないことを確認
      const approval = (await mid.locator(".agent-approval").textContent()) ?? "";
      expect(approval).not.toMatch(JAPANESE);
      expect(await mid.locator(".agents-cmp-wrap .agents-send").textContent()).not.toMatch(JAPANESE);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
