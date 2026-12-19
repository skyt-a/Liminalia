import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright-core";
import { fakeAcp, openAiTab, startStudio, startTask, type StudioRun } from "./ai-e2e.ts";

/**
 * 作業コピーの素材変更レビュー・反映 E2E テスト（docs/design/ai-mode.md 第 10 章 3）。
 * モックエージェントが素材の追加・更新とシナリオ参照行の追加を行った提案について、確認カードの「素材 N 件を確認」から素材画面へ遷移し、
 * 反映対象・保存先フォルダ・同名競合時の扱い（別名追加／上書き）を選んで反映、上書き素材の復元、および別名追加時のシナリオ参照自動書き換えを検証する（音声再生は行わない）。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("素材の変更の確認（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "agent-assets-e2e",
      agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")],
      // 保存先フォルダ選択の候補用サブディレクトリを事前作成
      before: (root) => mkdirSync(join(root, "assets", "backgrounds", "night"), { recursive: true }),
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  const mine = (path: string) => join(run.root, "assets", ...path.split("/"));
  const view = (page: Page) => page.locator('.view-surface[data-view="assets"]');
  /** 左ペインの素材カテゴリ選択ボタンを取得する。 */
  const kind = (page: Page, name: string) => view(page).locator(".assets-kind", { hasText: name });
  /** 素材一覧内の作業コピー変更カード要素を取得する。 */
  const tile = (page: Page, file: string) => view(page).locator(`.asset-tile.is-draft[data-path="${file}"]`);
  /** 作業コピー変更カード上の反映選択チェックボックスを取得する。 */
  const check = (page: Page, file: string) => view(page).locator(`.asset-cell:has(.asset-tile.is-draft[data-path="${file}"]) .asset-check`);
  /** 右ペインの作業コピー素材詳細パネルを取得する。 */
  const detail = (page: Page, path: string) => view(page).locator(`.assets-draft[data-asset="${path}"]`);

  it("案の素材を素材の画面で確認し、保存先と扱いを選んで反映し、上書きは元に戻せる。シナリオを反映すると、別の名前にした素材の指定が替わる", async () => {
    const dusk = readFileSync(mine("backgrounds/hill_dusk.webp"));
    await startTask(run, { prompt: "足す: @bg hill_dusk.webp time=300ms\n素材: backgrounds/cape_dawn.png\n素材: se/wind_soft.wav\n素材: backgrounds/hill_dusk.webp", agents: [{ id: "local:alpha", options: { approvals: "all" } }] });
    const { page, errors } = await run.open();
    // 「AI」タブでタスクを開き、確認カード上の「素材 3 件を確認」から素材画面へ遷移する
    const mid = await openAiTab(page);
    await page.locator(".agents-pane.list .agents-item").first().click();
    const entry = mid.locator(".agent-card.is-ready .agent-assets-entry");
    await entry.waitFor({ timeout: 60_000 });
    expect((await entry.textContent())?.trim()).toBe("素材 3 件を確認");
    await entry.click();
    const bar = view(page).locator(".assets-review-bar");
    await bar.waitFor();
    // 一覧上部のレビューバーに案ラベル・依頼タイトル・素材件数・反映ボタン・シナリオ確認遷移・閉じるボタンが並ぶことを確認
    expect((await bar.locator(".agents-chip").textContent())?.trim()).toBe("案 A");
    // 作業コピーの素材一覧読み込み完了後に件数表示が出ることを確認
    await bar.locator(".agents-note", { hasText: "素材 3 件" }).waitFor({ timeout: 30_000 });
    expect((await bar.locator('[data-act="adopt-assets"]').textContent())?.trim()).toBe("選んだ 3 件を反映");
    expect(await bar.locator('[data-act="show-scenario"]').count()).toBe(1);
    // カテゴリ一覧に提案での追加件数・変更件数バッジが表示されることを確認
    expect(await kind(page, "背景").locator(".assets-kind-draft .agents-pill").allTextContents()).toEqual(["+1", "変更 1"]);
    expect(await kind(page, "効果音").locator(".assets-kind-draft .agents-pill").allTextContents()).toEqual(["+1"]);
    // 背景カテゴリで提案の追加・変更素材が先頭に並び、フィルタに「案の変更」が出ることを確認
    await kind(page, "背景").click();
    await tile(page, "cape_dawn.png").waitFor();
    expect(await view(page).locator(".asset-tile.is-draft").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-path")}:${e.getAttribute("data-draft")}`))).toEqual(["cape_dawn.png:added", "hill_dusk.webp:modified"]);
    expect(await view(page).locator(".assets-grid > *").first().locator(".asset-tile.is-draft").count()).toBe(1);
    expect(await view(page).locator('.assets-filter[data-filter="draft"] .assets-filter-count').textContent()).toBe("2");

    // 新規追加画像を選択するとプレビュー・画像サイズ・保存先フォルダ選択・使用箇所が表示されることを確認
    await tile(page, "cape_dawn.png").click();
    const dawn = detail(page, "backgrounds/cape_dawn.png");
    await dawn.waitFor();
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>('.assets-draft[data-asset="backgrounds/cape_dawn.png"] .assets-draft-thumb img');
      return !!img && img.complete && img.naturalWidth === 1280;
    });
    expect(await view(page).locator(".assets-draft-head .assets-title").textContent()).toBe("cape_dawn.png");
    expect(await view(page).locator(".assets-draft-head .agents-pill").textContent()).toBe("追加");
    expect(await view(page).locator(".assets-draft-head .agents-note").textContent()).toBe("1280 × 720");
    expect(await dawn.locator("select[data-place] option").allTextContents()).toEqual(["assets/backgrounds/", "assets/backgrounds/night/"]);
    expect(await dawn.locator("select[data-place]").inputValue()).toBe("backgrounds");
    expect(await dawn.locator(".assets-draft-uses .agents-note").textContent()).toBe("案 A では使用箇所なし");
    // 同名既存ありの更新画像では現在画像と提案画像の比較プレビュー、上書き（既定）／別名追加の選択、使用箇所が表示されることを確認
    await tile(page, "hill_dusk.webp").click();
    const dusky = detail(page, "backgrounds/hill_dusk.webp");
    await dusky.waitFor();
    expect(await view(page).locator(".assets-draft-head .agents-pill").textContent()).toBe("変更");
    expect(await dusky.locator(".assets-draft-ba .assets-draft-thumb").count()).toBe(2);
    expect(await dusky.locator(".assets-draft-side .agents-note:not(.tn)").allTextContents()).toEqual(["今の素材", "案 A"]);
    expect(await dusky.locator(".assets-draft-choice b").textContent()).toBe("同じ名前の素材があります");
    expect((await dusky.locator(".assets-draft-choice label").allTextContents()).map((t) => t.trim())).toEqual(["別の名前で追加hill_dusk_2.webp", "上書き"]);
    expect(await dusky.locator('[data-conflict="overwrite"]').isChecked()).toBe(true);
    expect(await dusky.locator(".assets-draft-use .mono").textContent()).toMatch(/^start\.lim \d+ 行$/);
    expect(await dusky.locator(".assets-draft-uses > .agents-note").textContent()).toMatch(/^案 A の start\.lim \d+ 行ほか 1 か所で使用$/);
    // 「画像を比較」ボタンで比較プレビューが拡大表示されることを確認
    await dusky.locator(".assets-draft-compare").click();
    await dusky.locator(".assets-draft-ba.is-large").waitFor();
    await dusky.locator(".assets-draft-compare").click();
    // 新規追加された効果音素材で試聴コントロールが表示されることを確認（再生はしない）
    await kind(page, "効果音").click();
    await tile(page, "wind_soft.wav").click();
    const wind = detail(page, "se/wind_soft.wav");
    await wind.waitFor();
    expect(await wind.locator('.assets-draft-thumb[data-media="audio"] audio').count()).toBe(1);

    // 1 回目の反映: 効果音のチェックを外し、追加画像の保存先変更と既存画像の上書きを選んで反映する
    await check(page, "wind_soft.wav").uncheck();
    await expect.poll(async () => (await bar.locator('[data-act="adopt-assets"]').textContent())?.trim()).toBe("選んだ 2 件を反映");
    await kind(page, "背景").click();
    await tile(page, "cape_dawn.png").click();
    await dawn.locator("select[data-place]").selectOption("backgrounds/night");
    await tile(page, "hill_dusk.webp").click();
    await dusky.locator('[data-conflict="overwrite"]').check();
    await bar.locator('[data-act="adopt-assets"]').click();
    await vi.waitFor(() => expect(existsSync(mine("backgrounds/night/cape_dawn.png"))).toBe(true), { timeout: 30_000 });
    await tile(page, "hill_dusk.webp").and(page.locator('[data-draft="adopted"]')).waitFor({ timeout: 30_000 });
    expect(existsSync(mine("backgrounds/cape_dawn.png"))).toBe(false);
    expect(readFileSync(mine("backgrounds/hill_dusk.webp")).includes("ai\0backgrounds/hill_dusk.webp")).toBe(true);
    expect(existsSync(mine("se/wind_soft.wav"))).toBe(false);
    // 上書き前の元素材が `.liminalia/trash` に退避されていることを確認
    const trashed = readdirSync(join(run.root, ".liminalia", "trash"));
    expect(trashed).toHaveLength(1);
    expect(readFileSync(join(run.root, ".liminalia", "trash", trashed[0]!, "backgrounds", "hill_dusk.webp"))).toEqual(dusk);
    expect(await dusky.locator(".assets-draft-note").textContent()).toBe("上書きしました（元の素材はごみ箱に移動しました）");
    // 反映済み素材からはチェックボックスが消え、未選択の残り 1 件（効果音）により選択数が 0 になることを確認
    expect(await check(page, "hill_dusk.webp").count()).toBe(0);
    expect(await bar.locator('[data-act="adopt-assets"]').isDisabled()).toBe(true);
    await page.locator(".notice", { hasText: "素材 2 件を反映しました" }).waitFor();

    // 詳細パネルの「元に戻す」で元素材が復元され、ステータスが再び「変更」に戻ることを確認
    await dusky.locator('[data-act="restore"]').click();
    await tile(page, "hill_dusk.webp").and(page.locator('[data-draft="modified"]')).waitFor({ timeout: 30_000 });
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"))).toEqual(dusk);
    expect(readdirSync(join(run.root, ".liminalia", "trash"))).toHaveLength(1);

    // 2 回目の反映: 競合設定を「別の名前で追加」に切り替えて個別反映し、効果音もチェックを入れてバーから反映する
    await tile(page, "hill_dusk.webp").click();
    // ロールバック後も前回の競合選択（上書き）が保持されていることを確認してから別名追加に切り替える
    expect(await dusky.locator('[data-conflict="overwrite"]').isChecked()).toBe(true);
    await dusky.locator('[data-conflict="rename"]').check();
    await dusky.locator('[data-act="adopt-one"]').click();
    await vi.waitFor(() => expect(existsSync(mine("backgrounds/hill_dusk_2.webp"))).toBe(true), { timeout: 30_000 });
    expect(readFileSync(mine("backgrounds/hill_dusk.webp"))).toEqual(dusk);
    expect(readFileSync(mine("backgrounds/hill_dusk_2.webp")).includes("ai\0backgrounds/hill_dusk.webp")).toBe(true);
    await expect.poll(() => dusky.locator(".assets-draft-note").textContent(), { timeout: 10_000 }).toBe("backgrounds/hill_dusk_2.webp として追加しました");
    expect(await view(page).locator(".assets-draft-head .assets-title").textContent()).toBe("hill_dusk_2.webp");
    expect(await tile(page, "hill_dusk_2.webp").locator(".agents-pill").textContent()).toBe("別名で追加済み");
    expect(await tile(page, "hill_dusk_2.webp").locator(".asset-meta").textContent()).toBe("使用箇所なし");
    await kind(page, "効果音").click();
    await check(page, "wind_soft.wav").check();
    await expect.poll(async () => (await bar.locator('[data-act="adopt-assets"]').textContent())?.trim()).toBe("選んだ 1 件を反映");
    await bar.locator('[data-act="adopt-assets"]').click();
    await vi.waitFor(() => expect(existsSync(mine("se/wind_soft.wav"))).toBe(true), { timeout: 30_000 });

    // トースト通知の「元に戻す」で追加した効果音素材がゴミ箱へ移動し、一覧上で再び未反映状態に戻ることを確認
    const adoptedNote = page.locator(".notice", { hasText: "素材 1 件を反映しました" });
    await adoptedNote.locator(".notice-action", { hasText: "元に戻す" }).click();
    await vi.waitFor(() => expect(existsSync(mine("se/wind_soft.wav"))).toBe(false), { timeout: 30_000 });
    await page.locator(".notice", { hasText: "素材 1 件の反映を元に戻しました" }).waitFor();
    await expect.poll(async () => check(page, "wind_soft.wav").count(), { timeout: 30_000 }).toBe(1);
    // 効果音素材を再度チェックして反映する
    await check(page, "wind_soft.wav").check();
    await expect.poll(async () => (await bar.locator('[data-act="adopt-assets"]').textContent())?.trim()).toBe("選んだ 1 件を反映");
    await bar.locator('[data-act="adopt-assets"]').click();
    await vi.waitFor(() => expect(existsSync(mine("se/wind_soft.wav"))).toBe(true), { timeout: 30_000 });

    // 「シナリオの変更を確認」でエディタ内差分へ遷移し、反映すると提案で追加された行の素材参照のみが別名後のファイル名へ書き換わることを確認
    await bar.locator('[data-act="show-scenario"]').click();
    const review = page.locator(".desk .review-bar:not(.assets-review-bar)");
    await review.waitFor({ timeout: 30_000 });
    await review.locator(".review-bar-adopt").click();
    await vi.waitFor(() => expect(readFileSync(join(run.root, "scenario", "start.lim"), "utf8")).toContain("@bg hill_dusk_2.webp time=300ms"), { timeout: 30_000 });
    const start = readFileSync(join(run.root, "scenario", "start.lim"), "utf8");
    expect(start.split("\n").filter((l) => l === "@bg hill_dusk.webp")).toHaveLength(1);
    expect(errors).toEqual([]);
    await page.close();
  });
});
