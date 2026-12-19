import { cpSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SaveData } from "@liminalia/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

function wav(): Buffer {
  const data = 16_000;
  const out = Buffer.alloc(44 + data);
  out.write("RIFF", 0);
  out.writeUInt32LE(out.length - 8, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(8_000, 24);
  out.writeUInt32LE(16_000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(data, 40);
  return out;
}

describe.skipIf(!e2e)("JSON スナップショットの復元", () => {
  let project: TestProject;
  let list: Awaited<ReturnType<typeof browsers>>;
  beforeAll(async () => {
    project = await startProject({
      scenario: {
        main: "@set system.profileFlag = 1\n@set temp.savedValue = 3\n@bg color=#345678\n@bgm loop.wav\n@stamp-challenge\n@if game.stampMatched\n一致。\n@end\n",
      },
      config: { entry: "main", plugins: ["./plugins/stamp"] },
      before: (dir) => {
        cpSync(resolve(import.meta.dirname, "../../../../examples/stamp-plugin"), join(dir, "plugins/stamp"), { recursive: true });
        writeFileSync(join(dir, "assets/bgm/loop.wav"), wav());
      },
    });
    list = await browsers();
  });
  afterAll(async () => {
    for (const { browser } of list ?? []) await browser.close();
    await project?.close();
  });

  it("途中の画面を復元し、同じ舞台を再適用しても BGM を作り直さない", async () => {
    for (const { name, browser } of list) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      try {
        await page.addInitScript(`
          window.snapshotAudio = 0;
          const start = AudioBufferSourceNode.prototype.start;
          AudioBufferSourceNode.prototype.start = function (...args) {
            window.snapshotAudio++;
            return start.apply(this, args);
          };
        `);
        await page.goto(`${project.url}?autostart=1&start=main`);
        await page.getByText("青い印を見る", { exact: true }).click();
        await page.getByText("赤い印を見る", { exact: true }).waitFor();
        const snapshot = await page.evaluate(() => JSON.stringify(window.__liminalia!.runtime()!.save()));

        const savedSlot = await page.evaluate(`(() => {
          const { system } = window.__liminalia;
          const saved = system.saveTo(1);
          system.systemVariables.profileFlag = 9;
          return saved;
        })()`);
        expect(savedSlot, name).toBe(true);
        await page.evaluate("window.__liminalia.system.loadFrom(1)");
        await page.getByText("赤い印を見る", { exact: true }).waitFor();
        expect(await page.evaluate("window.__liminalia.runtime().system.profileFlag"), name).toBe(9);
        expect(await page.evaluate("window.__liminalia.runtime().state.temp.savedValue"), name).toBe(3);

        const dom = () => page.evaluate("window.__liminalia.host.stage.querySelector('.background')?.innerHTML");
        const live = await dom();
        await page.evaluate((save) => window.__liminalia!.system.loadSave!(JSON.parse(save) as SaveData), snapshot);
        expect(await page.getByText("青い印を見る", { exact: true }).count(), name).toBe(0);
        await page.getByText("赤い印を見る", { exact: true }).waitFor();
        expect(await dom(), name).toBe(live);
        expect(await page.evaluate("window.__liminalia.runtime().system.profileFlag"), name).toBe(1);

        const beforeRebuild = Number(await page.evaluate("window.snapshotAudio"));
        await page.evaluate(`(async () => {
          const { host, runtime } = window.__liminalia;
          const snapshot = runtime().save();
          const empty = structuredClone(snapshot);
          empty.stage.backgroundColor = null;
          empty.stage.bgm = null;
          await host.reconcile(empty);
          await host.reconcile(snapshot);
        })()`);
        await page.waitForFunction((before) => Number(Reflect.get(window, "snapshotAudio")) > before, beforeRebuild);
        const count = await page.evaluate("window.snapshotAudio");
        await page.evaluate(`(async () => {
          const { host, runtime } = window.__liminalia;
          const snapshot = runtime().save();
          await Promise.all([host.reconcile(snapshot), host.reconcile(snapshot)]);
        })()`);
        expect(await dom(), name).toBe(live);
        expect(await page.evaluate("window.snapshotAudio"), name).toBe(count);

        await page.evaluate((save) => window.__liminalia!.system.loadSave!(JSON.parse(save) as SaveData), snapshot);
        await page.getByText("赤い印を見る", { exact: true }).click();
        await page.getByText("照合する", { exact: true }).click();
        await page.waitForFunction("document.querySelector('.message .text')?.textContent.includes('一致。')");
      } finally {
        await page.close();
      }
    }
  });
});
