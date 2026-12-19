import { estimateFace, estimateHead, resolveVariant, type Cast, type CHOICE_POSITIONS } from "@liminalia/lang";
import type { StageState } from "@liminalia/runtime";

/**
 * 選択肢コンテナの垂直配置調整（ui.choice.position）。"center" は CSS 既定（上下中央）のままとし、それ以外はボタン描画後にレイヤーを縦シフトする。
 * - top: ステージ上端から少し下に配置
 * - bottom: メッセージウィンドウの直上に配置（ウィンドウ非表示時はステージ下端から少し上）
 * - avoid-faces: 中央配置の選択肢群が立ち絵の顔領域と重なる場合のみ、重ならない最も近い高さ（全候補で重なる場合は重なり面積が最小の高さ）へ移動
 * オフセット量は選択肢レイヤーの論理 px で設定するためウィンドウリサイズにも追従する。
 * 顔領域は cast.json の face 指定（顔アイコン切り出し枠）を優先し、未設定時は立ち絵画像の肌色・輪郭から推定する（face-fit.ts / head-fit.ts）。ピクセル読み取り不可時は上部中央にフォールバックする。
 */

export type ChoicePosition = (typeof CHOICE_POSITIONS)[number];

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ChoicePlaceInput {
  position: ChoicePosition;
  stage: HTMLElement;
  /** ボタン配置完了後の選択肢レイヤー要素。 */
  choices: HTMLElement;
  message: HTMLElement;
  /** 現在ステージ上に表示されている立ち絵一覧（キャスト名と DOM 要素）。 */
  sprites: Iterable<{ who: string; el: HTMLElement }>;
  cast: Cast;
  state: StageState | null;
}

/** ステージ端、メッセージウィンドウ、および顔領域との間に確保するマージン（論理 px）。 */
const EDGE = 24;
const GAP = 12;
const FACE_MARGIN = 8;

/** 指定された配置モードに応じて選択肢レイヤーを垂直移動し、移動時は data-lm-choice-place 属性を設定する（"center" は何もしない）。 */
export function placeChoices(o: ChoicePlaceInput): void {
  const { choices } = o;
  resetChoicePlace(choices);
  if (o.position === "center") return;
  const items = [...choices.children].filter((e): e is HTMLElement => e instanceof HTMLElement);
  const buttons = items.filter((e) => e.tagName === "BUTTON");
  // 個別座標（x= / y=）で絶対配置された選択肢ボタンが含まれる場合はレイヤー全体を動かさない
  if (buttons.length === 0 || buttons.some((b) => b.style.position === "absolute")) return;
  const rects = items.map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
  if (rects.length === 0) return;
  const block: Box = { left: Math.min(...rects.map((r) => r.left)), top: Math.min(...rects.map((r) => r.top)), right: Math.max(...rects.map((r) => r.right)), bottom: Math.max(...rects.map((r) => r.bottom)) };
  const height = block.bottom - block.top;
  const stage = o.stage.getBoundingClientRect();
  // ステージの実表示倍率（実 px / 論理 px）と選択肢レイヤーの CSS zoom 倍率を求める
  const unit = stage.height / (o.stage.offsetHeight || stage.height);
  const zoom = Number.parseFloat(getComputedStyle(choices).getPropertyValue("zoom")) || 1;
  const top = stage.top + EDGE * unit;
  let bottom = stage.bottom - EDGE * unit;
  const message = messageBox(o.message, block, stage);
  if (message) bottom = Math.min(bottom, message.top - GAP * unit);
  if (bottom - top < height) return;
  let y = block.top;
  if (o.position === "top") y = top;
  else if (o.position === "bottom") y = bottom - height;
  else {
    const faces = faceBoxes(o).map((f) => grow(f, FACE_MARGIN * unit));
    const overlap = (at: number) => faces.reduce((sum, f) => sum + area(f, { left: block.left, right: block.right, top: at, bottom: at + height }), 0);
    if (overlap(block.top) === 0) return;
    // 顔との重なり面積が最小で、かつ元の垂直中央位置に最も近い Y 座標を探索する
    let best = block.top;
    let cost = overlap(block.top) * 1e6;
    const step = Math.max(1, 2 * unit);
    for (let at = top; at <= bottom - height + 0.01; at += step) {
      const c = overlap(at) * 1e6 + Math.abs(at - block.top);
      if (c < cost) [best, cost] = [at, c];
    }
    y = best;
  }
  const shift = (y - block.top) / (unit * zoom);
  if (Math.abs(shift) < 0.5) return;
  choices.style.translate = `0 ${Math.round(shift)}px`;
  choices.dataset.lmChoicePlace = o.position;
}

/** 選択肢消去時に垂直オフセットとデータ属性をリセットする。 */
export function resetChoicePlace(choices: HTMLElement): void {
  choices.style.translate = "";
  delete choices.dataset.lmChoicePlace;
}

/** 選択肢列の下方に位置する通常メッセージウィンドウの矩形を返す（NVL・吹き出し・縦書きモードや非表示時は null）。 */
function messageBox(message: HTMLElement, block: Box, stage: DOMRect): DOMRect | null {
  if (["nvl", "balloon", "vertical"].some((c) => message.classList.contains(c))) return null;
  const r = message.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const style = getComputedStyle(message);
  if (style.display === "none" || style.visibility === "hidden" || Number.parseFloat(style.opacity) === 0) return null;
  if (r.top < (stage.top + stage.bottom) / 2 || r.right <= block.left || r.left >= block.right) return null;
  return r;
}

/** 現在表示されている全立ち絵の顔領域をビューポート座標系で返す。 */
export function faceBoxes(o: Pick<ChoicePlaceInput, "sprites" | "cast" | "state">): Box[] {
  const out: Box[] = [];
  for (const { who, el } of o.sprites) {
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    const img = [...el.querySelectorAll<HTMLImageElement>(":scope > img")].at(-1);
    const face = castFace(o, who, img) ?? (img ? estimated(img) : null) ?? FALLBACK;
    const flip = img?.style.transform.includes("scaleX(-1)") === true;
    // 左右反転中の立ち絵は反転軸（cast.json の frame.flipAxis、未指定時は中央 0.5）を基準に顔領域の左右を鏡像反転する
    const axis = flip ? spriteFlipAxis(img) : 0.5;
    const left = flip ? 2 * axis - face.right : face.left;
    const right = flip ? 2 * axis - face.left : face.right;
    out.push({ left: box.left + left * box.width, right: box.left + right * box.width, top: box.top + face.top * box.height, bottom: box.top + face.bottom * box.height });
  }
  return out;
}

/** 左右反転時の基準 X 軸位置を立ち絵幅に対する割合で返す（img の transform-origin 先頭値、未設定時は 0.5）。 */
function spriteFlipAxis(img: HTMLImageElement | undefined): number {
  const x = (img?.style.transformOrigin ?? "").trim().split(/\s+/)[0] ?? "";
  const n = Number.parseFloat(x);
  return x.endsWith("%") && Number.isFinite(n) ? n / 100 : 0.5;
}

/** 推定した頭部領域（頭頂〜顎）のうち、頭髪を除いて顔とみなす上端位置の割合。 */
const FOREHEAD = 0.35;

/** 画像から顔領域を推定できなかった場合のフォールバック領域（立ち絵の幅・高さに対する割合）。 */
const FALLBACK: Box = { left: 0.25, right: 0.75, top: 0, bottom: 0.35 };

/** cast.json の立ち絵セットに設定された face 矩形（元画像 px）を画像サイズに対する割合へ正規化して返す。 */
function castFace(o: Pick<ChoicePlaceInput, "cast" | "state">, who: string, img: HTMLImageElement | undefined): Box | null {
  const entry = o.cast[who];
  const sprite = o.state?.sprites[who];
  if (!entry || !sprite || !img || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
  const { appearance } = resolveVariant(entry, sprite.appearance, sprite.variant);
  const face = entry.appearances[appearance]?.face;
  if (!face) return null;
  return { left: face.x / img.naturalWidth, right: (face.x + face.width) / img.naturalWidth, top: face.y / img.naturalHeight, bottom: (face.y + face.height) / img.naturalHeight };
}

/** 立ち絵画像から推定した顔領域キャッシュ（画像 URL ごとに1回のみ計測）。 */
const estimates = new Map<string, Box | null>();
function estimated(img: HTMLImageElement): Box | null {
  if (!img.complete || img.naturalWidth <= 0) return null;
  if (estimates.has(img.src)) return estimates.get(img.src)!;
  let found: Box | null = null;
  try {
    const scale = Math.min(1, 320 / img.naturalWidth);
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, w, h);
    const data = g.getImageData(0, 0, w, h).data;
    const mark = estimateFace(data, w, h) ?? estimateHead(data, w, h);
    if (mark) {
      // 頭頂〜顎の範囲から上部の頭髪を除いた額〜顎を顔領域とする（顎先が見切れないよう頭高の 5% 分だけ下へ広げる）
      const head = mark.chinY - mark.top;
      found = { left: (mark.chinX - mark.width / 2) / w, right: (mark.chinX + mark.width / 2) / w, top: (mark.top + head * FOREHEAD) / h, bottom: (mark.chinY + head * 0.05) / h };
    }
  } catch {
    // クロスオリジン画像等でピクセルを読み取れない場合は null のままフォールバックに任せる
  }
  estimates.set(img.src, found);
  return found;
}

function grow(b: Box, d: number): Box {
  return { left: b.left - d, top: b.top - d, right: b.right + d, bottom: b.bottom + d };
}

function area(a: Box, b: Box): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}
