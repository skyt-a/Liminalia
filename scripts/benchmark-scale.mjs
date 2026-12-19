/**
 * Run from the root with "node scripts/benchmark-scale.mjs [case ...]".
 * Each case runs in a fresh process. Setup, explicit GC and output hashes are
 * outside the timed interval. Use --runs=N or --json for a machine-readable run.
 * --compare=baseline.json checks the same workloads and hashes. On a comparable machine
 * add --max-ratio=1.5 to fail if a median grows by more than 50% and at least 5 ms.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const sequence = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const mib = 1024 ** 2;
const round = (v) => Number(v.toFixed(2));
const median = (a) => [...a].sort((a, b) => a - b)[Math.floor(a.length / 2)];
const args = process.argv.slice(2);
const runs = Number(args.find((a) => a.startsWith("--runs="))?.split("=")[1] ?? 5);
assert(Number.isSafeInteger(runs) && runs > 0);
const cases = {
  async assets() {
    const { assetNameResolver } = await import("@liminalia/lang");
    const files = sequence(10000, (i) => "Voice_" + i + ".ogg");
    const lookups = files.map((f, i) => i % 10 === 0 ? f.toLowerCase() : f);
    return () => {
      const resolve = assetNameResolver(() => files);
      const paths = lookups.map((p) => resolve("voice", p));
      assert.equal(paths.at(-10), files.at(-10));
      return paths;
    };
  },
  async hints() {
    const { nearestAsset } = await import("@liminalia/lang");
    const files = sequence(3000, (i) => "room_" + i + "_evening.webp");
    const typos = sequence(100, (i) => "room_" + i * 29 + "_evning.webp");
    return () => typos.map((path) => nearestAsset(path, files));
  },
  async flow() {
    const { parse, buildStoryMap, buildFlow, createRegistry, CORE_COMMANDS } = await import("@liminalia/lang");
    const text = sequence(5000, (i) => "# part_" + i + "\nページ" + i + "。").join("\n");
    const script = parse(text, "book");
    const scripts = new Map([["book", script]]);
    const map = buildStoryMap({ scripts: new Map([["book", { script, text }]]), registry: createRegistry(CORE_COMMANDS), entry: "book", hooks: new Map(), data: () => null });
    assert.equal(map.nodes.length, 5000);
    return () => buildFlow(map, scripts);
  },
  async visits() {
    const { walk } = await import("@liminalia/runtime");
    const src = sequence(3000, (i) => "# chapter_" + i + "\n本文です。").join("\n");
    const programCache = new Map();
    return async () => {
      const run = await walk({ start: "book", loadSource: async () => src, runtime: { programCache, maxSteps: 100000 } });
      assert.equal(run.result.reason, "end");
      return run.walk.runtime.save();
    };
  },
  async variables() {
    const { walk } = await import("@liminalia/runtime");
    const src = sequence(3000, (i) => "@set game.x" + i + " = " + i).join("\n");
    const programCache = new Map();
    return async () => {
      const run = await walk({ start: "book", loadSource: async () => src, runtime: { programCache, maxSteps: 100000 } });
      assert.equal(run.walk.runtime.state.game.x2999, 2999);
      return run.walk.runtime.save();
    };
  },
  async sweep() {
    const { Sweeper } = await import("../packages/editor/src/sweep.ts");
    const src = sequence(180, (i) => "# s" + i + "\n@set game.n = " + i + "\n" + "本文です。\n".repeat(12)).join("");
    const source = { entry: "book", loadSource: async () => src, runtime: { programCache: new Map() } };
    return async () => new Sweeper(source).sweep("book");
  },
  async wire() {
    const { Sweeper, sweepRange } = await import("../packages/editor/src/sweep.ts");
    const { packSweep, unpackSweep } = await import("../packages/studio/src/sweep-wire.ts");
    const src = sequence(120, (i) => "# s" + i + "\n本文です。\n".repeat(20)).join("");
    const sweep = await new Sweeper({ entry: "book", loadSource: async () => src, runtime: {} }).sweep("book");
    const range = { from: 1600, to: 2400 };
    const part = sweepRange(sweep, range);
    assert.deepEqual(unpackSweep(packSweep(part)), part);
    const send = () => JSON.stringify(packSweep(sweepRange(sweep, range), true));
    send.verify = (encoded) => {
      const restored = unpackSweep(JSON.parse(encoded));
      assert.deepEqual(JSON.parse(JSON.stringify(restored)), JSON.parse(JSON.stringify(part)));
      return { output: restored, details: { bytes: Buffer.byteLength(encoded) } };
    };
    return send;
  },
  async lsp() {
    const { LimProject } = await import("../packages/vscode/src/model.ts");
    const { hover } = await import("../packages/vscode/src/features.ts");
    const { createRegistry, CORE_COMMANDS } = await import("@liminalia/lang");
    const text = "@set game.counter += 1\r\n".repeat(12000);
    const model = new LimProject({ registry: createRegistry(CORE_COMMANDS), speakers: [], cast: {}, files: new Map([["a", { text, uri: "file:///a.lim" }]]) });
    return () => sequence(60, (i) => hover(model, "a", { line: i * 197, character: 2 }));
  },
  async diagnostics() {
    const { LimProject } = await import("../packages/vscode/src/model.ts");
    const { createRegistry, CORE_COMMANDS } = await import("@liminalia/lang");
    const files = new Map(sequence(120, (i) => ["f" + i, { uri: "file:///f" + i + ".lim", text: sequence(40, (j) => "# s" + j + "\n@set game.counter += 1\n本文です。").join("\n") }]));
    const model = new LimProject({ registry: createRegistry(CORE_COMMANDS), speakers: [], cast: {}, files });
    return () => {
      const first = files.get("f0");
      files.set("f0", { ...first, text: first.text.endsWith("\n") ? first.text.trimEnd() : first.text + "\n" });
      return model.diagnostics();
    };
  },
  async studio(dir) {
    const { makeShape } = await import("../packages/studio/dev/shapes.ts");
    const { StudioWorkspace } = await import("../packages/studio/src/server/workspace.ts");
    const { loadProject } = await import("@liminalia/project");
    const info = makeShape("many", dir);
    const workspace = await StudioWorkspace.open(loadProject(dir));
    workspace.enableAssetListCache();
    const text = workspace.fileText(info.file).text + "\n本文を変更。";
    return () => workspace.checkText(info.file, text, "project");
  },
  async cast(dir) {
    const { makeShape } = await import("../packages/studio/dev/shapes.ts");
    const { casterServer } = await import("../packages/web/src/caster/server.ts");
    const { loadProject } = await import("@liminalia/project");
    makeShape("many", dir);
    let handle;
    casterServer(loadProject(dir), "/web", { noWriteBack: true }).configureServer({
      middlewares: { use(fn) { handle = fn; } },
    });
    const read = () => new Promise((resolve, reject) => {
      const request = { method: "GET", url: "/__liminalia/api/cast?compact=1", headers: { host: "localhost" } };
      const response = {
        setHeader() {},
        end(data) {
          if (this.statusCode === 200) resolve(data);
          else reject(new Error("cast HTTP " + this.statusCode));
        },
      };
      handle(request, response, () => reject(new Error("Missing cast endpoint")));
    });
    read.verify = (text) => {
      const { file, version, project } = JSON.parse(text);
      assert(file.speakers.length && version && project.screen);
      return { output: [file, version, project], details: { bytes: Buffer.byteLength(text) } };
    };
    return read;
  },
  async voices() {
    const { parse, updateVoiceLock } = await import("@liminalia/lang");
    const profiles = new Map(sequence(300, (i) => {
      const name = "book" + i;
      const text = [
        ...(i ? [] : ['@voice-auto 声 pattern="line_{n}.ogg"']),
        ...sequence(30, (n) => "声「" + i + "冊目の" + n + "行目です。」"),
        i < 299 ? "@jump book" + (i + 1) : "@stop",
      ].join("\n");
      return [name, parse(text, name, { speakers: ["声"] })];
    }));
    return () => {
      const r = updateVoiceLock(null, profiles, new Set(["声"]), undefined, { entry: "book0" });
      assert.equal(r.added, 9000);
      return r;
    };
  },
  async translation() {
    const { moveTranslationKeys } = await import("../packages/lang/src/line-ids.ts");
    const moves = sequence(10000, (i) => ({ from: "line-" + i, to: "new-" + i }));
    const file = { lines: Object.fromEntries(moves.map(({ from }) => [from, { text: "訳" + from }])) };
    return () => moveTranslationKeys(file, moves);
  },
  async routes() {
    const { findRoute } = await import("@liminalia/runtime");
    const text = sequence(7, (i) => "@choice\n- A" + i + " -> #s" + i + "\n- B" + i + " -> #s" + i + "\n@end\n# s" + i + "\n本文。").join("\n") + "\n" + "次のページ。\n".repeat(400);
    return async () => {
      const visited = [];
      const r = await findRoute({ start: "book", loadSource: async () => text, attempts: 64, reached(kind, at, w) {
        if (kind === "page" && at.line === 43) visited.push(w.choices.map((c) => c.picked));
        return false;
      } });
      assert.equal(visited.length, 64);
      return [r, visited];
    };
  },
  async prose() {
    const { importTwine } = await import("../packages/story-import/src/twine.ts");
    const src = ":: Start\n" + sequence(15000, i => "本文の" + i + "行目です。").join("\n\n");
    return () => importTwine(src);
  },
  async resources() {
    const { PerfMonitor } = await import("../packages/web/src/perf-watch.ts");
    globalThis.document = { getElementsByTagName: () => ({ length: 0 }) };
    let observer;
    globalThis.PerformanceObserver = class {
      constructor(cb) { observer = cb; }
      observe() {}
    };
    const rows = sequence(30000, (i) => ({ name: "http://game.test/assets/voice/" + i + ".ogg", duration: (i * 23) % 1000, transferSize: 1000 + i }));
    return () => {
      const m = new PerfMonitor();
      observer({ getEntries: () => rows });
      observer = undefined;
      const samples = sequence(20, () => m.snapshot());
      assert.equal(samples.at(-1).resources.audio.count, rows.length);
      // Retain the monitor through the heap measurement, without hashing implementation details.
      return { monitor: { m, toJSON: () => null }, samples: samples.map(({ resources, slowest }) => [resources, slowest]) };
    };
  },
  async audio() {
    const { AudioCache } = await import("../packages/web/src/audio-cache.ts");
    const clips = sequence(4000, (id) => ({ id, bytes: 1024 }));
    return async () => {
      let loads = 0;
      const cache = new AudioCache(8 * 1024, (v) => v.bytes);
      const get = (v) => cache.get(String(v.id), async () => { loads++; return v; });
      for (const v of clips) await get(v);
      assert.equal(await get(clips[0]), clips[0]);
      assert.equal(loads, clips.length);
      return [loads, cache.size, cache.has("1"), cache.has("0")];
    };
  },
  async state() {
    const { Runtime, HeadlessHost } = await import("@liminalia/runtime");
    const src = "# start\n" + "表示する本文です。\n".repeat(300);
    const variables = Object.fromEntries(sequence(2000, i => ["game.flag" + i, i]));
    const programCache = new Map();
    return async () => {
      const host = new HeadlessHost({ loadSource: async () => src });
      const rt = new Runtime(host, { variables, programCache });
      const result = await rt.start("book");
      assert.equal(rt.state.game.flag1999, 1999);
      return [result, rt.save(), host.trace.length];
    };
  },
  async vfs() {
    const { readdirSync, vfsPut, vfsReset } = await import("../packages/studio-mobile/src/shims/vfs.ts");
    vfsReset();
    const dirs = sequence(300, (i) => "/game/assets/voice/chapter" + i);
    for (const d of dirs) for (let i = 0; i < 64; i++) {
      vfsPut(d + "/" + i + ".ogg", { data: null, size: 2048, mtimeMs: 0, sha: null });
    }
    return () => dirs.map((dir) => readdirSync(dir));
  },
  async folder() {
    const { FolderWorkspace } = await import("../packages/studio-mobile/src/sw/folder.ts");
    const handles = sequence(12000, i => ["f" + i, { kind: "file", getFile: async () => {
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
      return { size: i, lastModified: i };
    } }]);
    let active = 0, peak = 0;
    const root = { async *[Symbol.asyncIterator]() { yield* handles; } };
    const folder = new FolderWorkspace(root, "bench");
    const scan = async () => {
      peak = 0;
      const found = await folder.walk(root, "", true);
      assert.equal(found.size, handles.length);
      return { sorted: [...found].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0), peak };
    };
    scan.verify = ({ sorted, peak }) => ({ output: sorted, details: { peakConcurrency: peak } });
    return scan;
  },
  async agents(dir) {
    const { TaskManager } = await import("../packages/agents/src/tasks.ts");
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const folder = join(dir, "tasks");
    mkdirSync(folder);
    for (let i = 0; i < 2500; i++) {
      const id = "t" + String(i).padStart(5, "0");
      const time = new Date(1_700_000_000_000 + i).toISOString();
      const task = { id, group: id, prompt: "表記の確認", agent: { id: "test", name: "test", protocol: "cli" }, created: time, updated: time,
        status: "adopted", capabilities: null, workcopy: null, events: [{ type: "message", text: "完了", done: true }], changes: [], gate: null };
      writeFileSync(join(folder, id + ".json"), JSON.stringify(task));
    }
    return async () => {
      const manager = new TaskManager({ root: dir, store: dir, title: "test", env: {}, changed() {} });
      const first = sequence(40, () => manager.list()[0].id);
      const ids = manager.list().map((t) => t.id);
      assert.equal(ids.length, 2500);
      await manager.closeAll();
      return [first, ids];
    };
  },
  async events() {
    const { phoneEvents } = await import("../packages/studio/src/server/phone-events.ts");
    const body = "確認中".repeat(20000);
    return () => {
      const stream = phoneEvents();
      const cursor = stream.cursor();
      for (let i = 0; i < 400; i++) stream.publish({ type: "agent-task", task: { id: "a", events: [{ type: "message", text: body + i }] } });
      assert.notEqual(cursor, stream.cursor());
      return { latest: stream.cursor().split(":")[1], keep: { stream, toJSON: () => null } };
    };
  },
  async alerts() {
    const { agentWatch } = await import("../packages/studio/src/client/model/agent-alerts.ts");
    const records = sequence(20000, i => ({ id: String(i), group: String(i), status: "adopted", events: [] }));
    return () => {
      const watch = agentWatch();
      watch.seed(records);
      return sequence(500, i => {
        watch.next({ ...records[i], status: "running" });
        const out = watch.next({ ...records[i], status: "ready" });
        assert.equal(out.length, 1);
        assert.equal(out[0].group, String(i));
        return out[0].group;
      });
    };
  },
  async threads() {
    const ui = await import("../packages/studio/src/client/model/agent-threads.ts");
    const records = sequence(3000, i => ({
      id: "t" + i, group: "g" + i, thread: "thread" + Math.floor(i / 2), status: "adopted", changes: [], events: [],
      agent: { id: "test", name: "test", protocol: "cli" }, created: String(10000 + i), updated: String(10000 + i),
    }));
    return () => {
      const index = ui.createThreadIndex?.() ?? ui.buildThreads;
      const tasks = [...records];
      let threads = index(tasks);
      for (let i = 0; i < 60; i++) {
        const updated = [...tasks];
        updated[0] = { ...records[0], status: "running", updated: String(20000 + i) };
        threads = index(updated);
      }
      assert.equal(threads.at(-1).updated, "20059");
      return threads.map(({ id, updated, turns }) => [id, updated, turns.map((t) => t.id)]);
    };
  },
  async ks(dir) {
    const { importTyrano } = await import("../packages/ks-import/src/import.ts");
    const { createRegistry, CORE_COMMANDS } = await import("@liminalia/lang");
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const source = join(dir, "src");
    const folder = join(source, "data/scenario/book");
    mkdirSync(folder, { recursive: true });
    for (let i = 0; i < 100; i++) {
      const text = sequence(150, n => "#声\n" + i + "冊目の" + n + "行目です。[p]").join("\n");
      writeFileSync(join(folder, "chapter" + i + ".ks"), text);
    }
    const options = { source, registry: createRegistry(CORE_COMMANDS), scenarioOut: join(dir, "scenario"), dataOut: join(dir, "data"),
      castOut: join(dir, "cast.json"), reportOut: join(dir, "report.md") };
    return async () => {
      const r = await importTyrano(options);
      assert.equal(r.files, 100);
      return [r.sourceMap, r.totals, r.manual];
    };
  },
  async imports() {
    const { convert } = await import("../packages/ks-import/src/convert.ts");
    const { importTwine } = await import("../packages/story-import/src/twine.ts");
    const ks = sequence(5000, (i) => "*s" + i + "\n本文です。[p]").join("\n");
    const twee = sequence(1500, (i) => ":: Passage" + i + "\n本文です。\n[[Passage" + ((i + 1) % 1500) + "]]").join("\n\n");
    return () => [convert(ks, "book.ks"), importTwine(twee)];
  },
};

function digest(result) {
  const string = JSON.stringify(result, (_, v) => v instanceof Map || v instanceof Set ? [...v] : v);
  return createHash("sha256").update(string).digest("hex").slice(0, 16);
}

async function runCase(name) {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-bench-"));
  try {
    const run = await cases[name](dir);
    const samples = [];
    let hash, details;
    for (let i = 0; i <= runs; i++) {
      // Release the preceding await reaction (and its result) before measuring retained heap.
      await setImmediate();
      global.gc();
      const initial = process.memoryUsage().heapUsed;
      const cpu = process.cpuUsage();
      const start = performance.now();
      let result = await run();
      const ms = performance.now() - start;
      const used = process.cpuUsage(cpu);
      global.gc();
      const live = process.memoryUsage().heapUsed - initial;
      const sample = { ms: round(ms), cpuMs: round((used.user + used.system) / 1000), heapMiB: round(live / mib) };
      const checked = run.verify?.(result);
      const actual = digest(checked ? checked.output : result);
      details = checked?.details;
      result = undefined;
      if (i) assert.equal(actual, hash, name + " output changed between runs");
      hash = actual;
      samples.push(sample);
    }
    const cold = samples.shift();
    const summary = Object.fromEntries(Object.keys(cold).map((key) => [key, median(samples.map((s) => s[key]))]));
    return { name, hash, details, cold, median: summary, peakRssMiB: round(process.resourceUsage().maxRSS / 1024), samples };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (args[0] === "--worker") {
  console.log(JSON.stringify(await runCase(args[1])));
} else {
  const path = args.find((a) => a.startsWith("--compare="))?.slice("--compare=".length);
  const baseline = path ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  const ratio = Number(args.find((a) => a.startsWith("--max-ratio="))?.slice("--max-ratio=".length) ?? Infinity);
  assert(ratio >= 1 && (!Number.isFinite(ratio) || baseline), "--max-ratio needs a baseline and a ratio >= 1");
  const names = args.filter((a) => !a.startsWith("--"));
  if (baseline && !names.length) names.push(...baseline.results.map((r) => r.name));
  const results = [];
  for (const name of names.length ? names : Object.keys(cases)) {
    if (!Object.hasOwn(cases, name)) throw new Error("Unknown case: " + name);
    const row = JSON.parse(execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", fileURLToPath(import.meta.url), "--worker", name, "--runs=" + runs], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
    if (baseline) {
      const prior = baseline.results.find((r) => r.name === name);
      assert(prior, name + " missing from baseline");
      assert.equal(row.hash, prior.hash, name + " output changed");
      row.deltaMs = round(row.median.ms - prior.median.ms);
      if (row.deltaMs >= 5 && row.median.ms > prior.median.ms * ratio) {
        console.error(name + " exceeded median budget (" + prior.median.ms + " -> " + row.median.ms + " ms)");
        process.exitCode = 1;
      }
    }
    results.push(row);
    if (!args.includes("--json")) console.log([name, row.median.ms + " ms", row.median.cpuMs + " CPU ms", row.median.heapMiB + " MiB live", row.peakRssMiB + " MiB RSS", row.hash].join("\t"));
  }
  if (args.includes("--json")) console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model, runs, results }, null, 2));
}
