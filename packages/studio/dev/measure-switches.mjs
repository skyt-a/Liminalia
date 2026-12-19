/**
 * node --import tsx packages/studio/dev/measure-switches.mjs [files] [passes]
 * 1,000 行の章を順番に表示する。編集中の DOM と、別プロセスのプレビューを個別に計測。
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startStudio } from "../test/ai-e2e.ts";

const files = Number(process.argv[2] ?? 40);
const passes = Number(process.argv[3] ?? 2);
assert(Number.isInteger(files) && files > 0 && files <= 300 && Number.isInteger(passes) && passes > 0);
const run = await startStudio({
  tag: "measure-chapters",
  before(root) {
    for (let i = 0; i < files; i++) {
      const name = "chapter" + i;
      const text = Array.from({ length: 1000 }, (_, j) => "　章" + i + "、" + j + "行目の本文です。").join("\n");
      writeFileSync(join(root, "scenario", name + ".lim"), text + "\n@stop\n");
    }
  },
});
try {
  const { page, errors } = await run.open();
  await page.waitForFunction(() => window.__liminaliaStudioApp?.debug.editor && window.__liminaliaStudioApp.debug.stageShown());
  const frame = page.frames().find((f) => f.url().includes("studio=1"));
  assert(frame);
  const host = await page.context().newCDPSession(page);
  let child;
  try {
    child = await page.context().newCDPSession(frame);
  } catch (e) {
    if (!String(e).includes("separate CDP session")) throw e;
  }
  async function sample(cdp) {
    await cdp.send("HeapProfiler.collectGarbage");
    const { usedSize } = await cdp.send("Runtime.getHeapUsage");
    return +(usedSize / 2 ** 20).toFixed(2);
  }
  const memory = async () =>
    child ? { editorMiB: await sample(host), playerMiB: await sample(child) } : { combinedMiB: await sample(host) };
  console.log(JSON.stringify({ files, passes, start: await memory() }));
  for (let pass = 0; pass < passes; pass++) {
    const batch = [];
    for (let i = 0; i < files; i++) {
      const file = "chapter" + i;
      const start = performance.now();
      await page.evaluate((file) => window.__liminaliaStudioApp.open(file, 501), file);
      await page.waitForFunction(
        (file) => {
          const at = window.__liminaliaStudioApp.debug.stageShown();
          return at?.file === file && at.line === 501;
        },
        file,
        { polling: 16 },
      );
      batch.push(Math.round(performance.now() - start));
      assert((await frame.locator(".message .text").first().textContent()).includes("章" + i + "、500行目"));
      if (batch.length === 10 || i === files - 1)
        console.log(JSON.stringify({ pass, opened: i + 1, ms: batch.splice(0), ...(await memory()) }));
    }
    assert.deepEqual(errors, []);
  }
} finally {
  await run.close();
}
