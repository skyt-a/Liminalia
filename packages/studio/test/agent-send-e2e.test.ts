import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Locator } from "playwright-core";
import { fakeAcp, openAiTab, pickAgents, send, setKind, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * タスク送信直後の会話画面への即時遷移および選択行テキスト添付の E2E テスト（docs/design/ai-mode.md 第 6 章）。
 * 大規模プロジェクトで `GET /agents` の一覧再取得が遅い場合でも、送信レスポンスの新規レコードを先行反映して待たずに会話画面へ遷移することを確認する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("依頼を送信したあとの画面の切り替え（ブラウザ）", { timeout: 180_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "agent-send-e2e", agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("依頼の一覧の読み直しが遅くても、送信したらすぐ、その依頼の会話へ移る", async () => {
    const { page, errors } = await run.open();
    try {
      const mid = await openAiTab(page);
      // 事前に 1 件目の依頼を作成し、一覧に既存タスクがある状態を作る
      await setKind(mid, "task");
      await pickAgents(mid, ["local:alpha"]);
      await send(mid, "足す: 一つ目の依頼の台詞。");
      await mid.locator(".agent-card").first().waitFor();
      // 「新しい依頼」を押して新規コンポーザー画面へ戻る
      await page.locator(".agents-pane.list .agents-new").click();
      await mid.locator(".agents-new-request .agents-prompt").waitFor();
      await setKind(mid, "task");
      const prompt = "足す: 画面がすぐ変わることを確かめる台詞。";
      await mid.locator(".agents-prompt").fill(prompt);
      // `GET /agents` の応答を 8 秒遅延させ、一覧再取得が重い状況を再現する
      const slow = /\/__liminalia\/studio\/api\/agents(\?.*)?$/;
      await page.route(slow, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        await new Promise((resolve) => setTimeout(resolve, 8000));
        // テスト終了後のページクローズで中断されたリクエストのエラーは無視する
        await route.continue().catch((e: unknown) => void e);
      });
      const started = Date.now();
      await mid.locator(".agents-send").click();
      // 8 秒の一覧再取得を待たず即座に新規依頼の会話画面へ遷移することを確認
      await mid.locator(".agents-title", { hasText: prompt }).waitFor({ timeout: 4000 });
      expect(Date.now() - started).toBeLessThan(4000);
      expect(await mid.locator(".agent-card").count()).toBeGreaterThan(0);
      // 左ペインの依頼一覧にも即座に新規アイテムが追加・選択されていることを確認
      expect(await page.locator(".agents-pane.list .agents-item.on .agents-item-title").textContent()).toBe(prompt);
      await page.unroute(slow);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("依頼に、選んだ行の本文を添えられる。読み取りの欄で添えるかを切り替え、送信すると、会話の頼みの下に、添えた本文を開いて見られる", async () => {
    const { page, errors } = await run.open();
    type Target = { file: string; line?: number; to?: number; label?: string; text?: string };
    const records = async () => ((await (await run.get("agents")).json()) as { tasks: { prompt: string; target?: Target }[] }).tasks;
    /** コンテキスト範囲ポップオーバー内の「選んだ行 N 行の本文を添付」チェック行を開く。 */
    const attachRow = async (mid: Locator): Promise<Locator> => {
      if ((await mid.locator(".agents-scope-chip").getAttribute("aria-expanded")) !== "true") await mid.locator(".agents-scope-chip").click();
      await mid.locator(".agents-scope-pop").waitFor();
      return mid.locator('.agents-scope-pop [data-scope="attach"]');
    };
    /** 「@ 対象を追加」メニューからシーン `#night` を対象チップとして固定する。 */
    const pinNight = async (mid: Locator) => {
      await mid.locator(".agents-mention-chip").click();
      await mid.locator('.agents-mention-pop .agents-pop-item[data-mention="#night"]').click();
      await mid.locator('.agents-tgt[data-target="fixed"]', { hasText: "#night" }).waitFor();
    };
    try {
      const mid = await openAiTab(page);
      // 初期表示時は既存依頼が自動選択されておらず新規コンポーザーが開いていることを確認し、依頼モードに切り替える
      await mid.locator(".agents-new-request .agents-prompt").waitFor();
      await setKind(mid, "task");
      await pickAgents(mid, ["local:alpha"]);
      // カーソル行の「いまの選択」チップを外して対象なし（プロジェクト全体）にすると、行本文添付オプションが非表示になることを確認
      await mid.locator('.agents-tgt[data-target="live"] .agents-tgt-x').click();
      await mid.locator(".agents-tgt").waitFor({ state: "detached" });
      expect(await (await attachRow(mid)).count()).toBe(0);
      await page.keyboard.press("Escape");
      // シーン `#night` を対象に固定すると該当シーン行数分の本文添付オプションが表示され、既定で ON になることを確認
      await pinNight(mid);
      await mid.locator('.agents-tgt[data-target="live"] .agents-tgt-x').click();
      let row = await attachRow(mid);
      await row.waitFor();
      expect(await row.textContent()).toMatch(/^選んだ行 \d+ 行の本文を添付$/);
      expect(await row.locator(".agents-cb").getAttribute("aria-checked")).toBe("true");
      // チェック操作で添付の OFF / ON を切り替えられることを確認
      await row.locator(".agents-cb").click();
      expect(await row.locator(".agents-cb").getAttribute("aria-checked")).toBe("false");
      await row.locator(".agents-cb").click();
      expect(await row.locator(".agents-cb").getAttribute("aria-checked")).toBe("true");
      await page.keyboard.press("Escape");
      // 本文添付 ON で送信すると会話ログに添付テキストが表示されることを確認
      await send(mid, "足す: 選んだ行を見て足す一つ目の台詞。");
      const attached = mid.locator(".agents-attached:not([data-attached])");
      await attached.waitFor();
      expect(await attached.locator("summary").textContent()).toMatch(/^選択範囲 \d+ 行を添付済み$/);
      await attached.locator("summary").click();
      const shown = (await attached.locator(".agents-attached-text").textContent()) ?? "";
      expect(shown.trim().length).toBeGreaterThan(0);
      const first = (await records()).find((t) => t.prompt.includes("一つ目の台詞"));
      expect(first?.target).toMatchObject({ file: "start", label: "night" });
      expect(first?.target?.text).toBe(shown);
      // 本文添付 OFF で送信するとレコードにも会話ログにも選択行テキストが含まれないことを確認
      await page.locator(".agents-pane.list .agents-new").click();
      await mid.locator(".agents-new-request .agents-prompt").waitFor();
      await setKind(mid, "task");
      await pinNight(mid);
      await mid.locator('.agents-tgt[data-target="live"] .agents-tgt-x').click();
      row = await attachRow(mid);
      await row.locator(".agents-cb").click();
      expect(await row.locator(".agents-cb").getAttribute("aria-checked")).toBe("false");
      await page.keyboard.press("Escape");
      await send(mid, "足す: 選んだ行を添えない二つ目の台詞。");
      await mid.locator(".agents-me-text", { hasText: "二つ目の台詞" }).waitFor();
      expect(await mid.locator(".agents-attached").count()).toBe(0);
      const second = (await records()).find((t) => t.prompt.includes("二つ目の台詞"));
      expect(second?.target).toMatchObject({ file: "start", label: "night" });
      expect(second?.target?.text).toBeUndefined();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
