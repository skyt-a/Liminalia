import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeAcp, openAiSide, pickAgents, startStudio } from "./ai-e2e.ts";

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("AI の相談案の部分適用（ブラウザ）", { timeout: 120_000 }, () => {
  it("一つだけ反映して、別の差分を残す。再読込しても保存内容は変わらない", async () => {
    const lines = ["　霧が深かった。", "　橋を渡った。", "　川を眺めた。", "　空が暖かかった。", "　駅へ向かった。"];
    const original = ["# start", ...lines, ""].join("\n");
    const partial = original.replace(lines[0]!, "　霧が晴れた。");
    const run = await startStudio({
      tag: "consult-partial",
      agents: [fakeAcp("consult", "Consult", "fake-acp-consult.mjs")],
      before(root) {
        writeFileSync(join(root, "scenario", "start.lim"), original);
      },
    });
    try {
      const { page, errors } = await run.open();
      const disk = () => readFileSync(join(run.root, "scenario", "start.lim"), "utf8");
      await pickAgents(await openAiSide(page), ["local:consult"]);
      await page.evaluate(() => {
        type Editor = { gotoLine(n: number): void; view: { dispatch(t: unknown): void }; state: { doc: { line(n: number): { from: number; to: number } } } };
        const ed = (window as unknown as { __liminaliaStudioApp: { debug: { editor: Editor } } }).__liminaliaStudioApp.debug.editor;
        ed.gotoLine(2);
        ed.view.dispatch({ selection: { anchor: ed.state.doc.line(2).from, head: ed.state.doc.line(6).to } });
      });
      await page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: /^2$/ }).click({ button: "right" });
      await page.locator(".ctx-menu").last().getByRole("menuitem", { name: /AI に相談/ }).click();
      const ask = page.locator(".cm-draft-hunk.accent .blk-ask");
      await pickAgents(ask, ["local:consult"]);
      await ask.locator("textarea").fill("二つの変更を試す");
      await ask.locator('.agents-op[data-action="polish"]').click();
      const parts = page.locator('.cm-draft-hunk[data-hunk*=":part"]');
      await expect.poll(() => parts.count(), { timeout: 40_000 }).toBe(2);
      expect(disk()).toBe(original);
      await parts.filter({ hasText: "霧が晴れた" }).getByRole("button", { name: "反映", exact: true }).click();
      await expect.poll(disk).toBe(partial);
      await parts.filter({ hasText: "空が冷えた" }).getByRole("button", { name: "今の行を残す", exact: true }).click();
      await expect.poll(() => parts.count()).toBe(0);
      await page.reload();
      await page.locator(".cm-content").waitFor();
      await page.locator(".cm-content", { hasText: "霧が晴れた" }).waitFor();
      expect(await page.locator(".cm-content", { hasText: "空が暖かかった" }).count()).toBe(1);
      expect(disk()).toBe(partial);
      expect(errors).toEqual([]);
      await page.close();
    } finally {
      await run.close();
    }
  });
});
