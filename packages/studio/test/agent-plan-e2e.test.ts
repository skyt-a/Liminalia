import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeAcp, openAiTab, pickAgents, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * 計画実行（分割実行）E2E テスト（docs/design/ai-mode.md 第 10 章 1）。
 * 新規依頼の「計画して分割実行」で親モックエージェントがサブタスクへ分割して確認待ちになり、担当範囲の編集・重複エラー検証ののち開始すると
 * 各サブタスクが個別の作業コピーで動作し、「まとめて確認」から統合差分の確認・個別インライン確認・素材反映・一括反映ができることを検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("計画（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "plan-e2e",
      // サブタスク担当用のモックエージェント（Child）と計画分割用の親モックエージェント（Parent）を登録
      agents: [fakeAcp("child", "Child", "fake-acp.mjs"), fakeAcp("parent", "Parent", "fake-acp-consult.mjs")],
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("計画して分割実行し、確認して直し、重なりを断られ、始めるとサブタスクが動き、まとめて確認して反映できる", async () => {
    const { page, errors } = await run.open();
    const scenario = () => readFileSync(join(run.root, "scenario", "start.lim"), "utf8");
    const mid = await openAiTab(page);
    const side = page.locator(".desk.ai-wide .agents-pane.side");
    // 新規依頼画面でプロンプト入力前は「計画して分割実行」が無効であり、入力後に親エージェントで起動できることを確認
    await pickAgents(mid, ["local:parent"]);
    const entry = mid.locator('[data-act="plan-entry"]');
    expect((await entry.textContent())?.trim()).toBe("計画して分割実行");
    expect(await entry.isDisabled()).toBe(true);
    await mid.locator(".agents-new-request .agents-prompt").fill("第 2 稿に向けて、全シーンの表記をそろえる");
    await expect.poll(() => entry.isDisabled()).toBe(false);
    const before = scenario();
    await entry.click();
    // 親エージェントが 4 つのサブタスクに分割してレビュー待ちになり、サブタスク一覧と開始ボタンが表示されることを確認
    const plan = mid.locator(".agents-plan");
    await mid.locator('.agents-plan[data-plan="review"]').waitFor({ timeout: 60_000 });
    expect(await plan.locator("details").first().textContent()).toContain("変数 game.seen と #night を共有");
    const jobs = plan.locator(".agents-job");
    const states = () => jobs.evaluateAll((els) => els.map((e) => e.getAttribute("data-state")));
    expect(await jobs.count()).toBe(4);
    expect((await plan.locator(".agents-job-title").allTextContents()).map((t) => t.trim())).toEqual(["はじめの地の文", "夜のシーン", "外のシーン", "結びの確認"]);
    expect(await states()).toEqual(["waiting", "waiting", "waiting", "waiting"]);
    expect((await plan.locator(".agents-plan-head .agents-chip").allTextContents()).map((t) => t.trim())).toEqual(["依頼", "分割実行", "親エージェント Parent"]);
    expect(await plan.locator('[data-note="parallel"]').textContent()).toBe("同時に 3 件");
    expect(await plan.locator('[data-note="review"]').textContent()).toBe("確認後に実行を開始します。担当範囲と指示は編集できます");
    // 各サブタスクの担当行範囲および先行サブタスクへの依存表示を確認
    expect((await plan.locator('.agents-job[data-job="0"] .agents-note').first().textContent())?.trim()).toMatch(/^start\.lim \d+〜\d+ 行　Parent$/);
    expect((await plan.locator('.agents-job[data-job="3"] .agents-note').first().textContent())?.trim()).toContain("タスク 1、タスク 2 の完了後");
    // 会話内の「まとめて確認」カードと右ペインの統合パネルが表示され、初期状態で担当重複がないことを確認
    expect((await plan.locator('.agents-plan-card [data-pill="no-overlap"]').textContent())?.trim()).toBe("担当の重なりなし");
    expect(await plan.locator('.agents-plan-card [data-act="plan-adopt-inline"]').isDisabled()).toBe(true);
    expect((await side.locator("[data-side].on").textContent())?.trim()).toBe("まとめて確認");
    expect(await page.locator(".desk").getAttribute("data-ai-side")).toBe("plan");
    expect((await side.locator('.agents-plan-summary [data-pill="no-overlap"]').textContent())?.trim()).toBe("担当の重なりなし");
    expect(await side.locator(".agents-plan-summary-top .agents-note").textContent()).toBe("確認待ちのタスクはありません");
    // 開始前はサブタスクが起動せず、プロジェクトのシナリオも変更されていないことを確認
    expect(scenario()).toBe(before);

    // 1 つ目のサブタスクを「毎回確認」＋素材追加設定に更新し、UI がレコード更新に追従することを確認
    const listed = (await (await run.get("agents")).json()) as { tasks: { id: string; plan?: { jobs: { prompt: string; agent?: unknown }[] } }[] };
    const parent = listed.tasks.find((t) => t.plan)!;
    const edited = parent.plan!.jobs.map((j, i) => (i === 0 ? { ...j, agent: { id: "local:child", options: { approvals: "ask" } }, prompt: `${j.prompt}\n置換: @bg hill_dusk.webp => @bg hill_morning.webp\n素材: backgrounds/plan_dawn.png` } : j));
    expect((await run.post("agents/plan/update", { id: parent.id, jobs: edited })).status).toBe(200);

    // 計画編集でサブタスク間の担当シーンを重複させると、重複警告が出て開始ボタンが無効化されることを確認
    await plan.locator('[data-act="plan-edit"]').click();
    const second = plan.locator('.agents-job[data-job="1"]');
    await second.locator('[data-scene="start"]').click();
    await plan.locator('[data-note="overlap"]').waitFor();
    expect((await plan.locator('[data-note="overlap"]').textContent())?.trim()).toBe("担当範囲が重複しています（タスク 1、タスク 2）");
    expect(await plan.locator('[data-act="plan-start"]').isDisabled()).toBe(true);
    await side.locator('.agents-plan-summary [data-pill="overlap"]').waitFor();
    expect((await side.locator('.agents-plan-summary [data-pill="overlap"]').textContent())?.trim()).toBe("担当の重なりあり");
    // 担当重複を解消し、サブタスク担当エージェントと並列実行数を変更して保存する
    await second.locator('[data-scene="start"]').click();
    await plan.locator('[data-note="overlap"]').waitFor({ state: "detached" });
    for (const n of [1, 2, 3]) await plan.locator(`.agents-job[data-job="${n}"] select[data-field="agent"]`).selectOption("local:child");
    await plan.locator('[data-act="plan-parallel"]').selectOption("2");
    await expect.poll(() => plan.locator('[data-note="parallel"]').textContent()).toBe("同時に 2 件");
    await plan.locator('[data-act="plan-edit"]').click();

    // 実行開始: サブタスクが並列実行され、全件完了後に統合結果が生成されることを確認
    await plan.locator('[data-act="plan-start"]').click();
    // 「毎回確認」設定のサブタスクで行内承認ブロックが表示され、許可すると実行が進むことを確認
    const ask = plan.locator('.agents-job[data-job="0"] .agent-approval');
    await ask.waitFor({ timeout: 30_000 });
    expect((await plan.locator('.agents-job[data-job="0"] [data-pill]').textContent())?.trim()).toBe("承認待ち");
    expect((await page.locator(".agents-pane.list .agents-item-meta").first().textContent())?.trim()).toContain("承認待ち");
    // 実行中はコンポーザー領域に「全体を中止」ボタンが表示されることを確認
    expect((await mid.locator(".agents-cmp-wrap .agents-stop-all").textContent())?.trim()).toBe("全体を中止");
    await ask.locator("button.primary").click();
    await mid.locator('.agents-plan[data-plan="done"]').waitFor({ timeout: 60_000 });
    expect(await states()).toEqual(["ready", "ready", "ready", "ready"]);
    expect((await plan.locator(".agents-job-time").allTextContents()).map((t) => t.trim())).toEqual(["+2 −2", "+1 −1", "+1 −1", "+1 −1"]);
    expect(await mid.locator(".agents-cmp-wrap .agents-stop-all").count()).toBe(0);
    // 完了後の「まとめて確認」パネルに 4 サブタスクを統合したファイル変更・チェック結果・反映ボタンが表示されることを確認
    await side.locator('.agents-plan-summary[data-phase="done"] [data-file="scenario/start.lim"]').waitFor();
    expect((await side.locator(".agents-plan-summary-top .agents-note").textContent())?.trim()).toBe("4 件が確認待ち");
    expect((await side.locator('[data-file="scenario/start.lim"] .agents-pill').allTextContents()).map((t) => t.trim())).toEqual(["+5", "−5"]);
    expect(await side.locator(".agents-plan-summary .agent-gate").count()).toBe(1);
    for (const pane of [plan, side]) {
      const issues = pane.locator('[data-sec="continuity"]');
      expect(await issues.innerText()).toMatch(/start#night.*hill_dusk\.webp.*hill_morning\.webp/s);
      expect(await issues.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    expect((await side.locator(".agents-plan-secrow").allTextContents()).map((t) => t.trim())).toEqual(["担当の重なりなしタスク 1〜4 の担当は重複していません", "1タスク 1、タスク 2、タスク 3、タスク 4 の変更確認待ち"]);
    // 統合変更リストのファイル行をクリックすると差分が展開表示されることを確認
    await side.locator('[data-file="scenario/start.lim"] .agents-merge-row').click();
    await side.locator('[data-file="scenario/start.lim"] .agents-dl.add').first().waitFor();
    // 「タスク 1 をシナリオで確認」からエディタ内インライン差分へ遷移し、再度「まとめて確認」へ戻れることを確認
    expect((await plan.locator('.agents-plan-card [data-act="plan-review-inline"]').textContent())?.trim()).toBe("タスク 1 をシナリオで確認");
    await plan.locator('.agents-plan-card [data-act="plan-review-inline"]').click();
    await page.locator(".desk .script .review-bar").waitFor({ timeout: 30_000 });
    expect(await page.locator(".desk").getAttribute("data-ai-side")).toBe("scenario");
    await side.locator('[data-side="plan"]').click();
    await side.locator(".agents-plan-summary").waitFor();

    // サブタスクが生成した素材も統合結果に集約され、「素材 1 件を確認」から素材画面で反映できることを確認
    const assets = plan.locator(".agents-plan-card .agent-assets-entry");
    await assets.waitFor({ timeout: 30_000 });
    expect((await assets.textContent())?.trim()).toBe("素材 1 件を確認");
    await assets.click();
    const bar = page.locator('.view-surface[data-view="assets"] .assets-review-bar');
    await bar.waitFor();
    expect((await bar.locator(".agents-chip").textContent())?.trim()).toBe("計画");
    await page.locator('.view-surface[data-view="assets"] .asset-tile.is-draft[data-path="plan_dawn.png"]').waitFor();
    await bar.locator('[data-act="adopt-assets"]').click();
    await vi.waitFor(() => expect(existsSync(join(run.root, "assets", "backgrounds", "plan_dawn.png"))).toBe(true), { timeout: 30_000 });
    await page.locator('.view-surface[data-view="assets"] .asset-tile.is-draft[data-draft="adopted"]').waitFor();

    // 「まとめて反映」を実行すると 4 サブタスクすべての変更がプロジェクトシナリオへ反映され、計画が反映済みになることを確認
    expect(scenario()).toBe(before);
    await openAiTab(page);
    await plan.locator('.agents-plan-card [data-act="plan-adopt-inline"]').click();
    await vi.waitFor(() => expect(scenario().match(/（直した）/g)).toHaveLength(4), { timeout: 30_000 });
    await page.waitForFunction(() => document.querySelectorAll('.agents-pane.mid .agents-job[data-state="adopted"]').length === 4, null, { timeout: 30_000 });
    expect(errors).toEqual([]);
    await page.close();
  });
});
