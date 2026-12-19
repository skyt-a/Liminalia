/**
 * トップページのインタラクティブガイド開始前ポスター画像（public/shots/demo-guide-start.webp および英語版）と、
 * ショーケースページのサンプルプロジェクト画面（public/shots/showcase-lighthouse.webp, showcase-lighthouse-en.webp）を撮影するスクリプト。
 * ガイド（site/guide/）はタイトル画面を持たない設定（titleScreen: false）のため、`lim shot` で 1 ページ目を撮影して WebP 化する。
 *
 *   node site/scripts/shots-demo.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lim = resolve(site, "../packages/cli/bin/lim.mjs");
const work = mkdtempSync(join(tmpdir(), "liminalia-shots-demo-"));
try {
  // 日本語版と英語版（翻訳データは guide/lang/en.json）。実行環境のロケールに左右されないよう --lang を明示して撮影する
  for (const [lang, out] of [["ja", "public/shots/demo-guide-start.webp"], ["en", "public/shots/en/demo-guide-start.webp"]]) {
    const png = join(work, `guide-start-${lang}.png`);
    // 開発モード時のみ右上に表示される現在位置バッジ（.status）を除去してから撮影する
    execFileSync(process.execPath, [lim, "shot", join(site, "guide"), "start", "--skip", "1", "--settle", "--lang", lang, "--eval", "document.querySelectorAll('.status').forEach((e) => e.remove())", "--out", png], { stdio: "inherit", cwd: resolve(site, "..") });
    execFileSync("cwebp", ["-quiet", "-q", "82", png, "-o", join(site, out)]);
    console.log(out);
  }
  // ショーケース掲載のサンプルプロジェクト（examples/ の日本語版と英語版、2 人の立ち絵が並ぶ 6 ページ目）
  for (const [dir, name] of [["lighthouse", "showcase-lighthouse"], ["lighthouse-en", "showcase-lighthouse-en"]]) {
    const shot = join(work, `${name}.png`);
    execFileSync(process.execPath, [lim, "shot", join(site, "../examples", dir), "start", "--skip", "6", "--settle", "--eval", "document.querySelectorAll('.status').forEach((e) => e.remove())", "--out", shot], { stdio: "inherit", cwd: resolve(site, "..") });
    execFileSync("cwebp", ["-quiet", "-q", "82", shot, "-o", join(site, `public/shots/${name}.webp`)]);
    console.log(`public/shots/${name}.webp`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
