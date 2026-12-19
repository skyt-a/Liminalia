/**
 * ワードマーク用 SVG パス生成スクリプト（Zen Old Mincho のグリフ輪郭を SVG の <path> に変換する）。
 * 閲覧環境にフォントがなくても同一形状で描画できるよう、文字をアウトライン化して保持する。
 *   npx tsx site/scripts/wordmark.ts "Liminalia" 600   → path の d 属性値と幅・高さ（1em = 1000 単位）を出力
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Blob, Buffer, Face, Font, shape } from "harfbuzzjs";

const require = createRequire(import.meta.url);
const fontverter = require("fontverter") as { convert(buf: globalThis.Buffer, to: string): Promise<globalThis.Buffer> };

export interface Placed {
  char: string;
  x: number;
  advance: number;
}

export async function wordmark(text: string, weight = 600, tracking = 0): Promise<{ d: string; width: number; glyphs: Placed[] }> {
  const file = require.resolve(`@fontsource/zen-old-mincho/files/zen-old-mincho-latin-${weight}-normal.woff2`);
  const ttf = await fontverter.convert(readFileSync(file), "truetype");
  const face = new Face(new Blob(new Uint8Array(ttf)));
  const font = new Font(face);
  font.setScale(1000, 1000);
  const buf = new Buffer();
  buf.addText(text);
  buf.guessSegmentProperties();
  shape(font, buf);
  let x = 0;
  const parts: string[] = [];
  const glyphs: Placed[] = [];
  const chars = [...text];
  for (const g of buf.getGlyphInfosAndPositions()) {
    glyphs.push({ char: chars[g.cluster] ?? "", x, advance: g.xAdvance ?? 0 });
    const d = font.glyphToPath(g.codepoint);
    // フォント座標系は上向きが正のため、SVG 座標系に合わせて Y 軸を反転し X オフセットを加算する
    parts.push(transform(d, x + (g.xOffset ?? 0), -(g.yOffset ?? 0)));
    x += (g.xAdvance ?? 0) + tracking;
  }
  return { d: parts.join(""), width: x - tracking, glyphs };
}

/** path の座標を (dx, dy) ずらし、y を反転する。 */
function transform(d: string, dx: number, dy: number): string {
  return d.replace(/([MLQCZ])([^MLQCZ]*)/g, (_, cmd: string, args: string) => {
    const nums = args.trim() ? args.trim().split(/[\s,]+/).map(Number) : [];
    const out: number[] = [];
    for (let i = 0; i < nums.length; i += 2) out.push(round(nums[i]! + dx), round(-nums[i + 1]! + dy));
    return cmd + out.join(" ");
  });
}
const round = (n: number) => Math.round(n * 10) / 10;

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await wordmark(process.argv[2] ?? "Liminalia", Number(process.argv[3] ?? 600));
  console.log(JSON.stringify(r));
}
