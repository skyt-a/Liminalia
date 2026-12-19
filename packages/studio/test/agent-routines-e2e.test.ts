import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright-core";
import { fakeAcp, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * 定期実行（チェック画面内 `agent-routines-view.tsx`）の E2E テスト（docs/design/ai-mode.md 第 10 章 2）。
 * ルーチンの追加、スケジュールと検査項目の編集（ローカル設定 `studio.json` 保存）、即時実行、指摘一覧から AI コンポーザーへの連携、指摘の無視、
 * Studio 起動時トリガーの実行とクールダウン抑止、および完了トースト通知をモックエージェントで検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("定期実行（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "routines-e2e", firstAiUse: true, agents: [fakeAcp("consult", "Consult", "fake-acp-consult.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  type Routine = { id: string; name: string; enabled: boolean; schedule: { kind: string; time?: string; day?: number }; run: string[]; agent?: { id: string }; notify: { found: boolean; clean: boolean } };
  const studioState = () => JSON.parse(readFileSync(join(run.root, ".liminalia", "studio.json"), "utf8")) as { aiRoutines?: Routine[] };
  /** チェック画面を開いて「定期実行」タブへ切り替える。 */
  const openRoutines = async (page: Page) => {
    await page.locator('.rail button[aria-label="チェック"]').click();
    await page.locator('.check-tabs .seg[data-tab="routines"]').click();
    await page.locator(".routines-body").waitFor();
    return page.locator(".routines-body");
  };

  it("追加し、予定と実行する内容を直し、今すぐ実行して指摘を読み、指摘から AI の入力欄を開き、無視できる", async () => {
    const { page, errors } = await run.open();
    // 定期実行が AI タブではなくチェック画面の「問題｜定期実行」セグメント内にあることを確認
    const body = await openRoutines(page);
    expect(await page.locator('.check-tabs .seg[data-tab="routines"]').getAttribute("aria-pressed")).toBe("true");
    // 未登録時は空案内が表示され、「実行中…」表示が出ないことを確認
    await body.locator(".routines-list .agents-list-note").waitFor();
    expect(await body.locator(".routines-list .agents-list-note").textContent()).toBe("定期実行はまだありません");
    expect(await body.locator(".routines-result .routines-none").textContent()).toBe("実行結果はありません");
    expect(await body.locator(".routines-running").count()).toBe(0);

    // 新規ルーチン追加（既定は毎日 2:00 に構文チェック）と名前の変更を確認
    await page.locator(".check-head .routines-add").click();
    await body.locator(".routines-item.on").waitFor();
    expect(await body.locator(".routines-title").inputValue()).toBe("新しい定期実行");
    expect(await body.locator(".routines-next").textContent()).toContain("次の実行");
    await body.locator(".routines-title").fill("毎晩の確認");
    await body.locator(".routines-title").blur();
    // 検査項目に「AI で確認」を追加してエージェントを選択し、読み取り専用である旨の注記を確認
    await body.locator("input[data-kind=aiReview]").check();
    expect(await body.locator(".routines-readonly").textContent()).toBe("読み取りだけ");
    // エージェント一覧の読み込み完了を待って Alpha を選択する
    await body.locator(".routines-agent").waitFor({ timeout: 60_000 });
    await body.locator(".routines-agent").selectOption("local:consult");
    // 最後の 1 項目は解除不可になることを確認（構文チェックを外すと残った「AI で確認」が disabled になる）
    await body.locator("input[data-kind=check]").uncheck();
    expect(await body.locator("input[data-kind=aiReview]").isDisabled()).toBe(true);
    expect(await body.locator("input[data-kind=aiReview]").isChecked()).toBe(true);
    await body.locator("input[data-kind=check]").check();
    expect(await body.locator("input[data-kind=aiReview]").isDisabled()).toBe(false);
    // 繰り返し間隔を「毎週」にすると曜日選択が現れることを確認
    expect(await body.locator(".routines-day").count()).toBe(0);
    await body.locator(".routines-repeat").selectOption("weekly");
    await body.locator(".routines-day").selectOption("1");
    await body.locator(".routines-time").fill("09:30");
    await body.locator(".routines-time").blur();
    await expect.poll(() => body.locator(".routines-item .agents-item-time").textContent()).toContain("9:30");
    await body.locator(".routines-repeat").selectOption("daily");
    expect(await body.locator(".routines-day").count()).toBe(0);
    // 編集内容がローカル設定（`.liminalia/studio.json`）に保存されることを確認
    await vi.waitFor(() => expect(studioState().aiRoutines?.[0]?.schedule).toEqual({ kind: "daily", time: "09:30" }), { timeout: 10_000 });
    const saved = studioState().aiRoutines!;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: "毎晩の確認", enabled: true, schedule: { kind: "daily", time: "09:30" }, run: ["check", "aiReview"], agent: { id: "local:consult" }, notify: { found: true, clean: false } });
    // チーム共有設定（`.liminalia/shared.json`）には書き込まれないことを確認
    expect(existsSync(join(run.root, ".liminalia", "shared.json")) ? readFileSync(join(run.root, ".liminalia", "shared.json"), "utf8") : "").not.toContain("aiRoutines");

    const approval = body.locator(".routines-approval");
    await expect.poll(() => approval.textContent()).toBe("AI の自動実行を許可");
    const confirm = page.locator("dialog.confirm-dialog[open]");
    await body.locator(".routines-run-now").click();
    await confirm.waitFor();
    expect(await confirm.innerText()).toContain("料金");
    await confirm.locator("button.ghost").click();
    expect((await (await run.get("agents/notice")).json()).acknowledged).toBe(false);
    expect((await (await run.get("agents/routines")).json()).runs).toEqual([]);
    await body.locator(".routines-run-now").click();
    await confirm.locator("button.primary").click();
    // 「今すぐ実行」で履歴と結果が表示され、モックエージェントによる表記ゆれ指摘が出ることを確認
    await body.locator(".routines-history .routines-run").waitFor({ timeout: 60_000 });
    const card = body.locator(".routines-finding[data-kind=variant]");
    await card.waitFor({ timeout: 20_000 });
    expect(await body.locator(".routines-findings .routines-counts [data-kind=variant]").textContent()).toBe("表記ゆれ 1");
    expect(await card.locator(".routines-place").textContent()).toBe("start.lim 1 行");
    expect(await card.locator(".routines-text").textContent()).toBe("呼び方の揺れ");
    expect(await card.locator(".routines-actions button").allTextContents()).toEqual(["AI で修正", "1 行を開く", "無視"]);
    // 結果ヘッダーに全指摘を一括で AI 修正依頼へ渡すボタンが表示されることを確認
    expect((await body.locator(".routines-fix-all").textContent())?.trim()).toBe("1 件を AI で修正");
    // 実行完了トースト（指摘件数付き）が表示されることを確認
    await page.getByText(/定期実行「毎晩の確認」完了: 指摘 \d+ 件/).first().waitFor({ timeout: 10_000 });

    expect(await approval.textContent()).toBe("AI の自動実行を許可");
    await approval.click();
    await confirm.locator("button.primary").click();
    await expect.poll(() => approval.textContent()).toBe("AI の自動実行を停止");
    expect((await (await run.get("agents/routines")).json()).approvedReviews).toEqual([studioState().aiRoutines![0]!.id]);
    await approval.click();
    await expect.poll(() => approval.textContent()).toBe("AI の自動実行を許可");
    expect((await (await run.get("agents/routines")).json()).approvedReviews).toEqual([]);
    // 個別指摘の「AI で修正」を押すと右サイドの AI コンポーザーが開き、該当指摘を対象にした依頼下書きが入ることを確認
    await card.locator(".routines-fix").click();
    const side = page.locator(".ai-side");
    await side.locator('.agents-tgt[data-target="problem"]').waitFor({ timeout: 10_000 });
    expect(await side.locator('.agents-tgt[data-target="problem"] .agents-pill').textContent()).toBe("表記ゆれ");
    expect(await side.locator('.agents-tgt[data-target="problem"] .agents-tgt-text').textContent()).toBe("start.lim 1 行");
    expect(await side.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
    expect(await side.locator(".agents-prompt").inputValue()).not.toBe("");
    // 下書きをセットするだけで自動送信はされないことを確認
    expect(await side.locator(".agents-item").count()).toBe(0);
    // 指摘の「無視」で一覧から非表示になり、無視一覧から元に戻せることを確認
    await card.locator(".routines-ignore").click();
    await card.waitFor({ state: "detached" });
    expect(await body.locator(".routines-clean").textContent()).toBe("指摘はありません");
    await body.locator(".routines-show-ignored").click();
    expect(await body.locator(".routines-finding.is-ignored").count()).toBe(1);
    await body.locator(".routines-finding.is-ignored .routines-restore").click();
    await body.locator(".routines-finding[data-kind=variant]:not(.is-ignored)").waitFor();

    // メニューから確認ダイアログを経てルーチンを削除すると実行履歴も消去されることを確認
    await body.locator(".routines-more").click();
    await page.getByRole("menuitem", { name: "削除" }).click();
    await page.locator("dialog[open] footer .primary").click();
    await body.locator(".routines-list .agents-list-note").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  it("「Studio 起動時」の定期実行は、画面を開くと一度だけ動く。開き直しても近いうちは重ねて動かさず、無効にしたものは動かさない", async () => {
    mkdirSync(join(run.root, ".liminalia"), { recursive: true });
    writeFileSync(
      join(run.root, ".liminalia", "studio.json"),
      JSON.stringify({
        aiRoutines: [
          { id: "on-open", name: "開いたときの確認", enabled: true, schedule: { kind: "open" }, run: ["check"], notify: { found: true, clean: true } },
          { id: "off", name: "切にした確認", enabled: false, schedule: { kind: "open" }, run: ["check"], notify: { found: true, clean: false } },
        ],
      }),
    );
    const { page } = await run.open();
    // 「Studio を開いたとき」トリガーのルーチンが起動後に自動実行され、完了トーストが出ることを確認
    const notice = page.locator(".notice", { hasText: /定期実行「開いたときの確認」完了/ });
    await notice.waitFor({ timeout: 60_000 });
    // トーストの「結果を見る」からチェック画面の定期実行タブへ遷移できることを確認
    expect(await notice.locator(".notice-action").textContent()).toBe("結果を見る");
    await notice.locator(".notice-action").click();
    await page.locator('.routines-body .routines-item[data-routine="on-open"]').waitFor();
    const runs = async () => ((await (await run.get("agents/routines")).json()) as { runs: { routine: string; trigger: string }[] }).runs;
    const first = await runs();
    expect(first.filter((r) => r.routine === "on-open").map((r) => r.trigger)).toEqual(["open"]);
    expect(first.filter((r) => r.routine === "off")).toEqual([]);
    // 画面をリロードしてもクールダウン期間内（起動トリガーは 10 分）は同一トリガーで重複実行されないことを確認。
    // リロード後のクライアントタイマーからのリクエストをサーバー側が recent としてスキップする
    const refused = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/agents/routines/run"), { timeout: 60_000 });
    await page.reload();
    expect(await (await refused).json()).toEqual({ started: false, reason: "recent" });
    expect((await runs()).filter((r) => r.routine === "on-open")).toHaveLength(1);
    // 時刻指定のないイベントトリガーでは「次の実行」欄にトリガー種別が表示されることを確認
    const body = await openRoutines(page);
    await body.locator('.routines-item[data-routine="on-open"]').waitFor();
    expect(await body.locator(".routines-next").textContent()).toBe("次の実行 Studio 起動時");
    await page.close();
  });
  it("面を開いた直後に追加しても、遅れて届いた読み込みの返事で、追加した定期実行が画面から消えない", async () => {
    const { page, errors } = await run.open();
    try {
      await page.locator('.rail button[aria-label="チェック"]').click();
      await page.locator('.check-tabs .seg[data-tab="routines"]').waitFor();
      // `GET /studio-state` の応答を遅延させ、初期読み込み完了前にルーチンを追加した際の競合保護をテストする
      let release!: () => void;
      const gate = new Promise<void>((done) => (release = done));
      let held = 0;
      await page.route("**/studio-state", async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        held++;
        await gate;
        await route.continue();
      });
      await page.locator('.check-tabs .seg[data-tab="routines"]').click();
      const body = page.locator(".routines-body");
      await body.waitFor();
      await expect.poll(() => held, { timeout: 10_000 }).toBeGreaterThan(0);
      const before = await body.locator(".routines-item").count();
      // 初期読み込みレスポンス到着前に新規ルーチンを追加する
      await page.locator(".check-head .routines-add").click();
      await body.locator(".routines-item.on").waitFor();
      expect(await body.locator(".routines-item").count()).toBe(before + 1);
      const id = await body.locator(".routines-item.on").getAttribute("data-routine");
      // 遅延していた旧状態のレスポンスが到着しても、追加したルーチンが上書き消去されず画面に残ることを確認
      const done = page.waitForResponse((r) => r.request().method() === "GET" && r.url().endsWith("/studio-state"));
      release();
      await (await done).finished();
      await page.unroute("**/studio-state");
      // 実行履歴の読み込みも完了して描画が落ち着くのを待つ
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      expect(await body.locator(`.routines-item[data-routine="${id}"]`).count()).toBe(1);
      expect(await body.locator(".routines-edit .routines-title").inputValue()).toBe("新しい定期実行");
      // 追加したルーチンがディスク上の `studio.json` にも正しく保存されていることを確認
      await vi.waitFor(() => expect(studioState().aiRoutines?.some((r) => r.id === id)).toBe(true), { timeout: 10_000 });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
