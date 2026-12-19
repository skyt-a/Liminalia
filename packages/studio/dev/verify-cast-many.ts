// キャラクター 2,100人・表情差分 2,100個のプロジェクトで、キャラクター画面の選択ハイライトが単一要素のみ更新され、Solid の HUGE_FAN_OUT 警告が出ないことを検証する。
//   npx tsx packages/studio/dev/verify-cast-many.ts <結果出力先> [ポート（既定 5625）]
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// リポジトリルートはこのファイルのパスから解決する
const root = resolve(import.meta.dirname, "../../..");
// 他の verify スクリプトと同様、コマンドライン引数は <出力ディレクトリ> <ポート番号>
const port = Number(process.argv[3] ?? 5625);
const { chromium } = (await import(join(root, "node_modules/playwright-core/index.mjs"))) as typeof import("playwright-core");
const { findChromium } = (await import(join(root, "packages/cli/src/chromium.ts"))) as { findChromium(): string };
const url = `http://localhost:${port}/__liminalia/studio`;

const project = mkdtempSync(join(tmpdir(), "liminalia-check-cast-"));
cpSync(join(root, "templates/default"), project, { recursive: true });
const castPath = join(project, "cast.json");
{
  // キャラクター 2,100人と差分 2,100個を生成する（各行が選択中シグナルを直接購読すると HUGE_FAN_OUT に達する規模）
  const raw = JSON.parse(readFileSync(castPath, "utf8"));
  const akari = raw.cast["アカリ"];
  for (let i = 0; i < 2100; i++) raw.cast[`p${i}`] = structuredClone(akari);
  const vs = akari.appearances["default"].variants;
  for (let i = 0; i < 2100; i++) vs[`v${i}`] = structuredClone(vs["normal"]);
  writeFileSync(castPath, JSON.stringify(raw));
}

const server = spawn(process.execPath, [join(root, "packages/cli/bin/lim.mjs"), "studio", project, "--port", String(port)], { stdio: "ignore", env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
for (let i = 0; ; i++) {
  if (await fetch(url).then((r) => r.ok).catch(() => false)) break;
  if (i > 120) throw new Error("lim studio が起動しません");
  await new Promise((r) => setTimeout(r, 500));
}
const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
const failures: string[] = [];
const errors: string[] = [];
const expect = (label: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : ` ${JSON.stringify(detail)}`}`);
  if (!ok) failures.push(label);
};
const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
await context.addInitScript('localStorage.setItem("liminalia.studio.tourDone", "1")');
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => (m.type() === "error" || /\[[A-Z_]{6,}\]/.test(m.text())) && !/favicon|404|409|autoplay/i.test(m.text()) && errors.push(m.text()));
await page.goto(url);
await page.waitForSelector(".cm-content", { state: "attached" });
await page.waitForTimeout(1500);
await page.keyboard.press("Control+4");
await page.waitForSelector(".chars-variant");


await page.waitForTimeout(3000);
await page.locator(".chars-list button", { hasText: "p5" }).first().click();
await page.waitForTimeout(1500);
await page.locator(".chars-list button", { hasText: "アカリ" }).first().click();
await page.waitForTimeout(3000);
const tile = (name: string) => page.locator(".chars-variant", { has: page.locator(".chars-variant-name", { hasText: new RegExp(`^${name}$`) }) });
const t0 = Date.now();
await tile("v3").click();
await page.waitForTimeout(500);
await tile("v10").click();
await page.waitForTimeout(500);
expect("差分 2100 で印が一つ", (await page.locator(".chars-variant.on").count()) === 1, Date.now() - t0);
await page.locator(".chars-list button", { hasText: "p7" }).first().click();
await page.waitForTimeout(1500);
expect("人物 2100 人で印が一つ", (await page.locator(".chars-item.on").count()) === 1);
expect("画面の誤りが無い（HUGE_FAN_OUT など）", errors.length === 0, errors.slice(0, 5));
await browser.close();
server.kill();
rmSync(project, { recursive: true, force: true });
console.log(failures.length === 0 ? "\nすべて ok" : `\n失敗 ${failures.length} 件: ${failures.join(" / ")}`);
process.exit(0);
