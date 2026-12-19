/** node --import tsx scripts/benchmark-cli.mjs [--runs=N] [case ...] */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeShape } from "../packages/studio/dev/shapes.ts";

const args = process.argv.slice(2);
const runs = Number(args.find((v) => v.startsWith("--runs="))?.slice(7) ?? 5);
assert(Number.isSafeInteger(runs) && runs > 0);
const dir = mkdtempSync(join(tmpdir(), "liminalia-cli-bench-"));
const many = join(dir, "many");
const large = join(dir, "book");
const sample = join(dir, "sample");
const commands = {
  help: ["--help"],
  en: ["check", "--help", "--lang", "en"],
  check: ["check", sample, "--json"],
  many: ["check", many, "--json"],
  stats: ["stats", many, "--json"],
  coverage: ["coverage", large, "--runs", "4", "--route-runs", "4", "--json"],
};
const selected = args.filter((v) => !v.startsWith("--"));
const cases = selected.length ? selected : Object.keys(commands);
const round = (v) => Number(v.toFixed(2));
// Report the child process's CPU time and peak RSS on fd 3. Leave stdout untouched.
const probe = "data:text/javascript," + encodeURIComponent(
  "import {writeSync} from 'node:fs'; process.on('exit', () => writeSync(3, JSON.stringify(process.resourceUsage())))",
);

try {
  if (cases.includes("many") || cases.includes("stats")) makeShape("many", many);
  if (cases.includes("check")) cpSync("templates/default", sample, { recursive: true });
  if (cases.includes("coverage")) {
    cpSync("templates/default", large, { recursive: true });
    writeFileSync(join(large, "scenario/start.lim"), "# start\n" + "これは本文です。\n".repeat(40000) + "@stop\n");
  }
  const results = [];
  for (const name of cases) {
    assert(Object.hasOwn(commands, name), name);
    const samples = [];
    let hash;
    for (let i = 0; i <= runs; i++) {
      const started = performance.now();
      const child = spawnSync(process.execPath, ["--import", probe, "packages/cli/bin/lim.mjs", ...commands[name]], {
        stdio: ["ignore", "pipe", "pipe", "pipe"], env: { ...process.env, LIMINALIA_LANG: "ja" }, maxBuffer: 32 * 1024 ** 2,
      });
      const ms = performance.now() - started;
      if (child.error) throw child.error;
      assert.equal(child.status, name === "many" ? 1 : 0, child.stderr.toString());
      const usage = JSON.parse(child.output[3].toString());
      const digest = createHash("sha256").update(child.stdout).digest("hex").slice(0, 16);
      if (i) assert.equal(digest, hash, name + " output changed");
      hash = digest;
      samples.push({ ms: round(ms), cpuMs: round((usage.userCPUTime + usage.systemCPUTime) / 1000), peakRssMiB: round(usage.maxRSS / 1024) });
    }
    const first = samples.shift();
    const median = Object.fromEntries(Object.keys(first).map((key) => [key, samples.map((s) => s[key]).sort((a, b) => a - b)[Math.floor(runs / 2)]]));
    results.push({ name, hash, first, median, samples });
  }
  console.log(JSON.stringify({ node: process.version, runs, results }, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
