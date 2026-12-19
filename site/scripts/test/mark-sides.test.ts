import { describe, expect, it } from "vitest";
import { missingSides } from "../shots/mark-sides.ts";
import type { Area, Pixels } from "../shots/same-look.ts";

/**
 * ハイライト赤枠の四辺欠け判定（scripts/shots/mark-sides.ts）の単体テスト。
 * Studio.shot は撮影ごとに赤枠の欠けを検査し、コンテナ端や画面端で見切れていればスクロール調整または内側枠への切り替えを行う。
 * 実撮影と同じデバイスピクセル比（2x）の白背景バッファ上に要素矩形と赤枠を描画して判定結果を検証する。
 */

const K = 2;
const W = 800;
const H = 400;
const RED = [229, 72, 77] as const;

function paper(): Pixels {
  const data = new Uint8Array(W * H * 3).fill(250);
  return { width: W, height: H, data };
}

function fill(p: Pixels, x0: number, y0: number, x1: number, y1: number, color: readonly number[]): void {
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) p.data.set(color, (y * W + x) * 3);
}

/** 要素矩形 box の周囲に、指定した outline-offset（CSS px）で幅 3px の赤枠を描画する。 */
function mark(p: Pixels, box: Area, offset = 2): void {
  const o = offset * K;
  const t = 3 * K;
  const [l, r, top, b] = [box.x - o - t, box.x + box.width + o + t, box.y - o - t, box.y + box.height + o + t];
  fill(p, l, top, r, top + t, RED);
  fill(p, l, b - t, r, b, RED);
  fill(p, l, top, l + t, b, RED);
  fill(p, r - t, top, r, b, RED);
}

const BOX: Area = { x: 200, y: 120, width: 300, height: 80 };

describe("押すところの枠が四辺とも写っているか", () => {
  it("四辺ある枠は欠けていない。内側に付けた枠も、内側の帯で見る", () => {
    const p = paper();
    mark(p, BOX);
    expect(missingSides(p, BOX, K, 2)).toEqual([]);
    const inset = paper();
    mark(inset, BOX, -3);
    expect(missingSides(inset, BOX, K, -3)).toEqual([]);
    // 内側に描画した赤枠を外側オフセットの設定で検査すると、四辺とも欠けと判定される
    expect(missingSides(inset, BOX, K, 2)).toHaveLength(4);
  });

  it("欄の下の端で切れた枠は、下の辺が欠けている", () => {
    const p = paper();
    mark(p, BOX);
    // 要素下端より下が下部パネル（タイムラインなど）の背景色で覆われて下辺の赤枠が隠れたケース
    fill(p, 0, BOX.y + BOX.height, W, H, [240, 240, 244]);
    expect(missingSides(p, BOX, K, 2)).toEqual(["bottom"]);
  });

  it("写真の右の端で切れた枠は、右の辺が欠けている", () => {
    const box = { x: 520, y: 120, width: 280, height: 80 };
    const p = paper();
    mark(p, box);
    expect(missingSides(p, box, K, 2)).toEqual(["right"]);
  });

  it("札の右上に重なる × のボタンは、欠けとみなさない", () => {
    const p = paper();
    mark(p, BOX);
    // 右上角に閉じるボタン相当の円形領域（直径 16px）が重なっていても、辺中央の走査により欠けなしと判定される
    fill(p, BOX.x + BOX.width - 8 * K, BOX.y - 8 * K, BOX.x + BOX.width + 8 * K, BOX.y + 8 * K, [255, 255, 255]);
    expect(missingSides(p, BOX, K, 2)).toEqual([]);
  });
});
