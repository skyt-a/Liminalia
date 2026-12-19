/**
 * node packages/studio/dev/summarize-session.mjs run.jsonl [--max-growth-mib=12] [--max-p95-ms=150]
 * measure-session.mjs の記録を集計する。マシン・負荷に依存する上限は明示した時だけ検査する。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { "max-growth-mib": { type: "string" }, "max-p95-ms": { type: "string" } },
});
assert.equal(positionals.length, 1, "Expected a session JSONL file");
const [setup, ...rows] = readFileSync(positionals[0], "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
const result = rows.pop();
assert(Number.isSafeInteger(setup.rounds) && setup.rounds > 0 && rows.length === setup.rounds, "Incomplete round count");
assert(result.saved === true && result.ready === setup.agents, "Missing save or agent completion");
for (const [i, row] of rows.entries()) assert.equal(row.round, i, "Missing or duplicate round");

function stats(numbers) {
  assert(numbers.every(Number.isFinite), "Missing or invalid sample");
  numbers.sort((a, b) => a - b);
  const n = numbers.length;
  const median = (numbers[Math.floor((n - 1) / 2)] + numbers[Math.floor(n / 2)]) / 2;
  return { median: +median.toFixed(3), p95: numbers[Math.ceil(0.95 * n) - 1], max: numbers[n - 1] };
}

function summary(samples) {
  // 打鍵・フレーム間隔は各 60 文字の代表値を集計する。個々の打鍵全体の分位点ではない。
  const fields = ["settledMs", "shown", "taskMs", "heapMiB", "beforeGcMiB", "externalMiB", "nodes", "jsEventListeners"];
  if (setup.start.playerMiB !== undefined) fields.push("playerMiB", "playerTaskMs");
  return {
    keyMedianMs: stats(samples.map((r) => r.keyMs[0])),
    frameMedianMs: stats(samples.map((r) => r.frameMs[0])),
    ...Object.fromEntries(fields.map((key) => [key, stats(samples.map((r) => r[key]))])),
  };
}

const windows = [];
for (let i = 0; i < rows.length; i += 50) {
  const batch = rows.slice(i, i + 50);
  const medians = Object.fromEntries(Object.entries(summary(batch)).map(([k, v]) => [k, v.median]));
  windows.push({ from: i + 1, to: i + batch.length, ...medians });
}
const overall = summary(rows);
const width = Math.min(50, Math.floor(rows.length / 2));
const growthMiB = width
  ? +(summary(rows.slice(-width)).heapMiB.median - summary(rows.slice(0, width)).heapMiB.median).toFixed(3)
  : null;
console.log(JSON.stringify({ ...setup, ...result, draftRequests: rows.at(-1).draftRequests, overall, windows, growthWindow: width, growthMiB }, null, 2));

function check(option, actual) {
  if (values[option] === undefined) return;
  const limit = Number(values[option]);
  assert(values[option].trim() && Number.isFinite(limit) && limit >= 0, "Invalid --" + option);
  assert(actual !== null && actual <= limit, option + " exceeded or unavailable: " + actual + " (limit " + limit + ")");
}
check("max-growth-mib", growthMiB);
check("max-p95-ms", overall.settledMs.p95);
