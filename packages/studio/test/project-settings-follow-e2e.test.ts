import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import { startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * プロジェクト設定画面（project-view.tsx）で自身が保存した liminalia.json の変更通知ではフォーム DOM を再構築しないことを検証する E2E テスト。
 * 保存後にファイルウォッチャー経由で config-changed が届いても詳細設定の折りたたみ状態やスクロール位置とフォーカスを維持し、
 * 外部エディタや別画面による変更のみフォームへ再反映することを Chromium 上で確認する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("プロジェクト設定と、自分の保存の知らせ（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  const config = () => JSON.parse(readFileSync(join(run.root, "liminalia.json"), "utf8")) as Record<string, unknown>;

  beforeAll(async () => {
    run = await startStudio({ tag: "project-settings-follow-e2e", env: { LIMINALIA_EXIT_WITH_PARENT: "1" } });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  const showView = (page: Page, id: string) => page.evaluate((v) => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView(v), id);
  /** フォーム要素にプローブ属性を付与する（DOM が再生成されると属性が消えることで再構築の有無を判定する）。 */
  const mark = (page: Page, path: string) => page.locator(`[data-path="${path}"]`).evaluate((el) => (el.dataset.probe = "kept"));
  const kept = (page: Page, path: string) => page.locator(`[data-path="${path}"]`).evaluate((el) => el.dataset.probe === "kept");

  it("自分で保存した変更では欄を作り直さず、外で書いた変更は読み直して出す", async () => {
    const { page, errors } = await run.open({ width: 1400, height: 900 });
    await showView(page, "project");
    await page.locator(".proj-view").getByRole("button", { name: "基本", exact: true }).click();
    const author = page.locator('[data-path="author"] input');
    await author.waitFor();
    await mark(page, "author");

    // テキスト欄を編集してフォーカスを外し、保存完了とウォッチャー通知の往復を待機する
    await author.fill("書いた人");
    await author.blur();
    await expect.poll(() => config().author, { timeout: 10_000 }).toBe("書いた人");
    await page.waitForTimeout(2_000);
    expect(await kept(page, "author")).toBe(true);

    // プロジェクト再読み込みと再チェックを伴う設定項目（fmt.indent）の変更でもフォーム DOM を再構築しない
    // 詳細設定の折りたたみ内にある select 要素を開かずに直接変更する
    await page.locator('[data-path="fmt.indent"] select').evaluate((s: HTMLSelectElement) => {
      s.selectedIndex = 1;
      s.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect.poll(() => (config().fmt as { indent?: unknown } | undefined)?.indent !== undefined, { timeout: 10_000 }).toBe(true);
    await page.waitForTimeout(2_000);
    expect(await kept(page, "author")).toBe(true);

    // 演出チェックルールを有効化すると重大度セレクト欄が追加されるため再描画されるが、詳細設定の展開状態とチェックボックスのフォーカスは維持される
    const advanced = page.locator(".proj-body details.proj-advanced");
    if (!(await advanced.evaluate((d) => (d as HTMLDetailsElement).open))) await advanced.locator("summary").click();
    const rule = page.locator('[data-path="check.rules"] input[type=checkbox]').nth(1);
    await rule.scrollIntoViewIfNeeded();
    await rule.click();
    await expect.poll(() => (config().check as { rules?: unknown[] } | undefined)?.rules?.length ?? 0, { timeout: 10_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1_000);
    expect(await advanced.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(true);
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.closest("[data-path]")?.getAttribute("data-path"))).toBe("check.rules");

    // 外部プロセスによる liminalia.json の書き換えはフォーム入力値に反映される
    writeFileSync(join(run.root, "liminalia.json"), `${JSON.stringify({ ...config(), author: "外で書いた" }, null, 2)}\n`);
    await expect.poll(() => author.inputValue(), { timeout: 15_000 }).toBe("外で書いた");
    expect(errors).toEqual([]);
    await page.close();
  });

  it("新規の Steam 設定は配信のみで、ゲーム内連携だけを切り替えられる", async () => {
    const { page, errors } = await run.open({ width: 1400, height: 900 });
    try {
      await showView(page, "project");
      await page.locator(".proj-view").getByRole("button", { name: "基本", exact: true }).waitFor();
      await page.evaluate(() => window.dispatchEvent(new CustomEvent("liminalia:show-setting", { detail: "build.steam.appId" })));
      const appId = page.locator("#ps-build-steam-appId");
      await appId.fill("480", { timeout: 10000 });
      await appId.blur();
      const settings = () => (config().build as { steam?: { appId: number; integration?: boolean } } | undefined)?.steam;
      await expect.poll(settings, { timeout: 10000 }).toMatchObject({ appId: 480, integration: false });
      const toggle = page.locator("#ps-build-steam-integration");
      expect(await toggle.isChecked()).toBe(false);
      expect(await page.locator('[data-path="build.steam.achievements"]').count()).toBe(0);
      await toggle.click();
      await page.locator('[data-path="build.steam.achievements"]').waitFor({ timeout: 10000 });
      await expect.poll(() => settings()?.integration, { timeout: 10000 }).toBeUndefined();
      expect(settings()?.appId).toBe(480);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
