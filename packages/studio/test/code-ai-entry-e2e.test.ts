import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import { fakeCli, openAiSide, pickAgents, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * コード表示モードの行コンテキストから開く AI 導線（docs/design/ai-mode.md）の E2E テスト。
 * 行番号ガターの右クリックメニュー（「AI に相談」「（名前）に聞く」「クイック操作…」）および ⌘⌥A ショートカット、
 * 対象行直下のインラインカード（editor/draft-diff.tsx の .cm-draft-hunk.accent）、お気に入り追加、参照アセット遷移、話者や表情の変更を検証する。
 */
const LINE = 27;
const SAY = "アカリ「着いた……っ。この坂、こんなに長かったっけ」";

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("コード表示の行から開く AI の入口（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "code-ai-entry", agents: [fakeCli("alpha", "Alpha", "")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  /** 指定行の行番号ガターを右クリックし、開いたコンテキストメニューの項目ラベル一覧を返す。 */
  const lineMenu = async (page: Page, line: number): Promise<string[]> => {
    await page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${line}$`) }).click({ button: "right" });
    const menu = page.locator(".ctx-menu").last();
    await menu.waitFor();
    return (await menu.locator("[role=menuitem]").allTextContents()).map((t) => t.trim());
  };
  const pick = (page: Page, name: string) => page.locator(".ctx-menu").last().locator("[role=menuitem]", { hasText: name }).first().click();
  const lineAt = (page: Page, line: number) => page.locator(".cm-line").nth(line - 1);

  it("右クリックから相談の入力を開き、打っても入力に留まり、Esc で閉じる。⌘⌥A でも開く", async () => {
    const { page, errors } = await run.open();
    try {
      await lineAt(page, LINE).waitFor();
      expect(await lineAt(page, LINE).textContent()).toBe(SAY);
      const items = await lineMenu(page, LINE);
      expect(items.some((t) => t.startsWith("AI に相談"))).toBe(true);
      expect(items.some((t) => t.startsWith("アカリに聞く"))).toBe(true);
      expect(items.some((t) => t.startsWith("クイック操作"))).toBe(true);
      expect(items.some((t) => t.startsWith("お気に入りに追加"))).toBe(true);
      await pick(page, "AI に相談");
      const box = page.locator(".cm-draft-hunk.accent");
      const prompt = box.locator("textarea.blk-ask-prompt");
      await prompt.waitFor();
      await expect.poll(() => prompt.evaluate((el) => el === document.activeElement)).toBe(true);
      // 1 文字ずつ入力してもインラインカードが再生成されず、フォーカスが維持される
      await page.keyboard.type("短くして", { delay: 30 });
      expect(await prompt.inputValue()).toBe("短くして");
      expect(await prompt.evaluate((el) => el === document.activeElement)).toBe(true);
      // カード直下の行をクリックするとその行へカーソルが移動する（カードの高さで行座標計算がずれない）
      await lineAt(page, LINE + 1).click();
      expect(await page.locator(".cm-activeLine").first().textContent()).toBe(await lineAt(page, LINE + 1).textContent());
      // Esc キーでインライン入力を閉じる
      await prompt.click();
      await page.keyboard.press("Escape");
      await box.waitFor({ state: "detached" });
      // ⌘⌥A ショートカットでカーソル行の直下にインライン入力が開く
      await lineAt(page, LINE).click();
      await page.keyboard.press("ControlOrMeta+Alt+KeyA");
      await prompt.waitFor();
      await expect.poll(() => prompt.evaluate((el) => el === document.activeElement)).toBe(true);
      await page.keyboard.press("Escape");
      await box.waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("クイック操作は二段目のメニューを開き、お気に入りに追加はパーツの欄に足す。キャラクターに聞くは行の下に開く", async () => {
    const { page, errors } = await run.open();
    try {
      await lineAt(page, LINE).waitFor();
      await lineMenu(page, LINE);
      await pick(page, "クイック操作");
      const second = page.locator(".ctx-menu").last();
      await second.locator("[role=menuitem]", { hasText: "表現を磨く" }).waitFor();
      expect(await second.locator("[role=menuitem]", { hasText: "AI に相談" }).count()).toBe(0);
      await page.keyboard.press("Escape");

      await lineMenu(page, LINE);
      await pick(page, "お気に入りに追加");
      await page.locator(".notice", { hasText: "お気に入りに追加しました" }).waitFor();

      await lineMenu(page, LINE);
      await pick(page, "アカリに聞く");
      await page.locator(".cm-draft-hunk.accent .ca-inl").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("行の右クリックに、行が使うものを開く、話者を変更、表情を出し、話者を地の文に変えられる", async () => {
    const { page, errors } = await run.open();
    try {
      await lineAt(page, LINE).waitFor();
      const items = await lineMenu(page, LINE);
      expect(items).toContain("キャラクター「アカリ」を開く");
      expect(items).toContain("話者を変更");
      expect(items.some((t) => t.startsWith("アカリの表情"))).toBe(true);
      await pick(page, "アカリの表情");
      await page.locator(".face-pop").waitFor();
      await page.keyboard.press("Escape");
      await lineMenu(page, LINE);
      await pick(page, "話者を変更");
      await page.locator(".speaker-choice", { hasText: "地の文" }).click();
      await expect.poll(() => lineAt(page, LINE).textContent()).toBe("　着いた……っ。この坂、こんなに長かったっけ");
      await lineMenu(page, LINE);
      await pick(page, "話者を変更");
      await page.locator(".speaker-choice", { hasText: /^アカリ$/ }).click();
      await expect.poll(() => lineAt(page, LINE).textContent()).toBe(SAY);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("行選択から校正してもインライン AI の UI は選択状態にならず、入力欄内の選択は保たれる", async () => {
    const { page, errors } = await run.open();
    try {
      const col = await openAiSide(page);
      await pickAgents(col, ["local:alpha"]);
      await lineAt(page, LINE).waitFor();
      await lineAt(page, LINE).click();
      await page.keyboard.press("ControlOrMeta+KeyL");
      const proofread = page.locator('.cm-selection-menu-btn[data-action="proofread"]');
      await proofread.waitFor();
      await proofread.click();

      const sent = page.locator(".cm-draft-hunk.accent .blk-sent");
      await sent.waitFor();
      const afterProofread = await page.evaluate(() => {
        const hunk = document.querySelector(".cm-draft-hunk.accent") as HTMLElement;
        const status = hunk.querySelector(".blk-sent-status") as HTMLElement;
        return {
          selected: window.getSelection()?.toString() ?? "",
          hunkUserSelect: getComputedStyle(hunk).userSelect,
          statusSelBg: getComputedStyle(status, "::selection").backgroundColor,
        };
      });
      expect(afterProofread.selected).toContain(SAY);
      expect(afterProofread.selected).not.toContain("シナリオを校正");
      expect(afterProofread.selected).not.toContain("AI 欄で見る");
      expect(afterProofread.hunkUserSelect).toBe("none");
      expect(afterProofread.statusSelBg).toBe("rgba(0, 0, 0, 0)");

      // 送信済みカードを閉じてインライン入力を開き、textarea 内の選択とエディタ跨ぎ選択の表示を確認する
      await sent.locator(".icon-btn").click();
      await sent.waitFor({ state: "detached" });
      await lineAt(page, LINE).click();
      await page.keyboard.press("ControlOrMeta+Alt+KeyA");
      const prompt = page.locator(".cm-draft-hunk.accent textarea.blk-ask-prompt");
      await prompt.waitFor();
      await expect.poll(() => prompt.evaluate((el) => el === document.activeElement)).toBe(true);
      await prompt.fill("短く整えて");
      await page.keyboard.press("ControlOrMeta+KeyA");
      const focusedPrompt = await prompt.evaluate((el: HTMLTextAreaElement) => ({
        start: el.selectionStart,
        end: el.selectionEnd,
        userSelect: getComputedStyle(el).userSelect,
        selBg: getComputedStyle(el, "::selection").backgroundColor,
      }));
      expect(focusedPrompt.start).toBe(0);
      expect(focusedPrompt.end).toBe(5);
      expect(focusedPrompt.userSelect).toBe("text");
      expect(focusedPrompt.selBg).not.toBe("rgba(0, 0, 0, 0)");

      // エディタへ戻ってインライン入力をまたぐ範囲を選んでも、カード内と非フォーカス textarea の選択色は透明のまま
      const across = await page.evaluate((line) => {
        const ed = (window as any).__liminaliaStudioApp.debug.editor;
        ed.view.focus();
        ed.view.dispatch({ selection: { anchor: ed.state.doc.line(line - 1).from, head: ed.state.doc.line(line + 1).to } });
        const ta = document.querySelector(".cm-draft-hunk.accent textarea.blk-ask-prompt") as HTMLTextAreaElement;
        return {
          selected: window.getSelection()?.toString() ?? "",
          taSelBg: getComputedStyle(ta, "::selection").backgroundColor,
        };
      }, LINE);
      expect(across.selected).toContain(SAY);
      expect(across.selected).not.toContain("AI 欄で開く");
      expect(across.selected).not.toContain("短く整えて");
      expect(across.taSelBg).toBe("rgba(0, 0, 0, 0)");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
