import { RULE_PATTERNS } from "@liminalia/lang";

/**
 * 背景・画像切り替え時のトランジション方式一覧（@bg の method パラメータ等）。
 * TyranoScript 互換の animate.css / magic.css 同名アニメーションに対応し、show は出現（In）、hide は対応する退場（Out）となる（crossfade は fadeIn と同等）。
 */
export const TRANSITION_METHODS = [
  "crossfade",
  "fadeIn",
  "fadeInLeft",
  "fadeInRight",
  "fadeInUp",
  "fadeInDown",
  "slideInLeft",
  "slideInRight",
  "slideInUp",
  "slideInDown",
  "puffIn",
  "vanishIn",
] as const;

const NONE = "translate3d(0, 0, 0)";

/** 出現（enter）アニメーションの開始キーフレームを返す（終了状態は rest() で生成）。 */
function enterFrom(method: string): Keyframe {
  switch (method) {
    case "fadeInLeft":
      return { opacity: 0, transform: "translate3d(-100%, 0, 0)" };
    case "fadeInRight":
      return { opacity: 0, transform: "translate3d(100%, 0, 0)" };
    case "fadeInUp":
      return { opacity: 0, transform: "translate3d(0, 100%, 0)" };
    case "fadeInDown":
      return { opacity: 0, transform: "translate3d(0, -100%, 0)" };
    case "slideInLeft":
      return { opacity: 1, transform: "translate3d(-100%, 0, 0)" };
    case "slideInRight":
      return { opacity: 1, transform: "translate3d(100%, 0, 0)" };
    case "slideInUp":
      return { opacity: 1, transform: "translate3d(0, 100%, 0)" };
    case "slideInDown":
      return { opacity: 1, transform: "translate3d(0, -100%, 0)" };
    case "puffIn":
      return { opacity: 0, transform: "scale(2)", filter: "blur(2px)" };
    case "vanishIn":
      return { opacity: 0, transform: "scale(2)", filter: "blur(90px)" };
    default:
      return { opacity: 0, transform: NONE };
  }
}

/** 退場（exit）アニメーションの終了キーフレームを返す（animate.css の Out に合わせ、進行方向へ抜ける動きにする）。 */
function exitTo(method: string): Keyframe {
  switch (method) {
    case "fadeInLeft":
      return { opacity: 0, transform: "translate3d(-100%, 0, 0)" };
    case "fadeInRight":
      return { opacity: 0, transform: "translate3d(100%, 0, 0)" };
    case "fadeInUp":
      return { opacity: 0, transform: "translate3d(0, -100%, 0)" };
    case "fadeInDown":
      return { opacity: 0, transform: "translate3d(0, 100%, 0)" };
    case "slideInLeft":
      return { opacity: 1, transform: "translate3d(-100%, 0, 0)" };
    case "slideInRight":
      return { opacity: 1, transform: "translate3d(100%, 0, 0)" };
    case "slideInUp":
      return { opacity: 1, transform: "translate3d(0, -100%, 0)" };
    case "slideInDown":
      return { opacity: 1, transform: "translate3d(0, 100%, 0)" };
    case "puffIn":
      return { opacity: 0, transform: "scale(2)", filter: "blur(2px)" };
    case "vanishIn":
      return { opacity: 0, transform: "scale(2)", filter: "blur(20px)" };
    default:
      return { opacity: 0, transform: NONE };
  }
}

/** 通常表示状態のキーフレームを生成する（filter を使用するアニメーションのみ blur(0) を明示する）。 */
function rest(frame: Keyframe): Keyframe {
  const r: Keyframe = { opacity: 1, transform: frame.transform === "scale(2)" ? "scale(1)" : NONE };
  if (frame.filter !== undefined) r.filter = "blur(0)";
  return r;
}

export function transitionKeyframes(method: string, mode: "show" | "hide"): Keyframe[] {
  if (mode === "show") {
    const from = enterFrom(method);
    return [from, rest(from)];
  }
  const to = exitTo(method);
  return [rest(to), to];
}

// ---- ルール画像切り替え（ユニバーサルトランジション） ----

/** 組み込みのルールパターン種別（@liminalia/lang の RULE_PATTERNS）。 */
export type RulePattern = (typeof RULE_PATTERNS)[number];

/** ルール濃度マップの水平解像度（マスク画像は要素サイズへ拡大描画されるため境界は滑らかに補間される）。 */
const RULE_COLUMNS = 320;

/** ルール濃度マップ（0〜1、横 width × 縦 height。値が小さい暗い領域から先に切り替わる）。 */
export interface RuleLevels {
  width: number;
  height: number;
  levels: Float32Array;
}

/** 対象要素のアスペクト比に合わせたルール濃度グリッドのサイズを算出する。 */
function ruleSize(el: HTMLElement): { width: number; height: number } {
  const w = el.offsetWidth || 1280;
  const h = el.offsetHeight || 720;
  return { width: RULE_COLUMNS, height: Math.max(1, Math.round((RULE_COLUMNS * h) / w)) };
}

/** ルール画像の輝度から濃度マップを生成する（対象要素全体にフィットさせる）。 */
export function ruleFromImage(el: HTMLElement, image: CanvasImageSource): RuleLevels {
  const { width, height } = ruleSize(el);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(image, 0, 0, width, height);
  const data = g.getImageData(0, 0, width, height).data;
  const levels = new Float32Array(width * height);
  for (let i = 0; i < levels.length; i++) levels[i] = (data[i * 4]! * 0.299 + data[i * 4 + 1]! * 0.587 + data[i * 4 + 2]! * 0.114) / 255;
  return { width, height, levels };
}

/** 組み込みパターン名からルール濃度マップを手続き生成する。 */
export function ruleFromPattern(el: HTMLElement, pattern: RulePattern): RuleLevels {
  const { width, height } = ruleSize(el);
  const levels = new Float32Array(width * height);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const far = Math.hypot(cx, cy) || 1;
  // noise: 約 16px 四方のセル単位で決定論的な擬似乱数値を割り当てる（毎回同じパターンで再現されるようにする）
  const cell = Math.max(1, Math.round(width / 80));
  const hash = (x: number, y: number) => {
    let n = (x * 374761393 + y * 668265263) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = width > 1 ? x / (width - 1) : 0;
      const v = height > 1 ? y / (height - 1) : 0;
      let l: number;
      switch (pattern) {
        case "wipe-left":
          l = 1 - u;
          break;
        case "wipe-right":
          l = u;
          break;
        case "wipe-up":
          l = 1 - v;
          break;
        case "wipe-down":
          l = v;
          break;
        case "circle-in":
          l = 1 - Math.hypot(x - cx, y - cy) / far;
          break;
        case "circle-out":
          l = Math.hypot(x - cx, y - cy) / far;
          break;
        case "blinds":
          l = ((y / height) * 8) % 1;
          break;
        case "blinds-vertical":
          l = ((x / width) * 12) % 1;
          break;
        case "diamond":
          l = (Math.abs(x - cx) / (cx || 1) + Math.abs(y - cy) / (cy || 1)) / 2;
          break;
        case "noise":
          l = hash(Math.floor(x / cell), Math.floor(y / cell));
          break;
      }
      levels[y * width + x] = Math.min(1, Math.max(0, l));
    }
  }
  return { width, height, levels };
}

/**
 * ルール濃度マップを用いて要素を出現（show）または退場（hide）させる。
 * 濃度の暗い箇所から順に ms ミリ秒かけて切り替え、vague（0〜255）で境界のぼかし幅を制御する。
 * CSS の mask-image をアニメーションさせて完了後に解除する（hide 完了時は opacity: 0 を維持）。
 * fastForward が渡された場合、クリックによる演出スキップ時に最終フレームへ即時完了させる。
 */
export function ruleTransition(el: HTMLElement, rule: RuleLevels, ms: number, mode: "show" | "hide", vague = 64, fastForward?: (finish: () => void) => () => void): Promise<void> {
  const style = el.style as CSSStyleDeclaration & { webkitMaskImage: string; webkitMaskSize: string };
  const clear = () => {
    style.maskImage = "";
    style.webkitMaskImage = "";
    style.maskSize = "";
    style.webkitMaskSize = "";
  };
  if (ms <= 0) {
    clear();
    if (mode === "hide") el.style.opacity = "0";
    return Promise.resolve();
  }
  const { width, height, levels } = rule;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d")!;
  const image = g.createImageData(width, height);
  const soft = Math.max(1, vague) / 255;
  const draw = (p: number) => {
    const edge = p * (1 + soft);
    for (let i = 0; i < levels.length; i++) {
      const a = Math.min(1, Math.max(0, (edge - levels[i]!) / soft));
      image.data[i * 4 + 3] = Math.round((mode === "show" ? a : 1 - a) * 255);
    }
    g.putImageData(image, 0, 0);
    const url = `url(${canvas.toDataURL()})`;
    style.maskImage = url;
    style.webkitMaskImage = url;
  };
  style.maskSize = "100% 100%";
  style.webkitMaskSize = "100% 100%";
  draw(0);
  el.style.opacity = "1";
  return new Promise((resolve) => {
    const start = performance.now();
    // クリック等で演出スキップが要求された場合は次フレームで即座に完了状態にする
    let skipped = false;
    const off = fastForward?.(() => (skipped = true));
    const step = (now: number) => {
      const p = skipped ? 1 : Math.min(1, (now - start) / ms);
      if (p >= 1 || !el.isConnected) {
        off?.();
        clear();
        if (mode === "hide") el.style.opacity = "0";
        resolve();
        return;
      }
      draw(p);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
