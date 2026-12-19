/**
 * 再撮影したスクリーンショットが既存画像と視覚的に同一か判定する（同一であれば既存画像を維持し、不要なバイナリ差分を作らない）。
 * 画像デコードは lib.ts の sameLook（sharp）で行い、このモジュールは生の RGB ピクセル配列のみで判定する（単体テスト容易性のため）。
 *
 * 判定基準:
 * - 明瞭な差分ピクセル（いずれかの RGB チャンネル差が 24 超）が全体の 0.01% 以上あれば「変化あり」と判定する。
 * - 0.01% 未満でも、差分ピクセルが文字サイズ程度の塊（2px 以内に隣接する 40px 以上のクラスタで、幅・高さとも 6px 以上、
 *   かつチャンネル差 96 超の強い差分ピクセルを 10px 以上含む）を形成していれば「変化あり」と判定する。
 *   （例: ラベル 4 文字の変化は約 150px・幅 26×高さ 12px 程度で画像全体の 0.008% に満たないが、このクラスタ判定で検出できる。
 *   一方、フェード途中の薄い文字などは強い差分ピクセルを含まないため誤検出しにくい。）
 * - それ以外の散発的な微差（フォントのサブピクセルにじみ、1px 程度の境界ずれ、WebP 再圧縮ノイズ）は「同一」とみなす。
 * - 除外領域（ignore: 点滅アイコン、日時表示、文字送り途中の本文など moving.ts で検出した領域）内の差分はカウントしない。
 * - パーティクル領域（particles: 雨・雪などの canvas 領域）は、パーティクルを非表示にして撮影した画像（clean）と既存画像を比較する。
 *   今回撮影した画像と clean の差分から現在のパーティクル粒の最大クラスタサイズと総ピクセル数を計測し、
 *   既存画像と clean の差分が同規模以下（クラスタサイズ 1.5 倍以内、総差分ピクセル数 2 倍以内）ならパーティクル位置の違いのみとみなして「同一」とする。
 */

/** デコード済み画像のピクセルデータ（アルファチャンネルを除いた RGB 3バイト並び）。 */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

/** 明瞭な差分ピクセルとみなす RGB いずれかのチャンネル差の閾値。 */
const CLEAR = 24;
/** 画像全体に対する明瞭な差分ピクセル数の割合閾値。これ以上なら変化ありとみなす（WebP 再圧縮のみの揺れは実測で約 0.001%）。 */
const SPREAD = 0.0001;
/** 同一クラスタとして連結する差分ピクセル間の最大距離（縦横 GAP ピクセル以内）。 */
const GAP = 2;
/** 有意な文字・UI 変化とみなすクラスタの最小ピクセル数、最小幅・高さ（px）、および強い差分（チャンネル差 STRONG 超）の最小ピクセル数。 */
const CLUMP = 40;
const SIDE = 6;
const STRONG = 96;
const STRONG_COUNT = 10;

/** 連結した差分ピクセルのクラスタ情報（総ピクセル数、強い差分ピクセル数、外接矩形の幅・高さ）。 */
interface Clump {
  count: number;
  strong: number;
  width: number;
  height: number;
}

/** 2枚の画像の比較結果。differ は明瞭な差分ピクセル数、clump は最大クラスタ（有意クラスタがあれば優先）。 */
export interface LookDiff {
  differ: number;
  pixels: number;
  clump: Clump | null;
}

/** 画像内の矩形領域（ピクセル座標）。 */
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 指定した矩形領域群に含まれるピクセルを 1 としたマスク配列を生成する。 */
function areaMask(width: number, height: number, areas: Area[]): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (const r of areas)
    for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(height, Math.ceil(r.y + r.height)); y++)
      for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(width, Math.ceil(r.x + r.width)); x++) mask[y * width + x] = 1;
  return mask;
}

/** 差分ピクセルのマスク（1: 明瞭な差分、2: 強い差分）と総数を返す。only を渡した場合はマスク値が 1 のピクセルのみ比較する。 */
function differMask(a: Pixels, b: Pixels, only?: Uint8Array): { mask: Uint8Array; differ: number } {
  const pixels = a.width * a.height;
  const mask = new Uint8Array(pixels);
  let differ = 0;
  for (let k = 0, i = 0; k < pixels; k++, i += 3) {
    if (only && !only[k]) continue;
    const d = Math.max(Math.abs(a.data[i]! - b.data[i]!), Math.abs(a.data[i + 1]! - b.data[i + 1]!), Math.abs(a.data[i + 2]! - b.data[i + 2]!));
    if (d > CLEAR) {
      mask[k] = d > STRONG ? 2 : 1;
      differ++;
    }
  }
  return { mask, differ };
}

/** 差分マスク上で縦横 GAP ピクセル以内に隣接する差分ピクセルを連結してクラスタ一覧を返す。 */
function clumpsOf(mask: Uint8Array, width: number, height: number): Clump[] {
  const pixels = width * height;
  const seen = new Uint8Array(pixels);
  const stack: number[] = [];
  const out: Clump[] = [];
  for (let start = 0; start < pixels; start++) {
    if (!mask[start] || seen[start]) continue;
    seen[start] = 1;
    stack.push(start);
    let count = 0;
    let strong = 0;
    let left = width;
    let top = height;
    let right = 0;
    let bottom = 0;
    while (stack.length > 0) {
      const at = stack.pop()!;
      count++;
      if (mask[at] === 2) strong++;
      const x = at % width;
      const y = (at - x) / width;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let yy = Math.max(0, y - GAP); yy <= Math.min(height - 1, y + GAP); yy++) {
        for (let xx = Math.max(0, x - GAP); xx <= Math.min(width - 1, x + GAP); xx++) {
          const j = yy * width + xx;
          if (mask[j] && !seen[j]) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
    }
    out.push({ count, strong, width: right - left + 1, height: bottom - top + 1 });
  }
  return out;
}

/** 2枚の画像の差分を計測する（画像サイズが異なる場合は null）。ignore 領域内の差分は除外する。 */
export function lookDiff(a: Pixels, b: Pixels, ignore: Area[] = []): LookDiff | null {
  if (a.width !== b.width || a.height !== b.height) return null;
  const { width, height } = a;
  const pixels = width * height;
  const { mask } = differMask(a, b);
  if (ignore.length > 0) {
    const skip = areaMask(width, height, ignore);
    for (let k = 0; k < pixels; k++) if (skip[k]) mask[k] = 0;
  }
  let differ = 0;
  for (let k = 0; k < pixels; k++) if (mask[k]) differ++;
  // 差分ピクセル割合が閾値以上ならクラスタ解析を行うまでもなく変化ありと確定する
  if (differ === 0 || differ / pixels >= SPREAD) return { differ, pixels, clump: null };
  let clump: LookDiff["clump"] = null;
  for (const found of clumpsOf(mask, width, height))
    if (!clump || isClump(found) > isClump(clump) || (isClump(found) === isClump(clump) && found.count > clump.count)) clump = found;
  return { differ, pixels, clump };
}

/** 文字サイズ以上の有意な差分クラスタか判定する（ソート・比較しやすいよう 1 または 0 を返す）。 */
const isClump = (c: Clump): number => (c.count >= CLUMP && c.strong >= STRONG_COUNT && c.width >= SIDE && c.height >= SIDE ? 1 : 0);

/** パーティクル領域の比較用データ。areas はパーティクルキャンバスのピクセル領域、clean はパーティクル非表示で撮影した画像。 */
export interface ParticleLook {
  areas: Area[];
  clean: Pixels;
}

/** パーティクル差分として許容する最大クラスタサイズの倍率上限と、総差分ピクセル数の倍率上限。 */
const PARTICLE_SIZE = 1.5;
const PARTICLE_TOTAL = 2;

/**
 * 2枚の画像の見た目が実質的に同一か判定する（判定基準はファイル先頭コメントを参照）。a が既存画像、b が新規撮影画像。
 * particles を渡した場合は、パーティクル領域についてパーティクル非表示画像（clean）を基準に比較する。
 */
export function samePixels(a: Pixels, b: Pixels, ignore: Area[] = [], particles?: ParticleLook): boolean {
  const areas = particles?.areas ?? [];
  const d = lookDiff(a, b, [...ignore, ...areas]);
  if (!d) return false;
  if (d.differ / d.pixels >= SPREAD) return false;
  if (d.clump && isClump(d.clump)) return false;
  return areas.length === 0 || sameUnderParticles(a, b, particles!, ignore);
}

/** パーティクル領域において、既存画像（old）と clean の差分が、新規画像（fresh）のパーティクル差分と同規模以内に収まっているか判定する。 */
function sameUnderParticles(old: Pixels, fresh: Pixels, { areas, clean }: ParticleLook, ignore: Area[]): boolean {
  const { width, height } = old;
  if (clean.width !== width || clean.height !== height) return false;
  const inside = areaMask(width, height, areas);
  if (ignore.length > 0) {
    const skip = areaMask(width, height, ignore);
    for (let k = 0; k < inside.length; k++) if (skip[k]) inside[k] = 0;
  }
  let pixels = 0;
  for (const v of inside) pixels += v;
  if (pixels === 0) return true;
  // 新規撮影画像におけるパーティクル粒の最大クラスタサイズと差分ピクセル数を計測する
  const now = differMask(fresh, clean, inside);
  let most = { count: 0, width: 0, height: 0 };
  for (const c of clumpsOf(now.mask, width, height)) most = { count: Math.max(most.count, c.count), width: Math.max(most.width, c.width), height: Math.max(most.height, c.height) };
  // 既存画像と clean の差分（既存画像のパーティクル粒＋実際の画面変化）が許容範囲内か判定する
  const before = differMask(old, clean, inside);
  if (before.differ > now.differ * PARTICLE_TOTAL + pixels * SPREAD) return false;
  const beyond = (c: Clump) => c.count > most.count * PARTICLE_SIZE + 10 || (c.width > most.width * PARTICLE_SIZE + 4 && c.height > most.height * PARTICLE_SIZE + 4);
  const big = clumpsOf(before.mask, width, height).filter((c) => isClump(c) && beyond(c));
  if (process.env.SHOTS_DEBUG) console.log(`    粒: 今の粒 ${now.differ} 画素（一番大きい固まり ${most.count} 画素 ${most.width}×${most.height}）、前の写真との違い ${before.differ} 画素、粒より大きい固まり ${big.length}`);
  return big.length === 0;
}
