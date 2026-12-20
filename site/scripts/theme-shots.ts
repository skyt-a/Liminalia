/**
 * UI テーマ一覧のサンプルスクリーンショット撮影スクリプト（How-to「ゲーム全体の見た目をテーマで変える」用、出力名は theme-*）。
 * - game: デフォルトテンプレート（templates/default）からテーマごとに新規プロジェクトを作成してテーマを適用し（applyUiTheme / copyUiThemeAssets）、
 *   本編テキスト画面とセーブ画面、トップページのテーマ切り替えで使うコンフィグ画面を撮影する。縦画面専用のチャットテーマは 720×1280 のプロジェクトとして撮影する。
 * - studio: Studio の「ゲーム設定」からテーマを選択・適用・保存する手順を撮影する。
 *
 *   npx tsx site/scripts/theme-shots.ts [game|studio|all] [テーマID ...] [--lang en]   （省略時は all・全テーマ）
 *
 * --lang en 指定時は英語版ページ向け（public/shots/en/ 配下の同名ファイル）として、ゲームは英語翻訳適用状態（?lang=en）、Studio は英語 UI で撮影する。
 * 他の撮影スクリプトと競合しないようポート 5960〜5979 を使用する。
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { applyUiTheme, UI_THEMES, type UiConfig, type UiThemePreset } from "@liminalia/lang";
import { copyUiThemeAssets, loadProject } from "@liminalia/project";
import { findChromium } from "../../packages/cli/src/chromium.ts";
import { runNew } from "../../packages/cli/src/commands/new.ts";
import { startPlayerServer } from "../../packages/cli/src/web.ts";
import { outDir, Studio } from "./shots/lib.ts";
import type { Lang } from "./shots/story.ts";

const args = process.argv.slice(2);
const langAt = args.indexOf("--lang");
const LANG = (langAt >= 0 ? args.splice(langAt, 2)[1] : "ja") as Lang;
const OUT = outDir(LANG);
const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lim = resolve(site, "../packages/cli/bin/lim.mjs");

const PORT = 5960;
/** 本編画面として撮影するページ番号（デフォルトテンプレートの「ソウ『……お客さんか。めずらしいな』」で2人の立ち絵と名前欄が表示される場面）。 */
const TEXT_PAGE = 8;
/** チャットテーマは吹き出しが積み重なった状態を見せるため、少し先のページまで進めて撮影する。 */
const CHAT_PAGE = 11;

/** デフォルトテンプレートから一時プロジェクトを作成し、指定された UI テーマプリセットを適用する。 */
function themedProject(work: string, theme: UiThemePreset): string {
  const dir = join(work, theme.id);
  const portrait = theme.orientation === "portrait";
  runNew(dir, { title: "星を待つ丘", id: `theme_${theme.id}`, ...(portrait ? { screen: { width: 720, height: 1280 } } : {}) });
  const file = join(dir, "liminalia.json");
  const config = JSON.parse(readFileSync(file, "utf8")) as { ui?: UiConfig };
  copyUiThemeAssets(dir, theme);
  writeFileSync(file, `${JSON.stringify({ ...config, ...(LANG === "en" ? { languages: ["ja", "en"] } : {}), ui: applyUiTheme(config.ui ?? {}, theme) }, null, 2)}\n`);
  if (LANG === "en") addEnglish(dir);
  return dir;
}

/** 英語版撮影用: lim i18n で翻訳テンプレートを生成し、shots-en-home.en.json の対訳データを反映する。 */
function addEnglish(dir: string): void {
  execFileSync(process.execPath, [lim, "i18n", dir, "en"], { stdio: "ignore", cwd: resolve(site, "..") });
  const file = join(dir, "lang/en.json");
  const tr = JSON.parse(readFileSync(file, "utf8")) as { speakers: Record<string, string>; lines: Record<string, { source: string; text: string }> };
  const en = JSON.parse(readFileSync(join(site, "scripts/shots-en-home.en.json"), "utf8")) as { speakers: Record<string, string>; texts: Record<string, string> };
  const missing: string[] = [];
  for (const line of Object.values(tr.lines)) {
    const text = en.texts[line.source];
    if (text === undefined) missing.push(line.source);
    else line.text = text;
  }
  if (missing.length > 0) throw new Error(`訳がありません（shots-en-home.en.json に足す）:\n${missing.join("\n")}`);
  tr.speakers = { ...tr.speakers, ...en.speakers };
  writeFileSync(file, `${JSON.stringify(tr, null, 2)}\n`);
}

/** 撮影した PNG を拡大せず WebP に変換して一時 PNG を削除する。 */
function toWebp(png: string, name: string): void {
  execFileSync("cwebp", ["-quiet", "-q", "84", png, "-o", join(OUT, `${name}.webp`)]);
  rmSync(png, { force: true });
  console.log(`  ${name}`);
}

async function snap(page: Page, name: string): Promise<void> {
  // 開発サーバー専用の「ファイル名:行番号」表示を非表示にする
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>("body *")) if (el.children.length === 0 && /^[\w/-]+:\d+$/.test(el.textContent ?? "")) el.style.visibility = "hidden";
  });
  const png = join(OUT, `.${name}.png`);
  await page.screenshot({ path: png });
  toWebp(png, name);
}

async function gameShots(only: string[]): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "liminalia-themes-"));
  const browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
  try {
    for (const [i, theme] of UI_THEMES.entries()) {
      if (only.length > 0 && !only.includes(theme.id)) continue;
      console.log(`● ${theme.id}（${theme.name}）`);
      const dir = themedProject(work, theme);
      const project = loadProject(dir);
      const { server, url } = await startPlayerServer(project, PORT + i, true);
      try {
        const page = await browser.newPage({ viewport: { width: project.screen.width, height: project.screen.height }, deviceScaleFactor: 1, locale: LANG === "en" ? "en-US" : "ja-JP" });
        page.setDefaultTimeout(120_000);
        // セーブスロットに表示される日時が撮影ごとに変わらないようページ時刻を固定する
        await page.clock.setFixedTime(new Date("2026-11-01T20:00:00"));
        const skip = theme.orientation === "portrait" ? CHAT_PAGE : TEXT_PAGE;
        await page.goto(new URL(`?start=start&autostart=1&skip=${skip}${LANG === "en" ? "&lang=en" : ""}`, url).href, { waitUntil: "networkidle" });
        await page.waitForFunction((n) => {
          const l = window.__liminalia;
          return !!l && l.pages() >= n && l.host.waiting;
        }, skip);
        // 立ち絵のトランジションと文字送りが完了するまで待機する
        await page.waitForTimeout(2500);
        await snap(page, `theme-${theme.id}-text`);
        // セーブ画面（現在の進行状態をスロット 0 にセーブしてから開く）
        await page.evaluate(() => {
          const s = window.__liminalia!.system;
          s.saveTo(0);
          void s.openScreenByName?.("save");
        });
        await page.waitForTimeout(1500);
        await snap(page, `theme-${theme.id}-save`);
        if (["washi", "future", "pastel"].includes(theme.id)) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(800);
          await page.evaluate(() => void window.__liminalia!.system.openScreenByName?.("config"));
          await page.waitForTimeout(1500);
          await snap(page, `theme-${theme.id}-config`);
        }
        await page.close();
      } finally {
        await server.close();
      }
    }
  } finally {
    await browser.close();
    rmSync(work, { recursive: true, force: true });
  }
}

/** Studio の「ゲームの設定」でテーマを選んで適用する。 */
async function studioShots(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "liminalia-themes-studio-"));
  const dir = join(work, "hoshi");
  runNew(dir, { title: LANG === "en" ? "Waiting for Stars" : "星を待つ丘", id: "hoshi_wo_matsu_oka" });
  const s = await Studio.launch(dir, PORT + 15, LANG);
  try {
    s.page.setDefaultNavigationTimeout(120_000);
    await s.open();
    await s.view("ゲームの設定");
    await s.page.waitForTimeout(1500);
    const section = await s.gameSection("theme");
    const choose = section.getByRole("button", { name: s.t("テーマを変更") });
    await s.shot("theme-studio-section", { mark: [choose], full: true });
    await choose.click();
    const dialog = s.page.locator("dialog.game-theme-dialog");
    await dialog.waitFor();
    await s.page.waitForTimeout(600);
    await dialog.locator('.game-theme[data-theme-id="washi"]').click();
    await s.page.mouse.move(4, 4);
    await s.page.waitForTimeout(500);
    await s.shot("theme-studio-dialog", { mark: [dialog.locator('.game-theme[data-theme-id="washi"]'), dialog.getByRole("button", { name: s.t("適用"), exact: true })], clip: dialog });
    await dialog.getByRole("button", { name: s.t("適用"), exact: true }).click();
    // テーマを適用すると右のプレビューがメニュー表示に切り替わる（反映の遅延を避けるため Studio を再読み込みしてから撮影する）
    await s.page.waitForTimeout(3000);
    await s.open();
    await s.view("ゲームの設定");
    await s.page.getByRole("button", { name: s.t("メニュー"), exact: true }).first().click();
    await s.page.waitForTimeout(4000);
    await s.shot("theme-studio-applied", { mark: [section.locator(".game-theme-current")], full: true });

    // 今の見た目をオリジナルテーマとして保存する
    await section.getByRole("button", { name: s.t("テーマを変更") }).click();
    await dialog.waitFor();
    await dialog.getByRole("tab", { name: s.t("オリジナルテーマ") }).click();
    await s.page.waitForTimeout(400);
    await dialog.getByRole("button", { name: s.t("今の見た目をテーマとして保存") }).click();
    await dialog.locator(".game-theme-save-name").fill(LANG === "en" ? "Library" : "図書室");
    await s.page.waitForTimeout(400);
    await s.shot("theme-studio-save", { mark: [dialog.locator(".game-theme-save-row")], clip: dialog });
    await dialog.locator(".game-theme-save-row").getByRole("button", { name: s.t("保存"), exact: true }).click();
    // 保存すると設定が再読み込みされ、同じ「オリジナルテーマ」タブが開き直される
    await s.page.waitForTimeout(2500);
    await s.page.locator(".notice").waitFor({ state: "hidden", timeout: 15000 }).catch(() => {});
    const reopened = s.page.locator("dialog.game-theme-dialog[open]");
    await s.shot("theme-studio-original", { mark: [reopened.locator(".game-theme").first()], clip: reopened });
  } finally {
    await s.close();
    rmSync(work, { recursive: true, force: true });
  }
}

mkdirSync(OUT, { recursive: true });
const [what = "all", ...only] = args;
if (what === "game" || what === "all") await gameShots(only);
if (what === "studio" || what === "all") await studioShots();
