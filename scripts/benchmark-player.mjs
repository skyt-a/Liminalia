/** 実行: node --import tsx scripts/benchmark-player.mjs。ビルド出力版と Studio プレビュー版の両プレイヤーで、同一入力から次のクリック待機までの応答時間を計測する。 */
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { preview } from "vite";
import { createState } from "../packages/runtime/src/index.ts";
import { browsers, startProject } from "../packages/web/test/e2e/harness.ts";

const pages = 100;
const records = 12000;
const source = [
  "{speed 0ms 準備}",
  "@if temp.records",
  "@set game.count = len(unique(temp.records))",
  "@set temp.records = null",
  "@else",
  ...Array.from({ length: pages }, (_, i) => `{speed 0ms ${i + 1}ページの本文。}{noclick}`),
  "@end",
  "{speed 0ms 完了}{speed 0ms {= game.count}}",
  "@stop",
].join("\n");
const project = await startProject({ scenario: { bench: source }, config: { entry: "bench" } });
let server;
let clients = [];
try {
  execFileSync(process.execPath, ["packages/cli/bin/lim.mjs", "build", project.dir, "browser", "--no-verify"], { stdio: "pipe" });
  const dist = join(project.dir, "dist/browser");
  const folder = readdirSync(dist, { withFileTypes: true }).find((item) => item.isDirectory()).name;
  server = await preview({ root: join(dist, folder), configFile: false, build: { outDir: "." }, preview: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  clients = await browsers();
  const browser = clients[0].browser;
  for (const [mode, url] of [["書き出し", server.resolvedUrls.local[0] + "?start=bench&autostart=1"], ["プレビュー", project.url + "?studio=1"]]) {
    for (const workload of ["pages", "unique", "state"]) {
      const data = workload === "unique";
      const heaps = [];
      const times = [];
      for (let run = 0; run < 4; run++) {
        const page = await browser.newPage();
        try {
          await page.goto(url);
          await page.waitForFunction(() => !!window.__liminalia?.system);
          if (mode === "プレビュー") {
            await page.evaluate((save) => new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error("プレビューの開始がタイムアウトしました")), 30000);
              const shown = (e) => {
                if (e.data?.type !== "liminalia:stage-shown") return;
                clearTimeout(timer);
                window.removeEventListener("message", shown);
                resolve();
              };
              window.addEventListener("message", shown);
              window.postMessage({ type: "liminalia:stage-show", save }, location.origin);
            }), createState("bench"));
          }
          await page.waitForFunction(() => window.__liminalia.host.waiting);
          const devtools = await page.context().newCDPSession(page);
          const heap = async () => {
            await devtools.send("HeapProfiler.collectGarbage");
            return (await devtools.send("Runtime.getHeapUsage")).usedSize;
          };
          if (workload === "state") await page.evaluate(() => {
            window.__liminalia.system.runtime.setVariable("game.inventory", Array.from({ length: 2000 }, (_, i) => ({ id: i, count: 1 })));
          });
          const before = await heap();
          const result = await page.evaluate(({ data, records }) => {
            const { host, system } = window.__liminalia;
            if (data) {
              const rows = Array.from({ length: records }, (_, i) => ({ id: i % (records - 100), kind: "item" }));
              system.runtime.setVariable("temp.records", rows);
            }
            return new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error("次のクリック待ちに着きませんでした")), 30000);
              const off = system.onStatusChange((status) => {
                if (!status.waiting || !document.querySelector(".message .text")?.textContent.includes("完了")) return;
                const ms = performance.now() - start;
                clearTimeout(timer);
                off();
                resolve({ ms, pages: system.pages, count: system.runtime.state.game.count });
              });
              const start = performance.now();
              host.advance();
            });
          }, { data, records });
          if (result.pages !== (data ? 2 : pages + 2) || result.count !== (data ? records - 100 : undefined)) throw new Error(JSON.stringify(result));
          const after = await heap();
          if (workload === "state" && !await page.evaluate(() => window.__liminalia.system.runtime.save().game.inventory[1999].id === 1999)) throw new Error("所持品の値が違います");
          if (run) {
            times.push(result.ms);
            heaps.push((after - before) / 1048576);
          }
        } finally {
          await page.close();
        }
      }
      const label = data ? "辞書 " + records + " 件の重複除去" : "本文 " + pages + " ページ" + (workload === "state" ? "（所持品 2,000 件）" : "");
      console.log(`${mode} ${label}: ${times.sort((a, b) => a - b)[1].toFixed(2)} ms, heap ${heaps.sort((a, b) => a - b)[1].toFixed(2)} MiB`);
    }
  }
} finally {
  for (const { browser } of clients) await browser.close();
  await server?.close();
  await project.close();
}
