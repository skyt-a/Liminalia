/**
 * node --import tsx packages/studio/dev/measure-session.mjs [rounds] [agents] [sweepDelayMs]
 * 使い捨ての長編を繰り返し編集する。引数 2 は同時実行するテスト用 ACP の数。
 * 引数 3 で保存後のスイープ応答だけを遅らせ、次の入力がそれを待たないことを確認できる。
 * 標本ごとの時間は ms、メモリは MiB。GC と検証処理は入力時間から除く。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fakeAcp, startStudio, startTask, waitStatus } from "../test/ai-e2e.ts";
import { makeShape } from "./shapes.ts";

const rounds = Number(process.argv[2] ?? 10);
const agents = Number(process.argv[3] ?? 0);
const sweepDelayMs = Number(process.argv[4] ?? 0);
assert(Number.isSafeInteger(sweepDelayMs) && sweepDelayMs >= 0);
assert(Number.isSafeInteger(rounds) && rounds > 0);
assert(Number.isInteger(agents) && agents >= 0 && agents <= 4);
const ids = Array.from({ length: agents }, (_, i) => "worker" + i);
let target;
const run = await startStudio({
  tag: "measure-session",
  agents: ids.map((id) => fakeAcp(id, id, "fake-acp-slow.mjs")),
  env: { LIMINALIA_FAKE_START_MS: "1200" },
  before(root) {
    target = makeShape("long", root);
  },
});

try {
  const { page, errors } = await run.open({
    init: () => {
      window.stats = { messages: 0, last: null };
      window.addEventListener("message", ({ data }) => {
        if (data?.type !== "liminalia:stage-shown") return;
        window.stats.messages++;
        window.stats.last = data.at;
      });
    },
  });
  const { file, editLine } = target;
  await page.waitForFunction(() => window.__liminaliaStudioApp?.debug.editor);
  await page.evaluate(([f, n]) => window.__liminaliaStudioApp.open(f, n), [file, editLine]);
  await page.waitForFunction(([f, n]) => window.stats.last?.file === f && window.stats.last.line === n, [file, editLine]);
  const frame = page.frames().find((f) => f.url().includes("studio=1"));
  assert(frame);
  await frame.waitForSelector(".message");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const duration = async (client) =>
    Object.fromEntries((await client.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value])).TaskDuration;
  let player;
  try {
    player = await page.context().newCDPSession(frame);
    await player.send("Performance.enable");
  } catch (err) {
    if (!String(err).includes("separate CDP session")) throw err;
  }
  const started = performance.now();
  const memory = async () => {
    const beforeGc = await cdp.send("Runtime.getHeapUsage");
    let playerMiB;
    if (player) {
      await player.send("HeapProfiler.collectGarbage");
      playerMiB = +((await player.send("Runtime.getHeapUsage")).usedSize / 2 ** 20).toFixed(2);
    }
    await cdp.send("HeapProfiler.collectGarbage");
    const { usedSize, backingStorageSize } = await cdp.send("Runtime.getHeapUsage");
    const { nodes, jsEventListeners } = await cdp.send("Memory.getDOMCounters");
    return {
      elapsedMs: Math.round(performance.now() - started),
      playerMiB,
      beforeGcMiB: +(beforeGc.usedSize / 2 ** 20).toFixed(2),
      heapMiB: +(usedSize / 2 ** 20).toFixed(2),
      externalMiB: +(backingStorageSize / 2 ** 20).toFixed(2),
      nodes,
      jsEventListeners,
    };
  };
  await wait(900);
  let draftRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/sweep/draft?")) draftRequests++;
  });
  if (sweepDelayMs) {
    await page.route("**/api/sweep?*", async (route) => {
      const response = await route.fetch();
      await wait(sweepDelayMs);
      await route.fulfill({ response });
    });
  }
  console.log(JSON.stringify({ rounds, agents, sweepDelayMs, start: await memory() }));
  const path = join(run.root, "scenario", file + ".lim");
  let expected = readFileSync(path, "utf8");
  const tasks = [];
  for (let round = 0; round < rounds; round++) {
    const insert = "あ".repeat(52) + String(round).padStart(8, "0");
    const lines = expected.split("\n");
    const replace = round ? 60 : 0;
    lines[editLine - 1] = lines[editLine - 1].slice(0, lines[editLine - 1].length - replace) + insert;
    expected = lines.join("\n");
    const before = await duration(cdp);
    const playerBefore = player ? await duration(player) : 0;
    const ai =
      agents && round === 0
        ? startTask(run, {
            prompt: "足す: テスト用の行。",
            agents: ids.map((id) => ({ id: "local:" + id, options: { approvals: "all" } })),
          })
        : Promise.resolve([]);
    const [made, sample] = await Promise.all([
      ai,
      page.evaluate(
        async ([line, text, replace]) => {
          const ed = window.__liminaliaStudioApp.debug.editor;
          const keys = [],
            frames = [];
          const initial = window.stats.messages;
          let last = performance.now();
          for (const ch of text) {
            const to = ed.state.doc.line(line).to;
            const pos = to - (keys.length === 0 ? replace : 0);
            const start = performance.now();
            ed.view.dispatch({ changes: { from: pos, to, insert: ch }, selection: { anchor: pos + 1 }, userEvent: "input.type" });
            ed.view.dom.getBoundingClientRect();
            keys.push(performance.now() - start);
            await new Promise((resolve) => requestAnimationFrame(resolve));
            const now = performance.now();
            frames.push(now - last);
            last = now;
          }
          const sample = (a) => {
            a.sort((x, y) => x - y);
            return [a[30], a[57], a.at(-1)].map((x) => +x.toFixed(2));
          };
          return {
            keyMs: sample(keys),
            frameMs: sample(frames),
            shown: window.stats.messages - initial,
            lastKey: performance.timeOrigin + last,
          };
        },
        [editLine, insert, replace],
      ).then(async ({ lastKey, ...input }) => {
        // 最初の 1 回も AI の起動完了を待たず、表示が確定した時刻を記録する。
        await frame.waitForFunction((text) => document.querySelector(".message")?.textContent.includes(text), insert, {
          timeout: 15000,
          polling: 16,
        });
        const settledMs = Math.round((await page.evaluate(() => performance.timeOrigin + performance.now())) - lastKey);
        const taskMs = Math.round(((await duration(cdp)) - before) * 1000);
        const playerTaskMs = player ? Math.round(((await duration(player)) - playerBefore) * 1000) : undefined;
        return { ...input, settledMs, taskMs, playerTaskMs };
      }),
    ]);
    await page.evaluate(() => window.__liminaliaStudioApp.flush());
    assert.equal(readFileSync(path, "utf8"), expected);
    tasks.push(...made);
    await wait(sweepDelayMs ? 75 : 450);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ round, ...sample, draftRequests, ...(await memory()) }));
  }
  if (sweepDelayMs) await page.unrouteAll({ behavior: "wait" });
  assert.equal(tasks.length, agents);
  await Promise.all(tasks.map((id) => waitStatus(run, id, "ready")));
  assert.equal(readFileSync(path, "utf8"), expected);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ saved: true, ready: tasks.length, end: await memory() }));
} finally {
  await run.close();
}
