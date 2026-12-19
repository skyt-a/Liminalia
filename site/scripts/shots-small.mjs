/**
 * 記事用スクリーンショット（public/shots/ 配下の .webp、元幅 1800px 前後）から、幅 900px の縮小版を public/shots/w900/ に生成するスクリプト。
 * 本文カラムの最大幅は 720px のため、標準解像度（1x）ディスプレイでは縮小版が選択される（rehype-image-size.ts が srcset を自動付与）。
 * トップページ冒頭のガイド画面と組版サンプル（表示幅約 600px）については、幅 640px 版も public/shots/w640/ に生成する。
 * 元画像以上の更新時刻を持つ縮小版が既にあればスキップする。w900/ と w640/ は Git 管理外とし、ビルド時に毎回生成する。
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../public/shots");
/** 幅 640px 版も追加生成する対象画像（トップページ冒頭のガイド画面と組版サンプル）。 */
const W640 = new Set(["demo-guide-start.webp", "en/demo-guide-start.webp", "typeset-game.webp", "en/typeset-game.webp"]);
let made = 0;
let kept = 0;
// public/shots 直下および言語別サブディレクトリ（en/）の元画像を列挙する（生成先の w900/・w640/ と隠しファイルは除外）
const files = readdirSync(dir, { recursive: true })
  .map((path) => String(path).split(sep).join("/"))
  .filter((path) => path.endsWith(".webp") && !/^w\d+\//.test(path) && !path.split("/").some((part) => part.startsWith(".")));
async function resize(name) {
  const src = join(dir, name);
  const source = statSync(src);
  const widths = W640.has(name) ? [900, 640] : [900];
  let meta;
  for (const width of widths) {
    const dst = join(dir, `w${width}`, name);
    if (existsSync(dst) && statSync(dst).mtimeMs >= source.mtimeMs) {
      kept++;
      continue;
    }
    meta ??= await sharp(src).metadata();
    if (!meta.width || meta.width <= 1000) continue;
    mkdirSync(dirname(dst), { recursive: true });
    const pending = join(dirname(dst), `.${basename(dst)}.${process.pid}.webp`);
    try {
      await sharp(src).resize({ width }).webp({ quality: 80 }).toFile(pending);
      const finalSource = statSync(src);
      if (finalSource.ino !== source.ino || finalSource.mtimeMs !== source.mtimeMs || finalSource.size !== source.size) continue;
      utimesSync(pending, source.atimeMs / 1000, source.mtimeMs / 1000);
      renameSync(pending, dst);
      made++;
    } finally {
      rmSync(pending, { force: true });
    }
  }
}
// 数百枚を一括展開せず、WebP の符号化中に次の画像を処理する。
const queue = files.values();
async function worker() {
  for (const file of queue) await resize(file);
}
await Promise.all([worker(), worker(), worker()]);
console.log(`写真の小さい版（幅 900、トップの一部は 640 も）: 作成 ${made} 枚、そのまま ${kept} 枚`);
