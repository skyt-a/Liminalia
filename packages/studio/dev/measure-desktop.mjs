/**
 * Studio の組み立て済み macOS arm64 版の実測。リポジトリのルートから実行する。
 * node --import tsx packages/studio/dev/measure-desktop.mjs long 3
 * node --import tsx packages/studio/dev/measure-desktop.mjs many 1 many
 * node --import tsx packages/studio/dev/measure-desktop.mjs long 1 idle
 * 一時プロファイルと生成作品だけで起動する。出力は JSON Lines、時間は ms、メモリは MiB。
 */
import { tmpdir } from "node:os";
import { makeShape } from "./shapes.ts";
import { _electron } from "playwright-core";
import { appEnv } from "../../studio-desktop/scripts/app-env.ts";
import { withAcceptedTerms } from "../../studio-desktop/src/shared/terms.ts";
import fs from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const [shape = "long", times = "2", mode = "basic"] = process.argv.slice(2);
assert(["long", "many"].includes(shape) && ["basic", "idle", shape].includes(mode));
assert(Number.isInteger(+times) && +times > 0);
assert(process.platform === "darwin" && process.arch === "arm64");
const root = fs.mkdtempSync(join(tmpdir(), "electron-studio-")),
  dir = join(root, "project"),
  user = join(root, "data");
try {
  const info = makeShape(shape, dir);
  const version = JSON.parse(fs.readFileSync("packages/studio-desktop/package.json")).version;
  const binary = resolve("packages/studio-desktop/out/" + version + "/mac-arm64/Liminalia Studio.app/Contents/MacOS/Liminalia Studio");
  assert(fs.existsSync(binary), "Run studio:package for mac arm64 first");
  const env = appEnv({
    LIMINALIA_STUDIO_USER_DATA: user,
    LIMINALIA_STUDIO_MUTE: "1",
    LIMINALIA_STUDIO_BACKGROUND_CHECK: "1",
    LIMINALIA_LANG: "ja",
  });
  fs.mkdirSync(user);
  fs.writeFileSync(join(user, "language.json"), '{"language":"ja"}\n');
  fs.writeFileSync(join(user, "terms.json"), JSON.stringify(withAcceptedTerms(undefined, new Date())));
  const rssByPid = () =>
    new Map(
      execFileSync("ps", ["-axo", "pid=,rss="], { encoding: "utf8" })
        .trim()
        .split("\n")
        .map((l) => l.trim().split(/\s+/).map(Number)),
    );
  const round = (n) => +n.toFixed(1);
  for (let run = 0; run < +times; run++) {
    const start = performance.now(),
      now = () => Math.round(performance.now() - start);
    const app = await _electron.launch({ executablePath: binary, args: ["--mute-audio", dir], env, timeout: 60000 });
    const launched = now(),
      errors = [];
    try {
      let p;
      for (let i = 0; i < 1500 && !p; i++) {
        p = app.windows().find((page) => page.url().includes("/__liminalia/studio"));
        if (!p) await wait(40);
      }
      if (!p) throw Error("Studio window missing " + app.windows().map((p) => new URL(p.url()).pathname.split("/").at(-1)));
      const navigated = now();
      p.setDefaultTimeout(60000);
      p.on("pageerror", (e) => errors.push(e.message.slice(0, 150)));
      await p.waitForFunction(() => !!window.__liminaliaStudioApp?.debug.editor, undefined, { polling: 30 });
      const ready = now();
      const cdp = await p.context().newCDPSession(p);
      const { usage, entries } = await p.evaluate(() => {
        const entries = performance.getEntriesByType("resource");
        return {
          usage: {
            resources: entries.length,
            js: entries.filter((e) => e.initiatorType === "script").length,
            bytes: entries.reduce((s, e) => s + e.transferSize, 0),
            navigation: Math.round(performance.now()),
          },
          entries: entries
            .sort((a, b) => b.duration - a.duration)
            .slice(0, 6)
            .map((e) => [new URL(e.name).pathname.split("/").at(-1), Math.round(e.duration)]),
        };
      });
      const snapshot = async () => {
        await cdp.send("HeapProfiler.collectGarbage");
        const { usedSize, backingStorageSize } = await cdp.send("Runtime.getHeapUsage"),
          { nodes, jsEventListeners } = await cdp.send("Memory.getDOMCounters");
        const stats = await app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type })));
        const mem = rssByPid(),
          rss = {};
        for (const m of stats) rss[m.type] = round((rss[m.type] ?? 0) + (mem.get(m.pid) ?? 0) / 1024);
        const ui = await p.evaluate(() => ({
          dom: document.querySelectorAll("*").length,
          active: document.querySelector(".cm-content") !== null,
        }));
        return { heap: round(usedSize / 2 ** 20), arrays: round(backingStorageSize / 2 ** 20), nodes, jsEventListeners, rss, ...ui };
      };
      await p.evaluate(() => {
        window.metrics = [];
        window.addEventListener("message", (e) => {
          if (e.data?.type === "liminalia:stage-shown") window.metrics.push([e.data.at, performance.now()]);
        });
        localStorage.setItem("liminalia.studio.tourDone", "1");
      });
      async function open(file, line) {
        const t = now();
        await p.evaluate(
          async ([file, line]) => {
            window.metrics.length = 0;
            await window.__liminaliaStudioApp.open(file, line);
          },
          [file, line],
        );
        const editor = now() - t;
        await p.waitForFunction(([f, l]) => window.metrics.some(([a]) => a?.file === f && Math.abs(a?.line - l) < 3), [file, line], {
          polling: 16,
          timeout: 30000,
        });
        return { editor, preview: now() - t };
      }
      const first = await open(info.file, info.editLine);
      const bundles = await p.evaluate(() => ({
        editor: document.scripts.length,
        bundle: [...document.scripts].some((s) => s.src.includes("/studio/ui/")),
        origin: document.querySelector("meta[name*=origin]")?.content,
      }));
      const frame = p.frames().find((f) => f.url().includes("studio=1"));
      if (frame) bundles.preview = await frame.evaluate(() => [...document.scripts].some((s) => s.src.includes("/liminalia-preview/")));

      await wait(1200);
      const mem = await snapshot();
      console.log(JSON.stringify({ shape, run, launched, navigated, ready, first, bundles, usage, entries, mem, errors }));
      if (mode === "idle") {
        assert(frame);
        // 一時ウィンドウにだけフォーカス遷移を通知する。実際の作業ウィンドウを切り替えずに
        // GPU プロセスの累積 CPU 秒を測る。単一コアを使い切ると 100 になる。
        const gpu = () => app.evaluate(({ app }) => {
          const process = app.getAppMetrics().find((m) => m.type === "GPU");
          return { pid: process?.pid, seconds: process?.cpu.cumulativeCPUUsage };
        });
        for (const foreground of [true, false, true]) {
          await p.evaluate((active) => {
            Object.defineProperty(document, "hasFocus", { configurable: true, value: () => active });
            window.dispatchEvent(new FocusEvent(active ? "focus" : "blur"));
          }, foreground);
          await wait(500);
          const glyph = await frame.locator(".message .glyph").first().evaluate((el) => getComputedStyle(el).animationPlayState);
          const start = await gpu();
          const at = performance.now();
          await wait(4000);
          const end = await gpu();
          const ms = performance.now() - at;
          assert(start.pid && start.pid === end.pid && Number.isFinite(end.seconds - start.seconds));
          console.log(JSON.stringify({ foreground, glyph, durationMs: round(ms), gpuProcessCpuPct: round(100000 * (end.seconds - start.seconds) / ms) }));
        }
      } else if (mode === "many") {
        const samples = [];
        for (let i = 1; i <= 60; i++) {
          const name = "part" + String(Math.floor(i / 30)).padStart(2, "0") + "/ch" + String(i).padStart(3, "0");
          const result = await open(name, 4);
          samples.push(result);
          if (i % 10 === 0) console.log(JSON.stringify({ i, mem: await snapshot(), samples: samples.splice(0), errors }));
        }
      } else if (mode === "long") {
        const samples = [];
        for (let i = 0; i < 3; i++) {
          for (const n of [info.editLine + 1, 1300, 6000, 2000, 7500, info.editLine]) {
            const line = await p.evaluate((n) => {
              const doc = window.__liminaliaStudioApp.debug.editor.state.doc;
              while (n < doc.lines && !doc.line(n).text.startsWith("　")) n++;
              return n;
            }, n);
            const t = now();
            await p.evaluate((line) => {
              window.metrics.length = 0;
              window.__liminaliaStudioApp.debug.editor.gotoLine(line);
            }, line);
            await p.waitForFunction((line) => window.metrics.some(([a]) => a?.line === line), line, { polling: 16, timeout: 12000 });
            samples.push([line, now() - t]);
          }
          console.log(JSON.stringify({ i, mem: await snapshot(), samples: samples.splice(0), errors }));
        }
      }
      if (errors.length) throw Error(errors.join());
    } finally {
      await app.close();
    }
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
