import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAcp, startStudio, type StudioRun } from "./ai-e2e.ts";

/**
 * 「AI」タブのプロジェクト状態からの自動提案カード（未到達行・表記ゆれ候補・インポート残件）の E2E テスト。
 * 提案クリックでプロンプト下書きがコンポーザーへ入力されること（自動送信はしないこと）、および右サイドの狭い AI カラムでは提案カードを非表示にすることを検証する。
 */
describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("プロジェクトの状態からの提案（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({
      tag: "suggest-e2e",
      agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs")],
      before: (root) => {
        // どこからも到達しない孤立シーン、表記ゆれ（「できる／出来る」）、およびインポートレポートを用意する
        writeFileSync(join(root, "scenario", "orphan.lim"), "#orphan\n\n  だれも来ない場面。\n  ここは、全ルートテストでも通らない。\n");
        appendFileSync(join(root, "scenario", "orphan.lim"), "\n  それは、もうできる。\n  やっと出来る。\n");
        writeFileSync(
          join(root, "renpy-import-report.md"),
          [
            "# 取り込みの報告（renpy、1 ファイル）",
            "",
            "## 対応表に無いタグとコマンド（コメントにしたもの）",
            "",
            "- custom_flash: 1",
            "",
            "## 手作業が必要な箇所",
            "",
            "- script.rpy:24 [renpy-python] python ブロックは変換していません",
            "",
          ].join("\n"),
        );
      },
    });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  it("未到達の行と表記ゆれの候補を提案に出し、押すと入力欄に書く（送信はしない）", async () => {
    const { page, errors } = await run.open();
    try {
      // 全ルートテストを事前実行してカバレッジ結果を保存しておく（未到達行の提案カードが参照するため）
      const covered = (await (await run.post("coverage", {})).json()) as { files: { file: string; unreached: number[] }[] };
      expect(covered.files.find((f) => f.file === "orphan")?.unreached.length).toBeGreaterThan(0);

      await page.locator(".rail .rail-ai").click();
      const mid = page.locator(".desk.ai-wide .agents-pane.mid");
      await mid.waitFor();
      const imported = mid.locator('.agents-sug[data-kind="import"]');
      const unreached = mid.locator('.agents-sug[data-kind="unreached"]');
      const variants = mid.locator('.agents-sug[data-kind="variants"]');
      await imported.waitFor({ timeout: 30_000 });
      await unreached.waitFor({ timeout: 30_000 });
      await variants.waitFor({ timeout: 30_000 });
      expect(await mid.locator(".agents-suggest-head b").textContent()).toBe("プロジェクトの状態から提案");
      expect(await imported.textContent()).toContain("インポート後の未対応箇所 2 件");
      expect(await imported.locator(".agents-sug-action").textContent()).toBe("AI で修正");
      expect(await unreached.textContent()).toMatch(/未到達の行 \d+ 件/);
      expect(await unreached.locator(".agents-sug-action").textContent()).toBe("AI で確認");
      expect(await variants.textContent()).toMatch(/表記ゆれの候補 \d+ 件/);
      expect(await variants.locator(".agents-sug-action").textContent()).toBe("相談する");

      // インポート未対応箇所の提案を押すと依頼モードになり、レポート名・移行指示・残件明細が入力されることを確認
      await imported.locator(".agents-sug-action").click();
      expect(await mid.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
      const importPrompt = await mid.locator(".agents-cmp .agents-prompt").inputValue();
      expect(importPrompt).toContain("renpy-import-report.md");
      expect(importPrompt).toContain("plugins/");
      expect(importPrompt).toContain("- script.rpy:24 [renpy-python] python ブロックは変換していません");
      expect(importPrompt).toContain("- 未対応: custom_flash: 1");

      // 未到達行の提案を押すと対象チップが外れてプロジェクト全体への依頼となり、未到達行リストが入力されることを確認
      await unreached.locator(".agents-sug-action").click();
      expect(await mid.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
      const prompt = await mid.locator(".agents-cmp .agents-prompt").inputValue();
      expect(prompt).toContain("全ルートテストで未到達の行");
      expect(prompt).toMatch(/- orphan\.lim:\d+/);
      expect(await mid.locator('.agents-cmp .agents-tgt[data-target="fixed"]').count()).toBe(0);

      // 表記ゆれの提案を押すと候補ペア一覧が依頼プロンプトに入力されることを確認
      await variants.locator(".agents-sug-action").click();
      expect(await mid.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
      expect(await mid.locator(".agents-cmp .agents-prompt").inputValue()).toContain("表記ゆれの候補");
      // コンポーザーへ下書きを入力するだけで自動送信は行われないことを確認
      expect(await page.locator(".agents-pane.list .agents-item").count()).toBe(0);

      // シナリオ画面右ペインの狭い AI 欄では提案カードを出さず、入力中の下書きテキストが共有維持されることを確認
      await page.locator(".rail .rail-group .rail-btn").first().click();
      await page.waitForSelector(".desk:not(.ai-wide)");
      const aiTabBtn = page.locator('.script-tools button[aria-label="AI"]');
      if ((await aiTabBtn.getAttribute("aria-pressed")) !== "true") await aiTabBtn.click();
      const col = page.locator(".ai-col:visible");
      await col.locator(".agents-prompt").waitFor();
      expect(await col.locator(".agents-prompt").inputValue()).toContain("表記ゆれの候補");
      expect(await col.locator(".agents-suggest").count()).toBe(0);

      // デスクトップ版のインポート完了ダイアログ等が呼ぶ `__liminaliaStudio.fixImport()` でも下書きがセットされて AI 欄が開くことを確認
      await page.evaluate(() => (window as unknown as { __liminaliaStudio: { fixImport(): Promise<void> } }).__liminaliaStudio.fixImport());
      await expect.poll(() => col.locator(".agents-prompt").inputValue(), { timeout: 10_000 }).toContain("renpy-import-report.md");
      expect(await col.locator(".agents-cmp").getAttribute("data-kind")).toBe("task");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
