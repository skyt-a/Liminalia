/**
 * 英語 UI モード（?lang=en）の Studio 画面に残存している未翻訳の日本語文言を洗い出す開発用スクリプト（1行ずつ「画面: 文字列」で出力）。
 *   npx tsx packages/studio/dev/survey-en.ts <スクリーンショット保存先> [ポート（既定 5391）] [プロジェクトディレクトリ（既定は英語の空プロジェクトを生成）]
 * 主要ビュー（エディタ・チェック・プロジェクト設定・各タブ・立ち絵位置調整・ゲーム画面プレビュー）を巡回して撮影し、表示テキスト内の日本語文字を抽出する。
 * プロジェクトコンテンツ自体（シナリオ本文や話者名）は除外し、完了後にサーバーを停止する。
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Frame, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { STUDIO_PAGE } from "../src/protocol.ts";

const shots = resolve(process.argv[2] ?? join(tmpdir(), "liminalia-survey-en"));
mkdirSync(shots, { recursive: true });
const port = Number(process.argv[3] ?? 5391);
const base = `http://localhost:${port}`;
const url = `${base}${STUDIO_PAGE}`;
const lim = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");

let project = process.argv[4] ? resolve(process.argv[4]) : "";
let made = "";
if (!project) {
  made = mkdtempSync(join(tmpdir(), "liminalia-survey-en-"));
  project = join(made, "starlit");
  const r = spawnSync(process.execPath, [lim, "new", project, "--blank", "--lang", "en", "--title", "Starlit Hill"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  appendFileSync(join(project, "scenario/start.lim"), ["Wait… is that you?", "@choice", "  - Go home -> #home", "  - Stay -> #home", "@end", "", "# home", "The end.", ""].join("\n"));
}

if (await fetch(url).then((r) => r.ok).catch(() => false)) throw new Error(`ポート ${port} はほかで使われています`);
const server = spawn(process.execPath, [lim, "studio", project, "--port", String(port)], { stdio: "ignore", env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
process.on("exit", () => {
  server.kill();
  if (made) rmSync(made, { recursive: true, force: true });
});
for (let i = 0; ; i++) {
  if (await fetch(url).then((r) => r.ok).catch(() => false)) break;
  if (i > 120) throw new Error("lim studio が起動しません");
  await new Promise((r) => setTimeout(r, 500));
}

const JA = /[぀-ヿ㐀-鿿！-｠]/;
const found = new Map<string, Set<string>>();
const errors: string[] = [];

/** 表示中のテキスト（および title / placeholder / aria-label 属性）から日本語文字を含むものを抽出する。 */
async function japanese(target: Page | Frame, root = "body"): Promise<string[]> {
  return target.evaluate(
    ([sel, src]) => {
      const re = new RegExp(src);
      const out = new Set<string>();
      const rootEl = document.querySelector(sel);
      if (!rootEl) return [];
      for (const el of [rootEl, ...rootEl.querySelectorAll("*")]) {
        const e = el as HTMLElement;
        if (e.closest(".cm-content, .cm-gutters, iframe")) continue;
        if (e.offsetParent === null && e.tagName !== "OPTION" && e.tagName !== "BODY") continue;
        for (const attr of ["title", "placeholder", "aria-label"]) {
          const v = e.getAttribute(attr);
          if (v && re.test(v)) out.add(`[${attr}] ${v}`);
        }
        for (const c of e.childNodes) if (c.nodeType === 3 && re.test(c.textContent ?? "")) out.add(c.textContent!.trim());
      }
      return [...out];
    },
    [root, JA.source] as const,
  );
}
const note = (where: string, items: string[]) => {
  const set = found.get(where) ?? new Set<string>();
  for (const i of items) set.add(i);
  found.set(where, set);
};

const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
try {
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 1440, height: 900 } });
  await context.addInitScript(`localStorage.setItem("liminalia.studio.tourDone", "1")`);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.dismiss());
  await page.goto(`${url}?lang=en`);
  await page.waitForSelector(".cm-content", { state: "attached" });
  await page.waitForTimeout(2500);
  const app = <T>(code: string) => page.evaluate(`(() => { const s = window.__liminaliaStudioApp; ${code} })()`) as Promise<T>;

  await page.screenshot({ path: join(shots, "desk.png") });
  note("desk", await japanese(page));

  const ids = await app<string[]>("return s.views.ids");
  for (const id of ["check", "project", ...ids]) {
    await app(`s.setSurface(${JSON.stringify(id)})`);
    await page.waitForTimeout(id === "check" ? 4000 : 2500);
    await page.screenshot({ path: join(shots, `view-${id}.png`) });
    note(id, await japanese(page));
    // ビュー内のセグメント切替タブ（設定・セリフ・位置など）も順番に開いて確認する
    const segs = page.locator(`[data-view="${id}"]:not([hidden]) .seg, .check-surface:not([hidden]) .seg`);
    const count = await segs.count();
    for (let i = 0; i < count; i++) {
      const seg = segs.nth(i);
      if (!(await seg.isVisible())) continue;
      const name = ((await seg.textContent()) ?? String(i)).trim();
      await seg.click().catch(() => undefined);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(shots, `view-${id}-${i}.png`) });
      note(`${id}/${name}`, await japanese(page));
    }
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      if (!/__liminalia\/cast|ui-preview/.test(f.url())) continue;
      await f.waitForTimeout(1500);
      note(`${id} frame ${new URL(f.url()).pathname}${new URL(f.url()).search}`, await japanese(f).catch(() => []));
    }
  }
  await app(`s.setSurface("desk")`);
  await page.waitForTimeout(800);
  // パーツパネルの地の文・セリフ挿入チップを確認する
  if (!(await page.locator(".blk-search").isVisible())) await page.locator('.panel-rail[data-panel="parts"]').click().catch(() => undefined);
  await page.waitForTimeout(500);
  // 折りたたまれているセクションおよび「詳しいコマンド」をすべて展開する
  for (let i = 0; i < 30; i++) {
    const closed = page.locator('.blk-sec-head[aria-expanded="false"]');
    if ((await closed.count()) === 0) break;
    await closed.first().click();
    await page.waitForTimeout(100);
  }
  for (const more of await page.locator(".blk-advanced").all()) await more.click().catch(() => undefined);
  await page.waitForTimeout(300);
  note("parts", await japanese(page, ".blk-palette, .blk-parts, body"));
  for (const label of await page.locator(".blk-part").allTextContents()) if (label.length > 18) console.log(`LONG PART ${label}`);
  await page.screenshot({ path: join(shots, "parts.png") });
  // 地の文パーツを挿入し（コード表示のカーソル行直後に追加される）、挿入行のテキストを入力し直す
  await page.locator(".blk-part", { hasText: /^Narration$/ }).first().dblclick();
  await page.waitForTimeout(800);
  await app("const v = s.debug.editor.view; const line = v.state.doc.lineAt(v.state.selection.main.head); v.dispatch({ selection: { anchor: line.from, head: line.to } }); v.focus()");
  await page.keyboard.type("Added narration.");
  await page.screenshot({ path: join(shots, "parts-typing.png") });
  await page.waitForTimeout(800);
  const doc = await app<string>("return s.debug.editor.state.doc.toString()");
  console.log(`DOC ${JSON.stringify(doc)}`);
  await page.screenshot({ path: join(shots, "parts-added.png") });
} finally {
  await browser.close();
}
for (const [where, items] of found) for (const i of items) console.log(`${where}: ${i}`);
for (const e of errors) console.log(`ERROR ${e}`);
process.exit(0);
