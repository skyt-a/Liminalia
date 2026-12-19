/**
 * デスクトップ版 Studio のアプリアイコン一式を生成するスクリプト（npx tsx packages/studio-desktop/scripts/icons.ts）。
 * resources/icon.svg（32px 以下は icon-small.svg）から resources/icon.icns（macOS）、resources/icon.ico（Windows）、
 * resources/icon.png（512px）を出力する（生成ファイルはリポジトリにコミットする）。
 * macOS 用アイコンは HIG の規定（1024px キャンバス内に 824px の角丸正方形）に合わせて余白（inset）を設ける。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";

const RES = resolve(import.meta.dirname, "../resources");
const svg = readFileSync(join(RES, "icon.svg"), "utf8");
/** 32px 以下の小サイズ用にはディテールを簡略化した SVG（icon-small.svg）を使用する。 */
const small = readFileSync(join(RES, "icon-small.svg"), "utf8");
const work = mkdtempSync(join(tmpdir(), "liminalia-icons-"));

const browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
const page = await browser.newPage();
/** size × size の正方形キャンバスに inset 比率の余白を設けて SVG をラスタライズし PNG 保存する。 */
async function render(size: number, inset: number, file: string): Promise<void> {
  const body = Math.round(size * (1 - inset * 2));
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}body{display:grid;place-items:center;width:${size}px;height:${size}px}svg{display:block;width:${body}px;height:${body}px}</style>${body <= 32 ? small : svg}`,
  );
  await page.screenshot({ path: file, omitBackground: true });
}

// macOS: .iconset ディレクトリを生成して iconutil で .icns に変換
const set = join(work, "icon.iconset");
mkdirSync(set);
for (const base of [16, 32, 128, 256, 512]) {
  await render(base, 100 / 1024, join(set, `icon_${base}x${base}.png`));
  await render(base * 2, 100 / 1024, join(set, `icon_${base}x${base}@2x.png`));
}
execFileSync("iconutil", ["-c", "icns", set, "-o", join(RES, "icon.icns")]);

// Windows: PNG フレーム格納形式の .ico を生成（Windows Vista 以降対応）
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs: Buffer[] = [];
for (const size of sizes) {
  const file = join(work, `win-${size}.png`);
  await render(size, 0, file);
  pngs.push(readFileSync(file));
}
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((size, i) => {
  const at = 6 + 16 * i;
  header.writeUInt8(size >= 256 ? 0 : size, at);
  header.writeUInt8(size >= 256 ? 0 : size, at + 1);
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(pngs[i]!.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += pngs[i]!.length;
});
writeFileSync(join(RES, "icon.ico"), Buffer.concat([header, ...pngs]));

// ウィンドウアイコン用 PNG（Linux および開発起動時用）
await render(512, 0, join(RES, "icon.png"));
await browser.close();
console.log("resources/icon.icns, icon.ico, icon.png");
