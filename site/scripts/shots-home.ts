/**
 * トップページ（src/components/Home.astro）掲載のゲーム画面スクリーンショットと OGP 共有画像を生成するスクリプト。
 * 日本語版は public/shots/ と public/og.png、英語版（--lang en）は public/shots/en/ と public/og-en.png に出力する。
 * - typeset-game, typeset-game-narrow: 標準テンプレートの物語 5 ページ目（narrow 版はメッセージウィンドウ周辺をトリミング）
 * - p-save, p-config: 3 スロット分セーブした状態のセーブ画面と、コンフィグ画面の「テキスト」タブ
 * - og: OGP 画像（1200×630、左側にロゴとキャッチコピー、右側に typeset-game を配置）
 * 冒頭のガイド開始画面（demo-guide-start）は scripts/shots-demo.mjs 側で撮影する。
 * 標準テンプレート（templates/default）を一時ディレクトリへコピーし、章設定（chapters / ui.chapterNames）と英語翻訳（shots-en-home.en.json）を適用して撮影する。
 * 既存ファイルと視覚的差分がない画像は上書きしない。
 *
 *   npx tsx site/scripts/shots-home.ts [typeset|player|og …] [--lang en]   （引数省略時はすべて生成）
 *
 * 他ジョブとの競合を避けるためポート 5990〜5999 を使用する（要 cwebp）。
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright-core";
import { loadProject } from "@liminalia/project";
import { findChromium } from "../../packages/cli/src/chromium.ts";
import { startPlayerServer } from "../../packages/cli/src/web.ts";
import { sameLook } from "./shots/lib.ts";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(site, "..");
const lim = join(repo, "packages/cli/bin/lim.mjs");
const args = process.argv.slice(2);
const langAt = args.indexOf("--lang");
const LANG = langAt >= 0 ? args.splice(langAt, 2)[1] : "ja";
if (LANG !== "ja" && LANG !== "en") throw new Error(`--lang は ja か en です: ${LANG}`);
const EN = LANG === "en";
const OUT = join(site, EN ? "public/shots/en" : "public/shots");
const LOCALE = EN ? "en-US" : "ja-JP";
const PORT = 5990;

/** 生成した画像を出力先へ配置する。既存ファイルと視覚的差分がなければ更新せず破棄する。 */
async function place(fresh: string, dest: string, label: string): Promise<void> {
  if (existsSync(dest) && (await sameLook(dest, fresh))) {
    rmSync(fresh, { force: true });
    console.log(`  ${label}（変わらず）`);
    return;
  }
  // 一時ディレクトリと出力先が別ボリューム（クロスデバイス）でも失敗しないようコピー後に元ファイルを削除する
  cpSync(fresh, dest);
  rmSync(fresh, { force: true });
  console.log(`  ${label}`);
}

/**
 * PNG 画像を cwebp で WebP に変換して配置する。
 * crop 指定時は [left, top, width, height] で切り抜き、resize 指定時は切り抜き後に [width, height] へリサイズする。
 */
async function toWebp(png: string, name: string, quality = 82, crop?: [number, number, number, number], resize?: [number, number]): Promise<void> {
  const fresh = join(OUT, `.${name}.new.webp`);
  execFileSync("cwebp", ["-quiet", "-q", String(quality), ...(crop ? ["-crop", ...crop.map(String)] : []), ...(resize ? ["-resize", ...resize.map(String)] : []), png, "-o", fresh]);
  await place(fresh, join(OUT, `${name}.webp`), name);
}

/** 開発用ステータス表示（.status）を非表示にし、実行中のアニメーションを完了状態に進めてから PNG スクリーンショットを保存する。 */
async function snap(page: Page, png: string): Promise<void> {
  await page.evaluate(() => {
    document.querySelectorAll(".status").forEach((e) => e.remove());
    document.getAnimations().forEach((a) => {
      try {
        a.finish();
      } catch {
        // 無限反復アニメーション（effectTiming.iterations === Infinity）は finish() が例外を投げるためそのままにする
      }
    });
  });
  await page.screenshot({ path: png });
}

/** 指定したシナリオ位置（skip ページ目のクリック待ち状態）を対象言語設定で開いて待機する。 */
async function goto(page: Page, url: string, start: string, skip: number): Promise<void> {
  await page.goto(new URL(`?start=${encodeURIComponent(start)}&skip=${skip}&autostart=1&lang=${LANG}`, url).href, { waitUntil: "networkidle" });
  await page.waitForFunction((n) => {
    const l = window.__liminalia;
    return !!l && l.pages() >= n && l.host.waiting;
  }, skip);
  await page.waitForFunction(() => window.__liminalia?.shotReady?.() !== false, null, { timeout: 60_000 }).catch(() => undefined);
  // 立ち絵のトランジションとテキスト送りが完了するまで待機する
  await page.waitForTimeout(2500);
}

/** 標準テンプレートに章定義と英語翻訳データを追加した撮影用一時プロジェクトを構築する。 */
function templateProject(work: string): string {
  const dir = join(work, "hoshi");
  const kit = join(repo, "templates/default");
  mkdirSync(dir, { recursive: true });
  for (const name of ["assets", "scenario", "cast.json"]) cpSync(join(kit, name), join(dir, name), { recursive: true });
  const config = JSON.parse(readFileSync(join(kit, "liminalia.json"), "utf8"));
  writeFileSync(
    join(dir, "liminalia.json"),
    `${JSON.stringify(
      {
        ...config,
        languages: ["ja", "en"],
        chapters: [
          { id: "c1", number: "第一章", title: "星を待つ丘", files: ["start"] },
          { id: "c2", number: "終章", title: "朝の坂道", files: ["epilogue"] },
        ],
        ui: { ...config.ui, chapterNames: { start: "第一章　星を待つ丘", "start#night": "第二章　星の降る夜", "start#menu": "第二章　星の降る夜", epilogue: "終章　朝の坂道" } },
      },
      null,
      2,
    )}\n`,
  );
  // `lim i18n` で生成した翻訳テンプレート（lang/en.json）に原文ごとの英語訳を設定する
  execFileSync(process.execPath, [lim, "i18n", dir, "en"], { stdio: "ignore", cwd: repo });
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
  return dir;
}

async function template(work: string, what: Set<string>): Promise<void> {
  console.log("● ひな形の物語");
  const project = loadProject(templateProject(work));
  const { server, url } = await startPlayerServer(project, PORT + 1, true);
  const browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
  try {
    if (what.has("typeset")) {
      // 組版サンプル: 5 ページ目（「息を整えながら……」）。モバイル向け narrow 版はメッセージ枠周辺を 800×270 で切り出す
      // （英語テキストは横幅が広いため、日本語版の切り抜き範囲 88,424 800×270 より広い領域を切り出してから 800×270 に縮小する）
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale: LOCALE });
      page.setDefaultTimeout(120_000);
      await goto(page, url, "start", 5);
      const png = join(work, "typeset.png");
      await snap(page, png);
      await toWebp(png, "typeset-game", 84);
      if (EN) await toWebp(png, "typeset-game-narrow", 84, [60, 388, 900, 304], [800, 270]);
      else await toWebp(png, "typeset-game-narrow", 84, [88, 424, 800, 270]);
      await page.close();
    }
    if (what.has("player")) {
      // セーブ画面: 章とプレイ時間を変えた 3 場面のセーブデータを作成する（タイムスタンプは撮影ごとに変わらないよう固定）
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, locale: LOCALE });
      page.setDefaultTimeout(120_000);
      await page.clock.setFixedTime(new Date("2026-11-06T14:34:00"));
      const places: [string, number, number][] = [
        ["start", 6, 12], // 扉につるされた小さな鈴が……
        ["start#night", 1, 38], // 日が落ちると……
        ["epilogue", 4, 65], // 「明けるよ。毎晩ちゃんと……」
      ];
      for (const [i, [start, skip, minutes]] of places.entries()) {
        await goto(page, url, start, skip);
        const ok = await page.evaluate(
          ([slot, ms]) => {
            const s = window.__liminalia!.system as unknown as { playMs: number; playFrom: number | null; saveTo(slot: number): boolean };
            // セーブスロットに表示されるプレイ時間を撮影用の指定値に書き換える
            s.playMs = ms;
            s.playFrom = s.playFrom === null ? null : performance.now();
            return s.saveTo(slot);
          },
          [i, minutes * 60_000] as const,
        );
        if (!ok) throw new Error(`セーブできませんでした: ${start}`);
      }
      await page.evaluate(() => void (window.__liminalia!.system as unknown as { openScreenByName(n: string): Promise<boolean> }).openScreenByName("save"));
      await page.waitForTimeout(1500);
      let png = join(work, "save.png");
      await snap(page, png);
      await toWebp(png, "p-save");
      // コンフィグ画面（初期表示の「テキスト」タブ）を開いて撮影する
      await page.keyboard.press("Escape");
      await page.waitForTimeout(800);
      await page.evaluate(() => void (window.__liminalia!.system as unknown as { openScreenByName(n: string): Promise<boolean> }).openScreenByName("config"));
      await page.waitForTimeout(1500);
      png = join(work, "config.png");
      await snap(page, png);
      await toWebp(png, "p-config");
      await page.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

/** OGP 共有画像（1200×630、左にロゴとキャッチコピー、右に typeset-game のスクリーンショット）を HTML レンダリングで生成する。 */
async function og(work: string): Promise<void> {
  console.log("● 共有用の画像");
  const file = (p: string) => pathToFileURL(join(site, "public", p)).href;
  const heading = EN ? "A visual novel editor<br>you can talk<br>your story through<br>with AI" : "AI と相談して書ける<br>ノベルゲームの<br>制作ツール";
  const lead = EN ? "Syntax checks and all-route tests<br>catch mistakes before you play" : "構文チェックと全ルートテストで<br>遊ぶ前にミスが見つかる";
  const html = `<!doctype html><html lang="${LANG}"><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Zen+Old+Mincho:wght@600&display=block" rel="stylesheet">
<style>
html,body{margin:0;width:1200px;height:630px;background:#121113;color:#eeeef0;font-family:"Helvetica Neue","Hiragino Sans",sans-serif;overflow:hidden}
.wrap{position:absolute;inset:0;display:grid;grid-template-columns:520px 1fr;gap:48px;align-items:center;padding:0 64px}
.logo{height:44px;margin-bottom:48px}
h1{font-family:"Zen Old Mincho",serif;font-weight:600;font-size:52px;line-height:${EN ? 1.3 : 1.45};margin:0;letter-spacing:.01em}
p{font-size:24px;line-height:${EN ? 1.6 : 1.75};color:#b5b2bc;margin:28px 0 0}
.shot{width:100%;border-radius:12px;border:1px solid #3c393f;display:block}
</style></head><body><div class="wrap">
<div><img class="logo" src="${file("brand/logo-dark.svg")}"><h1>${heading}</h1><p>${lead}</p></div>
<div><img class="shot" src="${file(EN ? "shots/en/typeset-game.webp" : "shots/typeset-game.webp")}"></div>
</div></body></html>`;
  const page = join(work, "og.html");
  writeFileSync(page, html);
  const name = EN ? "og-en.png" : "og.png";
  const browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
  try {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    await tab.goto(pathToFileURL(page).href, { waitUntil: "networkidle" });
    await tab.evaluate(() => document.fonts.ready);
    const fresh = join(work, name);
    await tab.screenshot({ path: fresh });
    await place(fresh, join(site, "public", name), name);
  } finally {
    await browser.close();
  }
}

mkdirSync(OUT, { recursive: true });
const what = new Set(args.length > 0 ? args : ["typeset", "player", "og"]);
const work = mkdtempSync(join(tmpdir(), "liminalia-shots-home-"));
try {
  if (what.has("typeset") || what.has("player")) await template(work, what);
  if (what.has("og")) await og(work);
} finally {
  rmSync(work, { recursive: true, force: true });
}
