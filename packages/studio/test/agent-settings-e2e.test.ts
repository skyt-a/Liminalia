import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONSULT_ACTIONS } from "@liminalia/editor/agent-types";
import type { Locator, Page } from "playwright-core";
import { fakeAcp, fakeCli, openAiTab, setKind, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * Studio 設定ダイアログ内の AI 設定 6 セクション（エージェント・参照資料と指示・権限と承認・保存した依頼・作業コピー・通知）の E2E テスト（docs/design/ai-mode.md 第 17 章）。
 * 共有項目は `.liminalia/shared.json`、個人項目は `.liminalia/studio.json` に保存され、コンポーザーの初期状態に反映されることを検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("AI の設定（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "settings-e2e",
      agents: (work) => [
        fakeAcp("alpha", "Alpha", "fake-acp.mjs"),
        fakeCli("gamma", "Gamma", "0"),
        fakeAcp("consult", "Consult", "fake-acp-consult.mjs"),
        // 未ログイン状態を返すモック（Noauth）およびポリシー停止を返すモック（Restricted）を登録
        fakeAcp("noauth", "Noauth", "fake-acp-noauth.mjs"),
        fakeAcp("policy", "Restricted", "fake-provider-stop.mjs", "policy", join(work, "policy.log")),
      ],
      before: (root) => {
        mkdirSync(join(root, "docs"), { recursive: true });
        writeFileSync(join(root, "docs", "world.md"), "あ".repeat(10));
      },
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  const json = (path: string): Record<string, unknown> => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {});
  const shared = () => json(join(run.root, ".liminalia", "shared.json"));
  const personal = () => json(join(run.root, ".liminalia", "studio.json"));
  /** 非同期の設定保存がディスクへ反映されるまでポーリング待機するヘルパー。 */
  const until = (check: () => boolean) => expect.poll(check, { timeout: 10_000 }).toBe(true);
  const dialog = (page: Page) => page.locator("dialog.studio-settings[open]");
  /** Studio を開いて設定ダイアログの「エージェント」セクションを表示する。 */
  const open = async (): Promise<{ page: Page; errors: string[]; d: Locator }> => {
    const { page, errors } = await run.open();
    await page.locator(".topbar-more").click();
    await page.locator(".ctx-menu [role=menuitem]", { hasText: "Studio 設定" }).click();
    const d = dialog(page);
    await section(d, "agents");
    return { page, errors, d };
  };
  const section = async (d: Locator, id: string) => {
    await d.locator(`.agents-set-item[data-section="${id}"]`).click();
    await d.locator(`.agents-pg[data-section="${id}"]`).waitFor();
  };
  const close = async (page: Page) => {
    await dialog(page).locator(".studio-settings-close").click();
    await dialog(page).waitFor({ state: "detached" });
  };

  it("作業コピーの容量を確認し、変更のない案だけを整理する", async () => {
    const { page, errors, d } = await open();
    let id: string | undefined;
    try {
      const res = await run.post("agents/tasks", { prompt: "置換: __absent__ => text", agents: ["local:alpha"] });
      expect(res.ok).toBe(true);
      id = (await res.json()).tasks[0].id;
      await expect.poll(async () => (await (await run.get("agents/storage")).json()).eligible, { timeout: 30_000 }).toBe(1);
      await section(d, "storage");
      const panel = d.locator('.agents-pg[data-section="storage"]');
      await expect.poll(async () => ({ text: await panel.textContent(), errors }), { timeout: 5000 }).toMatchObject({ text: expect.stringContaining("ファイルサイズの合計"), errors: [] });
      await panel.getByRole("button", { name: "整理する" }).click();
      await page.locator("dialog[open] footer .primary").click();
      await panel.getByText(/整理済み 1 件、整理対象 0 件/).waitFor();
      expect((await (await run.get("agents/storage")).json()).compact).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      if (id) await run.post("agents/task", { id, action: "remove" });
      await page.close();
    }
  });

  it("利用停止の解除は確認が必要で、再開操作は拒否された要求を再送しない", async () => {
    const { page, errors, d } = await open();
    try {
      const row = d.locator('[data-paused-agent="local:policy"]');
      const resume = row.getByRole("button", { name: "再開" });
      await resume.waitFor();
      expect(await row.textContent()).toContain("契約上の制限で停止中");
      await resume.click();
      const confirm = page.locator("dialog[open] footer .primary");
      await confirm.waitFor();
      await page.keyboard.press("Escape");
      await confirm.waitFor({ state: "detached" });
      await resume.click();
      await confirm.click();
      await row.waitFor({ state: "detached" });
      expect(readFileSync(join(run.work, "policy.log"), "utf8").trim().split("\n")).toEqual(["initialize", "session/new"]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("エージェント: プロトコルと能力、依頼のときに最初から選択、初めの項目、別の設定、ローカルコマンドの追加と外す", async () => {
    const { page, errors, d } = await open();
    try {
      // AI 設定のサブセクションが 6 つ並ぶことを確認
      expect(await d.locator(".agents-set-item.sub").evaluateAll((els) => els.map((e) => e.getAttribute("data-section")))).toEqual(["agents", "context", "perms", "saved", "storage", "notify"]);
      expect(await d.locator(".agents-set-item.on").getAttribute("data-section")).toBe("agents");
      const alpha = d.locator('.agents-agc[data-agent="local:alpha"]');
      await alpha.waitFor();
      // プローブ完了後に「確認中」チップが消えてモデル等のオプションが表示されることを確認
      await alpha.locator(".agents-agc-head .agents-chip.busy").waitFor({ state: "detached" });
      expect(await alpha.locator(".agents-agc-head .agents-chip").allTextContents()).toEqual(["ACP", "ローカルコマンド"]);
      // ACP エージェントの対応機能ピル（承認・MCP・ツール履歴・相談対応）が表示されることを確認
      await alpha.locator(".agents-caps .agents-pill").first().waitFor({ timeout: 30_000 });
      expect(await alpha.locator(".agents-caps .agents-pill").allTextContents()).toEqual(["経過", "中止", "承認", "追加で依頼", "プロジェクトの MCP", "ツールの記録", "相談に対応"]);
      // CLI プロトコルのローカルエージェントは「依頼のみ」と表示され機能ピルが出ないことを確認
      const gamma = d.locator('.agents-agc[data-agent="local:gamma"]');
      await expect.poll(() => gamma.locator(".agents-agc-head .agents-chip").allTextContents(), { timeout: 30_000 }).toEqual(["CLI", "ローカルコマンド", "依頼だけ"]);
      expect(await gamma.locator(".agents-caps .agents-pill").count()).toBe(0);
      // 未ログインエージェントでは「未ログイン」バッジ・起動コマンド・「もう一度確認」ボタンが表示されることを確認
      const noauth = d.locator('.agents-agc[data-agent="local:noauth"]');
      await noauth.locator(".agents-chip.wr", { hasText: "未ログイン" }).waitFor({ timeout: 30_000 });
      expect(await noauth.locator(".agents-pill").count()).toBe(0);
      expect(await noauth.locator(".agents-code").textContent()).toBe(process.execPath);
      await noauth.getByRole("button", { name: "もう一度確認" }).click();
      await noauth.locator(".agents-chip.wr", { hasText: "未ログイン" }).waitFor({ timeout: 30_000 });
      // 環境に未導入のエージェントは「未検出」として半透明表示されることを確認
      expect(await d.locator('.agents-agc.off[data-agent="claude"] .agents-chip', { hasText: "未検出" }).count()).toBe(1);
      expect(await d.locator(".agents-chip", { hasText: "APIキー推奨" }).count()).toBe(0);
      for (const id of ["claude", "acp:claude-agent-acp"]) {
        const guide = d.locator(`.agents-agc[data-agent="${id}"] .claude-guide`);
        expect(await guide.textContent()).toContain("Claude Console");
      }
      // 「依頼のときに最初から選択」スイッチの切り替えが `studio.json` の `aiAgents` に保存・削除されることを確認
      await alpha.getByRole("switch").click();
      await until(() => JSON.stringify(personal().aiAgents) === JSON.stringify({ "local:alpha": { pick: true } }));
      await alpha.getByRole("switch").click();
      await until(() => personal().aiAgents === undefined);
      // エージェントが公開するオプション（承認レベルなど）の初期選択と変更を確認
      const approvals = alpha.locator(".agents-opts:not(.agents-variant) select").first();
      await approvals.waitFor({ timeout: 30_000 });
      await approvals.selectOption("ask");
      await until(() => JSON.stringify(personal().aiAgents) === JSON.stringify({ "local:alpha": { options: { approvals: "ask" } } }));
      await approvals.selectOption("");
      await until(() => personal().aiAgents === undefined);
      // 「別の設定を追加」で同一エージェントの比較用バリアント設定を追加・保存・削除できることを確認
      await alpha.locator(".agents-variant-add").click();
      await until(() => JSON.stringify(personal().aiAgents) === JSON.stringify({ "local:alpha": { variants: [{}] } }));
      await alpha.locator('.agents-variant[data-variant="0"] select').selectOption("all");
      await until(() => JSON.stringify(personal().aiAgents) === JSON.stringify({ "local:alpha": { variants: [{ approvals: "all" }] } }));
      await alpha.locator(".agents-variant .agents-x").click();
      await until(() => personal().aiAgents === undefined);
      // ローカルコマンドエージェントの新規登録と登録解除を確認
      await d.locator(".agents-add-local").click();
      await d.locator(".agents-add input").first().fill("Zed");
      await d.locator(".agents-add input").nth(1).fill(process.execPath);
      await d.locator(".agents-add button[type=submit]").click();
      const zed = d.locator(".agents-agc", { has: page.locator(".agents-b", { hasText: /^Zed$/ }) });
      await zed.waitFor({ timeout: 20_000 });
      expect(await zed.locator(".agents-chip", { hasText: "ローカルコマンド" }).count()).toBe(1);
      await zed.locator(".agents-agent-remove").click();
      await page.locator("dialog[open] footer .primary").click();
      await zed.waitFor({ state: "detached", timeout: 15_000 });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("参照資料と指示: 資料の種類と大きさ、渡す、削除。指示は共有、依頼の前置きにも含める切り替えはローカルだけ", async () => {
    const { page, errors, d } = await open();
    try {
      await section(d, "context");
      await d.getByRole("button", { name: "ファイルを追加" }).click();
      await d.locator(".agents-reference-add input").fill("docs/world.md");
      await d.locator(".agents-reference-add input").press("Enter");
      const row = d.locator('.agents-references li[data-path="docs/world.md"]');
      await row.waitFor();
      // 参照資料ファイルの種別とバイトサイズ（UTF-8「あ」×10 文字 = 30 B）が表示されることを確認
      await row.locator(".agents-tn", { hasText: "30 B" }).waitFor();
      expect(await row.textContent()).toContain("ファイル");
      await until(() => JSON.stringify(shared().aiReferences) === JSON.stringify(["docs/world.md"]));
      // チェックを外すと一覧に残ったまま `shared.json` の `aiReferencesOff` に記録され、再チェックで解除されることを確認
      await row.getByRole("checkbox").click();
      await until(() => JSON.stringify(shared().aiReferencesOff) === JSON.stringify(["docs/world.md"]));
      expect(JSON.stringify(shared().aiReferences)).toBe(JSON.stringify(["docs/world.md"]));
      await row.getByRole("checkbox").click();
      await until(() => shared().aiReferencesOff === undefined);
      // プロジェクト共通の指示テキストエリアからフォーカスを外すと `shared.json` に保存されることを確認
      await d.locator(".agents-instructions").fill("台詞は短く。");
      await d.locator(".agents-instructions").blur();
      await until(() => shared().aiInstructions === "台詞は短く。");
      expect(personal().aiInstructions).toBeUndefined();
      // 「依頼のプロンプト前文にも含める」スイッチが ON のときのみ `studio.json` に保存されることを確認
      const toggle = d.getByRole("switch", { name: "依頼のプロンプト前文にも含める" });
      expect(await toggle.getAttribute("aria-checked")).toBe("false");
      await toggle.click();
      await until(() => personal().aiInstructionsInTasks === true);
      expect(shared().aiInstructionsInTasks).toBeUndefined();
      await toggle.click();
      await until(() => personal().aiInstructionsInTasks === undefined);
      // 参照資料を削除すると `aiReferences` と `aiReferencesOff` の両方から消えることを確認
      await row.locator(".agents-x").click();
      await until(() => JSON.stringify(shared().aiReferences ?? []) === "[]");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("権限と承認: 承認の既定、エージェントごとの段階、ルールの表と追加と削除", async () => {
    const { page, errors, d } = await open();
    try {
      await section(d, "perms");
      // 権限ルール表でシステム固定ルール（作業コピー外の操作は毎回確認など）が削除不可であることを確認
      await d.locator(".agents-rules .agents-trow.rules").first().waitFor();
      expect(await d.locator('.agents-rules li[data-origin="fixed"]').count()).toBe(1);
      expect(await d.locator('.agents-rules li[data-origin="default"]').count()).toBeGreaterThanOrEqual(4);
      expect(await d.locator('.agents-rules li[data-origin="fixed"] .agents-pill').textContent()).toBe("毎回確認");
      expect(await d.locator('.agents-rules li[data-origin="fixed"] button').count()).toBe(0);
      // スマホ接続時に許可可能な承認範囲の説明ピルが表示されることを確認
      expect(await d.locator(".agents-phone-rules .agents-pill").allTextContents()).toEqual(["スマホで許可できる", "この Studio で確認"]);
      // デフォルト承認レベルの変更が `studio.json` に保存され、ルール表の「ファイルの編集」表示にも連動することを確認
      await d.getByRole("radio").nth(1).click();
      await until(() => personal().aiApprovalDefault === "ask");
      await d.getByRole("radio").nth(0).click();
      await until(() => personal().aiApprovalDefault === undefined);
      // エージェント別の承認レベル上書き設定を確認
      const alpha = d.locator('.agents-trow[data-agent="local:alpha"] select');
      await alpha.selectOption("all");
      await until(() => JSON.stringify(personal().aiAgents) === JSON.stringify({ "local:alpha": { options: { approvals: "all" } } }));
      await alpha.selectOption("");
      await until(() => personal().aiAgents === undefined);
      // エージェント別の自動承認ルールの追加と削除を確認
      await d.getByRole("button", { name: "ルールを追加" }).click();
      const form = d.locator(".agents-rule-form");
      await form.locator("select").nth(1).selectOption("command");
      await form.locator("input").fill("lim check");
      await form.locator("button[type=submit]").click();
      const rule = d.locator('.agents-rules li[data-origin="agent"]');
      await rule.waitFor();
      expect(await rule.textContent()).toContain("lim check");
      await until(() => Array.isArray(personal().aiApprovalRules) && (personal().aiApprovalRules as { key: string }[])[0]?.key === "lim check");
      expect((personal().aiApprovalRules as { action: string; origin: string }[])[0]).toMatchObject({ action: "allow", origin: "agent" });
      expect(shared().aiApprovalRules).toBeUndefined();
      await rule.locator("button").click();
      await until(() => personal().aiApprovalRules === undefined);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("保存した依頼: 追加、保存、編集、削除（共有する）。通知: 切ったものだけをローカルに書く", async () => {
    const { page, errors, d } = await open();
    try {
      await section(d, "saved");
      // 組み込みのクイック操作一覧が表示されることを確認
      expect(await d.locator(".agents-tbl").first().locator(".agents-trow").count()).toBe(CONSULT_ACTIONS.length);
      await d.locator(".agents-recipe-add").click();
      const form = d.locator(".agents-recipe-form");
      await form.locator(".agents-recipe-name").fill("口調をそろえる");
      await form.locator(".agents-recipe-prompt").fill("選んだ範囲の台詞の語尾をそろえてください。");
      await form.locator("select").first().selectOption("scene");
      // カスタムレシピ（保存した依頼）に担当エージェントを追加して保存する
      await form.locator(".agents-add-agent select").selectOption("local:alpha");
      await form.locator(".agents-recipe-save").click();
      await until(() => Array.isArray(shared().aiRecipes) && (shared().aiRecipes as unknown[]).length === 1);
      const saved = (shared().aiRecipes as { id: string; name: string; prompt: string; kind: string; target: string; agents?: { id: string }[] }[])[0]!;
      expect(saved).toMatchObject({ name: "口調をそろえる", prompt: "選んだ範囲の台詞の語尾をそろえてください。", kind: "task", target: "scene" });
      expect(saved.agents?.map((a) => a.id)).toEqual(["local:alpha"]);
      expect(personal().aiRecipes).toBeUndefined();
      // 保存したレシピの一覧表示・再編集・名前変更保存を確認
      await d.locator(`.agents-recipes li[data-recipe="${saved.id}"] .agents-recipe-open`).click();
      await form.locator(".agents-recipe-name").fill("語尾をそろえる");
      await form.locator(".agents-recipe-save").click();
      await until(() => (shared().aiRecipes as { name: string }[])[0]?.name === "語尾をそろえる");
      // 確認ダイアログを経てレシピを削除できることを確認
      await form.locator("button.danger").click();
      await page.locator("dialog[open] footer .primary").click();
      await until(() => shared().aiRecipes === undefined);

      // 通知設定で OFF にした項目のみ `false` として `studio.json` に保存され、ON に戻すと削除されることを確認
      await section(d, "notify");
      await d.getByRole("switch", { name: "承認待ち" }).click();
      await until(() => JSON.stringify(personal().aiNotify) === JSON.stringify({ approval: false }));
      await d.getByRole("switch", { name: "失敗" }).click();
      await until(() => JSON.stringify(personal().aiNotify) === JSON.stringify({ approval: false, failed: false }));
      await d.getByRole("switch", { name: "承認待ち" }).click();
      await d.getByRole("switch", { name: "失敗" }).click();
      await until(() => personal().aiNotify === undefined);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("設定が入力欄に効く: 最初から選ぶエージェント、承認の既定、保存した依頼の呼び出しと保存", async () => {
    const { page, errors, d } = await open();
    try {
      // 設定画面で Alpha の既定選択・デフォルト承認「毎回確認」・保存レシピ 1 件を設定する
      await d.locator('.agents-agc[data-agent="local:alpha"]').getByRole("switch").click();
      await until(() => JSON.stringify(personal().aiAgents) === JSON.stringify({ "local:alpha": { pick: true } }));
      await section(d, "perms");
      await d.getByRole("radio").nth(1).click();
      await until(() => personal().aiApprovalDefault === "ask");
      await section(d, "saved");
      await d.locator(".agents-recipe-add").click();
      const form = d.locator(".agents-recipe-form");
      await form.locator(".agents-recipe-name").fill("語尾をそろえる");
      await form.locator(".agents-recipe-prompt").fill("選んだ範囲の台詞の語尾をそろえてください。");
      await form.locator("select").first().selectOption("project");
      await form.locator(".agents-add-agent select").selectOption("local:alpha");
      await form.locator(".agents-recipe-save").click();
      await until(() => Array.isArray(shared().aiRecipes) && (shared().aiRecipes as unknown[]).length === 1);
      await close(page);

      // 「AI」タブの新規コンポーザーで Alpha が初期選択され、承認レベルの先頭が既定（毎回確認）になっていることを確認
      const mid = await openAiTab(page);
      const chip = mid.locator(".agents-agent-chip");
      await expect.poll(() => chip.textContent()).toContain("Alpha");
      await setKind(mid, "task");
      await chip.click();
      const pop = page.locator(".agents-agent-pop");
      await pop.locator('.agent-row.on[data-agent="local:alpha"]').waitFor();
      expect(await pop.locator(".agent-approval-all option").allTextContents()).toEqual(["毎回確認", "編集を自動許可", "すべて自動許可"]);
      await page.keyboard.press("Escape");

      // クイック操作メニューから保存した依頼を呼び出すと送信せずにプロンプト・種別・エージェントがセットされることを確認
      await mid.locator(".agents-quick").click();
      await page.locator(".agents-quick-pop [data-recipe]", { hasText: "語尾をそろえる" }).click();
      expect(await mid.locator(".agents-cmp .agents-prompt").inputValue()).toBe("選んだ範囲の台詞の語尾をそろえてください。");
      expect(await mid.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
      expect(await page.locator(".agents-pane.list .agents-item").count()).toBe(0);

      // 送信すると承認レベル未指定のエージェントにデフォルト設定（毎回確認）が適用されることを確認
      await mid.locator(".agents-cmp .agents-prompt").press("ControlOrMeta+Enter");
      await expect
        .poll(async () => ((await (await run.get("agents")).json()) as { tasks: { agent: { options?: Record<string, string> } }[] }).tasks[0]?.agent.options ?? null, { timeout: 20_000 })
        .toEqual({ approvals: "ask" });

      // コンポーザーの「この依頼を保存」から現在の入力内容を新規レシピとして保存できることを確認
      await page.locator(".agents-pane.list .agents-new").click();
      await mid.locator(".agents-new-request .agents-prompt").fill("結びの台詞を短くしてください。");
      await mid.locator(".agents-quick").click();
      await page.locator(".agents-quick-pop .agents-recipe-save-now").click();
      await until(() => Array.isArray(shared().aiRecipes) && (shared().aiRecipes as unknown[]).length === 2);
      const added = (shared().aiRecipes as { prompt: string; kind: string; target: string }[])[1]!;
      expect(added).toMatchObject({ prompt: "結びの台詞を短くしてください。", kind: "task" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("別の設定: 最初から選ぶエージェントは、設定の数だけ、入力欄の選択に入る", async () => {
    const { page, errors, d } = await open();
    try {
      const alpha = d.locator('.agents-agc[data-agent="local:alpha"]');
      // 前テストの設定をリセットし、Alpha の既定選択 ON＋バリアント設定追加の状態を作る
      const pick = alpha.getByRole("switch");
      await pick.waitFor();
      if ((await pick.getAttribute("aria-checked")) !== "true") await pick.click();
      await alpha.locator(".agents-opts:not(.agents-variant) select").first().waitFor({ timeout: 30_000 });
      while ((await alpha.locator(".agents-variant .agents-x").count()) > 0) await alpha.locator(".agents-variant .agents-x").first().click();
      await alpha.locator(".agents-variant-add").click();
      await alpha.locator('.agents-variant[data-variant="0"] select').selectOption("all");
      await until(() => {
        const a = (personal().aiAgents as Record<string, { pick?: boolean; variants?: Record<string, string>[] }> | undefined)?.["local:alpha"];
        return a?.pick === true && JSON.stringify(a.variants) === JSON.stringify([{ approvals: "all" }]);
      });
      await close(page);
      // 新規コンポーザーで Alpha の基本設定とバリアント設定の 2 つが最初から選択され、並列比較提案が作られる状態になることを確認
      const mid = await openAiTab(page);
      await mid.locator(".agents-new-request .agents-prompt").waitFor();
      const chip = mid.locator(".agents-agent-chip");
      await expect.poll(() => chip.textContent()).toContain("Alpha");
      await chip.click();
      const pop = page.locator(".agents-agent-pop");
      await expect.poll(() => pop.locator('.agent-row.on[data-agent="local:alpha"]').count()).toBe(2);
      // 2 設定選択により匿名比較トグルが選択可能になり、ポップアップからさらに 3 つ目のバリアントも追加できることを確認
      expect(await pop.locator(".agent-row-all .agents-tg").isDisabled()).toBe(false);
      await pop.locator(".agent-variant-add").click();
      await expect.poll(() => pop.locator('.agent-row.on[data-agent="local:alpha"]').count()).toBe(3);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
