import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

function summarize(rounds: number[], ...options: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "studio-metrics-"));
  try {
    const log = join(dir, "session.jsonl");
    const records = [
      { rounds: 4, agents: 1, start: {} },
      ...rounds.map((round) => ({
        round, keyMs: [1, 2, 3], frameMs: [16, 17, 18], settledMs: round + 1, shown: 10, taskMs: 100,
        heapMiB: 40 + round, beforeGcMiB: 90, externalMiB: 20, nodes: 1000, jsEventListeners: 100, draftRequests: 0,
      })),
      { saved: true, ready: 1, end: {} },
    ];
    writeFileSync(log, records.map((row) => JSON.stringify(row)).join("\n"));
    return spawnSync(process.execPath, [join(import.meta.dirname, "../dev/summarize-session.mjs"), log, ...options], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("保存試験の前半と後半を重複なく比較し、明示した上限を超えたら失敗する", () => {
  const rounds = [0, 1, 2, 3];
  const result = summarize(rounds, "--max-growth-mib=2", "--max-p95-ms=4");
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ growthMiB: 2, growthWindow: 2, overall: { settledMs: { median: 2.5, p95: 4 } } });
  expect(summarize(rounds, "--max-growth-mib=1").status).toBe(1);
  expect(summarize(rounds, "--max-p95-ms=3").status).toBe(1);
});

it("中断した試験と途中の記録が重複した試験を正常な測定値として採用しない", () => {
  expect(summarize([0, 1, 2]).status).toBe(1);
  expect(summarize([0, 1, 1, 3]).status).toBe(1);
});
