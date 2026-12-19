import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FAKE, openAiTab, pickAgents, startStudio } from "./ai-e2e.ts";

it.skipIf(!process.env.LIMINALIA_E2E_BROWSER || process.platform === "win32")("Claude の認証と料金の案内は設定と入力欄で読め、外部の照会を行わない", { timeout: 120_000 }, async () => {
  const run = await startStudio({
    tag: "claude-guide-e2e",
    before(_root, work) {
      const path = join(work, "bin", "claude");
      writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${join(FAKE, "fake-claude-session.mjs")}" "${join(work, "calls.log")}" session "$@"\n`);
      chmodSync(path, 0o755);
    },
  });
  try {
    const { page, errors } = await run.open();
    const log = join(run.work, "calls.log");
    await page.locator(".topbar-more").click();
    await page.locator(".ctx-menu [role=menuitem]", { hasText: "Studio 設定" }).click();
    const dialog = page.locator("dialog.studio-settings[open]");
    await dialog.locator('.agents-set-item[data-section="agents"]').click();
    await dialog.locator('[data-agent="claude"] .claude-guide').waitFor();
    expect(await dialog.locator('[data-agent="claude"] .agents-agc-head b').textContent()).toBe("Claude Agent");
    const guide = dialog.locator('[data-agent="claude"] .claude-guide');
    expect(await guide.getByText(/キーやトークン/).isVisible()).toBe(true);
    expect(await guide.textContent()).toContain("月額プランとは別");
    expect(await guide.textContent()).toContain("/status");
    expect(await guide.getByRole("link").count()).toBe(2);
    expect(await dialog.locator('[data-agent="codex"] .claude-guide').count()).toBe(0);
    expect(existsSync(log)).toBe(false);
    expect(await dialog.getByRole("button", { name: "利用枠を確認" }).count()).toBe(0);
    await dialog.locator(".studio-settings-close").click();
    await dialog.waitFor({ state: "detached" });
    const mid = await openAiTab(page);
    await pickAgents(mid, ["claude"]);
    await mid.locator(".agents-agent-chip").first().click();
    const popupGuide = page.locator(".agents-agent-pop .claude-guide");
    await popupGuide.waitFor();
    expect(await popupGuide.getByText(/月額プランとは別/).isVisible()).toBe(true);
    expect(await popupGuide.getByText(/キーやトークン/).isVisible()).toBe(false);
    await popupGuide.locator("summary").click();
    expect(await popupGuide.getByText(/キーやトークン/).isVisible()).toBe(true);
    expect(await popupGuide.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    expect(existsSync(log)).toBe(false);
    expect(errors).toEqual([]);
    await page.close();
  } finally {
    await run.close();
  }
});
