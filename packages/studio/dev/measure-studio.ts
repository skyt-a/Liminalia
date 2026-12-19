/**
 * Studio 画面のパフォーマンスを複数の規模・形状のプロジェクトで計測する開発用スクリプト（元プロジェクトへの書き込みは行わない）。
 *   npx tsx packages/studio/dev/measure-studio.ts [--out 結果.json] [--project <プロジェクト> --file <ファイル> [--edit <行>] [--reach-file <ファイル> --unreachable <行>]] [shape…]
 * shape は dev/shapes.ts の long / many / branchy / history（省略時は全種類）。--project 指定時は対象プロジェクトも一時フォルダへコピーして計測する。
 *
 * 計測項目（ミリ秒）:
 * - startup / editorReady: CLI 起動から URL 通知、画面遷移からエディタ表示まで
 * - sweep / sweepWarm: 対象ファイルの到達状態（GET /sweep、実際のクライアントと同じ圧縮形式）の初回と再取得
 * - reach / saveDuringReach: 未到達行のルート探索（GET /sweep/reach）と、探索開始 300ms 後に送信した保存（PUT /file）の応答時間
 * - codeEdit: コード表示で本文行に1文字入力した際の処理時間（5回の中央値）
 * - toc: 全ファイル展開状態のシーン一覧で並び順を切り替えた際の再描画時間
 * - variables / check / assets: 各ビューを開いた際のメインスレッドブロック時間（Long Task の合計。…Ready は一覧表示完了時間、…Rows は描画行数）
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { STUDIO_API, STUDIO_PAGE } from "../src/protocol.ts";
import { makeShape, SHAPES, type Shape, type ShapeInfo } from "./shapes.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const v = args[i + 1] ?? null;
  args.splice(i, 2);
  return v;
};
const out = opt("--out");
const extra = opt("--project");
const extraFile = opt("--file");
const extraUnreachable = opt("--unreachable");
const extraEdit = opt("--edit");
const extraReachFile = opt("--reach-file");
const shapes = (args.length > 0 ? args : [...SHAPES]) as Shape[];
if (shapes.some((s) => !SHAPES.includes(s))) throw new Error(`shape: ${SHAPES.join(", ")}`);
const lim = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");
const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
const results: Record<string, Record<string, number | string | null>> = {};

try {
  for (const target of [...shapes, ...(extra ? ["project"] as const : [])]) {
    const dir = mkdtempSync(join(tmpdir(), `liminalia-measure-${target}-`));
    try {
      if (target === "project") {
        const root = resolve(extra!);
        // 入力・保存の計測でコピー元を編集しない。外を指すリンクも引き継がない。
        cpSync(root, dir, { recursive: true, filter: (path) => {
          if ([".git", ".liminalia", "dist", "node_modules"].includes(relative(root, path))) return false;
          if (lstatSync(path).isSymbolicLink()) throw new Error(`リンクを含む作品は計測できません: ${path}`);
          return true;
        } });
      }
      const info: ShapeInfo = target === "project" ? { file: extraFile ?? "", editLine: extraEdit ? Number(extraEdit) : 0, unreachable: extraUnreachable ? Number(extraUnreachable) : null, ...(extraReachFile ? { reachFile: extraReachFile } : {}) } : makeShape(target, dir);
      results[target] = await run(dir, info);
      console.log(target, JSON.stringify(results[target]));
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
} finally {
  await browser.close();
}
if (out) writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);

async function run(dir: string, info: ShapeInfo) {
  const start = performance.now();
  const server = spawn(process.execPath, [lim, "studio", dir, "--port", "0"], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, LIMINALIA_LANG: "ja", LIMINALIA_EXIT_WITH_PARENT: "1" } });
  const closed = once(server, "close");
  try {
    const base = await new Promise<string>((done, reject) => {
      const timer = setTimeout(() => reject(new Error("lim studio が起動しません")), 60_000);
      server.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`lim studio exited: ${code}`));
      });
      let text = "";
      let found = false;
      server.stdout.on("data", (chunk: Buffer) => {
        if (found) return;
        text += chunk.toString();
        const url = /^Studio: (\S+)\r?\n/m.exec(text)?.[1];
        if (url) {
          found = true;
          text = "";
          clearTimeout(timer);
          done(new URL(url).origin);
        }
      });
    });
    const startup = Math.round(performance.now() - start);
    return { startup, ...await measure(base, info) };
  } finally {
    server.kill();
    await closed;
  }
}

/** 開発サーバー再起動の合間に keep-alive 接続が切断されている場合があるため、失敗時は1回だけリトライする。 */
async function fetch(url: string, init?: RequestInit): Promise<Response> {
  const response = await globalThis.fetch(url, init).catch((error) => {
    if (init?.method && init.method !== "GET") throw error;
    return globalThis.fetch(url, init);
  });
  if (!response.ok) throw new Error(`${url} HTTP ${response.status}`);
  return response;
}

async function measure(base: string, info: ShapeInfo): Promise<Record<string, number | string | null>> {
  const api = `${base}${STUDIO_API}`;
  const r: Record<string, number | string | null> = {};
  const project = (await (await fetch(`${api}/project`)).json()) as { files: { file: string }[] };
  const file = info.file || project.files[0]!.file;
  r.file = file;
  r.files = project.files.length;

  for (const key of ["sweep", "sweepWarm"]) {
    const t = performance.now();
    const body = await (await fetch(`${api}/sweep?file=${encodeURIComponent(file)}&from=1&to=200&compact=1&delta=1`)).arrayBuffer();
    r[key] = Math.round(performance.now() - t);
    r.sweepBytes = body.byteLength;
  }

  if (info.unreachable !== null) {
    // 未到達行のルート探索を実行している最中に別ファイルの保存リクエストを送る
    const reachFile = info.reachFile ?? file;
    const other = project.files.find((f) => f.file !== reachFile)!.file;
    const text = (await (await fetch(`${api}/file?file=${encodeURIComponent(other)}`)).json()) as { text: string; hash: string };
    const t = performance.now();
    const reach = fetch(`${api}/sweep/reach?file=${encodeURIComponent(reachFile)}&line=${info.unreachable}&from=1&to=50`).then((x) => x.json()).then((x: { reason?: string }) => ({ ms: performance.now() - t, reason: x.reason ?? "reached" }));
    await new Promise((res) => setTimeout(res, 300));
    const s0 = performance.now();
    await (await fetch(`${api}/file`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file: other, text: text.text, baseHash: text.hash, check: false }) })).json();
    r.saveDuringReach = Math.round(performance.now() - s0);
    const done = await reach;
    r.reach = Math.round(done.ms);
    r.reachResult = done.reason;
  }

  const page = await browser.newPage({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
  const files = project.files.map((f) => f.file);
  await page.addInitScript(
    ([files]) => {
      localStorage.setItem("liminalia.studio.tourDone", "1");
      localStorage.setItem("liminalia.studio.tocOpen", JSON.stringify(files));
    },
    [files] as const,
  );
  const navigation = performance.now();
  await page.goto(`${base}${STUDIO_PAGE}`);
  await page.waitForFunction("!!window.__liminaliaStudioApp?.debug.editor");
  r.editorReady = Math.round(performance.now() - navigation);
  const app = <T>(code: string) => page.evaluate(`(async () => { const s = window.__liminaliaStudioApp; const ed = s.debug.editor; ${code} })()`) as Promise<T>;
  await app(`await s.open(${JSON.stringify(file)}, 1)`);
  await page.waitForTimeout(2500);
  await installBusy(page);

  if (info.editLine > 0) {
    // コードエディタ上で1文字追加入力する
    const codeEdits: number[] = [];
    for (let i = 0; i < 5; i++) {
      codeEdits.push(await app<number>(`const line = ed.view.state.doc.line(${info.editLine}); const t = performance.now(); ed.view.dispatch({ changes: { from: line.to, insert: "あ" } }); return performance.now() - t`));
      await page.waitForTimeout(400);
    }
    r.codeEdit = Number(codeEdits.sort((a, b) => a - b)[2]!.toFixed(2));
    await page.waitForTimeout(800);
  }

  if (await page.locator(".desk.toc-closed").count()) await page.locator(".script-tools .panel-toggles button").first().click();
  r.toc = await busy(page, async () => {
    await page.locator(".toc-order button[aria-pressed=false]").first().click();
  });
  // 各ビューを開いて一覧行が描画されるまでの所要時間と、その間のメインスレッドブロック時間を計測する
  for (const [name, id, row] of [["variables", "variables", ".vars-row:not(.vars-head)"], ["check", "check", ".check-problems > li"], ["assets", "assets", ".asset-tile"]] as const) {
    const t0 = Date.now();
    r[name] = await busy(page, async () => {
      await app(`s.setSurface(${JSON.stringify(id)})`);
      const empty = id === "check" ? ", .view-surface[data-view=check] .check-empty" : "";
      await page.waitForSelector(row + empty, { timeout: 20000 });
      r[`${name}Ready`] = await page.locator(row).count() ? Date.now() - t0 : null;
    }, 1500);
    r[`${name}Rows`] = await page.locator(row).count();
  }
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("HeapProfiler.collectGarbage");
  r.heapMiB = Math.round((await devtools.send("Runtime.getHeapUsage")).usedSize / 1048576);
  r.domNodes = (await devtools.send("Memory.getDOMCounters")).nodes;
  await page.close();
  return r;
}

/** 50ms を超える Long Task の記録を開始する。 */
async function installBusy(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __longTasks: { start: number; duration: number }[] };
    w.__longTasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__longTasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: false });
  });
}

/** action 実行後 wait ミリ秒間に発生したメインスレッドブロック時間（Long Task の duration 合計）を返す。 */
async function busy(page: Page, action: () => Promise<unknown>, wait = 2000): Promise<number> {
  const t0 = await page.evaluate(() => performance.now());
  await action();
  await page.waitForTimeout(wait);
  return page.evaluate((t0) => Math.round((window as unknown as { __longTasks: { start: number; duration: number }[] }).__longTasks.filter((x) => x.start >= t0).reduce((s, x) => s + x.duration, 0)), t0);
}
