/** トップページに掲載する「ブラウザで試す」プレイグラウンドの画面スクリーンショットを、ローカルの Astro プレビューサーバーから撮影するスクリプト。 */
import { join } from "node:path";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { findChromium } from "../../packages/cli/src/chromium.ts";
import { outDir } from "./shots/lib.ts";

const base = process.argv[2];
if (!base) throw new Error("使い方: node --import tsx scripts/shots-try.ts <ローカルのプレビュー URL>");
const browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
try {
  for (const lang of ["ja", "en"] as const) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
    await page.goto(new URL(lang === "ja" ? "/try/" : "/en/try/", base).href);
    await page.locator("#try-editor .cm-content").waitFor();
    await page.locator("#try-restart").click();
    await page.frameLocator("#try-player").locator(".message .text").filter({ hasText: /./ }).first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const frame = page.locator(".try");
    await frame.scrollIntoViewIfNeeded();
    const { x, y, width } = (await frame.boundingBox())!;
    const { height } = (await page.locator(".try-write").boundingBox())!;
    const png = await page.screenshot({ clip: { x, y, width, height }, animations: "disabled" });
    await sharp(png).resize({ width: 1280 }).webp({ quality: 82 }).toFile(join(outDir(lang), "home-try.webp"));
    await page.close();
  }
} finally {
  await browser.close();
}
