/**
 * 公式プラグイン詳細ページ用のスクリーンショットを一括撮影するスクリプト。
 *   npx tsx packages/studio/dev/shoot-plugin-guides.ts [liminalia-plugin のディレクトリ（既定 ../liminalia-plugin）] [ポート（既定 5381）] [id…]
 * サンプルプロジェクト（examples/lighthouse）を一時ディレクトリにコピーして全対象プラグインをインストールし、lim studio で開いて撮影する（元サンプルは変更しない）。
 * 出力画像（cwebp で WebP 化し plugins/<id>/guide/images/ に保存）:
 * - getting-started.webp: Studio の「はじめに」ガイド画面
 * - step-<ステップ id>.webp: command ステップの行を挿入・選択した状態のプレビュー、または view ステップで開いた画面
 * - game-<ステップ id>.webp / cmd-<コマンド>.webp: command ステップやコマンド一覧の使用例をサンプルシーン（背景＋立ち絵2人）に配置し lim shot で撮影したゲーム画面
 *   （開発用の座標オーバーレイは非表示にし、撮影失敗時や外部データ必須のコマンドはスキップする）
 * 撮影した画像のうちどれを guide.json の images に掲載するかは目視確認のうえ手動で選択する。
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { STUDIO_API, STUDIO_PAGE } from "../src/protocol.ts";
import { parseGuide } from "../src/plugin-guide.ts";
import { commandTable, enabledStdCommands } from "../src/server/plugin-guide.ts";
import { autoConfirm } from "./confirm-auto.ts";

const root = resolve(process.argv[2] ?? join(import.meta.dirname, "../../../../liminalia-plugin"));
const port = Number(process.argv[3] ?? 5381);
const only = new Set(process.argv.slice(4));
const EXAMPLE = resolve(import.meta.dirname, "../../../examples/lighthouse");
const LIM = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");
const catalog = JSON.parse(readFileSync(join(root, "catalog.json"), "utf8")) as { plugins: { id: string }[] };
const ids = catalog.plugins.map((p) => p.id).filter((id) => only.size === 0 || only.has(id));

const dir = mkdtempSync(join(tmpdir(), "liminalia-shoot-plugin-guides-"));
cpSync(EXAMPLE, dir, { recursive: true, filter: (src) => !/[\\/](dist|\.liminalia)$/.test(src) });
const url = `http://localhost:${port}${STUDIO_PAGE}`;
let server: ChildProcess | null = null;
process.on("exit", () => {
  server?.kill();
  rmSync(dir, { recursive: true, force: true });
});

async function serve(): Promise<void> {
  if (server) {
    const old = server;
    const gone = new Promise((r) => old.once("exit", r));
    old.kill();
    await gone;
  }
  server = spawn(process.execPath, [LIM, "studio", dir, "--port", String(port)], {
    stdio: "ignore",
    env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1", LIMINALIA_PLUGIN_CATALOG: root, LIMINALIA_PLAYER_MUTE: "1", LIMINALIA_BACKGROUND: "1" },
  });
  for (let i = 0; ; i++) {
    if (await fetch(url).then((r) => r.ok).catch(() => false)) break;
    if (i > 120) throw new Error("lim studio が起動しません");
    await new Promise((r) => setTimeout(r, 500));
  }
}

const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await context.addInitScript(`localStorage.setItem("liminalia.studio.tourDone", "1");`);
await autoConfirm(context, () => true);
const page = await context.newPage();
const app = <T>(code: string) => page.evaluate(`(async () => { const s = window.__liminaliaStudioApp; ${code} })()`) as Promise<T>;

async function load(p: Page): Promise<void> {
  await p.goto(url).catch(async (e: unknown) => {
    if (!String(e).includes("interrupted")) throw e;
    await p.waitForLoadState("load");
  });
  await p.waitForSelector(".cm-content", { state: "attached", timeout: 60000 });
  await p.waitForTimeout(1500);
}

/** PNG 画像を最大幅 1280px の WebP に変換して保存する。 */
function webp(png: string, dest: string): void {
  mkdirSync(join(dest, ".."), { recursive: true });
  const r = spawnSync("cwebp", ["-quiet", "-q", "82", "-resize", "1280", "0", png, "-o", dest]);
  if (r.status !== 0) throw new Error(`cwebp が失敗しました: ${r.stderr}`);
}

const tmp = mkdtempSync(join(tmpdir(), "liminalia-shoot-png-"));
async function shoot(target: { screenshot(o: { path: string }): Promise<unknown> }, id: string, name: string): Promise<void> {
  const png = join(tmp, `${id}-${name}.png`);
  await target.screenshot({ path: png });
  webp(png, join(root, "plugins", id, "guide", "images", `${name}.webp`));
  console.log(`${id}: ${name}.webp`);
}

try {
  await serve();
  await load(page);
  // 対象プラグインをすべてインストールしてからサーバーを1回だけ再起動する
  for (const id of ids) {
    const ok = await app<boolean>(`const r = await fetch("${STUDIO_API}/plugins/install", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "${id}" }) }); return r.ok;`);
    if (!ok) console.log(`${id}: インストールできませんでした`);
  }
  await serve();
  await load(page);
  for (const id of ids) {
    const guideFile = join(root, "plugins", id, "guide", "guide.json");
    if (!existsSync(guideFile)) continue;
    const guide = parseGuide(JSON.parse(readFileSync(guideFile, "utf8")));
    // サイドバーから対象プラグインの「はじめに」ページを開く
    const openGuide = async () => {
      await app(`s.setSurface("plugins")`);
      await page.locator(".plg-side .plg-group", { has: page.locator(".plg-group-name", { hasText: guide.title?.ja ?? id }) }).locator(".plg-guide-nav").first().click();
      await page.locator(".plg-guide").waitFor({ timeout: 20000 });
      await page.waitForTimeout(500);
    };
    await openGuide();
    await page.waitForTimeout(800);
    await shoot(page.locator(".plg-main"), id, "getting-started");
    for (const step of guide.steps) {
      if (step.kind === "command") {
        // 最初のセリフ行の直後にコマンド行を挿入して選択し（プレビューに反映させ）、撮影後に元のシナリオへ戻す
        await app(`s.setSurface("desk");`);
        await page.waitForTimeout(400);
        const before = await app<string>(`return s.debug.editor.text()`);
        const line = before.split("\n").findIndex((l) => l.includes("「")) + 1 || before.split("\n").length;
        await app(`s.debug.editor.gotoLine(${line})`);
        await app(`s.parts.insertAfterSelection(${JSON.stringify(step.code!.split("\n"))})`);
        await app(`s.debug.editor.gotoLine(${line + step.code!.split("\n").length})`);
        await page.waitForTimeout(3000);
        const stage = page.locator(".stage-frame").first();
        if (await stage.isVisible().catch(() => false)) await shoot(stage, id, `step-${step.id}`);
        await app(`s.debug.editor.replaceLines(${JSON.stringify(before)}, ${line})`);
        await app(`await s.flush()`);
      }
      if (step.kind === "view") {
        const view = step.view!;
        const inTab = view.startsWith("data-");
        if (inTab) {
          // プラグインタブのサイドバー内ビュー（「データ」配下の「調べる場所」など）は、「はじめに」ステップの「開く」ボタン経由で遷移する
          await openGuide();
          await page.locator(".plg-step", { has: page.locator(".plg-step-title", { hasText: step.title.ja }) }).first().click();
          await page.locator(".plg-step.now").getByRole("button", { name: "開く" }).click();
        } else await app(`s.setSurface(${JSON.stringify(view)})`);
        await page.waitForTimeout(1500);
        const surface = inTab ? page.locator(".plg-main") : page.locator(`.view-surface[data-view="${view}"]`).first();
        if (await surface.isVisible().catch(() => false)) await shoot(surface, id, `step-${step.id}`);
      }
    }
  }
  await browser.close();
  // ゲーム画面単体の撮影: 開発サーバーを停止したうえで、サンプルシーンにコマンド行を配置して lim shot で撮影する（lim shot 自身がサーバーを起動するため）
  (server as ChildProcess | null)?.kill();
  server = null;
  for (const id of ids) {
    const guideFile = join(root, "plugins", id, "guide", "guide.json");
    if (!existsSync(guideFile)) continue;
    const guide = parseGuide(JSON.parse(readFileSync(guideFile, "utf8")));
    const lines: [string, string][] = guide.steps.filter((st) => st.kind === "command").map((st) => [`game-${st.id}`, st.code!]);
    for (const c of await commandTable(guide, enabledStdCommands(join(root, "plugins", id)))) {
      if (c.name.startsWith("@") && c.example) lines.push([`cmd-${c.name.slice(1)}`, c.example]);
    }
    for (const [name, code] of lines) {
      const file = `guide_${name.replace(/-/g, "_")}`;
      writeFileSync(join(dir, "scenario", `${file}.lim`), ["@bg cape_dusk.png", "@chara ユイカ normal at=left", "@chara ハル normal at=right", code, "ユイカ「……見て」", ""].join("\n"));
      const png = join(tmp, `${id}-${name}.png`);
      const r = spawnSync(process.execPath, [LIM, "shot", dir, file, "--skip", "1", "--wait", "600", "--out", png, "--eval", 'document.querySelector(".status")?.remove()'], { encoding: "utf8", env: { ...process.env, LIMINALIA_PLAYER_MUTE: "1" }, timeout: 120_000 });
      if (r.status === 0 && existsSync(png)) {
        webp(png, join(root, "plugins", id, "guide", "images", `${name}.webp`));
        console.log(`${id}: ${name}.webp`);
      } else console.log(`${id}: ${name} は撮れませんでした（${(r.stderr || r.stdout).trim().split("\n").at(-1)}）`);
    }
  }
} catch (e) {
  console.error(e);
  await page.screenshot({ path: join(tmp, "error.png") }).catch(() => undefined);
  console.error(`止まりました。画面は ${join(tmp, "error.png")}`);
} finally {
  await browser.close().catch(() => undefined);
  process.exit(0);
}
