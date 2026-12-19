import type { HeadMark } from "./head-fit.ts";

/**
 * 立ち絵の顔位置を肌色領域から推定する（立ち絵モーションで首の回転軸や顔の範囲を決めるために使用する）。
 * estimateHead は不透明領域の横幅変化から顎を探すため、長髪が顔の側面を覆う立ち絵では顎位置が目付近まで上がりやすい。
 * 本関数は画像上部の最大肌色領域を顔として検出し、頬から下方へ幅が絞られる位置を顎として推定する。
 *
 * 戻り値の HeadMark.top は髪を含む頭頂、width は顔幅から推定した頭部幅を表す。肌色領域を検出できない画像（仮面、後ろ姿、非肌色キャラクターなど）では null を返す。
 */
export function estimateFace(pixels: ArrayLike<number>, width: number, height: number): HeadMark | null {
  const solid = (x: number, y: number) => pixels[(y * width + x) * 4 + 3]! >= 32;
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!solid(x, y)) continue;
      if (top < 0) top = y;
      bottom = y;
      break;
    }
  }
  if (top < 0) return null;
  const body = bottom - top + 1;
  // 頭頂付近の中心 X 座標（顔候補が複数ある場合、これに近い領域を優先する）
  let sum = 0;
  let count = 0;
  for (let y = top; y < top + Math.max(3, Math.round(body * 0.02)); y++) for (let x = 0; x < width; x++) if (solid(x, y)) (sum += x), count++;
  const crownX = sum / Math.max(1, count);

  // 顔の探索範囲は上端から立ち絵全体の高さの半分までとする
  const limit = Math.min(bottom, top + Math.round(body * 0.5));
  const rows = limit - top + 1;
  const skin = new Uint8Array(width * rows);
  for (let y = top; y <= limit; y++) for (let x = 0; x < width; x++) if (isSkin(pixels, (y * width + x) * 4)) skin[(y - top) * width + x] = 1;

  // 肌色の連結成分（上下左右に隣接するピクセル群）を抽出する
  type Blob = { area: number; minY: number; maxY: number; sumX: number; pixels: number[] };
  const label = new Int32Array(width * rows).fill(-1);
  const blobs: Blob[] = [];
  const stack: number[] = [];
  for (let i = 0; i < skin.length; i++) {
    if (!skin[i] || label[i]! >= 0) continue;
    const blob: Blob = { area: 0, minY: rows, maxY: 0, sumX: 0, pixels: [] };
    label[i] = blobs.length;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % width;
      const y = (j - x) / width;
      blob.area++;
      blob.sumX += x;
      blob.minY = Math.min(blob.minY, y);
      blob.maxY = Math.max(blob.maxY, y);
      blob.pixels.push(j);
      for (const k of [x > 0 ? j - 1 : -1, x < width - 1 ? j + 1 : -1, y > 0 ? j - width : -1, y < rows - 1 ? j + width : -1]) {
        if (k >= 0 && skin[k] && label[k]! < 0) {
          label[k] = blobs.length;
          stack.push(k);
        }
      }
    }
    blobs.push(blob);
  }
  // 顔候補の絞り込み: 指や耳などの微小領域を除外し、上方にあり頭頂中心 X の真下に近い領域を選ぶ
  const minArea = Math.max(12, body * body * 0.0012);
  const candidates = blobs.filter((b) => b.area >= minArea);
  if (candidates.length === 0) return null;
  const largest = Math.max(...candidates.map((b) => b.area));
  const score = (b: Blob) => b.minY + Math.abs(b.sumX / b.area - crownX) * 0.6 - (b.area / largest) * body * 0.05;
  const face = candidates.filter((b) => b.area >= largest * 0.25).sort((a, b) => score(a) - score(b))[0]!;
  const id = blobs.indexOf(face);

  // 行ごとの顔幅を計測する。頬（最大幅の行）より下で幅が 60% 以下に絞られた後の最小幅位置を顎とする（それより下は首または襟）
  const spans: { width: number; center: number }[] = [];
  for (let y = face.minY; y <= face.maxY; y++) {
    let l = width;
    let r = -1;
    for (let x = 0; x < width; x++) if (label[y * width + x] === id) (l = Math.min(l, x), (r = Math.max(r, x)));
    spans.push(r >= l ? { width: r - l + 1, center: (l + r) / 2 } : { width: 0, center: crownX });
  }
  const faceHeight = spans.length;
  if (faceHeight < body * 0.03) return null;
  // 頬の位置: 顔領域の上部にある最大幅の行（首や肩まで肌色が連続していても肩幅を拾わないよう範囲を制限する）
  let cheek = 0;
  for (let i = 0; i < Math.max(1, Math.round(Math.min(faceHeight, body * 0.18) * 0.9)); i++) if (spans[i]!.width > spans[cheek]!.width) cheek = i;
  const cheekWidth = spans[cheek]!.width;
  // 肌色領域の上端（前髪の下〜目付近）から顎までの高さは顔幅とほぼ同程度になるため、首や胸元まで肌色が続いていても下限を制限する
  const longest = Math.round(cheekWidth * 1.15);
  let chin = Math.min(faceHeight - 1, Math.round(cheekWidth * 0.95));
  const narrow = spans.findIndex((s, i) => i > cheek && s.width <= cheekWidth * 0.6);
  if (narrow >= 0 && narrow <= longest) {
    // 幅が絞られ始めてから少し下までの範囲で最も細い行を顎とする（それより下は首）
    const reach = Math.min(faceHeight - 1, longest, narrow + Math.max(2, Math.round(cheekWidth * 0.2)));
    chin = narrow;
    for (let i = narrow; i <= reach; i++) if (spans[i]!.width < spans[chin]!.width) chin = i;
  }
  let cx = 0;
  let n = 0;
  for (let i = cheek; i <= chin; i++) (cx += spans[i]!.center), n++;
  const chinY = top + face.minY + chin;
  if (chinY <= top) return null;
  return {
    chinX: cx / Math.max(1, n),
    chinY,
    top,
    // 頭部全体の幅は顔幅に髪の厚み分を加えた推定値とする
    width: Math.min(width, cheekWidth * 1.55),
    imageWidth: width,
    imageHeight: height,
  };
}

/**
 * 指定ピクセルが肌色（赤〜橙の色相、中程度の彩度、一定の明度）かを判定する。白い服や灰色の髪は低彩度、金髪は黄色寄りの色相になるため除外される。
 * 日焼け肌や影になった肌も検出できるよう、明度の下限は低めに設定している。
 */
function isSkin(pixels: ArrayLike<number>, i: number): boolean {
  if (pixels[i + 3]! < 200) return false;
  const r = pixels[i]! / 255;
  const g = pixels[i + 1]! / 255;
  const b = pixels[i + 2]! / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max !== r || max < 0.42) return false;
  const sat = (max - min) / max;
  // 色白の肌は彩度が極めて低くなるため、高明度の領域のみ彩度の下限を緩和する
  if (sat < (max > 0.88 ? 0.045 : 0.07) || sat > 0.62) return false;
  // 色相（度）。R が最大成分のため -60〜60 の範囲になる
  const hue = (60 * (g - b)) / (max - min);
  return hue >= -8 && hue <= 33;
}
