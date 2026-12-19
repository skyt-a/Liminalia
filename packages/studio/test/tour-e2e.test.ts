import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import { fakeAcp, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * 初回起動時のガイドツアー（docs/design/ai-mode.md 第 19 章、tour.tsx）のブラウザ E2E テスト。
 * 初回アクセス時に自動表示され、AI 有効時は全 8 ステップ、AI 無効時は AI 関連の 2 ステップを除いた全 6 ステップで構成される。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("はじめての案内（ブラウザ）", { timeout: 180_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "tour-e2e", agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  /** ツアー未視聴の初期状態で Studio ページを開く。 */
  async function first(): Promise<{ page: Page; errors: string[] }> {
    const page = await run.browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(run.url);
    await page.waitForSelector(".cm-content", { state: "attached" });
    await page.locator(".tour .tour-bubble .tour-count").waitFor({ timeout: 30_000 });
    return { page, errors };
  }
  /** ガイドツアーを最終ステップまで順に進め、各ステップの見出し一覧を返す。 */
  async function walk(page: Page): Promise<string[]> {
    const titles: string[] = [];
    const total = Number(((await page.locator(".tour-count").textContent()) ?? "").split("/")[1]);
    for (let i = 0; i < total; i++) {
      await page.locator(".tour-count", { hasText: `${i + 1} / ${total}` }).waitFor();
      titles.push((await page.locator(".tour-bubble h3").textContent()) ?? "");
      // 最初のステップには「戻る」ボタンを表示せず、最終ステップの進行ボタンは「はじめる」になる
      expect([i, await page.locator(".tour-back").count()]).toEqual([i, i === 0 ? 0 : 1]);
      expect([i, await page.locator(".tour-next").textContent()]).toEqual([i, i === total - 1 ? "はじめる" : "次へ"]);
      await page.locator(".tour-next").click();
    }
    await page.locator(".tour").waitFor({ state: "detached" });
    return titles;
  }

  it("はじめて開くと八段の案内が出て、AI の二段（相談と依頼、案の確認と反映）を含む。戻る、終了ができ、見たあとは出ない", async () => {
    const { page, errors } = await first();
    try {
      expect(await page.locator(".tour-count").textContent()).toBe("1 / 8");
      expect(await page.locator(".tour-dots i").count()).toBe(8);
      // 「次へ」と「戻る」でステップ間を移動できる
      await page.locator(".tour-next").click();
      await page.locator(".tour-count", { hasText: "2 / 8" }).waitFor();
      await page.locator(".tour-back").click();
      await page.locator(".tour-count", { hasText: "1 / 8" }).waitFor();
      const titles = await walk(page);
      expect(titles).toEqual(["やりたいことで検索", "シナリオ", "プレビュー", "プレビューのコメント", "AI に相談、依頼", expect.stringContaining("確認"), expect.stringContaining("テストプレイ"), expect.any(String)]);
      expect(errors).toEqual([]);
      // 表示した時点で視聴済みとして記録され、リロード後は自動表示されない
      await page.reload();
      await page.waitForSelector(".cm-content", { state: "attached" });
      await page.locator(".rail .rail-ai").waitFor();
      expect(await page.locator(".tour").count()).toBe(0);
      // トップバーの「…」メニューの「はじめての案内」から再表示でき、「終了」で途中終了できる
      await page.locator(".topbar-more").click();
      await page.locator(".ctx-menu [role=menuitem]", { hasText: "はじめての案内" }).click();
      await page.locator(".tour-count", { hasText: "1 / 8" }).waitFor();
      await page.locator(".tour-skip").click();
      await page.locator(".tour").waitFor({ state: "detached" });
    } finally {
      await page.close();
    }
  });

  it("「AI を使う」が切のときは、AI の二段を省いて六段になる", async () => {
    mkdirSync(join(run.root, ".liminalia"), { recursive: true });
    const file = join(run.root, ".liminalia", "studio.json");
    writeFileSync(file, JSON.stringify({ ai: { enabled: false } }));
    try {
      const { page, errors } = await first();
      expect(await page.locator(".tour-count").textContent()).toBe("1 / 6");
      const titles = await walk(page);
      expect(titles).toHaveLength(6);
      expect(titles).not.toContain("AI に相談、依頼");
      expect(titles.slice(0, 4)).toEqual(["やりたいことで検索", "シナリオ", "プレビュー", "プレビューのコメント"]);
      expect(errors).toEqual([]);
      await page.close();
    } finally {
      rmSync(file, { force: true });
    }
  });
});
