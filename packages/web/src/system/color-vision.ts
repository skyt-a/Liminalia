/**
 * 色覚サポート補正（設定画面の「色覚の補正」）。識別しにくい色差を識別しやすい色軸へ再配分する（Daltonization）。
 * 各色覚特性のシミュレーション行列 `S`（Machado et al. 2009, 強度 1.0）で失われる色差 `I - S` を補正行列 `E` で他チャンネルへ加算する: `M = I + E(I - S)`。
 * ステージ全体に SVG の `feColorMatrix` フィルタとして適用することで、立ち絵・背景・テキスト・システム画面を統一的に補正する。
 * 適用中はステージに `lm-color-vision` クラスを付与して内部の `<canvas>` を独立コンポジットレイヤーへ分離する（`default.css`）:
 * WebKit では SVG フィルタ適用要素内の `<canvas>` が更新されるたび要素全体の再ラスタライズとフィルタ再計算が走るため、
 * パーティクル等の毎フレーム描画でフレームレートが大幅に低下する問題を回避する。
 */

export const COLOR_VISIONS = ["protan", "deutan", "tritan"] as const;
export type ColorVision = (typeof COLOR_VISIONS)[number];

type M3 = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];

const SIMULATE: Record<ColorVision, M3> = {
  protan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritan: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

/** 失われた色差を再配分する変換行列 `E`（赤緑色覚では緑・青成分へ、青黄色覚では赤・緑成分へ振り分ける）。 */
const SHIFT: Record<ColorVision, M3> = {
  protan: [
    [0, 0, 0],
    [0.7, 1, 0],
    [0.7, 0, 1],
  ],
  deutan: [
    [1, 0.7, 0],
    [0, 0, 0],
    [0, 0.7, 1],
  ],
  tritan: [
    [1, 0, 0.7],
    [0, 1, 0.7],
    [0, 0, 0],
  ],
};

/** SVG `feColorMatrix` の `values` に設定する 4×5（要素数 20）の色変換行列を算出する。 */
export function colorVisionMatrix(kind: ColorVision): number[] {
  const s = SIMULATE[kind];
  const e = SHIFT[kind];
  const out: number[] = [];
  for (let r = 0; r < 3; r++) {
    const row = [0, 1, 2].map((c) => (r === c ? 1 : 0) + [0, 1, 2].reduce((sum, k) => sum + e[r]![k]! * ((k === c ? 1 : 0) - s[k]![c]!), 0));
    out.push(...row, 0, 0);
  }
  out.push(0, 0, 0, 1, 0);
  return out;
}

let defs: SVGSVGElement | null = null;

/** ステージ要素に色覚補正フィルタを適用する（空文字列等の無効値で解除）。 */
export function applyColorVision(stage: HTMLElement, kind: string): void {
  if (!(COLOR_VISIONS as readonly string[]).includes(kind)) {
    stage.style.removeProperty("--lm-color-vision");
    stage.classList.remove("lm-color-vision");
    return;
  }
  const ns = "http://www.w3.org/2000/svg";
  if (!defs?.isConnected) {
    defs = document.createElementNS(ns, "svg");
    defs.setAttribute("aria-hidden", "true");
    Object.assign(defs.style, { position: "absolute", width: "0", height: "0", overflow: "hidden" });
    document.body.append(defs);
  }
  const id = `lm-color-vision-${kind}`;
  if (!defs.querySelector(`#${id}`)) {
    const filter = document.createElementNS(ns, "filter");
    filter.id = id;
    filter.setAttribute("color-interpolation-filters", "sRGB");
    const m = document.createElementNS(ns, "feColorMatrix");
    m.setAttribute("type", "matrix");
    m.setAttribute("values", colorVisionMatrix(kind as ColorVision).map((v) => v.toFixed(5)).join(" "));
    filter.append(m);
    defs.append(filter);
  }
  stage.style.setProperty("--lm-color-vision", `url(#${id})`);
  stage.classList.add("lm-color-vision");
}
