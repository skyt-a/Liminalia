import {
  AUTO_POSITION,
  autoLayoutPosition,
  autoLayoutSlots,
  byCountPosition,
  byCountTarget,
  flipAxisRatio,
  framePosition,
  frameSize,
  isPortrait,
  layoutPercent,
   positionCenters,
  resolveVariant,
  type AutoLayoutContext,
  type Cast,
  type CommandSpec,
  type HeadMark,
} from "@liminalia/lang";
import type { Sprite, StageState } from "@liminalia/runtime";
import { FACE_CROP, type FaceCrop } from "../../protocol.ts";
import { currentValues, type ArgEdits } from "./rewrite.ts";

export type CameraValues = StageState["camera"];

export interface Size {
  width: number;
  height: number;
}

export interface CameraLocks {
  zoom: boolean;
  x: boolean;
  y: boolean;
  rotate: boolean;
}

export interface ParsedCameraInspection {
  camera: CameraValues;
  from: CameraValues;
  hasExplicitFrom: boolean;
  locks: CameraLocks;
  fromLocks: CameraLocks;
  durationMs: number;
  ease: string;
  yoyo: boolean;
}

export interface CameraFrame {
  /** 等倍プレビュー座標系におけるファインダー中心座標（px）。 */
  cx: number;
  cy: number;
  /** 等倍プレビュー座標系におけるファインダーの幅と高さ（px）。 */
  width: number;
  height: number;
  /** 等倍ステージ上でのファインダー枠の傾き角度（度、`camera.rotate` とは逆符号）。 */
  rotate: number;
  /** 回転後のファインダー四隅のいずれかがステージ領域 `[0, width] × [0, height]` の外へはみ出しているか。 */
  outOfBounds: boolean;
}

export interface CharacterAnchor {
  who: string;
  speaker: string;
  appearance: string;
  variant: string;
  /** このキャラクターの顔を画面中央に捉えるためのカメラ `x, y`（ステージ中央からのオフセット px）。 */
  x: number;
  y: number;
  /** 等倍ステージ座標系におけるキャラクターの顔中心座標（px）。 */
  faceStageX: number;
  faceStageY: number;
}

export type CameraPresetId = "reset" | "soft" | "bust" | "close";

export const DEFAULT_CAMERA: CameraValues = { zoom: 1, x: 0, y: 0, rotate: 0 };
export const CAMERA_ZOOM_MIN = 0.25;
export const CAMERA_ZOOM_MAX = 4;

export const CAMERA_PRESETS: readonly { id: CameraPresetId; zoom: number }[] = [
  { id: "reset", zoom: 1 },
  { id: "soft", zoom: 1.15 },
  { id: "bust", zoom: 1.35 },
  { id: "close", zoom: 1.7 },
];

const SNAP_ANGLES = [-180, -150, -135, -120, -90, -60, -45, -30, -15, -5, 0, 5, 15, 30, 45, 60, 90, 120, 135, 150, 180] as const;

/** `@camera` コマンド文字列と直前のカメラ状態から、ギズモ編集用の現在値と式指定（`(expr)`）によりロックされた引数集合を抽出する。 */
export function parseCameraInspection(source: string, spec: CommandSpec, before: CameraValues = DEFAULT_CAMERA): ParsedCameraInspection {
  const values = currentValues(source, spec);
  const isExpr = (param: string) => values.get(param)?.literal.kind === "expr";
  const num = (param: string, fallback: number) => {
    const v = values.get(param)?.literal;
    return v?.kind === "number" && Number.isFinite(v.value) ? v.value : fallback;
  };
  const locks: CameraLocks = {
    zoom: isExpr("zoom"),
    x: isExpr("x"),
    y: isExpr("y"),
    rotate: isExpr("rotate"),
  };
  const fromLocks: CameraLocks = {
    zoom: isExpr("from-zoom"),
    x: isExpr("from-x"),
    y: isExpr("from-y"),
    rotate: isExpr("from-rotate"),
  };
  const hasExplicitFrom = ["from-zoom", "from-x", "from-y", "from-rotate"].some((k) => values.has(k));
  const camera: CameraValues = {
    zoom: Math.max(0.1, num("zoom", before.zoom)),
    x: num("x", before.x),
    y: num("y", before.y),
    rotate: num("rotate", before.rotate),
  };
  const from: CameraValues = hasExplicitFrom
    ? {
        zoom: Math.max(0.1, num("from-zoom", 1)),
        x: num("from-x", 0),
        y: num("from-y", 0),
        rotate: num("from-rotate", 0),
      }
    : { ...before };
  const timeLit = values.get("time")?.literal;
  const durationMs = timeLit?.kind === "duration" ? Math.max(0, timeLit.ms) : 1000;
  const easeLit = values.get("ease")?.literal;
  const ease = easeLit?.kind === "string" && easeLit.value ? easeLit.value : "ease";
  const yoyoLit = values.get("yoyo")?.literal;
  const yoyo = yoyoLit?.kind === "bool" ? yoyoLit.value : false;
  return { camera, from, hasExplicitFrom, locks, fromLocks, durationMs, ease, yoyo };
}

/** カメラパラメータを等倍ステージ上のファインダー枠矩形へ変換する。 */
export function cameraToFrame(camera: CameraValues, screen: Size): CameraFrame {
  const zoom = Math.max(0.1, camera.zoom);
  const width = screen.width / zoom;
  const height = screen.height / zoom;
  const cx = screen.width / 2 + camera.x;
  const cy = screen.height / 2 + camera.y;
  const rotate = -camera.rotate;
  const rad = (rotate * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = width / 2;
  const hh = height / 2;
  const corners = [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ] as const;
  const eps = 0.5;
  const outOfBounds = corners.some(([dx, dy]) => {
    const px = cx + dx * cos - dy * sin;
    const py = cy + dx * sin + dy * cos;
    return px < -eps || px > screen.width + eps || py < -eps || py > screen.height + eps;
  });
  return { cx, cy, width, height, rotate, outOfBounds };
}

/** ステージ外側の黒帯が映り込まない有効範囲内にカメラ中心座標をクランプする（回転角 0 のときは `coverCamera` と一致）。 */
export function clampCameraToStage(camera: CameraValues, screen: Size): CameraValues {
  if (camera.zoom <= 1) return { ...camera, x: 0, y: 0 };
  const width = screen.width / camera.zoom;
  const height = screen.height / camera.zoom;
  const rad = (camera.rotate * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const roomX = Math.max(0, screen.width / 2 - (width * c + height * s) / 2);
  const roomY = Math.max(0, screen.height / 2 - (width * s + height * c) / 2);
  const clamp = (v: number, r: number) => Math.max(-r, Math.min(r, v)) || 0;
  return {
    ...camera,
    x: clamp(camera.x, roomX),
    y: clamp(camera.y, roomY),
  };
}

/** `.lim` コマンド引数へ書き戻すためにカメラ値を丸める（`zoom` は小数第2位、`x` / `y` は整数 px、`rotate` は 0.5 度刻み）。 */
export function roundCamera(camera: CameraValues): CameraValues {
  const zoom = Math.round(Math.min(CAMERA_ZOOM_MAX, Math.max(CAMERA_ZOOM_MIN, camera.zoom)) * 100) / 100;
  const x = Math.round(camera.x) || 0;
  const y = Math.round(camera.y) || 0;
  const wrapped = ((((camera.rotate % 360) + 540) % 360) - 180);
  const rotate = Math.round(wrapped * 2) / 2 || 0;
  return { zoom, x, y, rotate };
}

export interface SnapPositionResult {
  x: number;
  y: number;
  snappedWho: string | null;
  snappedCenterX: boolean;
  snappedCenterY: boolean;
}

/** カメラ位置をステージ中央 `(0, 0)` および表示中キャラクターの顔中心アンカーへマグネット吸着させる。 */
export function snapCameraPosition(x: number, y: number, anchors: readonly CharacterAnchor[], threshold = 6): SnapPositionResult {
  let bestWho: string | null = null;
  let bestDist = Infinity;
  let bestX = x;
  let bestY = y;
  for (const a of anchors) {
    const d = Math.hypot(x - a.x, y - a.y);
    if (d <= threshold * 1.5 && d < bestDist) {
      bestDist = d;
      bestWho = a.who;
      bestX = a.x;
      bestY = a.y;
    }
  }
  if (bestWho !== null) {
    return { x: bestX, y: bestY, snappedWho: bestWho, snappedCenterX: Math.abs(bestX) < 0.5, snappedCenterY: Math.abs(bestY) < 0.5 };
  }
  const snappedCenterX = Math.abs(x) <= threshold;
  const snappedCenterY = Math.abs(y) <= threshold;
  return {
    x: snappedCenterX ? 0 : x,
    y: snappedCenterY ? 0 : y,
    snappedWho: null,
    snappedCenterX,
    snappedCenterY,
  };
}

/** カメラ回転角を代表的な基準角度（0°・±90°・180° 等）へスナップさせる。 */
export function snapCameraAngle(rotate: number, threshold = 3): number {
  const wrapped = ((((rotate % 360) + 540) % 360) - 180);
  for (const target of SNAP_ANGLES) {
    if (Math.abs(wrapped - target) <= threshold) return target === -180 ? 180 : target;
  }
  return wrapped;
}

/** 画角プリセット適用後のカメラパラメータを算出する。 */
export function applyCameraPreset(preset: CameraPresetId, current: CameraValues, screen: Size): CameraValues {
  if (preset === "reset") return { ...DEFAULT_CAMERA };
  const entry = CAMERA_PRESETS.find((p) => p.id === preset);
  const zoom = entry ? entry.zoom : current.zoom;
  return roundCamera(clampCameraToStage({ ...current, zoom }, screen));
}

/** 指定キャラクターの顔アンカーへカメラを合わせる（現在が等倍以下の場合は 1.35 倍のバストアップにズームする）。 */
export function focusCharacterCamera(anchor: CharacterAnchor, current: CameraValues, screen: Size): CameraValues {
  const zoom = current.zoom > 1.05 ? current.zoom : 1.35;
  return roundCamera(clampCameraToStage({ ...current, zoom, x: anchor.x, y: anchor.y }, screen));
}

function formatNum(n: number): string {
  const clean = Object.is(n, -0) ? 0 : n;
  return Number.isInteger(clean) ? String(clean) : String(Number(clean.toFixed(2)));
}

/**
 * 編集後のカメラ値から `@camera` 行の引数差分（`ArgEdits`）を生成する。
 * - 式（`(expr)`）で記述されている引数は上書きせず保護する。
 * - 直前のカメラ状態（`before`）と同じ既定値は省略し、直前状態から変化する値は既定値であっても明示的に出力する。
 * - 全引数が省略されて引数なしの `@camera` になる場合は `zoom` を1つ残す。
 */
export function cameraEdits(
  next: CameraValues,
  before: CameraValues,
  source: string,
  spec: CommandSpec,
  target: "to" | "from" = "to",
): ArgEdits {
  const rounded = roundCamera(next);
  const values = currentValues(source, spec);
  const prefix = target === "from" ? "from-" : "";
  const out: Record<string, string | null> = {};
  const keys = ["zoom", "x", "y", "rotate"] as const;
  const base = target === "from" ? DEFAULT_CAMERA : roundCamera(before);

  for (const k of keys) {
    const param = `${prefix}${k}`;
    const existing = values.get(param);
    if (existing?.literal.kind === "expr") continue;
    const val = rounded[k];
    if (target === "from") {
      if (existing || val !== base[k]) out[param] = formatNum(val);
      continue;
    }
    if (val !== base[k]) out[param] = formatNum(val);
    else out[param] = null;
  }

  if (target === "to") {
    // 書き換え後に引数が1つも残らない場合は空の @camera にならないよう zoom 引数を明示的に残す
    const remaining = [...values.keys()].filter((k) => !(k in out) || out[k] !== null);
    const added = Object.entries(out).filter(([, v]) => v !== null);
    if (remaining.length === 0 && added.length === 0 && !values.get("zoom")) {
      out.zoom = formatNum(rounded.zoom);
    } else if (remaining.length === 0 && added.length === 0 && out.zoom === null) {
      out.zoom = formatNum(rounded.zoom);
    }
  }
  return out;
}

/** `FaceCrop`（CSS `background-position` の `%` 指定）から立ち絵矩形内における顔中心の正規化比率 `(0..1, 0..1)` を逆算する。 */
function cropCenterRatio(crop: FaceCrop, boxAspect: number): { rx: number; ry: number } {
  const factor = Math.max(1.01, crop.size / 100);
  const extentY = Math.max(1.01, factor * boxAspect);
  const rx = (0.5 + (crop.x / 100) * (factor - 1)) / factor;
  const ry = (0.5 + (crop.y / 100) * (extentY - 1)) / extentY;
  return {
    rx: Math.max(0.05, Math.min(0.95, rx)),
    ry: Math.max(0.05, Math.min(0.95, ry)),
  };
}

/**
 * 現在ステージ上に表示されている立ち絵一覧から、各キャラクターの顔中心アンカー座標を算出する（ランタイムの `layoutSprites` と同じ配置規則）。
 */
export function resolveCharacterAnchors(
  sprites: Readonly<Record<string, Sprite>>,
  cast: Readonly<Cast>,
  screen: Size,
  options: {
    faces?: Readonly<Record<string, FaceCrop>>;
    heads?: Readonly<Record<string, HeadMark>>;
    layout?: AutoLayoutContext;
  } = {},
): CharacterAnchor[] {
  const entries: {
    who: string;
    speaker: string;
    sprite: Sprite;
    appearance: string;
    variantName: string;
    size: Size;
    head: HeadMark | undefined;
    frame: NonNullable<ReturnType<typeof resolveVariant>["variant"]>["frame"];
  }[] = [];

  for (const [who, sprite] of Object.entries(sprites)) {
    const castEntry = cast[who];
    if (!castEntry) continue;
    const resolved = resolveVariant(castEntry, sprite.appearance, sprite.variant);
    const variant = resolved.variant;
    if (!variant) continue;
    const head = variant.image ? options.heads?.[variant.image] : undefined;
    const natural: Size = head && head.imageWidth > 0 && head.imageHeight > 0
      ? { width: head.imageWidth, height: head.imageHeight }
      : { width: 632, height: 843 };
    const baseSize = variant.frame ? frameSize(variant.frame) : natural;
    const size = {
      width: sprite.width ?? baseSize.width,
      height: sprite.height ?? baseSize.height,
    };
    entries.push({
      who,
      speaker: castEntry.speaker?.trim() || who,
      sprite,
      appearance: resolved.appearance,
      variantName: sprite.variant || castEntry.appearances[resolved.appearance]?.defaultVariant || "",
      size,
      head,
      frame: variant.frame,
    });
  }

  if (entries.length === 0) return [];

  const auto = entries.filter((e) => e.sprite.at === AUTO_POSITION).reverse();
  const space = Math.floor(screen.width / (auto.length + 1));
  const autoX = new Map(auto.map((e, i) => [e.who, (i + 1) * space - Math.floor(e.size.width / 2)]));
  const slots = autoLayoutSlots(entries.map((e) => [e.who, e.sprite] as const), options.layout);
  const layoutRules = options.layout?.rules;

  const anchors: CharacterAnchor[] = [];
  for (const e of entries) {
    let bx = (screen.width - e.size.width) / 2;
    let by = screen.height - e.size.height;
    const slotInfo = slots.get(e.who);
    const slot = slotInfo?.index;
    const count = slotInfo?.count ?? 0;
    const position = slot === undefined ? e.sprite.at : autoLayoutPosition(slotInfo!, layoutRules);
    const percent = slot === undefined ? null : layoutPercent(position);
    const spread = slot !== undefined && position === AUTO_POSITION;
    const named = slot === undefined
      ? (byCountTarget(e.sprite) ? byCountPosition(e.sprite.at, entries.length, layoutRules, (name) => !!e.frame?.positions?.[name]) : e.sprite.at)
      : spread || percent !== null ? "center" : position;

    if (e.frame && e.sprite.at !== AUTO_POSITION) {
      if (isPortrait(screen) && !e.frame.positions?.[named] && !e.frame.positions?.center) {
        const centers = positionCenters(screen);
        bx = screen.width * (centers[named as keyof typeof centers] ?? centers.center) - e.size.width / 2;
      } else {
        ({ left: bx, top: by } = framePosition(e.frame, named));
      }
      if (spread) {
        const left = framePosition(e.frame, "left");
        const right = framePosition(e.frame, "right");
        const ratio = slot / (count - 1);
        bx = left.left + (right.left - left.left) * ratio;
        by = left.top + (right.top - left.top) * ratio;
      }
    } else if (slot !== undefined && e.sprite.at !== AUTO_POSITION && percent === null) {
      bx = (screen.width * (slot + 1)) / (count + 1) - e.size.width / 2;
    }
    if (percent !== null) bx = screen.width * percent - e.size.width / 2;
    bx = e.sprite.x ?? autoX.get(e.who) ?? bx;
    by = e.sprite.y ?? by;

    const customCrop = options.faces?.[e.who];
    let rx: number;
    let ry: number;
    if (customCrop) {
      ({ rx, ry } = cropCenterRatio(customCrop, e.size.height / Math.max(1, e.size.width)));
    } else if (e.head && e.head.imageWidth > 0 && e.head.imageHeight > 0) {
      rx = e.head.chinX / e.head.imageWidth;
      ry = (e.head.top + e.head.chinY) / (2 * e.head.imageHeight);
    } else {
      ({ rx, ry } = cropCenterRatio(FACE_CROP, e.size.height / Math.max(1, e.size.width)));
    }
    if (e.sprite.flip) {
      const axis = flipAxisRatio(e.frame, e.head?.imageWidth ?? e.size.width);
      rx = Math.max(0.05, Math.min(0.95, 2 * axis - rx));
    }

    const faceStageX = bx + e.size.width * rx;
    const faceStageY = by + e.size.height * ry;
    anchors.push({
      who: e.who,
      speaker: e.speaker,
      appearance: e.appearance,
      variant: e.variantName,
      x: Math.round(faceStageX - screen.width / 2) || 0,
      y: Math.round(faceStageY - screen.height / 2) || 0,
      faceStageX,
      faceStageY,
    });
  }
  return anchors;
}

export interface SceneViewportRect {
  /** `.stage-box` 内における左端の相対位置（`0..1`）。 */
  left: number;
  /** `.stage-box` 内における上端の相対位置（`0..1`）。 */
  top: number;
  /** `.stage-box` 内における相対幅（`0..1`）。 */
  width: number;
  /** `.stage-box` 内における相対高さ（`0..1`）。 */
  height: number;
}

/**
 * プレビューのデバイス枠サイズ（`deviceSize`）内で、実際のゲーム画面（`work`）が占める正規化領域（`0..1`）を算出する。
 * 標準デスクトップ表示では全域 `{ left: 0, top: 0, width: 1, height: 1 }` となり、モバイル端末エミュレーション時は `safeArea` とレターボックスを反映する。
 */
export function stageSceneViewport(
  work: Size,
  deviceBox: Size,
  options: { phone?: boolean; portraitReader?: boolean } = {},
): SceneViewportRect {
  const safe = options.phone
    ? deviceBox.width >= deviceBox.height
      ? { top: 0, right: 47, bottom: 21, left: 47 }
      : { top: 47, right: 0, bottom: 34, left: 0 }
    : { top: 0, right: 0, bottom: 0, left: 0 };
  const availW = Math.max(1, deviceBox.width - safe.left - safe.right);
  const availH = Math.max(1, deviceBox.height - safe.top - safe.bottom);
  const reader = options.portraitReader === true && !isPortrait(work) && availH > availW;
  const stageSize = reader ? { width: work.width, height: Math.round((work.width * 16) / 9) } : work;
  const scale = Math.min(availW / Math.max(1, stageSize.width), availH / Math.max(1, stageSize.height));
  const leftPx = safe.left + (availW - stageSize.width * scale) / 2;
  const topPx = safe.top + (availH - stageSize.height * scale) / 2;
  return {
    left: leftPx / Math.max(1, deviceBox.width),
    top: topPx / Math.max(1, deviceBox.height),
    width: (work.width * scale) / Math.max(1, deviceBox.width),
    height: (work.height * scale) / Math.max(1, deviceBox.height),
  };
}
