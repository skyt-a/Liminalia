/**
 * ハイライト用の赤枠（lib.ts の Studio.shot が描画する 3px の outline: #e5484d）が、撮影画像上で四辺とも欠けずに描画されているか検査する。
 * outline は要素の外側に描画されるため、スクロールコンテナのクリップ境界、隣接要素との重なり、画面端などで一部の辺が見切れることがある。
 * PNG デコードは呼び出し側（lib.ts の sharp）で行い、このモジュールは生の RGB ピクセル配列のみを受け取って判定する（単体テスト容易性のため）。
 */
import type { Area, Pixels } from "./same-look.ts";

export type Side = "top" | "bottom" | "left" | "right";

/** 赤枠の線幅（CSS px）。 */
export const MARK_WIDTH = 3;

/** 赤枠の色（#e5484d）とみなすピクセルか判定する（アンチエイリアスによる境界のにじみも許容する）。 */
const isMark = (r: number, g: number, b: number): boolean => r > 180 && g < 130 && b < 140 && r - g > 80 && r - b > 70;

/**
 * 赤枠が欠けている辺の一覧を返す。box は対象要素の矩形（画像ピクセル座標）、k はデバイスピクセル比（画像 px / CSS px）、
 * offset は outline-offset（CSS px、負値は要素内側）。
 * 角丸や右上の閉じるボタン（×）を避けるため各辺の中央 40% 区間を走査し、赤枠の想定帯域に赤色ピクセルが存在する割合が 30% 未満の辺を欠けと判定する。
 */
export function missingSides(px: Pixels, box: Area, k: number, offset: number): Side[] {
  const { width, height, data } = px;
  const red = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const i = (Math.floor(y) * width + Math.floor(x)) * 3;
    return isMark(data[i]!, data[i + 1]!, data[i + 2]!);
  };
  // 赤枠の想定帯域: 要素境界から外側へ offset 〜 offset + 3（CSS px）。アンチエイリアス分として内外に 1px ずつ広げて走査する
  const near = offset * k - 1;
  const far = (offset + MARK_WIDTH) * k + 1;
  const missing: Side[] = [];
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const across = side === "top" || side === "bottom";
    const length = across ? box.width : box.height;
    let hits = 0;
    let samples = 0;
    for (let a = length * 0.3; a <= length * 0.7; a += Math.max(1, length / 40)) {
      samples++;
      let hit = false;
      for (let d = near; d <= far && !hit; d++) {
        const x = across ? box.x + a : side === "left" ? box.x - d : box.x + box.width + d;
        const y = across ? (side === "top" ? box.y - d : box.y + box.height + d) : box.y + a;
        hit = red(x, y);
      }
      if (hit) hits++;
    }
    if (samples > 0 && hits / samples < 0.3) missing.push(side);
  }
  return missing;
}
