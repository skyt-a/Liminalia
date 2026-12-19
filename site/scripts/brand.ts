/**
 * ブランドロゴとアプリアイコン一式を生成するスクリプト（`npx tsx site/scripts/brand.ts`）。
 * public/brand/ に SVG と各サイズの PNG を出力し、public/favicon.svg も更新する。
 * - icon.svg: アプリアイコン（深いオブシディアンの角丸背景に光が差すアーチ扉）。favicon.svg は小サイズ表示向けに細部を簡略化した版
 * - logo.svg / logo-dark.svg: アイコンとワードマークの横並びロックアップ（ライト背景用 / ダーク背景用）
 * - wordmark.svg / wordmark-dark.svg: ワードマーク単体（"i" のドットを 4 光芒の星に置き換えた Zen Old Mincho のアウトライン）
 * - icon-<size>.png: アプリアイコンおよび PWA / ホーム画面用ラスタ画像
 * カラーパレットは Liminalia Atmospheric Glass（Deep Obsidian / Prism Sapphire / Platinum）。
 */
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { findChromium } from "../../packages/cli/src/chromium.ts";
import { wordmark } from "./wordmark.ts";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(site, "public/brand");

const INK = "#14162b";
const PAPER = "#f5f4fc";
const STAR_LIGHT = "#5b76f5";
const STAR_DARK = "#a5b4fc";

/** 4 光芒の星形 SVG パスを返す（cx, cy が中心座標、r が半径）。 */
const star = (cx: number, cy: number, r: number, fill: string) =>
  `<path d="M${cx} ${cy - r}Q${cx} ${cy} ${cx + r} ${cy}Q${cx} ${cy} ${cx} ${cy + r}Q${cx} ${cy} ${cx - r} ${cy}Q${cx} ${cy} ${cx} ${cy - r}Z" fill="${fill}"/>`;

/** アイコン本体の SVG 要素（100×100 座標系）。白を基調にペリウィンクル（#5b76f5）からオーキッド（#b878ae）へのグラデーションが差すアーチ扉を描く。 */
function iconBody(id: string, small = false): string {
  const stroke = small ? 4.2 : 2.4;
  return `<defs>
  <linearGradient id="${id}-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="0.65" stop-color="#faf9ff"/><stop offset="1" stop-color="#f3eef9"/></linearGradient>
  <linearGradient id="${id}-grad" x1="0.82" y1="0.06" x2="0.18" y2="0.96"><stop offset="0" stop-color="#5b76f5"/><stop offset="0.52" stop-color="#8a77d2"/><stop offset="1" stop-color="#b878ae"/></linearGradient>
  <linearGradient id="${id}-rim" x1="0.85" y1="0" x2="0.15" y2="1"><stop offset="0" stop-color="#5b76f5" stop-opacity="0.28"/><stop offset="1" stop-color="#b878ae" stop-opacity="0.28"/></linearGradient>
  <linearGradient id="${id}-door" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#ede9fa"/></linearGradient>
  <linearGradient id="${id}-floor" x1="0.5" y1="0" x2="0.5" y2="1"><stop offset="0" stop-color="#9e78c2" stop-opacity="0.24"/><stop offset="1" stop-color="#b878ae" stop-opacity="0"/></linearGradient>
</defs>
<rect width="100" height="100" rx="22.5" fill="url(#${id}-bg)"/>
${small ? "" : `<rect x="0.9" y="0.9" width="98.2" height="98.2" rx="21.6" fill="none" stroke="url(#${id}-rim)" stroke-width="1.5"/>`}
${small ? "" : `<path d="M47.5 81H69L84 99H41z" fill="url(#${id}-floor)"/>`}
${small ? "" : `<line x1="20" y1="81" x2="80" y2="81" stroke="#8a77d2" stroke-opacity="0.24" stroke-width="1" stroke-linecap="round"/>`}
<path d="M31 81V40a19 19 0 0 1 38 0v41z" fill="url(#${id}-grad)"/>
<path d="M31 81V40C31 28 39 22 48 24.5C51.5 25.5 53 29.5 53 35.5V86.5L31 81z" fill="url(#${id}-door)"/>
${small ? "" : `<path d="M53 35.5V86.5" fill="none" stroke="url(#${id}-grad)" stroke-opacity="0.42" stroke-width="1.2" stroke-linecap="round"/>`}
<path d="M31 81V40a19 19 0 0 1 38 0v41" fill="none" stroke="url(#${id}-grad)" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/>
${small ? star(78, 22, 6.8, `url(#${id}-grad)`) : star(77, 22, 5.6, `url(#${id}-grad)`)}`;
}

const icon = (id = "i", small = false) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${iconBody(id, small)}</svg>\n`;

const w = await wordmark("Lımınalıa", 600);
/** ワードマークの SVG パス群（em=1000 座標系）。ドットなし "ı" の上部に星形モチーフを配置する。 */
const wordBody = (ink: string, starFill: string) =>
  `<path d="${w.d}" fill="${ink}"/>${w.glyphs
    .filter((g) => g.char === "ı")
    .map((g) => star(Math.round(g.x + g.advance / 2 - 4), -575, 100, starFill))
    .join("")}`;
const WORD_BOX = { x: -20, y: -800, w: Math.ceil(w.width + 40), h: 840 };
const wordSvg = (ink: string, starFill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${WORD_BOX.x} ${WORD_BOX.y} ${WORD_BOX.w} ${WORD_BOX.h}">${wordBody(ink, starFill)}</svg>\n`;

/** 横並びロゴ SVG を生成する（高さ 100 のアイコンと、キャップハイトがアイコン高の約 60% になるワードマークを配置）。 */
function logoSvg(ink: string, starFill: string, id: string): string {
  const scale = 0.088;
  const gap = 22;
  const wordW = WORD_BOX.w * scale;
  const width = Math.ceil(100 + gap + wordW);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 100">
<g>${iconBody(id)}</g>
<g transform="translate(${100 + gap - WORD_BOX.x * scale} 79) scale(${scale})">${wordBody(ink, starFill)}</g>
</svg>\n`;
}

const files: Record<string, string> = {
  "icon.svg": icon("i"),
  "favicon.svg": icon("f", true),
  "wordmark.svg": wordSvg(INK, STAR_LIGHT),
  "wordmark-dark.svg": wordSvg(PAPER, STAR_DARK),
  "logo.svg": logoSvg(INK, STAR_LIGHT, "l"),
  "logo-dark.svg": logoSvg(PAPER, STAR_DARK, "d"),
};
for (const [name, svg] of Object.entries(files)) writeFileSync(join(OUT, name), svg);
writeFileSync(join(site, "public/favicon.svg"), files["favicon.svg"]!);

// 各サイズの PNG アイコン（アプリアイコン・ホーム画面用、角丸の外側は透過）を Chromium でラスタライズ出力する
const browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
const page = await browser.newPage();
for (const size of [1024, 512, 256, 192, 180, 128, 64, 32]) {
  const svg = size <= 32 ? files["favicon.svg"]! : files["icon.svg"]!;
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: join(OUT, `icon-${size}.png`), omitBackground: true });
}
await browser.close();
console.log(Object.keys(files).join(" "), "icon-*.png");
