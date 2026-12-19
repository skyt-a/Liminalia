/**
 * キーボード操作とスクリーンリーダー向け ARIA 属性を lim studio 実画面で検証するスクリプト。
 * - パーツパネル: 各パーツが button ロールを持ち、検索欄から Enter で先頭候補を挿入、↓ キーでパーツへ移動して Enter で挿入、⌘K から「パーツを挿入…」を起動
 * - フローチャート: キャンバスへフォーカスして矢印キーでカード間を移動、Enter で該当シーンのシナリオへ遷移、Shift+F10 でコンテキストメニューを表示
 * - スペルチェック: 英語プロジェクトではセリフと地の文テキストのみに spellcheck="true" を付与し、日本語プロジェクトでは付与しない
 *   npx tsx packages/studio/dev/verify-a11y.ts <スクリーンショット保存先> [ポート（既定 5335、英語プロジェクトは +1）]
 * デフォルトテンプレートと英語の空プロジェクトを一時ディレクトリに作成して検証し、結果を1行ずつ OK / NG で出力する。
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { STUDIO_PAGE } from "../src/protocol.ts";

const shots = resolve(process.argv[2] ?? join(tmpdir(), "liminalia-verify-a11y"));
mkdirSync(shots, { recursive: true });
const port = Number(process.argv[3] ?? 5335);
const LIM = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");
const MOD = process.platform === "darwin" ? "Meta" : "Control";

const work = mkdtempSync(join(tmpdir(), "liminalia-verify-a11y-"));
const ja = join(work, "ja");
cpSync(resolve(import.meta.dirname, "../../../templates/default"), ja, { recursive: true });
const en = join(work, "en");
spawnSync(process.execPath, [LIM, "new", en, "--blank", "--lang", "en", "--title", "Spell"], { stdio: "ignore" });
writeFileSync(join(en, "scenario/start.lim"), ["# start", "@bg room.webp", "Akari \"I recieved the leter yesterday.\"", "The rain had stoped by morning.", ""].join("\n"));
writeFileSync(join(en, "cast.json"), `${JSON.stringify({ speakers: ["Akari"], cast: {} }, null, 2)}\n`);
const disk = (file: string) => readFileSync(join(ja, "scenario", `${file}.lim`), "utf8");

const servers: ChildProcess[] = [];
const stop = () => {
  for (const s of servers) s.kill();
  rmSync(work, { recursive: true, force: true });
};
process.on("exit", stop);
async function serve(dir: string, at: number): Promise<string> {
  const url = `http://localhost:${at}${STUDIO_PAGE}`;
  if (await fetch(url).then((r) => r.ok).catch(() => false)) throw new Error(`ポート ${at} はほかで使われています。止めてから流してください`);
  servers.push(spawn(process.execPath, [LIM, "studio", dir, "--port", String(at)], { stdio: "ignore", env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } }));
  for (let i = 0; ; i++) {
    if (await fetch(url).then((r) => r.ok).catch(() => false)) return url;
    if (i > 120) throw new Error("lim studio が起動しません");
    await new Promise((r) => setTimeout(r, 500));
  }
}

const results: string[] = [];
const ok = (name: string, cond: boolean, detail: unknown = "") => {
  const line = `${cond ? "OK  " : "NG  "} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`;
  results.push(line);
  console.log(line);
};
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });

async function open(url: string): Promise<Page> {
  const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
  // パーツパネルは初期状態で閉じているため localStorage 設定で開いた状態にしておく
  await context.addInitScript(`localStorage.setItem("liminalia.studio.tourDone", "1"); localStorage.setItem("liminalia.studio.closedPanels", '["flow"]')`);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/favicon|404|409|autoplay/i.test(m.text()) && errors.push(m.text()));
  await page.goto(url);
  await page.waitForSelector(".cm-content", { state: "attached" });
  await page.waitForTimeout(1500);
  return page;
}
const app = <T>(page: Page, code: string) => page.evaluate(`(() => { const s = window.__liminaliaStudioApp; const ed = s.debug.editor; ${code} })()`) as Promise<T>;
const editorText = (page: Page) => app<string>(page, "return ed.text()");
try {
  const jaUrl = await serve(ja, port);
  const enUrl = await serve(en, port + 1);

  // ---- パーツパネル（カーソル行の直後に挿入） ----
  const page = await open(jaUrl);
  await app(page, "ed.gotoLine(23)");
  await page.waitForTimeout(400);
  const lines0 = (await editorText(page)).split("\n").length;
  // パーツ要素のロール・フォーカス属性を確認し、検索欄で絞り込んで Enter で先頭パーツを挿入する
  const parts = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".blk-part")].slice(0, 20).every((p) => p.getAttribute("role") === "button" && p.tabIndex === 0 && !!p.getAttribute("aria-label")));
  await page.locator(".blk-search").focus();
  await page.keyboard.type("効果音");
  await page.waitForTimeout(300);
  const lines1 = (await editorText(page)).split("\n").length;
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  const afterSearch = await editorText(page);
  await page.locator(".blk-search").focus();
  await page.keyboard.press(`${MOD}+A`);
  await page.keyboard.type("背景");
  await page.waitForTimeout(300);
  await page.keyboard.press("ArrowDown");
  const partFocused = await page.evaluate(() => document.activeElement?.classList.contains("blk-part") ?? false);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  const afterPart = await editorText(page);
  await page.keyboard.press("Escape");
  await page.screenshot({ path: join(shots, "a11y-parts.png") });
  ok("パーツの欄: パーツは名前のあるボタンで、探して Enter で最初のパーツを足す", parts && afterSearch.split("\n").length === lines1 + 1 && afterSearch.includes("@se"), { parts, lines: [lines1, afterSearch.split("\n").length] });
  ok("パーツの欄: ↓ でパーツへ移り、Enter で足す", partFocused && afterPart.split("\n").length === afterSearch.split("\n").length + 1, { partFocused });

  // ⌘K クイックパレットの「パーツを挿入…」
  await page.locator(".script .cm-content").focus();
  await page.keyboard.press(`${MOD}+KeyK`);
  await page.waitForTimeout(300);
  await page.keyboard.type("パーツを挿入");
  await page.waitForTimeout(200);
  const quick = await page.locator(".quick-list li.on .quick-label").textContent();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  const reopened = await page.evaluate(() => [...document.querySelectorAll(".quick-list li .quick-kind")].some((e) => e.textContent !== ""));
  await page.keyboard.press("Escape");
  ok("⌘K: 「パーツを挿入…」でパーツの一覧を開く", quick === "パーツを挿入…" && reopened, { quick, reopened });
  // 挿入した行の自動保存完了を待ってから次の検証へ進む
  await page.waitForTimeout(1500);
  ok("足した行は台本に保存する", disk("start").split("\n").length >= lines0 + 2);

  // ---- フローチャート ----
  await page.keyboard.press("Control+2");
  await page.waitForSelector(".map-card");
  await page.waitForTimeout(600);
  const scroll = page.locator(".map-scroll");
  await scroll.focus();
  await page.waitForTimeout(300);
  const first = await page.evaluate(() => document.querySelector(".map-scroll")!.getAttribute("aria-activedescendant"));
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(500);
  const moved = await page.evaluate(() => {
    const scroll = document.querySelector(".map-scroll")!;
    const id = scroll.getAttribute("aria-activedescendant");
    const card = id ? document.getElementById(id) : null;
    return { role: scroll.getAttribute("role"), name: scroll.getAttribute("aria-label"), id, label: card?.getAttribute("aria-label") ?? null, focus: card?.classList.contains("is-focus") ?? false, data: card?.getAttribute("data-id") ?? null };
  });
  await page.screenshot({ path: join(shots, "a11y-map.png") });
  ok("フローチャート: 作業面に入るとカードを選び、↓ で下のカードへ移って読み上げに知らせる", !!first && !!moved.id && moved.id !== first && moved.focus && !!moved.label && moved.role === "group" && !!moved.name, { first, moved });
  await page.keyboard.press("Shift+F10");
  await page.waitForTimeout(300);
  const cardMenu = await page.locator(".ctx-menu .ctx-item").allTextContents();
  await page.keyboard.press("Escape");
  ok("フローチャート: Shift＋F10 でカードのメニューを開く", cardMenu.some((t) => t.includes("シーンを開く") || t.includes("開く")), cardMenu);
  await scroll.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  const opened = await app<{ file: string | null; line: number }>(page, "return { file: s.debug.file, line: ed.cursorLine() }");
  const label = moved.data?.split("#")[1] ?? "";
  const line = (await editorText(page)).split("\n")[opened.line - 1] ?? "";
  ok("フローチャート: Enter で選んでいるカードの場面の台本へ移る", !!label && line.trim() === `# ${label}`, { opened, line, label });
  await page.context().close();

  // ---- スペルチェック ----
  const enPage = await open(enUrl);
  // 関数オブジェクトを渡すと tsx が挿入する __name ヘルパーがブラウザ側で未定義エラーになるため、文字列式として evaluate に渡す
  const spell = (await enPage.evaluate(`(() => {
    const lines = [...document.querySelectorAll(".cm-line")];
    const marked = (i) => [...(lines[i]?.querySelectorAll('[spellcheck="true"]') ?? [])].map((e) => e.textContent).join("");
    return { command: marked(1), say: marked(2), prose: marked(3), content: document.querySelector(".cm-content")?.getAttribute("spellcheck") };
  })()`)) as { command: string; say: string; prose: string; content: string | null };
  ok("綴りの確認: 英語の作品は台詞と地の文の字面だけを確かめ、命令の行と話者の名前は確かめない", spell.command === "" && spell.say === '"I recieved the leter yesterday."' && spell.prose === "The rain had stoped by morning." && spell.content === "false", spell);
  await enPage.screenshot({ path: join(shots, "a11y-spell.png") });
  await enPage.context().close();
  const jaPage = await open(jaUrl);
  const jaSpell = await jaPage.evaluate(() => document.querySelectorAll('.cm-content [spellcheck="true"]').length);
  ok("綴りの確認: 日本語の作品には印を付けない", jaSpell === 0, jaSpell);
  await jaPage.context().close();
} finally {
  console.log("");
  for (const e of errors) console.log(`NG   画面のエラー — ${e}`);
  await browser.close();
  stop();
  writeFileSync(join(shots, "results.txt"), `${results.join("\n")}\n`);
}
