import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, openAiSide, startStudio, startTask, waitStatus, type StudioRun } from "./ai-e2e.ts";

/**
 * フローチャートにおける AI 提案の追加シーンカード表示（docs/design/ai-mode.md 第4.7章「フローチャート」の「案 A が追加」）の E2E テスト。
 * 作業コピーにのみ存在する新規シーンを破線枠カードで描画し、追加されたジャンプを破線エッジで結び、削除予定のシーンとエッジにもバッジと装飾を付与する。
 * 追加カード選択時の「依頼を開く」「シナリオで表示」アクション、および採用後に通常カードへ切り替わることを検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("フローチャートの、案が追加したシーンのカード（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "map-draft-e2e", agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("案が足したシーンを「案 A が追加」のカードと破線の線で出し、消すシーンとジャンプに印を付ける。カードから依頼とシナリオの差分へ移れ、反映すると、ふつうのカードになる", async () => {
    const [id] = await startTask(run, { prompt: "足す: 終わりに足した一行。", agents: [{ id: "local:alpha", options: { approvals: "all" } }] });
    await waitStatus(run, id!, "ready");
    // タスクの作業コピーに新規シーン（#letter）とジャンプを追加し、既存シーン（#radio）を削除してエージェント編集後の状態を作る
    const record = ((await (await run.get("agents")).json()) as { tasks: { id: string; workcopy: { path: string } }[] }).tasks.find((t) => t.id === id)!;
    const file = join(record.workcopy.path, "scenario", "start.lim");
    const text = readFileSync(file, "utf8");
    const radio = text.indexOf("# radio\n");
    expect(radio).toBeGreaterThan(0);
    writeFileSync(file, `${text.slice(0, radio).replace("@jump epilogue", "@jump #letter")}# letter\n　机の上に、封筒がひとつ置いてあった。\n@jump epilogue\n`);
    // recheck を実行してタスクの変更差分を再集計させ、フローチャート側のドラフトマップを更新する
    const checked = await run.post("agents/task", { id, action: "recheck" });
    expect(checked.status).toBe(200);
    const stamp = (await checked.json() as { task: { updated: string } }).task.updated;
    // API（GET /agents/map）が返すマップ差分（追加シーン、削除シーン、追加エッジ、削除エッジ）を検証する
    const diff = (await (await run.get(`agents/map?id=${id}`)).json()) as { added: { id: string }[]; removed: string[]; edges: { from: string; to: string }[]; cut: { from: string; to: string }[] };
    expect(diff.added.map((n) => n.id)).toEqual(["start#letter"]);
    expect(diff.removed).toEqual(["start#radio"]);
    expect(diff.edges.map((e) => `${e.from}>${e.to}`)).toEqual(expect.arrayContaining(["start#ending>start#letter", "start#letter>epilogue#dawn"]));
    expect(diff.cut.map((e) => `${e.from}>${e.to}`)).toContain("start#ending>epilogue#dawn");
    // 存在しないタスク ID は 404、不正な形式の ID は 400 で拒否する
    expect((await run.get("agents/map?id=nothing")).status).toBe(404);
    expect((await run.get("agents/map?id=..%2Fx")).status).toBe(400);

    const { page, errors } = await run.open({ width: 1600, height: 1040 });
    try {
      await openAiSide(page);
      await page.locator('.rail button[aria-label^="フローチャート"]').click();
      await page.waitForSelector(".map-card");
      // タスク一覧の購読を開始するため右ペインの AI 列を開く
      await page.locator(".map-layout .ai-col, .map-layout .agents-pane").first().waitFor({ timeout: 10_000 });
      // 追加シーンカード: 破線ボーダー、シーン名、先頭本文プレビュー、「案 A が追加」バッジが表示される
      const ghost = page.locator('.map-draft-card[data-id="start#letter"]');
      await ghost.waitFor({ timeout: 30_000 });
      expect(await ghost.locator(".map-card-name").textContent()).toBe("#letter");
      expect(await ghost.locator(".map-card-text").textContent()).toBe("机の上に、封筒がひとつ置いてあった。");
      expect(await ghost.locator(".map-draft-added").textContent()).toBe("案 A が追加");
      expect(await ghost.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe("dashed");
      // 現行プロジェクトの通常カード（.map-card）としてはまだ存在せず、通常カード向けの編集操作対象にならない
      expect(await page.locator('.map-card[data-id="start#letter"]').count()).toBe(0);
      // 追加されたジャンプは破線エッジ（.map-draft-edge）として描画される
      const line = page.locator('.map-draft-edge[data-from="start#ending"][data-to="start#letter"]');
      expect(await line.count()).toBe(1);
      expect(await line.evaluate((el) => getComputedStyle(el).strokeDasharray)).not.toBe("none");
      // 追加シーンカードが既存カードと重ならない位置に配置されていることを確認する
      const boxes = await page.locator(".map-card, .map-draft-card").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.left, y: r.top, w: r.width, h: r.height })));
      const g = await ghost.evaluate((e) => e.getBoundingClientRect()).then((r: DOMRect) => ({ x: r.left, y: r.top, w: r.width, h: r.height }));
      expect(boxes.filter((b) => !(b.x === g.x && b.y === g.y)).every((b) => b.x + b.w <= g.x || g.x + g.w <= b.x || b.y + b.h <= g.y || g.y + g.h <= b.y)).toBe(true);
      // 削除予定シーンには「案 A が削除」バッジが付き、削除予定エッジにはカット装飾が付く（エッジは可視範囲のみ描画されるため全体表示後に確認する）
      expect(await page.locator('.map-card[data-id="start#radio"] .map-card-gone').textContent()).toBe("案 A が削除");
      await page.locator(".map-fit").click();
      await page.locator('.map-edge.is-draft-cut[data-from="start#ending"][data-to="epilogue#dawn"]').waitFor({ state: "attached", timeout: 10_000 });
      // 全体表示（フィット）に切り替えても追加シーンカードと破線エッジが表示され続ける
      expect(await page.locator('.map-draft-card[data-id="start#letter"]').count()).toBe(1);
      expect(await line.count()).toBe(1);

      // 追加シーンカードをクリックするとアクションバーが開き、「依頼を開く」で右ペインの該当タスク詳細へ遷移する
      await ghost.click();
      const bar = page.locator(".map-draft-bar");
      await bar.waitFor();
      expect(await bar.locator("button").allTextContents()).toEqual(["依頼を開く", "シナリオで表示"]);
      await bar.locator(".map-draft-open").click();
      await page.locator(".map-layout .agents-title", { hasText: "足す: 終わりに足した一行。" }).waitFor({ timeout: 10_000 });
      // 「シナリオで表示」をクリックするとシナリオ画面へ切り替わり、インライン差分レビューバーが開く
      await bar.locator(".map-draft-show").click();
      await page.locator(".desk .review-bar").first().waitFor({ timeout: 30_000 });

      // タスクを反映（adopt）するとドラフトカードが消え、現行プロジェクトの通常シーンカードとして表示される
      expect((await run.post("agents/task", { id, action: "adopt", stamp })).status).toBe(200);
      await page.locator('.rail button[aria-label^="フローチャート"]').click();
      await page.locator('.map-card[data-id="start#letter"]').waitFor({ timeout: 30_000 });
      await expect.poll(() => page.locator(".map-draft-card").count(), { timeout: 15_000 }).toBe(0);
      expect(await page.locator(".map-draft-edge").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
