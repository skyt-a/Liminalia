import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Locator, Page } from "playwright-core";
import { startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * Studio 設定ダイアログ（「…」メニューの「Studio 設定」、studio-settings.tsx、docs/design/ai-mode.md 第 17 章）のブラウザ E2E テスト。
 * 左ペインにセクション一覧（表示と言語、エディタ、コメントの名前、および区切り線の下に「AI を使う」スイッチと AI 関連セクション）、右ペインに選択中セクションを表示する。
 * - ダイアログを開くとローカル設定（.liminalia/studio.json）の現在値（配色、言語、目標字数、TODO 対象キーワード、レビュアー名）が表示されること
 * - 入力欄からフォーカスが外れた時点で studio.json に保存され、開いている各ビュー（チェック画面の進行状況・TODO コメント、コメント画面の名前欄）にも即時反映されること
 * - 各ビュー側で変更した値が、設定ダイアログを再度開いたときに反映されていること
 * - 「AI を使う」をオフにすると画面をリロードして AI 導線と AI 設定セクションを非表示にし、リロード後に自動で再度開いた設定ダイアログからオンに戻せること
 * Chromium が必要なため、LIMINALIA_E2E_BROWSER=1 のときのみ実行する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("Studio の設定（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  /** ローカル設定（.liminalia/studio.json）を読み込むヘルパー。Studio が自動更新する lastOpen は比較対象から除外する。 */
  const studioJson = (): Record<string, unknown> => {
    const file = join(run.root, ".liminalia", "studio.json");
    const { lastOpen: _lastOpen, ...rest } = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
    return rest;
  };
  const writeStudioJson = (value: object) => {
    mkdirSync(join(run.root, ".liminalia"), { recursive: true });
    writeFileSync(join(run.root, ".liminalia", "studio.json"), `${JSON.stringify(value, null, 2)}\n`);
  };

  beforeAll(async () => {
    run = await startStudio({ tag: "studio-settings-e2e", env: { LIMINALIA_EXIT_WITH_PARENT: "1" } });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  const dialog = (page: Page) => page.locator("dialog.studio-settings[open]");
  /** トップバーの「…」メニューから指定ラベルの設定ダイアログを開く。 */
  async function openSettings(page: Page, menu = "Studio 設定"): Promise<Locator> {
    await page.locator(".topbar-more").click();
    await page.locator(".ctx-menu [role=menuitem]", { hasText: menu }).click();
    await dialog(page).waitFor({ state: "visible" });
    return dialog(page);
  }
  /** 設定ダイアログ内の指定セクション（display / editor / reviewer および AI 各セクション）に切り替える。 */
  async function section(d: Locator, id: string): Promise<void> {
    await d.locator(`.agents-set-item[data-section="${id}"]`).click();
    await d.locator(`.agents-pg[data-section="${id}"]`).waitFor();
  }
  async function closeSettings(page: Page) {
    await dialog(page).locator(".studio-settings-close").click();
    await dialog(page).waitFor({ state: "detached" });
  }
  /** チェック画面の TODO コメント欄を展開する（検出結果が出るまでは折りたたまれている）。 */
  async function openTodos(page: Page) {
    const details = page.locator("details.check-tool-details", { has: page.locator("#todo-title") });
    await details.waitFor({ timeout: 30_000 });
    if (!(await details.evaluate((d) => (d as HTMLDetailsElement).open))) await details.locator("summary").click();
  }
  const show = (page: Page, id: string) => page.evaluate((v) => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView(v), id);
  /** 「AI」タブとシナリオ欄の AI ドック切り替えボタンを数える。 */
  const aiEntries = (page: Page) => page.locator(".rail .rail-ai, .script-tools .ai-dock-toggle").count();

  it("開くと、節の一覧と、ローカル設定の今の値が出る。長い説明文は置かず、閉じる、Esc で閉じる", async () => {
    writeStudioJson({ reviewer: "初期の名前", textGoal: 5000, todoWords: ["TODO", "メモ"] });
    const { page, errors } = await run.open();
    try {
      const d = await openSettings(page);
      expect(await d.locator("#studio-settings-title").textContent()).toBe("Studio 設定");
      // セクション一覧: 表示と言語、エディタ、コメントの名前、および区切り線の下に「AI を使う」スイッチと AI 各セクションが並ぶ
      expect(await d.locator(".agents-set-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-section")))).toEqual(["display", "editor", "reviewer", "agents", "context", "perms", "saved", "notify"]);
      expect((await d.locator(".agents-set-item > span:first-child").allTextContents()).slice(0, 3)).toEqual(["表示と言語", "エディタ", "コメントの名前"]);
      const use = d.locator(".agents-set-use.agent-ai-switch");
      expect(await use.locator("b").textContent()).toBe("AI を使う");
      expect(await use.locator("input").isChecked()).toBe(true);
      expect(await use.locator("input").getAttribute("role")).toBe("switch");
      // 初期選択は「表示と言語」セクションで、冗長な説明文は置かず見出し右に「ローカル設定」バッジのみ表示する
      expect(await d.locator(".agents-set-item.on").getAttribute("data-section")).toBe("display");
      expect(await d.locator(".agents-set-title").textContent()).toBe("表示と言語");
      expect(await d.locator(".studio-settings-local").textContent()).toBe("ローカル設定");
      expect(await d.locator(".studio-settings-theme").inputValue()).toBe("auto");
      expect(await d.locator(".studio-settings-language").inputValue()).toBe("ja");
      // 初期フォーカスは選択中のセクション項目に当たる（Space キー誤押下で画面リロードが走らないようスイッチには当てない）
      expect(await page.evaluate(() => document.activeElement?.classList.contains("agents-set-item"))).toBe(true);
      await section(d, "editor");
      expect(await d.getByLabel("目標の字数").inputValue()).toBe("5000");
      expect(await d.getByLabel("TODO 対象キーワード").inputValue()).toBe("TODO、メモ");
      await section(d, "reviewer");
      expect(await d.getByLabel("コメントに付ける名前").inputValue()).toBe("初期の名前");
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      // 値を変更せずに閉じれば studio.json は書き換わらない
      expect(studioJson()).toEqual({ reviewer: "初期の名前", textGoal: 5000, todoWords: ["TODO", "メモ"] });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("設定で直すと studio.json に書き、チェックの進行状況と TODO コメント、コメントの名前の欄にも出る", async () => {
    writeStudioJson({ reviewer: "初期の名前", textGoal: 5000, todoWords: ["TODO", "メモ"] });
    const { page, errors } = await run.open();
    try {
      let d = await openSettings(page);
      // 目標の字数: フォーカスが外れたタイミングで保存される
      await section(d, "editor");
      await d.getByLabel("目標の字数").fill("12000");
      await d.getByLabel("TODO 対象キーワード").focus();
      await expect.poll(() => studioJson().textGoal).toBe(12000);
      // TODO 対象キーワード: 読点区切りで配列として保存される
      await d.getByLabel("TODO 対象キーワード").fill("TODO、FIXME、NOTE");
      await d.getByLabel("目標の字数").focus();
      await expect.poll(() => studioJson().todoWords).toEqual(["TODO", "FIXME", "NOTE"]);
      // コメントに付ける名前: セクションを切り替えても前のセクションでの変更内容は保持される
      await section(d, "reviewer");
      await d.getByLabel("コメントに付ける名前").fill("担当A");
      await d.getByLabel("コメントに付ける名前").blur();
      await expect.poll(() => studioJson().reviewer).toBe("担当A");
      // 他の設定項目を上書き消去しないことを確認する
      expect(studioJson()).toEqual({ reviewer: "担当A", textGoal: 12000, todoWords: ["TODO", "FIXME", "NOTE"] });
      await closeSettings(page);

      // チェック画面: 進行状況の目標字数と TODO コメントの検索対象キーワードに設定値が反映される
      await show(page, "check");
      await page.locator(".progress-goal").waitFor({ timeout: 30_000 });
      expect(await page.locator(".progress-goal").textContent()).toContain("12,000");
      await openTodos(page);
      await page.locator(".todo-words").waitFor({ timeout: 30_000 });
      expect(await page.locator(".todo-words").getAttribute("title")).toBe("TODO、FIXME、NOTE");
      // コメント画面: 投稿者名の入力欄に設定値が反映される
      await show(page, "reviews");
      await page.locator(".reviews-author").waitFor();
      expect(await page.locator(".reviews-author").inputValue()).toBe("担当A");

      // 空欄に戻すと目標字数キーは削除され、TODO キーワードは既定値にリセットされる（既定値と同一の配列はファイルに保存しない）
      d = await openSettings(page);
      await section(d, "editor");
      await d.getByLabel("目標の字数").fill("");
      await d.getByLabel("TODO 対象キーワード").fill("");
      await d.getByLabel("目標の字数").focus();
      await expect.poll(() => "textGoal" in studioJson() || "todoWords" in studioJson()).toBe(false);
      await expect.poll(() => d.getByLabel("TODO 対象キーワード").inputValue()).toBe("TODO、FIXME、XXX");
      expect(await d.getByLabel("目標の字数").inputValue()).toBe("");
      // 他の項目（チェック画面が記録した日別字数 textDaily や reviewer など）は保持される
      expect(studioJson().reviewer).toBe("担当A");
      expect(studioJson().textDaily).toBeDefined();
      expect("textGoal" in studioJson()).toBe(false);
      expect("todoWords" in studioJson()).toBe(false);
      await closeSettings(page);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("今ある画面で直したものは、設定を開くと出る（進行状況の目標、TODO コメントの言葉、コメントの名前）", async () => {
    writeStudioJson({ reviewer: "初期の名前", textGoal: 5000, todoWords: ["TODO", "メモ"] });
    const { page, errors } = await run.open();
    try {
      await show(page, "check");
      // チェック画面の進行状況目標をクリックして編集し、Enter で確定する
      await page.locator(".progress-goal").waitFor({ timeout: 30_000 });
      await page.locator(".progress-goal").click();
      await page.locator(".progress-goal-input").fill("8000");
      await page.keyboard.press("Enter");
      await expect.poll(() => studioJson().textGoal).toBe(8000);
      // TODO コメント欄の対象キーワードをインライン編集する
      await openTodos(page);
      await page.locator(".todo-words").waitFor({ timeout: 30_000 });
      await page.locator(".todo-words").click();
      await page.locator(".todo-words-input").fill("TODO、NOTE");
      await page.keyboard.press("Enter");
      await expect.poll(() => studioJson().todoWords).toEqual(["TODO", "NOTE"]);
      // コメント画面で投稿者名を変更する
      await show(page, "reviews");
      await page.locator(".reviews-author").waitFor();
      await page.locator(".reviews-author").fill("担当B");
      await page.locator(".reviews-author").blur();
      await expect.poll(() => studioJson().reviewer).toBe("担当B");

      const d = await openSettings(page);
      await section(d, "editor");
      expect(await d.getByLabel("目標の字数").inputValue()).toBe("8000");
      expect(await d.getByLabel("TODO 対象キーワード").inputValue()).toBe("TODO、NOTE");
      await section(d, "reviewer");
      expect(await d.getByLabel("コメントに付ける名前").inputValue()).toBe("担当B");
      await closeSettings(page);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("欄を打っている途中で閉じても、打った変更は書く（Esc、外を押す、閉じるのどれでも。保存のボタンは無い）", async () => {
    writeStudioJson({ textGoal: 5000 });
    const { page, errors } = await run.open();
    try {
      // Escape キーで閉じる場合も入力中の変更が保存される
      let d = await openSettings(page);
      await section(d, "editor");
      // 明示的な保存ボタンは置かず、フォーカス離脱またはダイアログ終了時に自動保存する
      expect(await d.locator("footer, button[type=submit]").count()).toBe(0);
      await d.getByLabel("目標の字数").fill("7000");
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      await expect.poll(() => studioJson().textGoal).toBe(7000);
      // ダイアログ外のバックドロップをクリックして閉じた場合も保存される
      d = await openSettings(page);
      await section(d, "editor");
      await d.getByLabel("目標の字数").fill("9000");
      await page.mouse.click(5, 5);
      await dialog(page).waitFor({ state: "detached" });
      await expect.poll(() => studioJson().textGoal).toBe(9000);
      // 「閉じる」ボタンをクリックして閉じた場合も保存される
      d = await openSettings(page);
      await section(d, "editor");
      await d.getByLabel("目標の字数").fill("11000");
      await closeSettings(page);
      await expect.poll(() => studioJson().textGoal).toBe(11000);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("配色は、上部のバーの配色のボタンと同じ値。設定で替えると、その場で画面の配色が替わる", async () => {
    writeStudioJson({});
    const { page, errors } = await run.open();
    try {
      const d = await openSettings(page);
      await d.locator(".studio-settings-theme").selectOption("dark");
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
      await d.locator(".studio-settings-theme").selectOption("light");
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
      await closeSettings(page);
      // トップバーのテーマ切り替えボタンのツールチップにも現在の配色が反映される
      expect(await page.locator(".topbar-theme").getAttribute("title")).toBe("配色: ライト（クリックでダーク）");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("「AI を使う」を切ると画面を読み直して AI の入口と AI の節が消え、開き直してある設定から入へ戻せる（ローカルだけの設定）", async () => {
    writeStudioJson({ reviewer: "担当B" });
    const { page, errors } = await run.open();
    try {
      expect(await aiEntries(page)).toBe(2);
      // 「…」メニュー直下には「AI を使う」項目を置かず、設定ダイアログ内のスイッチに一本化されている
      await page.locator(".topbar-more").click();
      expect(await page.locator(".ctx-menu [role=menuitemcheckbox]", { hasText: "AI を使う" }).count()).toBe(0);
      await page.keyboard.press("Escape");
      let d = await openSettings(page);
      await Promise.all([page.waitForEvent("load"), d.locator(".agent-ai-switch input").click()]);
      await page.waitForSelector(".cm-content", { state: "attached" });
      // リロード後に設定ダイアログが自動で再度開き、スイッチがオフになって AI 関連セクションが非表示になる
      d = dialog(page);
      await d.waitFor();
      expect(await d.locator(".agent-ai-switch input").isChecked()).toBe(false);
      expect(await d.locator(".agents-set-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-section")))).toEqual(["display", "editor", "reviewer"]);
      // オフ設定はローカル設定（studio.json）にのみ保存され、共有設定（shared.json）には書き込まれず既存項目も保持される
      expect(studioJson()).toEqual({ reviewer: "担当B", ai: { enabled: false } });
      expect(existsSync(join(run.root, ".liminalia", "shared.json")) && "ai" in (JSON.parse(readFileSync(join(run.root, ".liminalia", "shared.json"), "utf8")) as object)).toBe(false);
      expect(await aiEntries(page)).toBe(0);
      // スイッチをオンに戻すとリロード後に AI 導線とセクションが復元される
      await Promise.all([page.waitForEvent("load"), d.locator(".agent-ai-switch input").click()]);
      await page.waitForSelector(".cm-content", { state: "attached" });
      d = dialog(page);
      await d.waitFor();
      expect(await d.locator(".agent-ai-switch input").isChecked()).toBe(true);
      expect(await d.locator('.agents-set-item[data-section="agents"]').count()).toBe(1);
      expect("ai" in studioJson()).toBe(false);
      await closeSettings(page);
      await page.locator(".rail .rail-ai").waitFor();
      expect(await aiEntries(page)).toBe(2);
      expect(studioJson().reviewer).toBe("担当B");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("制限付きで開いたプロジェクトでは、設定は開けるが、「AI を使う」の切り替えも AI の節も出さない（AI を使えないため。AI の入口も出ない）", async () => {
    const second = await startStudio({ tag: "studio-settings-restricted", env: { LIMINALIA_RESTRICTED: "1", LIMINALIA_EXIT_WITH_PARENT: "1" } });
    try {
      const { page, errors } = await second.open();
      expect(await aiEntries(page)).toBe(0);
      const d = await openSettings(page);
      expect(await d.locator(".agent-ai-switch").count()).toBe(0);
      expect(await d.locator(".agents-set-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-section")))).toEqual(["display", "editor", "reviewer"]);
      await section(d, "editor");
      for (const label of ["目標の字数", "TODO 対象キーワード"]) expect(await d.getByLabel(label).count(), label).toBe(1);
      await section(d, "reviewer");
      expect(await d.getByLabel("コメントに付ける名前").count()).toBe(1);
      expect(errors).toEqual([]);
      await page.close();
    } finally {
      await second.close();
    }
  });

  it("英語の表示でも開け、節と欄の名前が英語になる", async () => {
    writeStudioJson({});
    const { page, errors } = await run.open({ locale: "en-US" });
    try {
      // ブラウザロケールが英語（en-US）の場合は初期状態で英語 UI として開く
      const d = await openSettings(page, "Studio settings");
      expect(await d.locator("#studio-settings-title").textContent()).toBe("Studio settings");
      expect((await d.locator(".agents-set-item > span:first-child").allTextContents()).slice(0, 3)).toEqual(["Display and language", "Editor", "Comment name"]);
      expect(await d.locator(".agent-ai-switch b").textContent()).toBe("Use AI");
      expect(await d.locator(".studio-settings-language").inputValue()).toBe("en");
      await section(d, "editor");
      for (const label of ["Goal in characters", "TODO comment markers"]) expect(await d.getByLabel(label).count(), label).toBe(1);
      expect(await d.getByLabel("TODO comment markers").inputValue()).toBe("TODO, FIXME, XXX");
      await section(d, "reviewer");
      expect(await d.getByLabel("Name on your comments").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
