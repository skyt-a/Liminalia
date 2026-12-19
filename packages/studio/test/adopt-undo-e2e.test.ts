import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import { fakeAcp, openAiTab, pickAgents, startStudio, startTask, tasks, waitStatus, type StudioRun } from "./ai-e2e.ts";

/**
 * AI 提案反映の「元に戻す」E2E テスト（docs/design/ai-mode.md 第 9 章）。
 * 反映完了トーストに「元に戻す」と「変更履歴」が表示され、「元に戻す」でシナリオが反映直前の内容に戻りタスクが確認待ちへ復帰すること、
 * 反映後に手動編集されていた場合は上書きせず拒否すること、およびレビューコメント修正依頼で自動解決されたコメントが未解決へ戻ることを検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("反映の「元に戻す」（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "adopt-undo-e2e", agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  const start = () => readFileSync(join(run.root, "scenario", "start.lim"), "utf8");
  const backups = () => (existsSync(join(run.root, ".liminalia", "adopt-undo")) ? readdirSync(join(run.root, ".liminalia", "adopt-undo")) : []);
  const status = async (id: string) => (await tasks(run)).find((t) => t.id === id)!.status;
  /** モックエージェントで `start.lim` 末尾に 1 行追記する確認待ちタスクを作成する。 */
  async function ready(line: string): Promise<string> {
    const [id] = await startTask(run, { prompt: `足す: ${line}`, agents: [{ id: "local:alpha", options: { approvals: "all" } }] });
    await waitStatus(run, id!, "ready");
    return id!;
  }
  /** 「AI」タブを開いて該当プロンプトのタスクを選択する。 */
  async function openTask(page: Page, line: string) {
    const mid = await openAiTab(page);
    await page.locator(".agents-pane.list .agents-item", { hasText: line }).first().click();
    await mid.locator(".agents-title", { hasText: line }).waitFor();
    return mid;
  }
  const notice = (page: Page, text: string) => page.locator(".notice", { hasText: text });

  it("確認カードの「すべて反映」のお知らせに「元に戻す」と「変更履歴」が並ぶ。元に戻すと、シナリオが戻り、依頼は確認待ちへ戻る。編集していたら断る", async () => {
    const before = start();
    const id = await ready("元に戻すを確かめる台詞。");
    const { page, errors } = await run.open();
    try {
      const mid = await openTask(page, "元に戻すを確かめる台詞。");
      await mid.locator(".agent-card.is-ready .agent-adopt").click();
      const done = notice(page, "1 ファイルを反映しました");
      await done.waitFor();
      // 完了通知のアクションボタンが「元に戻す」「変更履歴」の順に並ぶことを確認
      expect(await done.locator(".notice-action").allTextContents()).toEqual(["元に戻す", "変更履歴"]);
      expect(start()).toContain("元に戻すを確かめる台詞。");
      expect(await status(id)).toBe("adopted");
      // `.liminalia/adopt-undo` に Undo スナップショットが 1 件保存されていることを確認
      expect(backups()).toHaveLength(1);
      // 「元に戻す」を実行
      await done.locator(".notice-action", { hasText: "元に戻す" }).click();
      await notice(page, "1 ファイルの反映を元に戻しました").waitFor();
      expect(start()).toBe(before);
      expect(await status(id)).toBe("ready");
      expect(backups()).toEqual([]);
      // タスクカードが確認待ち（is-ready）に戻り、再反映可能になることを確認
      await mid.locator(".agent-card.is-ready .agent-adopt").waitFor();

      // 再反映後にユーザーがシナリオを直接編集した場合は、無断上書きせずエラー通知を出すことを確認
      await mid.locator(".agent-card.is-ready .agent-adopt").click();
      const again = notice(page, "1 ファイルを反映しました");
      await again.waitFor();
      const adopted = start();
      writeFileSync(join(run.root, "scenario", "start.lim"), `${adopted}\n　作者が足した行。\n`);
      await again.locator(".notice-action", { hasText: "元に戻す" }).click();
      const refused = notice(page, "反映を元に戻せませんでした");
      await refused.waitFor();
      expect(await refused.textContent()).toContain("反映のあとで編集されたファイルがある");
      expect(start()).toBe(`${adopted}\n　作者が足した行。\n`);
      expect(await status(id)).toBe("adopted");
      writeFileSync(join(run.root, "scenario", "start.lim"), before);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("シナリオの中の確認のバーからの反映のお知らせにも「元に戻す」と「変更履歴」が並び、「変更履歴」は、そのシナリオの変更履歴を開く", async () => {
    const before = start();
    const id = await ready("確認のバーから反映する台詞。");
    const { page, errors } = await run.open();
    try {
      await openTask(page, "確認のバーから反映する台詞。");
      const bar = page.locator(".review-bar").first();
      await bar.locator(".review-bar-adopt:not([disabled])").waitFor({ timeout: 30_000 });
      await bar.locator(".review-bar-adopt").click();
      const done = notice(page, "か所を反映しました。変更履歴に保存済み");
      await done.waitFor();
      expect(await done.locator(".notice-action").allTextContents()).toEqual(["元に戻す", "変更履歴"]);
      expect(start()).toContain("確認のバーから反映する台詞。");
      // 「変更履歴」ボタンから対象シナリオの変更履歴パネルが開くことを確認
      await done.locator(".notice-action", { hasText: "変更履歴" }).click();
      await page.locator(".history-list, .history").first().waitFor({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      // API 経由でロールバックできることを確認（変更履歴を開いた時点でトースト通知自体は閉じているため）
      const kept = backups().filter((name) => name.startsWith(`${id}.`));
      expect(kept).toHaveLength(1);
      const undo = kept[0]!.slice(id.length + 1, -".json".length);
      const r = await run.post("agents/adopt/undo", { id, undo });
      expect(r.status).toBe(200);
      expect(start()).toBe(before);
      expect(await status(id)).toBe("ready");
      // 使用済み Undo ID の再利用は 404、不正パラメータは 400 になることを確認
      expect((await run.post("agents/adopt/undo", { id, undo })).status).toBe(404);
      expect((await run.post("agents/adopt/undo", { id })).status).toBe(400);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("コメントからの依頼を反映して解決したコメントは、反映を元に戻すと、未解決へ戻る", async () => {
    type Thread = { id: string; resolved?: boolean };
    const threads = async () => ((await (await run.get("reviews")).json()) as { threads: Thread[] }).threads;
    const made = await run.post("reviews", { kind: "create", file: "start", line: 20, text: start().split("\n")[19] ?? "", body: "ここを直す。" });
    expect(made.status).toBe(200);
    const comment = (await threads())[0]!.id;
    const { page, errors } = await run.open();
    try {
      // プレビュー下部の「未解決のコメント」バーから「まとめて AI で修正」を起動する
      const open = page.locator(".open-reviews");
      await open.waitFor({ timeout: 60_000 });
      await open.locator(".open-reviews-fix").click();
      const col = page.locator(".ai-col:visible");
      await col.locator(".agents-tgt-comments").waitFor({ timeout: 10_000 });
      // 対象チップにコメントと対象シーンの実線タグが順に並び、重複する破線タグが出ないことを確認
      expect(await col.locator(".agents-cmp-chips .agents-tgt").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.target))).toEqual(["comments", "fixed"]);
      await pickAgents(col, ["local:alpha"], { approval: "all" });
      await col.locator(".agents-send").click();
      await col.locator(".agent-card.is-ready").waitFor({ timeout: 60_000 });
      // 作成されたタスク記録の `targets` にレビュースレッド ID が含まれていることを確認
      const record = ((await (await run.get("agents")).json()) as { tasks: { prompt: string; targets?: { kind: string; id?: string }[] }[] }).tasks.find((t) => t.prompt.includes("ここを直す。"))!;
      expect(record.targets!.some((t) => t.kind === "comment" && t.id === comment)).toBe(true);
      await col.locator(".agent-card.is-ready .agent-adopt").click();
      await expect.poll(async () => (await threads()).find((t) => t.id === comment)!.resolved, { timeout: 15_000 }).toBe(true);
      // 反映後に「元に戻す」を押すとタスクが確認待ちに戻り、レビュースレッドも未解決状態へ戻ることを確認
      const done = notice(page, "ファイルを反映しました");
      await done.waitFor();
      await done.locator(".notice-action", { hasText: "元に戻す" }).click();
      await col.locator(".agent-card.is-ready").waitFor({ timeout: 30_000 });
      await expect.poll(async () => (await threads()).find((t) => t.id === comment)!.resolved ?? false, { timeout: 15_000 }).toBe(false);
      // 再度反映するとレビュースレッドが再び解決済みになることを確認
      await col.locator(".agent-card.is-ready .agent-adopt").click();
      await expect.poll(async () => (await threads()).find((t) => t.id === comment)!.resolved, { timeout: 15_000 }).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
