import { expect, it } from "vitest";
import { startStudio } from "./ai-e2e.ts";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import type { Studio } from "../src/client/app.ts";

it.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("保存直後に再計算を待たずに同じ行をプレビューし、別行の変更時は必ず再計算する", async () => {
  const run = await startStudio({
    tag: "preview-queue",
    before: (root) => writeFileSync(join(root, "scenario/start.lim"), "@set game.n = 1\n　本文。\n@stop\n"),
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    const { page, errors } = await run.open();
    await page.waitForFunction(() => !!(window as typeof window & { __liminaliaStudioApp: Studio }).__liminaliaStudioApp.debug.editor);
    await page.evaluate(() => (window as typeof window & { __liminaliaStudioApp: Studio }).__liminaliaStudioApp.open("start", 2));
    const message = page.frameLocator(".stage-frame").locator(".message .text");
    await expect.poll(() => message.textContent(), { timeout: 15000 }).toContain("本文。");
    let drafts = 0, held = 0;
    page.on("request", r => { if (r.url().includes("/api/sweep/draft?")) drafts++; });
    await page.route("**/api/sweep?*", async (route) => {
      held++;
      await gate;
      await route.continue();
    });
    const edit = (text: string, save: boolean) => page.evaluate(async ({ text, save }) => {
      const app = (window as typeof window & { __liminaliaStudioApp: Studio }).__liminaliaStudioApp;
      const ed = app.editor;
      const pos = ed.state.doc.line(2).to;
      ed.view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, userEvent: "input.type" });
      if (save) await app.flush();
    }, { text, save });
    await edit("続き。", false);
    await expect.poll(() => message.textContent()).toContain("続き。");
    await page.evaluate(() => (window as typeof window & { __liminaliaStudioApp: Studio }).__liminaliaStudioApp.flush());
    await expect.poll(() => held).toBeGreaterThan(0);
    await edit("さらに。", true);
    await expect.poll(() => message.textContent()).toContain("続き。さらに。");
    expect(drafts).toBe(0);
    await page.evaluate(() => {
      const ed = (window as typeof window & { __liminaliaStudioApp: Studio }).__liminaliaStudioApp.editor;
      const to = ed.state.doc.line(1).to;
      ed.view.dispatch({ changes: { from: to - 1, to, insert: "2" }, userEvent: "input.type" });
    });
    await expect.poll(() => drafts).toBeGreaterThan(0);
    release();
    await page.unrouteAll({ behavior: "wait" });
    expect(errors).toEqual([]);
  } finally {
    release();
    await run.close();
  }
}, 90000);

it.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("別のウィンドウに移るとプレビューのクリック待ち表示だけを休止し、戻るとそのまま再開する", async () => {
  const run = await startStudio({
    tag: "preview-idle",
    before: (root) => writeFileSync(join(root, "scenario/start.lim"), "　表示の確認。\n@stop\n"),
  });
  try {
    const { page, errors } = await run.open();
    const player = page.frameLocator(".stage-frame");
    const glyph = player.locator(".message .glyph").first();
    await glyph.waitFor();
    expect(await glyph.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.animationName, style.animationDuration, style.animationTimingFunction, style.animationIterationCount];
    })).toEqual(["lim-glyph", "0.9s", "steps(6)", "infinite"]);
    const state = () => glyph.evaluate((el) => getComputedStyle(el).animationPlayState);
    // ヘッドレスでもフォーカス遷移を再現する。
    const focus = (on: boolean) => page.evaluate((active) => {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => active });
      window.dispatchEvent(new FocusEvent(active ? "focus" : "blur"));
    }, on);
    await focus(false);
    await expect.poll(state).toBe("paused");
    expect(await player.locator(".message .text").textContent()).toContain("表示の確認。");
    await focus(true);
    await expect.poll(state).toBe("running");
    expect(await player.locator(".message .text").textContent()).toContain("表示の確認。");
    expect(errors).toEqual([]);
  } finally {
    await run.close();
  }
}, 60000);

it.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("章を切り替えても選択範囲と Undo、Redo と本文プレビューが戻る", async () => {
  const run = await startStudio({
    tag: "preview-history",
    before(root) {
      for (let i = 0; i < 10; i++) {
        const file = i ? `chapter${i}` : "start";
        const next = i < 9 ? `@jump chapter${i + 1}` : "@stop";
        writeFileSync(join(root, `scenario/${file}.lim`), `　本文${i}。\n${next}\n`);
      }
    },
  });
  try {
    const { page, errors } = await run.open();
    const text = () => page.frameLocator(".stage-frame").locator(".message .text").first().textContent();
    await expect.poll(text, { timeout: 15000 }).toContain("本文0。");
    await page.evaluate(async () => {
      const app = (window as typeof window & { __liminaliaStudioApp: Studio }).__liminaliaStudioApp;
      const ed = app.editor;
      ed.view.dispatch({ changes: { from: 1, insert: "追記" }, selection: { anchor: 1, head: 3 }, userEvent: "input.type" });
      await app.flush();
    });
    await expect.poll(text).toContain("追記本文0。");
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]) {
      await page.evaluate((file) => (window as typeof window & { __liminaliaStudioApp: Studio }).__liminaliaStudioApp.open(file), i ? `chapter${i}` : "start");
      await expect.poll(text, { timeout: 15000 }).toContain(i ? `本文${i}。` : "追記本文0。");
    }
    expect(await page.evaluate(() => {
      const ed = (window as typeof window & { __liminaliaStudioApp: Studio }).__liminaliaStudioApp.editor;
      const { from, to } = ed.state.selection.main;
      return ed.state.sliceDoc(from, to);
    })).toBe("追記");
    await page.locator(".cm-content").focus();
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(text).not.toContain("追記");
    await expect.poll(text).toContain("本文0。");
    await page.keyboard.press(`${mod}+Shift+z`);
    await expect.poll(text).toContain("追記本文0。");
    expect(errors).toEqual([]);
  } finally {
    await run.close();
  }
}, 90000);
