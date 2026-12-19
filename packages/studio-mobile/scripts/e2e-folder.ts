/**
 * デスクトップブラウザで「フォルダを開く」フローを E2E 検証するスクリプト。
 * OS のフォルダ選択ダイアログは自動操作できないため、showDirectoryPicker をブラウザ内の OPFS（同一の FileSystemDirectoryHandle API）に差し替える（OS 権限プロンプト自体は対象外）。
 * Service Worker からディレクトリハンドルへアクセスすると headless shell がクラッシュするため、LIMINALIA_CHROME で通常の Chrome バイナリを指定する。
 *   旧版 Service Worker からの更新も検証する場合は LIMINALIA_TEST_WORKER_UPDATE=1 を指定する。
 *   4 GiB 超の ZIP64 ストリーミング出力も検証する場合は LIMINALIA_TEST_ZIP64=1 を指定する。
 *   npx tsx packages/studio-mobile/scripts/build.ts
 *   LIMINALIA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npx tsx packages/studio-mobile/scripts/e2e-folder.ts [スクリーンショット保存先]
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { BlobReader, ZipReader, Uint8ArrayWriter } from "@zip.js/zip.js";
import { chromium } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { serve } from "./serve.ts";
import { serveFolder } from "../../cli/src/serve-folder.ts";
import { LARGE_EXPORT_BYTES } from "../src/protocol.ts";

const shots = resolve(process.argv[2] ?? join(import.meta.dirname, "../dist-shots"));
mkdirSync(shots, { recursive: true });
const template = resolve(import.meta.dirname, "../../../templates/default");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
const files = walk(template).map((f) => ({ path: relative(template, f), data: readFileSync(f).toString("base64") }));
const fontPackage = "node_modules/@fontsource/jetbrains-mono";
const fontFiles = ["files/jetbrains-mono-latin-400-normal.woff2", "files/jetbrains-mono-latin-400-normal.woff", "LICENSE"];
for (const path of ["latin-400.css", ...fontFiles]) {
  files.push({ path: `${fontPackage}/${path}`, data: readFileSync(resolve(import.meta.dirname, "../../..", fontPackage, path)).toString("base64") });
}
const port = 4197;
// Install a worker with the earlier export API, while the tab already has the current UI.
const workerFile = resolve(import.meta.dirname, "../dist/sw.js");
const worker = readFileSync(workerFile, "utf8");
const olderWorker = worker.replace('"GET /export"', '"GET /old-export"')
  .replace(/liminalia-mobile-[a-f0-9]{12}/, "liminalia-mobile-previous-test");
if (!olderWorker.includes('"GET /old-export"')) throw new Error("Could not create the old-worker fixture");
const checkWorkerUpdate = process.env.LIMINALIA_TEST_WORKER_UPDATE === "1";
let useOlderWorker = checkWorkerUpdate;
const server = await serve(port, (path) => path === workerFile && useOlderWorker ? olderWorker : undefined);
const browser = await chromium.launch({ executablePath: process.env.LIMINALIA_CHROME ?? findChromium() ?? undefined, ...(process.env.LIMINALIA_CHROME ? { headless: true, args: ["--headless=new", "--mute-audio"] } : { args: ["--mute-audio"] }) });
browser.on("disconnected", () => console.log("ブラウザが閉じました"));
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "ja-JP" });
const page = await context.newPage();
const problems: string[] = [];
page.on("crash", () => console.log("ページが落ちました"));
page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error" && !m.text().includes("404")) problems.push(`console: ${m.text()}`);
});
/** ファイル保存リクエストの最大応答時間（重いバックグラウンド処理でブロックされていないかの検証用）。 */
let slowestSave = 0;
const started = new Map<unknown, number>();
page.on("request", (r) => {
  if (r.method() === "PUT" && r.url().endsWith("/api/file")) started.set(r, Date.now());
});
page.on("response", (r) => {
  const t = started.get(r.request());
  if (t) slowestSave = Math.max(slowestSave, Date.now() - t);
});
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().includes("seed-saves") && !r.url().endsWith("/icon")) void r.text().then((t) => console.log(`  ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname} ${t.slice(0, 200)}`), () => undefined);
});
let missingExportEndpoint = false;
page.on("response", (r) => {
  if (r.status() === 404 && r.request().method() === "GET" && new URL(r.url()).pathname === "/__mobile/export") missingExportEndpoint = true;
});
let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok" : "NG"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) failed++;
};
/** 指定条件が満たされるまでポーリング待機する（保存や再スキャンの反映遅延を考慮）。 */
async function until(condition: () => Promise<boolean>, ms = 20_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await condition().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}
/** 小規模プロジェクトのエクスポートを実行する（ブラウザ版は Windows / macOS 実行ファイルを出力せず、形式選択なしで Web 用 ZIP を書き出す）。 */
async function chooseExport(): Promise<void> {
  await page.locator(".topbar-export").click();
}
const shot = (name: string) => page.screenshot({ path: join(shots, `${name}.png`) });
const PICKER = `window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("novel", { create: true });`;
await context.addInitScript(PICKER);
/** OPFS 上のプロジェクトファイルを直接読み取る（外部エディタによる読み書きを模擬）。 */
const diskRead = (path: string) =>
  page.evaluate(async (p) => {
    let d = await (await navigator.storage.getDirectory()).getDirectoryHandle("novel");
    const parts = p.split("/");
    const name = parts.pop()!;
    for (const part of parts) d = await d.getDirectoryHandle(part);
    return await (await (await d.getFileHandle(name)).getFile()).text();
  }, path);
const diskWrite = (path: string, text: string) =>
  page.evaluate(
    async ([p, t]) => {
      let d = await (await navigator.storage.getDirectory()).getDirectoryHandle("novel");
      const parts = p!.split("/");
      const name = parts.pop()!;
      for (const part of parts) d = await d.getDirectoryHandle(part, { create: true });
      const w = await (await d.getFileHandle(name, { create: true })).createWritable();
      await w.write(t!);
      await w.close();
    },
    [path, text],
  );

try {
  await page.goto(`http://localhost:${port}/app/`);
  await page.getByRole("button", { name: "PC のフォルダを開く" }).waitFor();
  check("プロジェクトを選ぶ画面にひな形のビジュアルが出る", await page.locator(".project-entry-art img").evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    return image.naturalWidth > 0;
  }));
  await shot("f1-entry");
  await page.setViewportSize({ width: 390, height: 800 });
  check("スマホ幅でもプロジェクト選択に横スクロールがない", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await shot("f1-entry-mobile");
  await page.setViewportSize({ width: 1280, height: 800 });
  // テスト用プロジェクトフォルダを OPFS 上に構築する
  await page.evaluate(async (list) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("novel", { create: true });
    for (const f of list) {
      let d = root;
      const parts = f.path.split("/");
      const name = parts.pop()!;
      for (const part of parts) d = await d.getDirectoryHandle(part, { create: true });
      const w = await (await d.getFileHandle(name, { create: true })).createWritable();
      await w.write(Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)));
      await w.close();
    }
  }, files);
  const config = JSON.parse(await diskRead("liminalia.json"));
  config.plugins = ["./plugins/game", "./plugins/studio-only", "../authoring-tools"];
  config.build = { ...config.build, browser: { ...config.build?.browser, studioOnlyPlugins: ["../authoring-tools"] } };
  await diskWrite("liminalia.json", JSON.stringify(config));
  await diskWrite("plugins/studio-only/package.json", JSON.stringify({ exports: { "./studio-server": "./private.ts" } }));
  await diskWrite("plugins/studio-only/private.ts", 'throw new Error("studio-only-must-not-be-bundled");');
  await diskWrite("plugins/game/package.json", JSON.stringify({ exports: { "./commands": "./commands.ts", "./web": "./web.ts" } }));
  await diskWrite("plugins/game/commands.ts", `
    import { defineCommandPlugin } from "@liminalia/sdk";
    export default defineCommandPlugin({ name: "export-test", commands: [
      { name: "export-probe", summary: "test", params: {}, run(_args, ctx) { ctx.runtime.setVariable("game.exportProbe", true); } },
    ] });
  `);
  const gamePlugin = `
    import { defineWebPlugin } from "@liminalia/web";
    import "@fontsource/jetbrains-mono/latin-400.css";
    import "./game.css";
    export default defineWebPlugin({ name: "export-test", setup() { document.documentElement.dataset.exportPlugin = "running"; } });
  `;
  await diskWrite("plugins/game/web.ts", gamePlugin);
  await diskWrite("plugins/game/game.css", ":root { --pwa-export-plugin-test: applied; }");
  await diskWrite("scenario/start.lim", (await diskRead("scenario/start.lim")).replace("@window show time=300ms", "@window show time=300ms\n@export-probe\n@if game.exportProbe\n　ゲーム用プラグインの命令が動きました。\n@end"));
  await page.evaluate(() => {
    const request = window.fetch.bind(window);
    window.fetch = async (path, init) => {
      if (path === "/__mobile/open-folder") await new Promise<void>((resolve) => window.addEventListener("test-project-open", () => resolve(), { once: true }));
      return request(path, init);
    };
  });
  await page.getByRole("button", { name: "PC のフォルダを開く" }).click();
  const splash = page.locator(".studio-splash");
  await splash.getByText("「novel」を開いています…", { exact: true }).waitFor();
  await page.screenshot({ path: join(shots, "f1-loading.png"), animations: "disabled" });
  await page.evaluate(() => window.dispatchEvent(new Event("test-project-open")));
  const allow = page.getByRole("button", { name: "実行する", exact: true });
  await allow.waitFor();
  const needsConsent = await page.evaluate(async () => {
    const reply = await fetch("/__mobile/export", { method: "POST" });
    return reply.status === 422 && (await reply.text()).includes("実行が未許可");
  });
  check("未許可のプラグインを配布しない", needsConsent);
  check("許可前は組み立てたプラグインを実行しない", await page.evaluate(async () =>
    !(await (await fetch("/__mobile/plugins/active")).json()).active));
  const approveAgain = async () => {
    await page.goto(`http://localhost:${port}/app/`);
    await allow.waitFor({ timeout: 30_000 });
    await allow.click();
    await page.waitForURL("**/__liminalia/studio", { timeout: 30_000 });
    await page.locator(".topbar").waitFor({ timeout: 30_000 });
  };
  await allow.click();
  await page.waitForURL("**/__liminalia/studio", { timeout: 30_000 });
  await page.locator(".topbar").waitFor({ timeout: 30_000 });
  check("ログインせずに開ける", true);
  // 起動時に開いているモーダルダイアログがあれば閉じる（dialog 外の「閉じる」ボタンはシーン一覧パネルなどを折りたたんでしまうため対象を限定）
  await page.locator("dialog[open]").getByRole("button", { name: /閉じる|Close/ }).first().click({ timeout: 3000 }).catch(() => undefined);
  await page.waitForTimeout(2500);
  if (await page.locator(".desk.toc-closed").count()) await page.locator(".panel-toggles button").first().click();
  await page.locator(".toc-file").first().waitFor();
  await shot("f2-wide");
  const columns = await page.evaluate(() => Object.fromEntries(["toc", "script", "right"].map((c) => [c, Math.round((document.querySelector(`.desk > .${c}`) as HTMLElement).getBoundingClientRect().width)])));
  check("広い画面は 3 列", Object.values(columns).every((w) => w > 150), JSON.stringify(columns));
  check("下の帯を出さない", (await page.locator(".mb-nav").count()) === 0);
  check("書き出すのボタンを出す", await page.locator(".topbar-export").isVisible());
  check("舞台のプレイヤーが動く", await page.frameLocator(".stage-frame").locator("#viewport").isVisible());
  const stagePlugin = () => page.frameLocator(".stage-frame").locator("html[data-export-plugin='running']").count().then((n) => n > 0).catch(() => false);
  check("舞台のプレイヤーで同意したプラグインが動く", await until(stagePlugin, 15_000));
  // バンドル済みプラグインコードが IndexedDB に永続化されていないことを確認する（監査 W-5: 同意済みプラグインによる他プロジェクトのバンドル改ざん防止）
  check("組み立てたプラグインのコードを IndexedDB に残さない", await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open("liminalia-mobile");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const records = await new Promise<unknown>((resolve, reject) => {
      const r = db.transaction("kv").objectStore("kv").get("plugin-consents");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return Array.isArray(records) && records.length > 0 && records.every((record) => record.consent === true && !("bundle" in record));
  }));
  // Service Worker が停止・再起動されても、Studio 側でプラグインを再バンドルして動作が継続することを確認する
  const workers = await context.newCDPSession(page);
  await workers.send("ServiceWorker.enable");
  await workers.send("ServiceWorker.stopAllWorkers");
  // Service Worker 再起動直後はメモリ上のバンドル済みコードが消えていることを確認する（IndexedDB からは復元しない）
  const restarted = await page.evaluate(async () => (await (await fetch("/__mobile/plugins")).json()) as { consent: boolean | null; built: boolean });
  check("作り直した Service Worker は、前の組み立てを持ち越さない", restarted.consent === true && !restarted.built, JSON.stringify(restarted));
  // プラグイン専用エンドポイントを直接呼ばなくても（通常の編集や構文チェックのみで）、再起動後の Service Worker が Studio に再バンドルを要求する
  check("プラグイン以外の頼みで作り直されても、組み立て直す", await until(async () =>
    (await page.evaluate(async () => ((await (await fetch("/__mobile/plugins")).json()) as { built: boolean }).built)), 30_000));
  const afterRestart = await page.evaluate(async () => (await (await fetch("/__mobile/plugins/active")).json()) as { active: boolean });
  check("Service Worker を作り直しても、組み立て直してプラグインを載せる", afterRestart.active, JSON.stringify(afterRestart));
  await page.locator(".stage-frame").evaluate((frame: HTMLIFrameElement) => frame.contentWindow!.location.reload());
  check("作り直したあとも舞台のプレイヤーでプラグインが動く", await until(stagePlugin, 30_000));
  // 変更を検出したら古い承認は使わない。元の内容に戻しても、もう一度確認してから実行する。
  const previousTab = await page.evaluate(async () => ({
    start: performance.timeOrigin,
    stamp: (await (await fetch("/__mobile/plugins/active")).json()).stamp as string,
  }));
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type("\n再確認中も残す行");
  await diskWrite("plugins/game/web.ts", `${gamePlugin}\nexport const broken = ;`);
  const fileReady = await page.evaluate(async () => (await fetch("/__liminalia/studio/api/file?file=start")).ok);
  check("通常の編集 API からもプラグインの変更に気づき、開き直しを案内する",
    fileReady && await until(() => page.getByRole("button", { name: "保存して開き直す" }).isVisible()));
  check("強制再読込をせず編集中の行を保つ", await page.evaluate((start) => {
    const app = (window as unknown as { __liminaliaStudioApp: { editor: { state: { doc: { toString(): string } } } } }).__liminaliaStudioApp;
    return performance.timeOrigin === start && app.editor.state.doc.toString().includes("再確認中も残す行");
  }, previousTab.start));
  check("再確認の案内が出ていても台本の変更を保存できる", await until(async () => (await diskRead("scenario/start.lim")).includes("再確認中も残す行")));
  await workers.send("ServiceWorker.stopAllWorkers");
  const brokenStarted = Date.now();
  const brokenActive = await page.evaluate(async () => (await (await fetch("/__mobile/plugins/active")).json()) as { active: boolean });
  const brokenMs = Date.now() - brokenStarted;
  check("組み立てられないプラグインでは、待たずにプラグイン無しで進む", !brokenActive.active && brokenMs < 10_000, `${brokenMs}ms ${JSON.stringify(brokenActive)}`);
  await diskWrite("plugins/game/web.ts", gamePlugin);
  await page.evaluate(async () => (await fetch("/__mobile/rescan", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json());
  await workers.send("ServiceWorker.stopAllWorkers");
  check("元の内容に戻しただけで前の許可を使わない", await page.evaluate(async () =>
    (await (await fetch("/__mobile/plugins")).json()).consent === null));
  await approveAgain();
  check("直したプラグインは、再確認してから載せる", await until(stagePlugin, 30_000));
  check("古い画面の版を指定した JS・CSS には新しい許可を流用しない", await page.evaluate(async (stamp) => {
    if (!stamp) return false;
    const query = `?stamp=${encodeURIComponent(stamp)}`;
    const web = await (await fetch(`/__mobile/plugins/web.js${query}`)).text();
    const studio = await (await fetch(`/__mobile/plugins/studio.js${query}`)).text();
    const css = await (await fetch(`/__mobile/plugins/bundle.css${query}`)).text();
    return web === "export const commands = [], web = [];" && studio === "export const studio = [];" && css === "";
  }, previousTab.stamp));
  await workers.detach();

  // エディタでの入力がフォルダ内のファイルへ保存されることを確認する
  await page.locator(".cm-content").waitFor();
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type("\nフォルダへ届く一行");
  check("打つとフォルダのファイルに届く", await until(async () => (await diskRead("scenario/start.lim")).includes("フォルダへ届く一行")));
  check("前の版がフォルダの .liminalia に残る", await page.evaluate(async () => {
    const r = (await (await fetch("/__liminalia/studio/api/history?file=start")).json()) as unknown[];
    return r.length > 0;
  }));

  // エクスポートした ZIP を別オリジンのサブディレクトリで配信し、プレイヤーが正常に起動することを確認する
  await diskWrite("scenario/draft.lim", "// lim: draft\n非公開の下書き\n");
  await diskWrite(".liminalia/private.txt", "this must not be distributed");
  const originalConfig = await diskRead("liminalia.json");
  const styledConfig = JSON.parse(originalConfig);
  styledConfig.ui = { ...styledConfig.ui, css: ["ui/game.css"] };
  await diskWrite("ui/game.css", '@import "./nested/details.css";');
  await diskWrite("ui/nested/details.css", ":root { --pwa-export-test: applied; }");
  await diskWrite("liminalia.json", JSON.stringify(styledConfig));
  const beforeExport = await page.evaluate(() => performance.timeOrigin);
  useOlderWorker = false;
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 45_000 }),
    chooseExport(),
  ]);
  if (checkWorkerUpdate) check("旧版 API の 404 からページを開き直さずに復帰する",
    missingExportEndpoint && beforeExport === await page.evaluate(() => performance.timeOrigin));
  check("配布用の ZIP をブラウザから保存できる", download.suggestedFilename() === "hoshi_wo_matsu_oka.zip", download.suggestedFilename());
  await page.locator(".export-progress").getByText("ダウンロードを開始しました", { exact: true }).waitFor();
  const exportRoot = mkdtempSync(join(tmpdir(), "liminalia-pwa-export-"));
  try {
    const zip = new ZipReader(new BlobReader(new Blob([readFileSync((await download.path())!)])));
    try {
      const entries = await zip.getEntries();
      const names = new Set(entries.map((entry) => entry.filename));
      check("ZIP の直下に公開用プレイヤーとライセンスがある", names.has("index.html") && names.has("THIRD_PARTY_LICENSES.txt") && names.has("lm-sw.js"));
      check("ゲーム用の JS と CSS だけを含める", names.has("plugins/game.js") && names.has("plugins/game.css") && !entries.some((entry) => entry.filename.includes("studio-only")));
      check("作品が使う Fontsource のフォントとライセンスを ZIP に含める",
        fontFiles.every((path) => names.has(`plugins/fonts/@fontsource/jetbrains-mono/${path}`)));
      check("下書きと制作データを配らない", !names.has("project/scenario/draft.lim") && !entries.some((entry) => entry.filename.includes(".liminalia") || entry.filename === "studio.html" || entry.filename === "files.json"));
      for (const entry of entries) {
        const target = resolve(exportRoot, "game", entry.filename);
        if (!target.startsWith(join(exportRoot, "game") + "/")) throw new Error("Invalid ZIP entry");
        if (!entry.directory) {
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, await entry.getData(new Uint8ArrayWriter()));
        }
      }
    } finally {
      await zip.close();
    }
    check("ZIP に直前の台本編集が入る", readFileSync(join(exportRoot, "game/project/scenario/start.lim"), "utf8").includes("フォルダへ届く一行"));
    const exported = await serveFolder(exportRoot);
    const game = await context.newPage();
    try {
      const failures: string[] = [];
      game.on("pageerror", (e) => failures.push(e.message));
      game.on("response", (r) => {
        if (r.status() >= 400 && !r.url().endsWith("/favicon.ico")) failures.push(`${r.status()} ${r.url()}`);
      });
      await game.goto(`${exported.url}game/?autostart=1`);
      await game.getByRole("button", { name: "はじめから" }).click({ timeout: 15_000 });
      check("作品の CSS の相対 @import が効く", await until(() => game.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--pwa-export-test").trim() === "applied"), 5000));
      await game.locator("#viewport").getByText("ゲーム用プラグインの命令が動きました", { exact: false }).first().waitFor({ timeout: 15_000 });
      check("配置したゲームでプラグインの描画用 JS と CSS が動く", await game.evaluate(() =>
        document.documentElement.dataset.exportPlugin === "running" && getComputedStyle(document.documentElement).getPropertyValue("--pwa-export-plugin-test").trim() === "applied"));
      check("配置したゲームで同梱フォントを読み込める", await game.evaluate(async () =>
        (await document.fonts.load('400 20px "JetBrains Mono"', "AB")).some((face) => face.status === "loaded")));
      check("配置したゲームを最初の本文まで遊べる", failures.length === 0, failures.join(" / "));
    } finally {
      await game.close();
      exported.close();
    }
  } finally {
    rmSync(exportRoot, { recursive: true, force: true });
  }

  await diskWrite("plugins/game/web.ts", 'import "node:fs";\n' + gamePlugin);
  await approveAgain();
  await chooseExport();
  const exportHelp = page.locator("dialog.export-help");
  await exportHelp.waitFor({ timeout: 15_000 });
  check("依存を黙って外さず、書き出し手順を出す", (await exportHelp.innerText()).includes("node:fs"));
  // CLI 手順は details 要素で折りたたまれており、展開するとセットアップガイドとコマンド（さらに内側に Chromium 手順）が表示される
  await exportHelp.locator("details.export-help-cli > summary").click();
  await exportHelp.locator("details.export-help-chromium > summary").click();
  check("デスクトップ版と CLI ガイドの入手先を案内する",
    await exportHelp.getByRole("link", { name: "デスクトップ版を入手" }).getAttribute("href") === "https://liminalia.skyta.dev/download/"
    && await exportHelp.getByRole("link", { name: "セットアップガイドを見る" }).getAttribute("href") === "https://liminalia.skyta.dev/docs/start/");
  // テスト実行マシン自身の OS クリップボードを上書きしないよう、navigator.clipboard.writeText を差し替えて DOM 属性に記録する
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { async writeText(value: string) {
      document.documentElement.dataset.copiedCommand = value;
    } } });
  });
  for (const [label, command] of [
    ["ツールのインストールコマンドをコピー", "npm install -g @liminalia/cli"],
    ["ZIP の書き出しコマンドをコピー", "lim build . browser --zip"],
    ["ブラウザの追加コマンドをコピー", "npx playwright install chromium-headless-shell"],
  ] as const) {
    await exportHelp.getByRole("button", { name: label, exact: true }).click();
    check(label, await page.locator("html").getAttribute("data-copied-command") === command);
  }
  await exportHelp.getByRole("button", { name: "閉じる", exact: true }).click();
  await diskWrite("plugins/game/web.ts", gamePlugin);
  await approveAgain();

  const protectedConfig = JSON.parse(originalConfig);
  protectedConfig.plugins.push("../studio-helper", "../unknown-external");
  protectedConfig.build = { ...protectedConfig.build, browser: { ...protectedConfig.build.browser, encrypt: true } };
  await diskWrite("liminalia.json", JSON.stringify(protectedConfig));
  const blocked = await page.evaluate(async () => {
    const response = await fetch("/__mobile/export", { method: "POST" });
    return { status: response.status, ...(await response.json()) };
  });
  check("ZIP の生成も暗号化と未確認プラグインで止まる",
    blocked.status === 422 && blocked.guidance?.encrypted === true
    && JSON.stringify(blocked.guidance.outsidePlugins) === JSON.stringify(["../studio-helper", "../unknown-external"]));
  const [cannotMarkGamePlugin, cannotSaveForOtherFolder] = await page.evaluate(async (folderSession) => {
    const results = [];
    for (const [session, plugin] of [[folderSession, "./plugins/game"], ["another-folder-session", "../studio-helper"]]) {
      const response = await fetch("/__mobile/export/studio-only", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderSession: session, plugins: [plugin] }),
      });
      results.push(response.status === 422);
    }
    return results;
  }, blocked.guidance.folderSession);
  check("保存の API も作品内のゲーム用プラグインを受け付けない", cannotMarkGamePlugin === true);
  check("別のフォルダを開いていたときのダイアログからは保存しない", cannotSaveForOtherFolder === true);

  await page.locator(".topbar-export").click();
  await exportHelp.waitFor();
  check("設定名に代えて暗号化の効果と維持できる書き出し方法を説明する",
    (await exportHelp.innerText()).includes("プレイに必要な復号鍵")
    && (await exportHelp.innerText()).includes("暗号化したまま書き出すには")
    && !(await exportHelp.innerText()).includes("build.browser.encrypt"));
  check("暗号化の説明と並べてデスクトップ版の入手先を表示する",
    await exportHelp.getByRole("link", { name: "デスクトップ版を入手" }).getAttribute("href") === "https://liminalia.skyta.dev/download/");
  const saveStudioOnly = exportHelp.getByRole("button", { name: "制作専用として保存して再確認" });
  const studioHelper = exportHelp.getByRole("checkbox", { name: "../studio-helper", exact: true });
  const unknownPlugin = exportHelp.getByRole("checkbox", { name: "../unknown-external", exact: true });
  check("作品外のプラグインは初期状態で一つも選ばれていない", await saveStudioOnly.isDisabled() && !await studioHelper.isChecked() && !await unknownPlugin.isChecked());
  await page.screenshot({ path: join(shots, "f-export-guidance.png"), animations: "disabled" });
  await studioHelper.check();
  await saveStudioOnly.click();
  await studioHelper.waitFor({ state: "detached" });
  await unknownPlugin.waitFor();
  check("選んだプラグインだけ追記し、暗号化などの既存設定を保つ", JSON.stringify(JSON.parse(await diskRead("liminalia.json"))) === JSON.stringify({
    ...protectedConfig, build: { ...protectedConfig.build, browser: {
      ...protectedConfig.build.browser, studioOnlyPlugins: [...protectedConfig.build.browser.studioOnlyPlugins, "../studio-helper"],
    } },
  }));
  await exportHelp.getByRole("button", { name: "暗号化の設定を開く" }).click();
  const encryptField = page.locator('[data-path="build.browser.encrypt"] input');
  await encryptField.waitFor();
  check("暗号化の設定を開いても値はそのまま", await encryptField.isChecked());
  const declaredPlugins = page.locator('[data-path="build.browser.studioOnlyPlugins"] textarea');
  check("プロジェクトの書き出し設定からも保存した一覧を編集できる", (await declaredPlugins.inputValue()).includes("../studio-helper"));
  await page.locator(".rail").getByRole("button", { name: "シナリオ", exact: true }).click();

  const withoutEncryption = JSON.parse(originalConfig);
  withoutEncryption.plugins.push("../studio-helper");
  await diskWrite("liminalia.json", JSON.stringify(withoutEncryption));
  await page.locator(".topbar-export").click();
  await studioHelper.check();
  const [downloadAfterSave] = await Promise.all([
    page.waitForEvent("download", { timeout: 45_000 }),
    saveStudioOnly.click(),
  ]);
  check("制作専用の設定だけで解決すれば、そのまま ZIP を書き出せる", downloadAfterSave.suggestedFilename() === "hoshi_wo_matsu_oka.zip");

  const contradictory = JSON.parse(originalConfig);
  contradictory.build.browser.studioOnlyPlugins.push("./plugins/game");
  await diskWrite("liminalia.json", JSON.stringify(contradictory));
  const wrongDeclaration = await page.evaluate(async () => {
    const response = await fetch("/__mobile/export");
    return response.status === 422 && (await response.text()).includes("ゲーム本体用のファイルがあるため");
  });
  check("ゲーム用の入口があるプラグインを Studio 専用として外さない", wrongDeclaration);
  await diskWrite("liminalia.json", originalConfig);

  // エディタで開いていないファイルを外部から変更した場合、再スキャンで変更が取り込まれることを確認する
  const epilogue = await diskRead("scenario/epilogue.lim");
  await diskWrite("scenario/epilogue.lim", `${epilogue}\nほかのエディタの行\n`);
  check("ほかのエディタの変更を読み直す", await until(async () => (await page.evaluate(async () => ((await (await fetch("/__liminalia/studio/api/file?file=epilogue")).json()) as { text: string }).text)).includes("ほかのエディタの行")));

  // 現在開いているファイルを外部から変更した場合、エディタ表示が自動同期されることを確認する
  const current = await diskRead("scenario/start.lim");
  await diskWrite("scenario/start.lim", `外から足した先頭の行\n${current}`);
  check("開いているファイルに外の変更が入る", await until(() => page.evaluate(() => (window as unknown as { __liminaliaStudioApp: { editor: { state: { doc: { toString(): string } } } } }).__liminaliaStudioApp.editor.state.doc.toString().includes("外から足した先頭の行"))));
  await shot("f3-external");

  // 開いているファイルに外部変更が入った直後にエディタで追記しても、外部変更が上書き消失しないことを確認する
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Meta+ArrowDown");
  await diskWrite("scenario/start.lim", `もう一つ外の行\n${await diskRead("scenario/start.lim")}`);
  await page.keyboard.type("\n手元でも足す");
  const kept = await until(async () => {
    const merged = await diskRead("scenario/start.lim");
    return merged.includes("もう一つ外の行") && merged.includes("手元でも足す");
  });
  check("書く直前の外の変更を消さない", kept);
  if (!kept) {
    const disk = await diskRead("scenario/start.lim");
    console.log("  ディスク:", disk.includes("もう一つ外の行"), disk.includes("手元でも足す"));
    console.log("  画面:", await page.evaluate(() => {
      const doc = (window as unknown as { __liminaliaStudioApp: { editor: { state: { doc: { toString(): string } } } } }).__liminaliaStudioApp.editor.state.doc.toString();
      return [doc.includes("もう一つ外の行"), doc.includes("手元でも足す")];
    }), "状態:", await page.locator(".ed-status").innerText(), "| お知らせ:", await page.locator(".notice").innerText().catch(() => ""));
    console.log("  合わせ直しの窓:", (await page.locator(".merge-dialog, .merge, [class*=merge]").first().innerText().catch(() => "なし")).slice(0, 200));
    await shot("f-conflict");
  }

  // 未読み込みのアセットファイルをリネームする
  const renamed = await page.evaluate(async () => (await fetch("/__liminalia/studio/api/assets/rename", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "backgrounds", from: "hill_night.webp", to: "hill_night2.webp" }) })).status);
  const size = await page.evaluate(async () => {
    const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle("novel")).getDirectoryHandle("assets").then((a) => a.getDirectoryHandle("backgrounds"));
    return (await (await d.getFileHandle("hill_night2.webp")).getFile()).size;
  });
  check("素材の名前を変えても中身が残る", renamed === 200 && size === statSync(join(template, "assets/backgrounds/hill_night.webp")).size, `${renamed} ${size}`);
  const stage = await page.evaluate(async () => (await fetch("/assets/backgrounds/hill_night2.webp")).status);
  check("動かした素材を舞台が読める", stage === 200);

  // 別タブでのテストプレイ起動を確認する
  const [play] = await Promise.all([context.waitForEvent("page"), page.locator(".topbar-play").click()]);
  await play.waitForLoadState();
  await play.locator("#viewport").waitFor({ timeout: 15_000 });
  check("テストプレイが新しいタブで開く", new URL(play.url()).search === "?play=1", play.url());
  await play.close();

  check("保存が重い計算に待たされない", slowestSave < 5000, `${slowestSave}ms`);

  // ページをリロードしても同じプロジェクトフォルダが自動的に再度開かれることを確認する
  await page.reload();
  await page.locator(".topbar").waitFor({ timeout: 30_000 });
  check("開き直してもフォルダが開く", (await page.evaluate(async () => ((await (await fetch("/__mobile/session")).json()) as { folder: string }).folder)) === "novel");

  const largeBytes = process.env.LIMINALIA_TEST_ZIP64 === "1" ? 2 ** 32 : LARGE_EXPORT_BYTES;
  if (largeBytes >= 2 ** 32) {
    // スパースファイルであっても OPFS のクォータ消費は論理サイズで計算されるため、検証用ブラウザの対象オリジンのみ一時的に上限を拡張する
    const devtools = await context.newCDPSession(page);
    await devtools.send("Storage.overrideQuotaForOrigin", { origin: new URL(page.url()).origin, quotaSize: 6 * 2 ** 30 });
  }
  await page.evaluate(async (bytes) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("novel");
    const assets = await root.getDirectoryHandle("assets");
    const video = await assets.getDirectoryHandle("video", { create: true });
    const chunkSize = 2 ** 30;
    for (let offset = 0; offset < bytes; offset += chunkSize) {
      const fixture = await video.getFileHandle(`large-export-${offset}.mp4`, { create: true });
      const file = await fixture.createWritable();
      await file.truncate(Math.min(bytes - offset, chunkSize));
      await file.close();
    }

    // showSaveFilePicker を差し替え、巨大な ZIP 全体をメモリやディスクに保持せずストリーム上で出力を検証する
    Object.defineProperty(window, "showSaveFilePicker", {
      configurable: true,
      async value(options: { suggestedName: string }) {
        const status = document.documentElement.dataset;
        status.zipName = options.suggestedName;
        status.zipActivation = String(navigator.userActivation.isActive);
        // プロジェクトフォルダ直下を保存先に選んだ際、ファイルピッカー確定時点で空ファイルが先行作成される挙動を再現する
        await root.getFileHandle(options.suggestedName, { create: true });
        return {
          async createWritable() {
            if (!status.zipFailed) {
              status.zipFailed = "true";
              return Promise.reject(undefined);
            }
            let written = 0;
            let tail = new Uint8Array(0);
            return new WritableStream<Uint8Array>({
              async write(chunk) {
                written += chunk.byteLength;
                const next = new Uint8Array(Math.min(128, tail.length + chunk.length));
                const fromTail = Math.max(0, next.length - chunk.length);
                next.set(tail.subarray(tail.length - fromTail));
                next.set(chunk.subarray(Math.max(0, chunk.length - next.length)), fromTail);
                tail = next;
                if (!status.zipHeld && written >= bytes * 0.15) {
                  status.zipHeld = "true";
                  await new Promise<void>((resolve) => window.addEventListener("test-resume-zip", () => resolve(), { once: true }));
                }
              },
              close() {
                status.zipBytes = String(written);
                const records = new DataView(tail.buffer);
                status.zipEnd = String(records.getUint32(tail.length - 22, true) === 0x06054b50);
                status.zip64 = String(records.getUint32(tail.length - 42, true) === 0x07064b50);
              },
            });
          },
        };
      },
    });
  }, largeBytes);
  const largeTarget = /^ブラウザ向け Web ZIP/;
  await page.locator(".topbar-export").click();
  await page.getByRole("button", { name: largeTarget }).click();
  await exportHelp.waitFor();
  check("保存に失敗しても undefined の代わりに説明が出る", (await exportHelp.innerText()).includes("保存先の書き込み権限や空き容量"));
  check("書き出しエラーの画面が出ると進捗は消える", await page.locator(".export-progress").count() === 0);
  await exportHelp.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.locator(".topbar-export").click();
  await page.getByRole("button", { name: largeTarget }).click();
  const progress = page.locator(".export-progress");
  await progress.getByText("ZIP を作りながら保存しています…", { exact: true }).waitFor();
  await page.waitForFunction(() => document.documentElement.dataset.zipHeld === "true");
  check("大きな ZIP の処理中に実データ量と経過時間を表示する", await until(async () =>
    /約 \d+%.*経過 0:\d{2}.*[\d.]+ MB 処理済み/.test(await progress.locator(".export-progress-metrics").innerText()), 5000));
  await page.screenshot({ path: join(shots, "f-export-progress.png"), animations: "disabled" });
  await page.evaluate(() => window.dispatchEvent(new Event("test-resume-zip")));
  check("大きな ZIP を選んだ保存先へ最後まで書く", await until(async () => {
    const status = await page.locator("html").evaluate((element) => ({ ...(element as HTMLElement).dataset }));
    return status.zipActivation === "true" && Number(status.zipBytes) > largeBytes && status.zipEnd === "true" &&
      (largeBytes < 2 ** 32 || status.zip64 === "true") &&
      status.zipName === "hoshi_wo_matsu_oka.zip";
  }, 120_000));
  await progress.getByText("書き出しが完了しました", { exact: true }).waitFor();
  await progress.getByRole("button", { name: "書き出しの完了表示を閉じる" }).click();
  check("終了した進捗カードは閉じられる", await progress.count() === 0);

  await page.goto(`http://localhost:${port}/app/?choose=1`);
  const openRecent = page.getByRole("button", { name: "フォルダ「novel」を開き直す" });
  await openRecent.waitFor();
  await shot("f1-entry-recent");
  await openRecent.click();
  await page.locator(".topbar").waitFor({ timeout: 30_000 });
  check("プロジェクト選択から前回のフォルダを開き直せる", true);
} finally {
  console.log([...new Set(problems)].slice(0, 12).join("\n").slice(0, 1200));
  await browser.close();
  server.close();
}
process.exit(failed > 0 ? 1 : 0);
