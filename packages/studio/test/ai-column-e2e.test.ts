import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import { fakeAcp, openAiSide, openAiTab, pickAgents, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * シナリオ欄の AI ドック（docs/design/ai-mode.md 第4.2章・第4.6章・第6章）のブラウザ E2E テスト（モックエージェント使用）。
 * - ツールバーボタンでの開閉、詳細欄と AI ドックの併用、エディタ選択に連動する動的ターゲットチップ、クイック操作での相談と末尾追加・Undo、
 *   「AI」ワイドビューとの同一会話共有、⌘K パレットからの起動、⌥⌘A ショートカット
 * - 複数行選択時の行番号右クリックメニュー「AI に相談」から開くインライン入力での送信と、その場での「置き換える」反映
 * - 狭幅ウィンドウ（900px）およびダークテーマでのレイアウト・配色確認
 */
const OPS = ["続きを提案", "表現を磨く", "描写を膨らませる", "情景を追加", "演出を提案", "メモを反映", "やりたいことからコマンド", "整合性チェック", "シナリオを校正"];

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("シナリオ欄の AI（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "ai-column-e2e", agents: [fakeAcp("consult", "Consult", "fake-acp-consult.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });
  const scenario = () => readFileSync(join(run.root, "scenario", "start.lim"), "utf8");
  type Editor = { view: { dispatch(t: unknown): void }; state: { doc: { line(n: number): { from: number; to: number } } }; gotoLine(n: number): void };
  type App = { open(f: string, line: number): Promise<void>; debug: { editor: Editor } };
  /** シナリオエディタのカーソルを指定行（1始まり）へ移動する。 */
  const goto = (page: Page, line: number) => page.evaluate((l) => (window as unknown as { __liminaliaStudioApp: App }).__liminaliaStudioApp.open("start", l), line);
  /** シナリオエディタの from 行目から to 行目までを選択状態にする（対象行へ移動してから選択）。 */
  const selectLines = (page: Page, from: number, to: number) =>
    page.evaluate(
      ([a, b]) => {
        const ed = (window as unknown as { __liminaliaStudioApp: App }).__liminaliaStudioApp.debug.editor;
        ed.gotoLine(a);
        ed.view.dispatch({ selection: { anchor: ed.state.doc.line(a).from, head: ed.state.doc.line(b).to } });
      },
      [from, to] as const,
    );

  it("開閉、対象のタグ、クイック操作で相談して後ろに追加と元に戻す、「AI」のタブで同じ会話、⌘K の操作、コード表示の ⌥⌘A", async () => {
    const { page, errors } = await run.open();
    const before = scenario();
    const lines = before.split("\n");
    const at = lines.findIndex((l) => l.includes("坂をのぼりきった先に")) + 1;
    await goto(page, at);
    // 初期表示のドックを閉じ、ツールバーで再表示しても詳細欄の状態は維持される。
    await page.locator(".ai-dock-close").click();
    expect(await page.locator(".ai-dock-toggle").getAttribute("aria-pressed")).toBe("false");
    expect(await page.locator(".desk > .right .right-body").isVisible()).toBe(true);
    const col = await openAiSide(page);
    expect(await page.locator(".ai-dock-toggle").getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator(".desk > .ai-dock").isVisible()).toBe(true);
    expect(await page.locator(".desk").getAttribute("class")).not.toContain("ai-wide");
    // 依頼履歴が空のときは案内文の下にコンポーザーが表示され、現在のカーソル行を追従する破線ターゲットチップが付く
    await col.locator(".agents-prompt").waitFor();
    expect(await col.locator(".agents-list-note").textContent()).toBe("依頼はまだありません");
    await col.locator('.agents-tgt.live[data-target="live"]', { hasText: `start.lim ${at} 行` }).waitFor();
    await goto(page, at + 1);
    await col.locator('.agents-tgt.live[data-target="live"]', { hasText: `start.lim ${at + 1} 行` }).waitFor();
    await goto(page, at);
    await col.locator('.agents-tgt.live[data-target="live"]', { hasText: `start.lim ${at} 行` }).waitFor();
    // エージェント未選択時はクイック操作が無効化されており、エージェント選択後に全9操作が実行可能になる
    await col.locator(".agents-quick").click();
    expect((await page.locator(".agents-quick-pop [data-action]").allTextContents()).map((t) => t.replace("指示を入力", "").trim())).toEqual(OPS);
    expect(await page.locator('.agents-quick-pop [data-action="continue"]').isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    await pickAgents(col, ["local:consult"]);
    await col.locator(".agents-quick").click();
    expect(await page.locator('.agents-quick-pop [data-action="continue"]').isDisabled()).toBe(false);
    // 「続きを提案」実行後、自動校閲を経た回答カードが表示され、上部バーが一覧へ戻るボタンと依頼操作に切り替わる
    await page.locator('.agents-quick-pop [data-action="continue"]').click();
    const card = col.locator(".consult-card").first();
    await col.locator(".consult-card.is-ready").waitFor({ timeout: 60_000 });
    expect(await col.locator(".agents-title").textContent()).toBe("続きを提案");
    expect(await card.locator(".agents-dl.add .tx").textContent()).toBe("アカリ「……ふう」");
    expect(await card.locator(".agents-dl.add .n").nth(1).textContent()).toBe(String(at + 1));
    expect(await card.locator(".agents-pill.ok", { hasText: "校閲済み" }).count()).toBe(1);
    expect(await card.locator(".agent-card-meta").textContent()).toBe(`${at} 行目の後ろ`);
    expect(await card.locator(".consult-actions button", { hasText: /^後ろに追加$/ }).getAttribute("class")).toContain("primary");
    expect(await card.locator(".consult-actions button", { hasText: /^置き換える$/ }).count()).toBe(1);
    expect(await page.locator(".ai-dock-back").count()).toBe(1);
    // 相談の回答はシナリオ該当行にもインラインプレビュー表示される（読み取り専用のためファイル未変更かつ承認不要）
    const hunk = page.locator('.cm-draft-hunk[data-hunk^="consult:"]');
    await hunk.waitFor();
    expect(await hunk.locator(".cm-draft-head > span:not(.agents-pill)").textContent()).toBe(`続きを提案　Consult　${at} 行`);
    expect(await hunk.locator(".cm-draft-add").allTextContents()).toEqual(["アカリ「……ふう」"]);
    expect(await hunk.locator(".cm-draft-foot button").allTextContents()).toEqual(["後ろに追加", "置き換える", "別案", "案でプレビュー", "追加で相談", "削除"]);
    // 末尾追加型の提案なので削除対象行のデコレーションは付かない
    expect(await page.locator(".cm-line.cm-draft-del").count()).toBe(0);
    expect(await col.locator(".agent-approval").count()).toBe(0);
    expect(scenario()).toBe(before);
    // 「後ろに追加」で対象行の直後に挿入・保存され、トースト通知の「元に戻す」で取り消せることを確認する
    await card.locator(".consult-actions button", { hasText: /^後ろに追加$/ }).click();
    await page.locator(".notice", { hasText: "AI の案を後ろに追加しました" }).waitFor();
    const inserted = [...lines.slice(0, at), "アカリ「……ふう」", ...lines.slice(at)].join("\n");
    await expect.poll(scenario, { timeout: 10_000 }).toBe(inserted);
    // 挿入後はカードが1行の適用済み表示（挿入位置・時刻・「元に戻す」）になり、シナリオ上のインライン提案ハンクは消える
    await col.locator(".agents-applied").waitFor({ timeout: 10_000 });
    expect(await col.locator(".agents-applied").textContent()).toContain(`${at} 行目の後ろに追加しました`);
    await hunk.waitFor({ state: "detached" });
    await page.locator(".notice button", { hasText: "元に戻す" }).click();
    await expect.poll(scenario, { timeout: 10_000 }).toBe(before);
    // Undo 実行後は適用済み状態が解除され、再び「後ろに追加」ボタンが表示される
    await card.locator(".consult-actions button", { hasText: /^後ろに追加$/ }).waitFor({ timeout: 10_000 });

    // ワイド表示（「AI」ビュー）へ展開しても同じ会話スレッドがそのまま表示され、「シナリオのタブで開く」で AI ドック表示へ戻れる
    await page.locator(".ai-dock-expand").click();
    const mid = page.locator(".desk.ai-wide .agents-pane.mid");
    await mid.locator(".consult-card.is-ready").waitFor();
    expect(await mid.locator(".agents-title").textContent()).toBe("続きを提案");
    expect(await page.locator(".agents-pane.list .agents-item.on .agents-item-title").textContent()).toBe("続きを提案");
    expect(await page.locator(".agents-pane.list .agents-item.on .agents-item-meta").textContent()).toBe("相談、回答済み");
    await page.locator(".agents-pane.side .agents-open-editor").click();
    await page.locator(".desk:not(.ai-wide)").waitFor();
    await col.locator(".consult-card.is-ready").waitFor();
    // 一覧画面へ戻ると実行した相談スレッドが履歴に並んでいることを確認する
    await page.locator(".ai-dock-back").click();
    await col.locator('.agents-sec-toggle[aria-expanded="false"]').click();
    await col.locator(".agents-item", { hasText: "続きを提案" }).waitFor();
    expect(await col.locator(".agents-item").count()).toBe(1);

    // ⌘K クイックパレットから相談アクションを実行すると、現在のカーソル行を対象に相談が開始される
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.locator(".quick-input").fill("整合性チェック");
    await page.locator(".quick-list li", { hasText: "整合性チェック" }).first().click();
    await col.locator(".consult-issues li").first().waitFor({ timeout: 60_000 });
    expect(await col.locator(".agent-card-name").last().textContent()).toBe("整合性チェック");
    expect(await col.locator(".consult-issues li strong").allTextContents()).toEqual(["呼び方", "時系列"]);
    // 相談スレッド下部の自由入力コンポーザーは初期状態で編集依頼（task）モードになる
    expect(await col.locator(".agents-cmp-wrap .agents-cmp").getAttribute("data-kind")).toBe("task");
    // 既存スレッド内の固定ターゲットチップをクリックすると、カーソルが別行にあっても該当シナリオ行へジャンプする
    const cursorLine = () => page.evaluate(() => (window as unknown as { __liminaliaStudioApp: { editor: { cursorLine(): number } } }).__liminaliaStudioApp.editor.cursorLine());
    const pinned = col.locator('.agents-cmp-wrap .agents-tgt[data-target="fixed"] .agents-tgt-body');
    expect(await pinned.count()).toBe(1);
    const pinnedLabel = await pinned.locator(".agents-tgt-text").getAttribute("title");
    expect(pinnedLabel).toMatch(/^start\.lim \d+/);
    const pinnedLine = Number(/\.lim (\d+)/.exec(pinnedLabel!)![1]);
    await goto(page, pinnedLine === 1 ? 2 : 1);
    await expect.poll(cursorLine).toBe(pinnedLine === 1 ? 2 : 1);
    await pinned.click();
    await expect.poll(cursorLine).toBe(pinnedLine);
    expect(await col.locator(".agents-cmp-wrap .agents-cmp").getAttribute("data-kind")).toBe("task");

    // ⌥⌘A ショートカット: AI を閉じていても、カーソル行直下にインライン相談入力が開いてフォーカスが移る
    await page.locator(".ai-dock-toggle").click();
    await col.waitFor({ state: "hidden" });
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+Alt+KeyA");
    await page.waitForFunction(() => document.activeElement?.matches(".cm-draft-hunk.accent textarea.blk-ask-prompt") === true);
    expect(await page.locator(".ai-dock-toggle").getAttribute("aria-pressed")).toBe("false");
    await page.keyboard.press("Escape");
    await page.locator(".cm-draft-hunk.accent").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    await page.close();
  });

  it("行を選んで「AI に相談」し、その場の入力から送信して、回答を行の位置で「置き換える」。お知らせから元に戻せる", async () => {
    const { page, errors } = await run.open();
    const before = scenario();
    const lines = before.split("\n");
    await page.locator(".ai-dock-close").click();
    const from = lines.findIndex((l) => l.startsWith("アカリ「着いた……っ。")) + 1;
    // 2行を選択して先頭行の行番号ガターを右クリックすると、コンテキストメニューに「2 行を AI に相談」が表示される
    await selectLines(page, from, from + 1);
    await page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${from}$`) }).click({ button: "right" });
    const menu = page.locator(".ctx-menu").last();
    await menu.waitFor();
    const items = (await menu.locator("[role=menuitem]").allTextContents()).map((t) => t.trim());
    expect(items.some((t) => t.startsWith("2 行を AI に相談"))).toBe(true);
    expect(items.some((t) => t.startsWith("クイック操作"))).toBe(true);
    // 「AI に相談」クリックで選択範囲直下にインライン相談入力が開く（AI ドックは開かず、選択範囲がターゲットになる）
    await menu.locator("[role=menuitem]", { hasText: "2 行を AI に相談" }).click();
    const ask = page.locator(".cm-draft-hunk.accent .blk-ask");
    await ask.waitFor();
    expect(await ask.locator(".blk-ask-target .agents-tgt-text").textContent()).toBe(`start.lim ${from}〜${from + 1} 行`);
    expect(await page.locator(".ai-dock-toggle").getAttribute("aria-pressed")).toBe("false");
    await pickAgents(ask, ["local:consult"]);
    expect(await ask.locator(".agents-op").allTextContents()).toEqual(["表現を磨く", "続きを提案", "描写を膨らませる", "演出を提案", "整合性チェック"]);
    // インライン入力のクイック操作から送信すると、回答ハンクが選択行の位置に直接表示される
    await ask.locator('.agents-op[data-action="continue"]').click();
    const hunk = page.locator('.cm-draft-hunk[data-hunk^="consult:"]');
    await hunk.locator(".cm-draft-foot").waitFor({ timeout: 60_000 });
    expect(await hunk.locator(".cm-draft-head > span:not(.agents-pill)").textContent()).toBe(`続きを提案　Consult　${from}〜${from + 1} 行`);
    expect(await hunk.locator(".cm-draft-head .agents-pill.ok").textContent()).toBe("校閲済み");
    expect(await hunk.locator(".cm-draft-add").allTextContents()).toEqual(["アカリ「……ふう」"]);
    expect(scenario()).toBe(before);
    // 「置き換える」で選択中の2行が提案の1行に置換・保存され、トースト通知の「元に戻す」でも復元できることを確認する
    await hunk.locator(".cm-draft-foot button", { hasText: /^置き換える$/ }).click();
    await page.locator(".notice", { hasText: "AI の案で置き換えました" }).waitFor();
    const replaced = [...lines.slice(0, from - 1), "アカリ「……ふう」", ...lines.slice(from + 1)].join("\n");
    await expect.poll(scenario, { timeout: 10_000 }).toBe(replaced);
    await hunk.waitFor({ state: "detached" });
    // インラインから送信した相談も AI ドックのスレッドとして記録されており、適用済みの1行表示になっていることを確認する
    const col = await openAiSide(page);
    await col.locator(".agents-applied").waitFor({ timeout: 10_000 });
    expect(await col.locator(".agents-title").textContent()).toBe("続きを提案");
    expect(await col.locator(".agents-applied").textContent()).toContain(`${from}〜${from + 1} 行目を置き換えました`);
    await page.locator(".notice button", { hasText: "元に戻す" }).click();
    await expect.poll(scenario, { timeout: 10_000 }).toBe(before);
    expect(errors).toEqual([]);
    await page.close();
  });

  it("狭い窓（幅 900）とダーク配色でも崩れない。AI を閉じてもプレビューと詳細を保つ", async () => {
    const page = await run.browser.newPage({ viewport: { width: 900, height: 700 }, locale: "ja-JP", colorScheme: "dark" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
    await page.goto(run.url);
    await page.waitForSelector(".cm-content", { state: "attached" });
    // 狭幅ウィンドウ（900px）でも左の「AI」タブと AI ドック開閉ボタンが表示されることを確認する
    await page.locator(".rail .rail-ai").waitFor();
    expect(await page.locator(".ai-dock-toggle").isVisible()).toBe(true);
    const col = await openAiSide(page);
    await col.locator(".agents-prompt").waitFor();
    expect(await page.locator(".desk > .right > .right-stage").isVisible()).toBe(true);
    expect(await page.locator(".desk > .right > .right-body").isVisible()).toBe(true);
    // AI ドック内の子要素がドック幅からはみ出して横スクロールを発生させていないことを確認する
    const over = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>(".desk > .ai-dock .ai-col")!;
      const box = el.getBoundingClientRect();
      const right = document.querySelector<HTMLElement>(".desk > .ai-dock")!.getBoundingClientRect();
      const kids = [...el.querySelectorAll<HTMLElement>("*")].filter((e) => e.getClientRects().length > 0).map((e) => e.getBoundingClientRect().right);
      return { pane: box.right - right.right, kids: Math.max(...kids) - right.right, scroll: el.scrollWidth - el.clientWidth };
    });
    expect(over.pane).toBeLessThanOrEqual(1);
    expect(over.kids).toBeLessThanOrEqual(1);
    expect(over.scroll).toBeLessThanOrEqual(0);
    // ダークテーマ時にテキスト色と背景色のコントラストが確保されていることを確認する
    const colors = await page.evaluate(() => {
      const t = getComputedStyle(document.querySelector(".ai-col .agents-prompt")!);
      const r = getComputedStyle(document.querySelector(".desk > .ai-dock")!);
      return { text: t.color, bg: r.backgroundColor };
    });
    expect(colors.text).not.toBe(colors.bg);
    // 目視確認用ディレクトリ（LIMINALIA_SHOT_DIR）が指定されていればスクリーンショットを保存する
    if (process.env.LIMINALIA_SHOT_DIR) await page.screenshot({ path: join(process.env.LIMINALIA_SHOT_DIR, "ai-column-900-dark.png") });
    // AI ドックを閉じるとボタンも非押下状態に戻る
    await page.locator(".ai-dock-close").click();
    await col.waitFor({ state: "hidden" });
    expect(await page.locator(".ai-dock-toggle").getAttribute("aria-pressed")).toBe("false");
    // 狭幅状態から左の「AI」ビューへも正常に切り替えられることを確認する
    await openAiTab(page);
    expect(errors).toEqual([]);
    await page.close();
  });
});
