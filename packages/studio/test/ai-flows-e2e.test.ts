import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Frame, Page } from "playwright-core";
import { fakeAcp, pickAgents, startStudio, tasks, type StudioRun } from "./ai-e2e.ts";

/**
 * エディタ各機能と統合された AI 導線（docs/design/ai-mode.md 第4.7章・第10章4・第11章）のブラウザ E2E テスト（モックエージェント使用）。
 * - プレビュー画面上の座標指定レビューコメント作成 →「まとめて AI で修正」からの依頼送信 →「すべて反映」による対象コメントの自動解決
 * - チェック画面の診断行からの「AI で修正」（単一およびチェックボックス複数選択）による問題引用付き依頼の開始
 * - 「AI を使う」がオフの際、全主要画面から AI 関連 UI が完全に消えること（オン時の検出数を対照群として検証）
 */
/** 構文・参照チェックでエラーを発生させるテスト用シナリオ断片（未存在アセットと未定義ラベルへのジャンプ）。 */
const BROKEN = "\n# broken\n@bg no_such_file.webp\n@jump #nowhere\n";

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("エディタに統合した AI の流れ（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "ai-flows-e2e",
      agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")],
      // 初期再生ルートに影響しない未到達シーンとして epilogue.lim 末尾にエラー行を追記する
      before: (root) => appendFileSync(join(root, "scenario", "epilogue.lim"), BROKEN),
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  type Thread = { id: string; file: string; line: number; resolved?: boolean; stage?: { x: number; y: number }; comments: { body: string }[] };
  const threads = async () => ((await (await run.get("reviews")).json()) as { threads: Thread[] }).threads;
  /** プレビュー用 iframe（URL に `studio=1` を含むフレーム）を取得する。 */
  async function stageFrame(page: Page): Promise<Frame> {
    await expect.poll(() => page.frames().some((x) => x.url().includes("studio=1")), { timeout: 30_000 }).toBe(true);
    return page.frames().find((x) => x.url().includes("studio=1"))!;
  }
  const show = (page: Page, id: string) => page.evaluate((v) => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView(v), id);

  it("プレビューでコメントを付け、「まとめて AI で修正」から依頼し、すべて反映すると、コメントが解決済みになる", async () => {
    const { page, errors } = await run.open();
    try {
      const frame = await stageFrame(page);
      await frame.waitForSelector(".message[data-lim-source]", { timeout: 60_000 });
      // プレビューの「コメント」ボタンを押して座標選択モードに入り、クリック位置にコメント入力カードを開く
      await page.locator(".stage-mark").click();
      expect(await page.locator(".stage-mark").getAttribute("aria-pressed")).toBe("true");
      const layer = page.locator(".stage-mark-layer");
      await layer.waitFor();
      const box = (await layer.boundingBox())!;
      await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.8);
      const card = page.locator(".stage-mark-card");
      await card.waitFor();
      const line = Number(await card.getAttribute("data-line"));
      expect(line).toBeGreaterThan(0);
      // スクリーンショット添付チェックは外す（有効時はコメント保存後にサーバー側キャプチャ処理が走るため）
      const shot = card.locator(".stage-mark-shot .agents-cb");
      if ((await shot.count()) > 0 && (await shot.getAttribute("aria-checked")) === "true") await shot.click();
      await card.locator(".stage-mark-input").fill("ここの言い回しを、もう少しやわらかく。");
      await card.locator(".stage-mark-post").click();
      await card.waitFor({ state: "detached" });
      // 作成されたコメントがシナリオ行番号とステージ座標を持ち、プレビュー上のピンおよび下部「未解決のコメント」一覧に表示されることを確認する
      await expect.poll(async () => (await threads()).length, { timeout: 10_000 }).toBe(1);
      const made = (await threads())[0]!;
      expect(made).toMatchObject({ file: "start", line, comments: [{ body: "ここの言い回しを、もう少しやわらかく。" }] });
      expect(made.stage?.x).toBeGreaterThan(0.3);
      expect(made.stage?.y).toBeGreaterThan(0.6);
      await page.locator(".stage-pin").first().waitFor();
      const open = page.locator(".open-reviews");
      await open.waitFor();
      expect(await open.locator(".open-reviews-count").textContent()).toBe("1");
      expect(await open.locator(`.open-review[data-review="${made.id}"]`).count()).toBe(1);

      // 「まとめて AI で修正」を押すとAI ドックが開き、当該コメントをターゲットにした未送信の依頼コンポーザーが準備される
      await open.locator(".open-reviews-fix").click();
      const col = page.locator("aside.ai-dock .ai-col");
      await col.locator(".agents-tgt-comments").waitFor({ timeout: 10_000 });
      expect(await col.locator(".agents-tgt-comments .agents-tgt-text").textContent()).toBe("コメント 1 件");
      expect(await col.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
      expect(await col.locator(".agents-prompt").inputValue()).toBe("コメントの内容を直してください。");
      // コンポーザー上部に対象コメント一覧と「反映したらコメントを解決」チェックボックス（既定でオン）が表示される
      const list = col.locator(".agents-comments");
      expect(await list.locator(`.agents-comment[data-review="${made.id}"] .agents-comment-text`).textContent()).toBe("ここの言い回しを、もう少しやわらかく。");
      const resolveAfter = list.locator(".agents-comments-opt").nth(1).locator(".agents-cb");
      expect(await resolveAfter.getAttribute("aria-checked")).toBe("true");
      expect((await tasks(run)).length).toBe(0);
      // 全自動許可設定で依頼を送信し、生成されたプロンプトにレビューコメント本文が含まれていることを確認する
      await pickAgents(col, ["local:alpha"], { approval: "all" });
      await col.locator(".agents-send").click();
      await col.locator(".agent-card.is-ready").waitFor({ timeout: 60_000 });
      const sent = (await tasks(run))[0]!;
      expect(sent.prompt).toContain("コメントの内容を直してください。");
      expect(sent.prompt).toContain("ここの言い回しを、もう少しやわらかく。");
      // タスク実行中および確認待ち段階では、対象コメントはまだ未解決のまま維持される
      expect((await threads())[0]!.resolved ?? false).toBe(false);
      // 「すべて反映」を実行すると対象コメントが自動的に解決済みとなり、未解決コメント一覧が消えることを確認する
      await col.locator(".agent-card.is-ready .agent-adopt").click();
      await col.locator(".agent-card.is-adopted").waitFor({ timeout: 30_000 });
      await expect.poll(async () => (await threads())[0]!.resolved, { timeout: 10_000 }).toBe(true);
      await open.waitFor({ state: "detached" });
      expect(readFileSync(join(run.root, "scenario", "start.lim"), "utf8")).toContain("AI が足した行。");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("チェックの問題から「AI で修正」で、その問題を対象にした依頼の入力欄を開き、送信すると、問題の写しが頼みに添う", async () => {
    const { page, errors } = await run.open();
    try {
      const before = (await tasks(run)).length;
      await page.locator('.rail button[aria-label="チェック"]').click();
      // チェック画面の診断行（未存在アセット）に表示される「AI で修正」ボタンをクリックする
      const row = page.locator("li.check-row", { hasText: "no_such_file.webp" }).first();
      await row.waitFor({ timeout: 60_000 });
      await row.locator(".check-row-ai").click();
      // チェック画面右側に AI ペインが開き、当該診断項目をターゲットにした未送信の依頼コンポーザーが準備される
      const side = page.locator(".check-surface .ai-side");
      const tag = side.locator('.agents-tgt[data-target="problem"]');
      await tag.waitFor({ timeout: 10_000 });
      expect(await tag.count()).toBe(1);
      expect(await tag.locator(".agents-pill").textContent()).toBe("エラー");
      expect(await tag.locator(".agents-tgt-text").textContent()).toMatch(/^epilogue\.lim \d+ 行$/);
      expect(await side.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
      expect(await side.locator(".agents-prompt").inputValue()).toBe("選んだ問題を修正してください。");
      expect(await side.locator(".agents-problems-chip").textContent()).toBe("チェックの結果");
      expect(await page.locator(".ai-dock-toggle").getAttribute("aria-pressed")).toBe("true");
      expect((await tasks(run)).length).toBe(before);
      // 複数の診断行をチェックボックスで選択し、「選択した問題を AI で修正」で一括セットできることを確認する（2件）
      await page.locator("li.check-row", { hasText: "nowhere" }).first().locator(".check-row-pick").click();
      await row.locator(".check-row-pick").click();
      const picked = page.locator(".check-fix-picked");
      await picked.waitFor();
      await picked.click();
      await expect.poll(() => tag.count()).toBe(2);
      // ターゲットチップの × ボタンで個別の診断項目を除外できることを確認する（未定義ラベルを外し、未存在アセットのみ残す）
      await side.locator('.agents-tgt[data-target="problem"][title*="nowhere"] .agents-tgt-x').click();
      await expect.poll(() => tag.count()).toBe(1);
      expect(await tag.getAttribute("title")).toContain("no_such_file.webp");
      // 送信された依頼プロンプトに、対象診断の内容（種別・ファイル位置・メッセージ）が引用として付与されることを確認する
      await pickAgents(side, ["local:alpha"], { approval: "all" });
      await side.locator(".agents-send").click();
      await side.locator(".agent-card").first().waitFor({ timeout: 30_000 });
      const sent = (await tasks(run)).find((t) => t.prompt.includes("選んだ問題を修正してください。"))!;
      expect(sent.prompt).toContain("no_such_file.webp");
      expect(sent.prompt).toContain("epilogue");
      // スレッドヘッダーにコンテキスト資料添付済みのインジケータが表示されることを確認する
      await side.locator('.agents-attached[data-attached="context"]').waitFor({ timeout: 10_000 });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("「AI を使う」が切のとき、主な画面のどこにも AI の入口が出ない（入のときは、同じ数え方で出ている）", async () => {
    /** AI 機能の全 UI エントリポイント（タブ・開閉ボタン・AI 修正アクション・AI ペイン等）のセレクタ。レビューコメント機能自体は非 AI 機能のため含めない。 */
    const ENTRANCES = [
      ".topbar .tab-ai",
      ".rail-ai",
      ".ai-dock-toggle",
      ".ai-dock-expand",
      ".stage-pick",
      ".open-reviews-fix",
      ".ai-col",
      ".ai-side",
      ".agents-cmp",
      '.check-tabs .seg[data-tab="routines"]',
      ".check-row-ai",
      ".check-row-pick",
      ".check-ai",
      ".reviews-fix",
      ".map-selbar-ai",
      ".chars-consult",
      '[data-tab="ai"]',
      ".agent-ai-switch ~ .agents-set-item",
    ].join(", ");
    /** 主要画面を順番に巡回し、各画面上に存在する AI エントリ要素の個数を集計する。 */
    const count = async (page: Page): Promise<Record<string, number>> => {
      const out: Record<string, number> = {};
      const here = () => page.locator(ENTRANCES).count();
      // シナリオ画面: 複数行を選択し、未解決コメントバーも表示された状態で集計する
      await page.evaluate(() => {
        const ed = (window as any).__liminaliaStudioApp.debug.editor;
        ed.view.dispatch({ selection: { anchor: ed.state.doc.line(27).from, head: ed.state.doc.line(28).to } });
      });
      await page.locator(".open-reviews").waitFor();
      out.desk = await here();
      // チェック画面: 診断行が描画されるまで待ってから集計する
      await show(page, "check");
      await page.locator("li.check-row", { hasText: "no_such_file.webp" }).first().waitFor({ timeout: 60_000 });
      out.check = await here();
      // レビューコメント一覧画面
      await show(page, "reviews");
      await page.locator(".reviews-row").first().waitFor();
      out.reviews = await here();
      // フローチャート画面: シーンカードをクリックして選択ツールバーを出した状態で集計する
      await show(page, "map");
      await page.locator(".map-card").first().click();
      await page.locator(".map-selbar").waitFor();
      out.map = await here();
      // キャラクター画面、アセット画面（1件選択）、および画面テンプレート・CSS 画面
      await show(page, "cast");
      await page.locator(".chars-layout").waitFor();
      out.cast = await here();
      await show(page, "assets");
      await page.locator('.view-surface[data-view="assets"] .asset-tile').first().click();
      await page.locator('.view-surface[data-view="assets"] .assets-detail').waitFor();
      out.assets = await here();
      await show(page, "screens");
      await page.locator('.view-surface[data-view="screens"] .screens-item').first().waitFor();
      out.screens = await here();
      // Studio 設定ダイアログ（AI セクション）
      await show(page, "desk");
      await page.locator(".topbar-more").click();
      await page.locator(".ctx-menu [role=menuitem]", { hasText: "Studio 設定" }).click();
      await page.locator("dialog.studio-settings[open]").waitFor();
      out.settings = await here();
      await page.locator("dialog.studio-settings .studio-settings-close").click();
      // ⌘K クイックパレット（検索語「AI」での候補一覧）
      await page.locator(".topbar-search").click();
      await page.locator(".quick-input").fill("AI");
      await page.locator(".quick-list").waitFor();
      out.quick = await page.locator(".quick-list li", { hasText: /AI に相談|右の欄の AI|エージェントの設定|定期実行/ }).count();
      await page.keyboard.press("Escape");
      return out;
    };
    // 未解決コメントを1件作成しておく（コメント機能自体は AI オフ時も残り、「まとめて AI で修正」ボタンのみが消えることを検証するため）
    expect((await run.post("reviews", { kind: "create", file: "start", line: 27, text: "アカリ「着いた……っ。この坂、こんなに長かったっけ」", body: "AI を使わないときも出るコメント" })).status).toBe(200);

    // 「AI を使う」がオンの対照群: すべての画面で AI エントリ要素が1つ以上検出されることを確認する
    const on = await run.open();
    const withAi = await count(on.page);
    for (const [screen, n] of Object.entries(withAi)) expect([screen, n > 0]).toEqual([screen, true]);
    expect(on.errors).toEqual([]);
    await on.page.close();

    // ローカル設定（.liminalia/studio.json）で `aiEnabled: false` に設定する（新規作成時の「使わない」選択と同等）
    mkdirSync(join(run.root, ".liminalia"), { recursive: true });
    const file = join(run.root, ".liminalia", "studio.json");
    const state = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...state, ai: { enabled: false } }));
    try {
      const off = await run.open();
      const withoutAi = await count(off.page);
      expect(withoutAi).toEqual(Object.fromEntries(Object.keys(withAi).map((k) => [k, 0])));
      // AI オフ時も通常のレビューコメント機能（プレビューのコメント追加ボタン、未解決コメント表示など）はそのまま利用できる
      expect(await off.page.locator(".stage-mark").count()).toBe(1);
      expect(await off.page.locator(".open-reviews .open-review").count()).toBeGreaterThan(0);
      // Studio 設定内の「AI を使う」トグルスイッチ自体は再有効化の導線として残っていることを確認する
      await off.page.locator(".topbar-more").click();
      await off.page.locator(".ctx-menu [role=menuitem]", { hasText: "Studio 設定" }).click();
      expect(await off.page.locator("dialog.studio-settings[open] .agent-ai-switch input").isChecked()).toBe(false);
      expect(off.errors).toEqual([]);
      await off.page.close();
    } finally {
      writeFileSync(file, JSON.stringify(state));
    }
  });
});
