import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { browsers, e2e, startProject } from "../../web/test/e2e/harness.ts";
import type { Studio } from "../src/client/app.ts";

type StudioWindow = typeof window & { __liminaliaStudioApp: Studio };

it.skipIf(!e2e)("古い全体診断が遅れても保存と次の編集を待たせず、最新の診断を使う", async () => {
  const project = await startProject({ scenario: { start: "冒頭です。\n@stop" }, config: { entry: "start" } });
  const opened = await browsers();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  try {
    const page = await opened[0]!.browser.newPage();
    await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
    await page.goto(project.studioUrl + "__liminalia/studio");
    await page.waitForFunction(() => {
      const app = (window as StudioWindow).__liminaliaStudioApp;
      return !!app?.debug.editor && !!app.checkResult;
    });
    const writes: boolean[] = [];
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith("/api/file")) writes.push(req.postDataJSON().check);
    });
    let delayed = false;
    let returned = false;
    await page.route("**/api/check", async (route) => {
      const response = await route.fetch();
      const hold = !delayed && (await response.text()).includes("outdated.webp");
      if (hold) {
        delayed = true;
        await pending;
      }
      await route.fulfill({ response });
      if (hold) returned = true;
    });
    const save = (text: string) => page.evaluate(async (text) => {
      const app = (window as StudioWindow).__liminaliaStudioApp;
      const editor = app.debug.editor!;
      editor.view.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text }, userEvent: "input.type" });
      await app.flush();
      return app.sync!.unsaved;
    }, text);
    const diagnostics = () => page.evaluate(() => JSON.stringify((window as StudioWindow).__liminaliaStudioApp.checkResult?.diagnostics));
    expect(await save("@bg outdated.webp\n一。\n@stop")).toBe(false);
    await expect.poll(() => delayed).toBe(true);
    const next = "@bg current.webp\n二。\n@stop";
    expect(await save(next)).toBe(false);
    expect(writes).toEqual([false, false]);
    expect(readFileSync(join(project.dir, "scenario/start.lim"), "utf8")).toBe(next);
    await expect.poll(diagnostics).toContain("current.webp");
    release();
    await expect.poll(() => returned).toBe(true);
    await page.evaluate(() => (window as StudioWindow).__liminaliaStudioApp.debug.settled());
    expect(await diagnostics()).toContain("current.webp");
    expect(await diagnostics()).not.toContain("outdated.webp");
  } finally {
    release();
    for (const b of opened) await b.browser.close();
    await project.close();
  }
}, 90_000);
