import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Frame, Locator, Page } from "playwright-core";
import { fakeAcp, fakeCli, openAiSide, openAiTab, openScenarioTab, pickAgents, request, send, setKind, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * AI 会話機能（右ペインの AI ドックおよび左レールの「AI」ビュー、docs/design/ai-mode.md 第4〜9章）の統合 E2E テスト（モックエージェント使用）。
 * 並列依頼、承認応答、構文チェック結果表示、シナリオ内インライン差分、提案の並列比較（並べてテストプレイ）、反映、読み取り専用の相談、
 * 匿名比較、「@ 対象を追加」、狭幅ウィンドウ対応、全自動許可時の注記、「AI を使う」トグル、相談からの追加依頼を検証する。
 * AI は Studio 本体の機能であるため、プラグイン未導入プロジェクト上で実行する。
 */
const BEFORE = "アカリ「着いた……っ。この坂、こんなに長かったっけ」";
const AFTER = "アカリ「やっと着いた。坂の上は、星がよく見える」";
const REWRITE = `const f=require('fs');const p='scenario/start.lim';f.writeFileSync(p,f.readFileSync(p,'utf8').replace(${JSON.stringify(BEFORE)},${JSON.stringify(AFTER)}))`;

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("AI の会話（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "agents-e2e",
      agents: [
        fakeAcp("alpha", "Alpha", "fake-acp.mjs"),
        fakeCli("gamma", "Gamma", REWRITE),
        // 相談（読み取り専用）に応答するモックエージェント
        fakeAcp("consult", "Consult", "fake-acp-consult.mjs"),
      ],
      before: (root) => {
        mkdirSync(join(root, "docs"), { recursive: true });
        writeFileSync(join(root, "docs", "world.md"), "世界の決まり。");
      },
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });
  const scenario = () => readFileSync(join(run.root, "scenario", "start.lim"), "utf8");
  type Editor = { view: { posAtDOM(node: Node): number }; state: { doc: { lineAt(pos: number): { number: number } } }; cursorLine(): number };
  type App = { open(f: string, line: number): Promise<void>; debug: { file: string | null; editor: Editor } };
  /** シナリオエディタの現在カーソル行番号（1始まり）を返す。 */
  const cursorLine = (page: Page) => page.evaluate(() => (window as unknown as { __liminaliaStudioApp: App }).__liminaliaStudioApp.debug.editor.cursorLine());
  const goto = (page: Page, file: string, line: number) => page.evaluate(([f, l]) => (window as unknown as { __liminaliaStudioApp: App }).__liminaliaStudioApp.open(f, l), [file, line] as const);
  /** 依頼スレッド一覧ペイン（「AI」ビューの左列）を取得する。 */
  const list = (page: Page) => page.locator(".desk.ai-wide .agents-pane.list");
  /** 「新しい依頼」ボタンをクリックして新規依頼入力フォームを開く。 */
  const fresh = async (page: Page, mid: Locator) => {
    await list(page).locator(".agents-new").click();
    await mid.locator(".agents-new-request .agents-prompt").waitFor();
  };

  it("シナリオで折りたたんだプレビューも、AI のプレビュータブでは選んだ台詞を表示する", async () => {
    const { page, errors } = await run.open();
    try {
      const stage = page.locator(".desk > .right .stage-frame");
      const message = stage.contentFrame().locator(".message .text");
      const fold = page.locator(".desk > .right .stage-fold");
      const line = scenario().split("\n").indexOf(BEFORE) + 1;
      await goto(page, "start", line);
      await message.getByText("着いた……っ。この坂、こんなに長かったっけ").waitFor();
      const timeOrigin = await message.evaluate(() => performance.timeOrigin);
      await fold.click();
      await stage.waitFor({ state: "hidden" });

      const dock = page.locator(".script-tools").getByRole("button", { name: "AI", exact: true });
      if ((await dock.getAttribute("aria-pressed")) !== "true") await dock.click();
      await page.locator(".ai-dock-head").getByRole("button", { name: "AI のタブで広げる" }).click();
      const side = page.locator(".desk.ai-wide .agents-pane.side");
      await side.locator('button[data-side="scenario"]').click();
      await side.locator('button[data-side="preview"]').click();
      await stage.waitFor();
      await message.getByText("着いた……っ。この坂、こんなに長かったっけ").waitFor();
      expect(await message.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);

      await side.locator(".agents-open-editor").click();
      expect(await fold.getAttribute("aria-expanded")).toBe("false");
      await stage.waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("コマンドの詳細を開いたまま、右のシナリオとプレビューへ切り替えられる", async () => {
    const { page, errors } = await run.open();
    try {
      const dock = page.locator(".script-tools").getByRole("button", { name: "AI", exact: true });
      if ((await dock.getAttribute("aria-pressed")) !== "true") await dock.click();
      await page.locator(".ai-dock-head").getByRole("button", { name: "AI のタブで広げる" }).click();
      const desk = page.locator(".desk.ai-wide");
      const tab = (name: string) => desk.locator(`.agents-pane.side button[data-side="${name}"]`);
      const active = (name: string) => expect.poll(() => tab(name).getAttribute("aria-pressed")).toBe("true");
      const stage = desk.locator(".stage-frame");
      const inspector = desk.locator(".inspector");
      const commandLine = scenario().split("\n").findIndex((line) => line.startsWith("@bg ")) + 1;

      await goto(page, "start", commandLine);
      await inspector.waitFor();
      await active("detail");
      const frame = await stage.elementHandle();

      await tab("scenario").click();
      await active("scenario");
      await desk.locator(".script .cm-content").waitFor();
      await inspector.waitFor({ state: "hidden" });

      await tab("preview").click();
      await active("preview");
      await stage.waitFor();
      await inspector.waitFor({ state: "hidden" });
      expect(await stage.evaluate((el, original) => el === original, frame)).toBe(true);

      await tab("detail").click();
      await active("detail");
      await inspector.waitFor();
      expect(await inspector.locator("header .muted").textContent()).toBe("@bg");
      await inspector.locator("header button").click();
      await tab("detail").waitFor({ state: "detached" });
      await active("preview");
      await stage.waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("プラグインなしで、並べて依頼し、承認に答え、チェックの結果とシナリオの中の差分を見て、案を比べ、反映する", async () => {
    const { page, errors } = await run.open();
    // 左レールの「AI」ボタンと、シナリオツールバーの AI ペイン開閉ボタンの存在を確認
    expect(await page.locator(".rail .rail-ai").isVisible()).toBe(true);
    expect(await page.locator('.script-tools button[aria-label="AI"]').count()).toBe(1);
    // 「AI」ビューへの切り替え: 独立画面への遷移ではなくワークスペース配分の変更（左: 依頼一覧、中央: 会話と入力欄、右: シナリオ）
    const mid = await openAiTab(page);
    expect(await page.locator(".rail .rail-ai").getAttribute("aria-current")).toBe("page");
    expect(await page.locator(".desk").getAttribute("data-ai-side")).toBe("scenario");
    expect(await page.locator(".desk.ai-wide .script").isVisible()).toBe(true);
    expect(await page.locator('.script-tools button[aria-label="AI"]').isVisible()).toBe(false);
    // エージェント選択ポップオーバー: 1行につき1設定を表示し、ローカル CLI エージェントには「依頼だけ」と表示される
    await mid.locator(".agents-agent-chip").click();
    const pop = page.locator(".agents-agent-pop");
    expect(await pop.locator('.agent-row[data-agent="local:gamma"] .agent-row-state').textContent()).toBe("依頼だけ");
    await pop.locator('.agent-row[data-agent="local:gamma"] .agents-cb').click();
    await page.keyboard.press("Escape");
    await mid.locator('.agents-cmp[data-kind="task"]').waitFor();
    // 並列依頼の設定: Alpha（毎回確認）と Gamma を選択し、バリアント設定行の追加・削除を確認する
    await mid.locator(".agents-agent-chip").click();
    await pop.locator('.agent-row[data-agent="local:alpha"] .agents-cb').click();
    await pop.locator('.agent-row.on[data-agent="local:alpha"]').waitFor();
    await pop.locator(".agent-variant-add").click();
    await expect.poll(() => pop.locator('.agent-row.on[data-agent="local:alpha"]').count()).toBe(2);
    await pop.locator('.agent-row.on[data-agent="local:alpha"] .agents-cb').nth(1).click();
    await expect.poll(() => pop.locator('.agent-row.on[data-agent="local:alpha"]').count()).toBe(1);
    await pop.locator(".agent-approval-all").selectOption("ask");
    await page.keyboard.press("Escape");
    expect(await mid.locator(".agents-agent-chip").textContent()).toContain("ほか 1");
    await send(mid, "足す: アカリ「あ、流れ星」");
    // ACP エージェントはファイル書き込み前に承認を要求する。送信すると左一覧の「要対応」に入り、中央に承認待ち提案が開く
    await mid.locator(".agent-approval button.primary").waitFor({ timeout: 30_000 });
    expect(await list(page).locator(".agents-sec.is-attention .agents-item.on .agents-item-meta").textContent()).toContain("承認待ち");
    expect(await mid.locator(".agents-title").textContent()).toBe("足す: アカリ「あ、流れ星」");
    expect(await mid.locator(".agents-case.on").textContent()).toContain("Alpha");
    // 承認待機中も同一スレッドに追加依頼を送れるコンポーザーが表示される（直前と同じエージェント選択を引き継ぐ）
    expect(await mid.locator(".agents-cmp-wrap .agents-prompt").getAttribute("placeholder")).toBe("追加で依頼");
    expect(await mid.locator(".agents-cmp-wrap .agents-agent-chip").textContent()).toContain("ほか 1");
    // 「シナリオ」ビューへ戻って AI ドックを閉じると、未対応の承認待ち件数が左レール「AI」のバッジに表示され、再度開くと消える
    await openScenarioTab(page);
    // AI ドックを開いて閲覧中の間は未読バッジを出さない
    if (await page.locator(".ai-dock-close").isVisible()) await page.locator(".ai-dock-close").click();
    await page.locator(".rail .rail-ai .rail-badge:not([hidden])").waitFor({ timeout: 10_000 });
    expect(await page.locator(".rail .rail-ai .rail-badge").textContent()).toBe("1");
    await openAiTab(page);
    expect(await page.locator(".rail .rail-ai .rail-badge").isVisible()).toBe(false);
    // 承認待ち一覧（インボックス）: 「要対応」ヘッダーから開き、複数スレッドを横断して承認要求を確認できる
    expect(await list(page).locator(".agents-sec-inbox").textContent()).toBe("承認待ち 1 件");
    await list(page).locator(".agents-sec-inbox").click();
    const inbox = page.locator(".agents-inbox");
    await inbox.waitFor();
    expect(await inbox.locator(".agents-inbox-title").textContent()).toBe("足す: アカリ「あ、流れ星」");
    expect(await inbox.locator(".agent-approval").count()).toBe(1);
    await inbox.locator(".agents-inbox-close").click();
    await inbox.waitFor({ state: "detached" });
    expect(await mid.locator(".agent-approval").count()).toBe(1);
    // 承認待ち一覧からも直接承認に応答でき、応答完了後に一覧が空になることを確認する
    await list(page).locator(".agents-sec-inbox").click();
    await inbox.locator(".agent-approval button.primary").click();
    await inbox.locator(".agents-inbox-body .agents-note", { hasText: "承認待ちはありません" }).waitFor({ timeout: 30_000 });
    await inbox.locator(".agents-inbox-close").click();
    await page.waitForFunction(() => document.querySelectorAll(".agents-pane.mid .agents-case.is-ready").length === 2, null, { timeout: 90_000 });
    expect(await list(page).locator(".agents-sec.is-attention .agents-item.on .agents-item-meta").textContent()).toBe("確認待ち、2 案");

    // 提案の確認カードと右ペインのシナリオ内差分。Alpha の提案を選択し、追加行が未到達行として警告されることを確認する
    await mid.locator(".agents-case", { hasText: "Alpha" }).click();
    await expect.poll(() => mid.locator(".agents-case.on").textContent()).toContain("Alpha");
    const alpha = mid.locator(".agent-card.is-ready");
    await alpha.locator(".agent-gate .agents-pill.warn", { hasText: "未到達の行" }).waitFor({ timeout: 60_000 });
    // エラーが 0 件の場合も「エラー 0」のピルが明示表示される
    expect(await alpha.locator(".agent-gate .agents-pill", { hasText: /^エラー 0$/ }).count()).toBe(1);
    expect(await alpha.locator(".agent-card-name").textContent()).toMatch(/^案 [AB] の確認$/);
    // Gamma の提案へ切り替えると「チェック通過」が表示され、右ペインのシナリオ内差分も Gamma の内容へ切り替わる
    await mid.locator(".agents-case", { hasText: "Gamma" }).click();
    await expect.poll(() => mid.locator(".agents-case.on").textContent()).toContain("Gamma");
    const gamma = mid.locator(".agent-card.is-ready");
    await gamma.locator(".agent-gate .agents-pill.ok", { hasText: "チェック通過" }).waitFor({ timeout: 60_000 });
    const bar = page.locator(".desk .script .review-bar");
    await bar.locator(".review-bar-count", { hasText: "変更 1 か所" }).waitFor({ timeout: 30_000 });
    const hunk = page.locator(".desk .script .cm-draft-hunk");
    await hunk.waitFor();
    expect(await hunk.locator(".cm-draft-add").allTextContents()).toEqual([AFTER]);
    // 削除対象行には既存シナリオの BEFORE 行そのものに削除デコレーションが付与される
    const del = page.locator(".desk .script .cm-line.cm-draft-del");
    expect(await del.count()).toBe(1);
    expect(await del.textContent()).toBe(BEFORE);
    const delLine = await del.evaluate((el) => {
      const ed = (window as unknown as { __liminaliaStudioApp: App }).__liminaliaStudioApp.debug.editor;
      return ed.state.doc.lineAt(ed.view.posAtDOM(el)).number;
    });
    expect(delLine).toBe(scenario().split("\n").indexOf(BEFORE) + 1);
    expect(await gamma.locator(".agent-inline-show").getAttribute("aria-pressed")).toBe("true");
    // 右ペインをプレビュー表示に切り替えると「今のプロジェクト｜案」スイッチャーが表示され、提案適用後の内容でプレビューできる
    await page.locator('.agents-pane.side .agents-seg[data-side="preview"]').click();
    const preview = page.locator(".draft-preview-switch");
    await preview.waitFor();
    expect(await preview.locator(".agents-seg").allTextContents()).toEqual(["今のプロジェクト", expect.stringMatching(/^案 [AB]$/)]);
    await preview.locator(".agents-seg").nth(1).click();
    await preview.locator(".agents-seg.on", { hasText: /^案 [AB]$/ }).waitFor();
    await preview.locator(".agents-seg").nth(0).click();
    await page.locator('.agents-pane.side .agents-seg[data-side="scenario"]').click();

    // 提案の比較ビュー（「比較」ボタン）: 現プロジェクトと各提案が列並びになり、初期状態で「並べてテストプレイ」が起動する
    await mid.locator(".agents-cases-head .agents-compare").click();
    const compare = page.locator(".agents-compare-view");
    await compare.waitFor();
    expect(await compare.locator(".agents-cmp-col").count()).toBe(3);
    expect(await compare.locator(".agents-phd .agents-seg.on").textContent()).toBe("並べてテストプレイ");
    await expect.poll(() => page.frames().filter((f) => f.url().includes("play=1")).length, { timeout: 30_000 }).toBe(3);
    const frames = (): Frame[] => page.frames().filter((f) => f.url().includes("play=1"));
    expect(await compare.locator(".agents-cmp-foot button.primary").count()).toBe(2);
    expect(await compare.locator(".agents-cmp-col", { hasText: "Gamma" }).locator(".agents-pill.ok", { hasText: "チェック通過" }).count()).toBe(1);
    // 「一緒に進める」操作で全プレビュー iframe が同期進行し、提案列では書き換え後のセリフが表示されることを確認する
    const lines = () => Promise.all(frames().map((f) => f.evaluate(() => (document.querySelector(".message .text")?.textContent ?? "").replace(/▼$/, "").trim())));
    await expect.poll(async () => (await lines()).every((t) => t !== ""), { timeout: 60_000 }).toBe(true);
    // 文字送り途中にクリックすると全文表示のみ行われて次ページへ進み損ねる場合があるため、先に現在のテキストを確認してからクリック送りする
    await expect
      .poll(
        async () => {
          if ((await lines()).some((t) => t.includes("やっと"))) return true;
          await compare.locator(".agents-cmp-step").click();
          return false;
        },
        { timeout: 90_000, interval: 700 },
      )
      .toBe(true);
    // 「差分」表示に切り替えるとプレビュー iframe がアンマウントされて列ごとの差分が表示され、戻すと iframe が再マウントされる
    await compare.locator(".agents-phd .agents-seg", { hasText: /^差分$/ }).click();
    await page.waitForFunction(() => document.querySelectorAll("iframe.agents-cmp-stage").length === 0);
    await compare.locator(".agents-cmp-col .agents-dl.add").first().waitFor();
    expect((await compare.locator(".agents-cmp-col .agents-dl.add").allTextContents()).join("")).toContain("やっと着いた");
    await compare.locator(".agents-phd .agents-seg", { hasText: "並べてテストプレイ" }).click();
    await page.waitForFunction(() => document.querySelectorAll("iframe.agents-cmp-stage").length === 3);
    // 比較列からの「追加で依頼」: 会話画面へ戻り、該当提案が選択された状態で入力欄へフォーカスが移る
    await compare.locator(".agents-cmp-col", { hasText: "Gamma" }).locator(".agents-cmp-foot button", { hasText: "追加で依頼" }).click();
    await page.waitForFunction(() => !document.querySelector(".agents-compare-view") && document.activeElement?.classList.contains("agents-prompt") === true);
    // 確認カードの「すべて反映」でプロジェクト本体のシナリオへ適用され、レビューバーが閉じることを確認する
    await mid.locator(".agent-card.is-ready .agent-adopt").click();
    await mid.locator(".agent-card.is-adopted").waitFor({ timeout: 30_000 });
    expect(scenario()).toContain(AFTER);
    await bar.waitFor({ state: "detached" });
    // 反映完了のトースト通知（反映ファイル数付き）が表示されることを確認する
    await page.locator(".notice", { hasText: "1 ファイルを反映しました" }).waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  /**
   * 相談モード（読み取り専用）の検証。
   * 提案行の末尾追加とカード上の1行「元に戻す」、同一スレッドでの追加相談・クイック操作の積み増し、
   * 整合性チェック指摘からの該当行ジャンプ、応答しないエージェントの中止、プロジェクト外パスを参照資料から拒否することを検証する。
   */
  it("相談: 回答を入れて戻し、追加で相談し、クイック操作を同じ依頼に積み、指摘から行へ移り、中止する。参照資料はプロジェクトの中だけ", async () => {
    const { page, errors } = await run.open();
    const before = scenario();
    const all = before.split("\n");
    const at = all.findIndex((l) => l.includes("坂をのぼりきった先に")) + 1;
    await goto(page, "start", at);
    const mid = await openAiTab(page);
    await fresh(page, mid);
    await pickAgents(mid, ["local:consult"]);
    // 補足指示が必須のクイック操作（「やりたいことからコマンド」）は、入力欄が空なら送信せず案内トーストを出す
    await mid.locator(".agents-quick").click();
    expect(await page.locator('.agents-quick-pop [data-action="command"] .agents-pop-count').textContent()).toBe("指示を入力");
    await page.locator('.agents-quick-pop [data-action="command"]').click();
    await page.locator(".notice", { hasText: "やりたいことを入力してから再度実行してください" }).waitFor();
    expect(await mid.locator(".consult-card").count()).toBe(0);
    // 「続きを提案」: 回答が生成・自動校閲を通過してからカードが表示される
    await mid.locator(".agents-quick").click();
    await page.locator('.agents-quick-pop [data-action="continue"]').click();
    await mid.locator(".consult-card.is-ready").waitFor({ timeout: 60_000 });
    const card = mid.locator(".consult-card").first();
    expect(await mid.locator(".agents-title").textContent()).toBe("続きを提案");
    expect(await list(page).locator(".agents-item.on .agents-item-meta").textContent()).toBe("相談、回答済み");
    expect(await mid.locator(".agent-approval").count()).toBe(0);
    const insert = () => card.locator(".consult-actions button", { hasText: /^後ろに追加$/ });
    await insert().click();
    const inserted = [...all.slice(0, at), "アカリ「……ふう」", ...all.slice(at)].join("\n");
    await expect.poll(scenario, { timeout: 10_000 }).toBe(inserted);
    // 挿入後はカードが1行の適用済み表示（挿入位置・時刻・「元に戻す」）に変わり、そこから Undo すると再度挿入ボタンが復活する
    const applied = mid.locator(".agents-applied").first();
    await applied.waitFor({ timeout: 10_000 });
    expect(await applied.textContent()).toContain(`${at} 行目の後ろに追加しました`);
    await applied.locator("button", { hasText: "元に戻す" }).click();
    await expect.poll(scenario, { timeout: 10_000 }).toBe(before);
    await insert().waitFor({ timeout: 10_000 });
    await insert().click();
    await expect.poll(scenario, { timeout: 10_000 }).toBe(inserted);
    await applied.waitFor({ timeout: 10_000 });
    // 適用済みフラグはタスク履歴側で保持され、シナリオ本文には1回分のみ挿入されていることを確認する
    const first = mid.locator(".agents-turn").first();
    await first.locator(".agents-applied").waitFor({ timeout: 10_000 });
    expect(await first.locator("button", { hasText: /^後ろに追加$/ }).count()).toBe(0);
    expect(scenario()).toBe(inserted);
    const stored = readdirSync(join(run.work, "store", "tasks")).map((f) => JSON.parse(readFileSync(join(run.work, "store", "tasks", f), "utf8")) as { consult?: { applied?: string } });
    expect(stored.filter((t) => t.consult?.applied === "insert")).toHaveLength(1);
    expect(await list(page).locator(".agents-item", { hasText: "続きを提案" }).count()).toBe(1);

    // 整合性チェック: 指摘一覧が表示され、行番号ボタンをクリックするとシナリオの該当行へジャンプする
    await fresh(page, mid);
    await mid.locator(".agents-quick").click();
    await page.locator('.agents-quick-pop [data-action="consistency"]').click();
    await mid.locator(".consult-issues li").first().waitFor({ timeout: 60_000 });
    expect(await mid.locator(".consult-issues li strong").allTextContents()).toEqual(["呼び方", "時系列"]);
    expect(await mid.locator(".consult-issues li.is-info .consult-line").count()).toBe(0);
    await goto(page, "start", 60);
    await mid.locator(".consult-issues li.is-warning .consult-line").click();
    await expect.poll(() => cursorLine(page), { timeout: 10_000 }).toBe(23);
    // 実行中止: 応答待ちのエージェントをキャンセルするとステータスが「中止」になり、エラー枠は表示されない
    await openAiTab(page);
    await fresh(page, mid);
    await mid.locator(".agents-quick").click();
    await page.locator('.agents-quick-pop [data-action="direction"]').click();
    await mid.locator(".consult-card.is-running .agent-card-foot button").first().click({ timeout: 30_000 });
    await mid.locator(".consult-card.is-cancelled").waitFor({ timeout: 30_000 });
    expect(await mid.locator(".consult-card.is-cancelled .agent-status").textContent()).toBe("中止");
    expect(await mid.locator(".consult-card.is-cancelled .agent-error").count()).toBe(0);
    // 相談で最後に使用したエージェント設定がローカル設定（.liminalia/studio.json）に保存されることを確認する
    await expect.poll(() => (JSON.parse(readFileSync(join(run.root, ".liminalia", "studio.json"), "utf8")) as { aiConsult?: unknown }).aiConsult).toEqual({ agent: "local:consult" });

    // 設定の「参照資料と指示」: プロジェクト外を指す不正パスを除外し、正規化した相対パスで共有設定（.liminalia/shared.json）に保存する
    await list(page).locator(".agents-item").first().waitFor();
    await openScenarioTab(page);
    await openAiSide(page);
    await page.locator(".ai-dock-back").click();
    await page.locator('.ai-dock button[aria-label="AI の設定"]').click();
    const d = page.locator("dialog.studio-settings[open]");
    await d.locator('.agents-set-item[data-section="context"]').click();
    await d.getByRole("button", { name: "ファイルを追加" }).click();
    await d.locator(".agents-reference-add input").fill("../outside.md");
    await d.locator(".agents-reference-add input").press("Enter");
    await d.locator(".agents-pg .agent-error").waitFor();
    await d.locator(".agents-reference-add input").fill("./docs\\world.md");
    await d.locator(".agents-reference-add input").press("Enter");
    await d.locator(".agents-references li[data-path]").waitFor();
    expect(await d.locator(".agents-references li[data-path]").evaluateAll((els) => els.map((e) => e.getAttribute("data-path")))).toEqual(["docs/world.md"]);
    const shared = () => (existsSync(join(run.root, ".liminalia", "shared.json")) ? (JSON.parse(readFileSync(join(run.root, ".liminalia", "shared.json"), "utf8")) as { aiReferences?: string[] }) : {});
    await expect.poll(() => shared().aiReferences, { timeout: 10_000 }).toEqual(["docs/world.md"]);
    writeFileSync(join(run.root, "scenario", "start.lim"), before);
    expect(errors).toEqual([]);
    await page.close();
  });

  /**
   * 匿名比較（ブラインド比較）の検証。
   * 並列依頼時に匿名比較を有効にすると、「名前を表示」を押すまで一覧・ヘッダー・提案行・カード・レビューバーのいずれにもエージェント名を出さず、
   * 公開後に表示されること、および選択案への追加依頼メッセージが会話履歴に残ることを検証する。
   */
  it("匿名比較: 名前を表示するまでエージェントの名前を出さず、表示すると出る。追加で依頼すると、頼みの文が会話に残る", async () => {
    const { page, errors } = await run.open();
    const mid = await openAiTab(page);
    await fresh(page, mid);
    await setKind(mid, "task");
    // 匿名比較オプションは2つ以上のエージェント設定を選択している場合のみ有効化できる
    await mid.locator(".agents-agent-chip").click();
    const pop = page.locator(".agents-agent-pop");
    await pop.waitFor();
    while ((await pop.locator(".agent-row.on .agents-cb").count()) > 0) await pop.locator(".agent-row.on .agents-cb").first().click();
    await pop.locator('.agent-row[data-agent="local:alpha"] .agents-cb').click();
    expect(await pop.locator(".agent-row-all .agents-tg").isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    await pickAgents(mid, ["local:alpha", "local:gamma"], { approval: "all", blind: true });
    await send(mid, "足す: アカリ「匿名比較のテスト」");
    await page.waitForFunction(() => document.querySelectorAll(".agents-pane.mid .agents-case.is-ready").length === 2, null, { timeout: 90_000 });
    // 画面上の可視テキストおよび title / aria-label 属性のいずれにもエージェント名が含まれないことを確認する
    const shown = () =>
      page.evaluate(() => {
        const root = document.querySelector(".desk.ai-wide") as HTMLElement;
        const attrs = [...root.querySelectorAll(".agents-pane [title], .agents-pane [aria-label], .review-bar [title], .review-bar [aria-label]")].map((e) => `${e.getAttribute("title") ?? ""} ${e.getAttribute("aria-label") ?? ""}`).join("\n");
        const text = [...root.querySelectorAll<HTMLElement>(".agents-pane, .review-bar")].map((e) => e.innerText).join("\n");
        return `${text}\n${attrs}`;
      });
    await page.locator(".desk .script .review-bar").waitFor({ timeout: 30_000 });
    expect(await shown()).not.toMatch(/Alpha|Gamma/);
    // 匿名比較中は提案ラベルが番号（「案 1」「案 2」）で表示される
    expect(await mid.locator(".agents-case .agents-case-title").allTextContents()).toEqual([expect.stringMatching(/^案 [12]/), expect.stringMatching(/^案 [12]/)]);
    // 匿名比較中はエージェント固有の「この案について質問」ボタンを非表示にする
    expect(await mid.locator(".agents-cmp-wrap .agents-ask").count()).toBe(0);
    // 「名前を表示」をクリックするとエージェント名が公開され、提案ラベルが「案 A」「案 B」表記に切り替わる
    await mid.locator(".agents-cases-head .agents-reveal").click();
    await expect.poll(() => mid.locator(".agents-cases").innerText()).toMatch(/Alpha/);
    expect(await mid.locator(".agents-cases").innerText()).toMatch(/Gamma/);
    expect(await mid.locator(".agents-cases").innerText()).toMatch(/案 A/);
    // Alpha の提案を選択して追加依頼を送信すると、依頼文が会話に追記され再び確認待ち状態になる
    await mid.locator(".agents-case", { hasText: "Alpha" }).click();
    await mid.locator('.agents-cmp-wrap .agents-cmp[data-kind="follow-up"]').waitFor();
    await mid.locator(".agents-cmp-wrap .agents-prompt").fill("足す: アカリ「もう一言」");
    await mid.locator(".agents-cmp-wrap .agents-prompt").press("ControlOrMeta+Enter");
    await mid.locator(".agents-me-follow").waitFor();
    expect(await mid.locator(".agents-me-follow .agents-me-text").allTextContents()).toEqual(["足す: アカリ「もう一言」"]);
    await page.waitForFunction(() => document.querySelectorAll(".agents-pane.mid .agents-case.is-ready").length === 2, null, { timeout: 90_000 });
    expect(errors).toEqual([]);
    await page.close();
  });

  /** 新規依頼コンポーザー: プロジェクト状態（TODO コメント等）からの依頼サジェスト自動入力と、`@` メンションによるシーン・キャラクター・アセット挿入を検証する。 */
  it("新しい依頼: プロジェクトの状態から提案を出し、@ でシーンやキャラクターを呼び出して入力欄に入れる", async () => {
    // サジェスト検出対象となる TODO コメント入りの別シナリオファイルを追加する
    const extra = join(run.root, "scenario", "e2e-todo.lim");
    writeFileSync(extra, "# e2e_todo\n// TODO: 台詞を足す\n　足すところ。\n");
    const { page, errors } = await run.open();
    try {
      const mid = await openAiTab(page);
      await fresh(page, mid);
      // サジェストチップの件数表示と、クリック時にプロンプト欄へ依頼文と該当箇所が自動入力されることを確認する
      const todos = mid.locator('.agents-sug[data-kind="todos"]');
      await todos.waitFor({ timeout: 20_000 });
      expect(await todos.textContent()).toContain("TODO コメント 1 件");
      await todos.locator(".agents-sug-action").click();
      expect(await mid.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
      const drafted = await mid.locator(".agents-prompt").inputValue();
      expect(drafted).toContain("TODO コメント 1 件に対応してください。");
      expect(drafted).toContain("e2e-todo.lim:2");
      // 「@ 対象を追加」チップからシーンを選択すると、プロンプト文字列ではなく固定ターゲットチップとして追加される
      await mid.locator(".agents-prompt").fill("");
      await mid.locator(".agents-mention-chip").click();
      const pop = mid.locator(".agents-mention-pop");
      await pop.locator("input").fill("e2e_todo");
      await pop.locator('[data-mention="#e2e_todo"]').click();
      await mid.locator('.agents-tgt[data-target="fixed"]', { hasText: "#e2e_todo" }).waitFor();
      expect(await mid.locator(".agents-prompt").inputValue()).toBe("");
      // プロンプト入力中に `@` を打ってキャラクターを選択すると、入力中の `@ア` が選択したキャラクター名に置換される
      await mid.locator(".agents-prompt").pressSequentially("このとき @ア");
      await pop.waitFor();
      await pop.locator('[data-mention="アカリ"]').click();
      expect(await mid.locator(".agents-prompt").inputValue()).toBe("このとき アカリ ");
      // プロンプト入力中に `@` を打ってシーンを選択すると、シーンラベル名がプロンプト文字列に挿入される
      await mid.locator(".agents-prompt").fill("");
      await mid.locator(".agents-prompt").pressSequentially("@night");
      await pop.locator('[data-mention="#night"]').click();
      expect(await mid.locator(".agents-prompt").inputValue()).toBe("#night ");
      // アセット候補にはサムネイルプレビューが表示されることを確認する
      await mid.locator(".agents-prompt").fill("");
      await mid.locator(".agents-mention-chip").click();
      await pop.locator(".agents-thumb").first().waitFor();
      expect(await pop.locator('[data-mention^="backgrounds/"]').count()).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      rmSync(extra, { force: true });
      await page.close();
    }
  });

  /**
   * 狭幅ウィンドウ（最小幅 900px〜1000px）でのトップバーレスポンシブ収納の検証（docs/design/ai-mode.md 第4.8章）。
   * 検索・書き出し・テーマ切替を「…」メニューへ収納しつつ、左レールの「AI」と右ペイン開閉ボタンおよび右端の「…」が画面内に収まることを確認する。
   */
  it("窓が狭いとき、左の「AI」とシナリオの AI ボタンは残り、検索、書き出し、配色は「…」のメニューへ移る。右端の「…」は窓の中に残る", async () => {
    const { page, errors } = await run.open({ width: 900, height: 700 });
    const edge = () => page.evaluate(() => Math.round(document.querySelector(".topbar-more")!.getBoundingClientRect().right));
    expect(await edge()).toBeLessThanOrEqual(900);
    expect(await page.locator(".rail .rail-ai").isVisible()).toBe(true);
    expect(await page.locator('.script-tools button[aria-label="AI"]').isVisible()).toBe(true);
    for (const moved of [".topbar-search", ".topbar-export", ".topbar-theme"]) expect([moved, await page.locator(moved).isVisible()]).toEqual([moved, false]);
    await page.locator(".topbar-more").click();
    const items = await page.locator(".ctx-menu [role=menuitem]").allTextContents();
    for (const want of ["検索とコマンド", "書き出し", "配色"]) expect([want, items.some((t) => t.includes(want))]).toEqual([want, true]);
    await page.keyboard.press("Escape");
    // 「AI」ビューへ切り替えてもトップバー右端の「…」ボタンがウィンドウ幅内に収まっていることを確認する
    await openAiTab(page);
    expect(await edge()).toBeLessThanOrEqual(900);
    await openScenarioTab(page);
    // ウィンドウ幅を広げると、検索・書き出し・テーマ切替ボタンがトップバー上へ復帰する
    await page.setViewportSize({ width: 1440, height: 700 });
    await expect.poll(() => page.locator(".topbar-search").isVisible()).toBe(true);
    expect(await page.locator(".topbar-export").isVisible()).toBe(true);
    expect(await page.locator(".topbar-theme").isVisible()).toBe(true);
    // リサイズ時の収納判定（fit）が無限ループせず収束することを hidden 属性の変更回数で確認する
    await page.setViewportSize({ width: 900, height: 700 });
    await expect.poll(() => page.locator(".topbar-search").isVisible()).toBe(false);
    await page.evaluate(() => {
      const w = window as unknown as { __topbarMutations: number };
      w.__topbarMutations = 0;
      new MutationObserver((list) => (w.__topbarMutations += list.length)).observe(document.querySelector(".topbar")!, { attributes: true, subtree: true, attributeFilter: ["hidden"] });
    });
    // レイアウト調整完了後は連続する2回のポーリング間で Mutation 回数が増加しなくなることを確認する
    let last = -1;
    await expect
      .poll(
        async () => {
          const n = await page.evaluate(() => (window as unknown as { __topbarMutations: number }).__topbarMutations);
          const still = n === last;
          last = n;
          return still;
        },
        { timeout: 15_000, interval: 800 },
      )
      .toBe(true);
    expect(errors).toEqual([]);
    await page.close();
  });

  /**
   * 承認レベルを「すべて自動許可」にした依頼ではスレッドヘッダー下に警告注記を表示し、
   * 提案ごとに承認設定が異なる並列依頼では一括タグ・注記を出さず個別のエージェントタグ側に表示することを検証する。
   */
  it("承認をすべて自動許可にした依頼は、見出しの下に注記を出し、案ごとに設定が違えば出さない", async () => {
    const { page, errors } = await run.open();
    try {
      const mid = await openAiTab(page);
      await fresh(page, mid);
      // Alpha 単体を「すべて自動許可」で依頼すると、承認プロンプトなしで完了しヘッダーに警告チップと注記が表示される
      await request(mid, { kind: "task", agents: ["local:alpha"], approval: "all", text: "足す: アカリ「承認なしのテスト」" });
      const head = mid.locator(".agents-thread-head");
      await head.locator(".agents-chip.err").waitFor({ timeout: 30_000 });
      expect(await head.locator(".agents-chip.err").textContent()).toBe("作業コピー外にもアクセス可能");
      expect(await head.locator(".agents-chip", { hasText: "承認 すべて自動許可" }).count()).toBe(1);
      expect(await head.locator(".agents-note").textContent()).toContain("承認は確認されません");
      // 単一提案の依頼では提案切替リスト（.agents-cases）を表示せず、そのまま確認カードを表示する
      await mid.locator(".agent-card.is-ready").waitFor({ timeout: 60_000 });
      expect(await mid.locator(".agents-cases").count()).toBe(0);
      expect(await mid.locator(".agent-approval").count()).toBe(0);
      // 承認設定が異なるバリアント同士で並列依頼した場合は、ヘッダーの一括承認チップと注記を表示しない
      await fresh(page, mid);
      await setKind(mid, "task");
      await mid.locator(".agents-agent-chip").click();
      const pop = page.locator(".agents-agent-pop");
      await pop.waitFor();
      while ((await pop.locator(".agent-row.on .agents-cb").count()) > 0) await pop.locator(".agent-row.on .agents-cb").first().click();
      await pop.locator('.agent-row[data-agent="local:alpha"] .agents-cb').click();
      await pop.locator(".agent-approval-all").selectOption("all");
      await pop.locator('.agent-row[data-agent="local:gamma"] .agents-cb').click();
      await page.keyboard.press("Escape");
      await send(mid, "足す: アカリ「設定がまちまちのテスト」");
      await page.waitForFunction(() => document.querySelectorAll(".agents-pane.mid .agents-case").length === 2, null, { timeout: 30_000 });
      expect(await head.locator(".agents-chip.err").count()).toBe(0);
      expect(await head.locator(".agents-chip", { hasText: /^承認 / }).count()).toBe(0);
      expect(await head.locator(".agents-note").count()).toBe(0);
      await page.waitForFunction(() => document.querySelectorAll(".agents-pane.mid .agents-case.is-ready").length === 2, null, { timeout: 60_000 });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("「AI を使う」を切り替えて読み直したあとは、URL に残った file と line ではなく、いま開いている場所へ戻る", async () => {
    const { page, errors } = await run.open({ query: "?file=epilogue&line=1" });
    const openFile = () => page.evaluate(() => (window as unknown as { __liminaliaStudioApp: App }).__liminaliaStudioApp.debug.file);
    await expect.poll(openFile).toBe("epilogue");
    await goto(page, "start", 5);
    await expect.poll(openFile).toBe("start");
    /** Studio 設定ダイアログの「AI を使う」スイッチを切り替えるヘルパー（切り替えに伴うリロード後もダイアログは自動で再表示される）。 */
    const toggle = async () => {
      if ((await page.locator("dialog.studio-settings[open]").count()) === 0) {
        await page.locator(".topbar-more").click();
        await page.locator(".ctx-menu [role=menuitem]", { hasText: "Studio 設定" }).click();
      }
      const box = page.locator("dialog.studio-settings[open] .agent-ai-switch input");
      await box.waitFor();
      await Promise.all([page.waitForEvent("load"), box.click()]);
      await page.waitForSelector(".cm-content", { state: "attached" });
      await page.locator("dialog.studio-settings[open] .agent-ai-switch input").waitFor();
    };
    await toggle();
    await expect.poll(openFile).toBe("start");
    expect(page.url()).not.toContain("file=");
    expect(await page.locator(".rail .rail-ai").count()).toBe(0);
    // 後続テストのために「AI を使う」を再びオンに戻しておく
    await toggle();
    await page.locator("dialog.studio-settings .studio-settings-close").click();
    await page.locator(".rail .rail-ai").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  it("クイック操作の続きから自由入力を送ると、同じ会話に依頼の頼みが積まれる（新しい依頼は増えない）", async () => {
    const { page, errors } = await run.open();
    try {
      const mid = await openAiTab(page);
      // 先行テストで作成されたクイック操作スレッドを開く
      await list(page).locator(".agents-item", { hasText: "続きを提案" }).first().click();
      await mid.locator(".agents-turn").first().waitFor();
      const items = await list(page).locator(".agents-item").count();
      const turns = await mid.locator(".agents-turn").count();
      expect(await mid.locator(".agents-cmp-wrap .agents-cmp").getAttribute("data-kind")).toBe("task");
      expect(await mid.locator('.agents-cmp-wrap .agents-tgt[data-target="fixed"]').count()).toBe(1);
      // 相談スレッドの下部コンポーザーから Alpha を「すべて自動許可」にして編集依頼を送信する
      await pickAgents(mid.locator(".agents-cmp-wrap"), ["local:alpha"], { approval: "all" });
      await mid.locator(".agents-cmp-wrap .agents-prompt").fill("続きを書いて");
      await mid.locator(".agents-cmp-wrap .agents-send").click();
      await page.waitForFunction((n) => document.querySelectorAll(".agents-pane.mid .agents-turn").length > n, turns, { timeout: 30_000 });
      await mid.locator(".agents-turn:last-of-type .agent-card.is-ready").waitFor({ timeout: 60_000 });
      // 新規スレッドは増えずスレッドタイトルも元の相談名のまま、最終ターンとして編集提案カードが追加されることを確認する
      expect(await list(page).locator(".agents-item").count()).toBe(items);
      expect(await mid.locator(".agents-title").textContent()).toBe("続きを提案");
      expect(await mid.locator(".agents-turn:last-of-type .agent-card").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
