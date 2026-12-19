import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Frame } from "playwright-core";
import { fakeAcp, openAiTab, startStudio, startTask, type StudioRun } from "./ai-e2e.ts";

/**
 * 案の比較画面における「並べてテストプレイ」の選択肢同期 E2E テスト（docs/design/ai-mode.md 第 9 章）。
 * 各プレビュー iframe が通知する `play-offered` から選択肢一覧を集約し、選択したテキストの枝を全フレーム一斉に進められることを検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("案の比較の選択肢（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "compare-choice",
      agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")],
      // 冒頭すぐに選択肢が出現するシナリオを用意する
      before: (root) => writeFileSync(join(root, "scenario", "start.lim"), "どちらにしますか。\n@choice\n- また来ます -> #again\n- 帰ります -> #leave\n@end\n#again\n来ます。\n@stop\n#leave\n帰ります。\n@stop\n"),
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("枠が出した選択肢が選べる文として並び、選ぶと、すべての枠でその選択肢が選ばれる", async () => {
    // 同一プロンプトを 2 つの設定で並列実行して 2 件の提案を作成する
    await startTask(run, { prompt: "足す: AI が足した行。", agents: ["local:alpha", { id: "local:alpha", options: { approvals: "all" } }] });
    const { page, errors } = await run.open();
    // 「AI」タブで両提案の確認待ち完了を待ち、「比較」から比較ビューを開く
    const mid = await openAiTab(page);
    await page.locator(".agents-pane.list .agents-item", { hasText: "足す: AI が足した行。" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".agents-pane.mid .agents-case.is-ready").length === 2, null, { timeout: 60_000 });
    await mid.locator(".agents-cases-head .agents-compare").click();
    await page.locator(".agents-compare-view").waitFor();
    // 「並べてテストプレイ」に切り替えると現在のプロジェクト＋2 提案の計 3 フレームが並ぶことを確認
    await page.locator(".agents-compare-view .agents-seg", { hasText: "並べてテストプレイ" }).click();
    await page.waitForFunction(() => document.querySelectorAll("iframe.agents-cmp-stage").length === 3, null, { timeout: 30_000 });
    const frames = (): Frame[] => page.frames().filter((f) => f.url().includes("play=1"));
    await expect.poll(() => frames().length, { timeout: 30_000 }).toBe(3);
    // 選択肢到達前はドロップダウンに「手動で選択」のみが表示されることを確認
    expect(await page.locator(".agents-cmp-choose option").allTextContents()).toEqual(["手動で選択"]);
    // 本文表示完了後に一斉進行させ、全フレームで選択肢を表示させる
    await Promise.all(frames().map((f) => f.waitForFunction(() => (document.querySelector(".message .text")?.textContent ?? "").includes("どちらにしますか。"), null, { timeout: 60_000 })));
    await expect
      .poll(
        async () => {
          await page.locator(".agents-cmp-step").click();
          return Promise.all(frames().map((f) => f.locator(".choices button").count()));
        },
        { timeout: 30_000, interval: 1000 },
      )
      .toEqual([2, 2, 2]);
    // 各フレームの選択肢テキストが重複排除されてドロップダウンに並ぶことを確認
    await page.waitForFunction(() => document.querySelectorAll(".agents-cmp-choose option").length === 3);
    expect(await page.locator(".agents-cmp-choose option").allTextContents()).toEqual(["手動で選択", "すべて「また来ます」を選択", "すべて「帰ります」を選択"]);
    // ドロップダウンで選択肢を選んで進めると、全フレームで該当選択肢が選ばれることを確認
    await page.locator(".agents-cmp-choose select").selectOption("また来ます");
    await page.locator(".agents-cmp-step").click();
    for (const f of frames()) await f.waitForFunction(() => (document.querySelector(".message .text")?.textContent ?? "").includes("来ます"), null, { timeout: 30_000 });
    // 次の選択肢が出るまで前回の選択値が維持されることを確認
    expect(await page.locator(".agents-cmp-choose select").inputValue()).toBe("また来ます");
    // 「依頼に戻る」で元の会話画面へ戻れることを確認
    await page.locator(".agents-compare-back").click();
    await page.locator(".agents-compare-view").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    await page.close();
  });
});
