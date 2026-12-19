import type { CastFrame, CastVariant } from "@liminalia/lang";
import { cloneFrame, ensureFrame, framePositionNames as namesOf, positionOf, type FullFrame, type Size } from "@liminalia/lang";

/**
 * 立ち絵位置調整ツール（/__liminalia/cast）の UI 操作向けジオメトリ計算・同期・Undo 履歴モデル。
 * キャスト定義自体の編集や基本枠計算は @liminalia/lang の cast-edit.ts で実装し、このモジュールから再エクスポートする。
 */
export {
  addAppearance,
  addCharacter,
  addPosition,
  cloneFrame,
  ensureFrame,
  folderOf,
  frameFromNatural,
  imageExtension,
  imageFileName,
  initialFrameAlone,
  initialFrameFromReference,
  normalizeKey,
  opaqueBounds,
  positionOf,
  referenceVariantKey,
  removeAppearance,
  sanitizeFileBase,
  SPRITE_IMAGE_EXTENSIONS as IMAGE_EXTENSIONS,
  uniqueKey,
  type Bounds,
  type FullFrame,
  type ImageInfo,
  type Size,
} from "@liminalia/lang";

// ---- 移動・リサイズ計算 ----

export interface Box extends Size {
  left: number;
  top: number;
}

/** ホイール操作で中心座標を保ったまま拡大・縮小する。アスペクト比非固定時は横幅のみ、Shift 押下時は縦幅のみ変更する（Tatie の resizeFromWheel 互換）。 */
export function wheelResize(box: Box, deltaY: number, keepRatio: boolean, shift: boolean): Box {
  const scale = deltaY < 0 ? 1.035 : 0.965;
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  let width = box.width;
  let height = box.height;
  if (keepRatio) {
    width *= scale;
    height *= scale;
  } else if (shift) {
    height *= scale;
  } else {
    width *= scale;
  }
  width = Math.max(1, Math.round(width));
  height = Math.max(1, Math.round(height));
  return { width, height, left: Math.round(cx - width / 2), top: Math.round(cy - height / 2) };
}

/** 中心座標を維持したまま指定した幅・高さへリサイズする（数値入力欄でのサイズ変更用）。 */
export function resizeAround(box: Box, width: number, height: number): Box {
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  return { width, height, left: Math.round(cx - width / 2), top: Math.round(cy - height / 2) };
}

/** ピンチ操作の倍率 factor に応じて、開始矩形の中心とアスペクト比を維持したままリサイズする。 */
export function pinchResize(start: Box, factor: number): Box {
  return resizeAround(start, Math.max(1, Math.round(start.width * factor)), Math.max(1, Math.round(start.height * factor)));
}

/** リサイズハンドルの方向識別子（上下左右の4辺と四隅）。 */
export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/**
 * 指定ハンドルを (dx, dy) ドラッグした際の矩形を算出する（対辺・対角は固定）。
 * ratio（幅 / 高さ）指定時はアスペクト比を維持し、左右辺なら幅基準、上下辺なら高さ基準、四隅なら変化量の大きい軸に合わせる（jQuery UI resizable 互換）。
 */
export function resizeBox(start: Box, handle: Handle, dx: number, dy: number, ratio: number | null): Box {
  const west = handle.includes("w");
  const east = handle.includes("e");
  const north = handle.includes("n");
  const south = handle.includes("s");
  let width = start.width + (east ? dx : west ? -dx : 0);
  let height = start.height + (south ? dy : north ? -dy : 0);
  if (ratio && ratio > 0) {
    if ((east || west) && !(north || south)) height = width / ratio;
    else if ((north || south) && !(east || west)) width = height * ratio;
    else if (Math.abs(width / start.width - 1) >= Math.abs(height / start.height - 1)) height = width / ratio;
    else width = height * ratio;
  }
  width = Math.max(1, Math.round(width));
  height = Math.max(1, Math.round(height));
  return {
    width,
    height,
    left: west ? start.left + start.width - width : start.left,
    top: north ? start.top + start.height - height : start.top,
  };
}

// ---- 同期 ----


export interface SyncResult {
  scaleX: number;
  scaleY: number;
  top: number;
  /** 同期が適用された差分名一覧。 */
  targets: string[];
  /** 比較表示中などの理由で同期対象から除外された差分名一覧。 */
  excluded: string[];
}

/**
 * 現在の差分の基準枠に対する拡大率と Y 座標（top）を、同一立ち絵セット内の全差分へ一括反映する（Tatie の applyCurrentAdjustmentToAllVariants 互換）。
 * 各差分の基準枠（オープン時または直近保存時）に同じ拡大率を掛け、全立ち位置で中心 X 座標を維持したまま top を揃える（編集中差分の現在位置のみ現在の left を維持）。
 * frame 未設定の差分および exclude 指定の差分は変更しない。変更対象が1件もなければ null を返す。
 */
export function syncToAllVariants(
  variants: Record<string, CastVariant>,
  o: { variant: string; position: string; base: (key: string) => CastFrame | undefined; exclude?: ReadonlySet<string> },
): SyncResult | null {
  const source = variants[o.variant];
  if (!source?.frame) return null;
  const sourceFrame = cloneFrame(source.frame);
  const sourceBase = cloneFrame(o.base(o.variant) ?? source.frame);
  const sourcePosition = positionOf(sourceFrame, o.position);
  const scaleX = sourceBase.width > 0 ? sourceFrame.width / sourceBase.width : 1;
  const scaleY = sourceBase.height > 0 ? sourceFrame.height / sourceBase.height : 1;
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY)) return null;
  const top = Math.round(sourcePosition.top);
  const excluded = Object.keys(variants).filter((k) => o.exclude?.has(k) && k !== o.variant);
  const targets = Object.keys(variants).filter((k) => variants[k]!.frame && !excluded.includes(k));

  for (const key of targets) {
    const variant = variants[key]!;
    const base = cloneFrame(o.base(key) ?? variant.frame);
    const frame = ensureFrame(variant);
    frame.width = Math.max(1, Math.round(base.width * scaleX));
    frame.height = Math.max(1, Math.round(base.height * scaleY));
    for (const name of namesOf(base, frame)) {
      const at = positionOf(base, name);
      frame.positions[name] = {
        left: key === o.variant && name === o.position ? Math.round(sourcePosition.left) : Math.round(at.left + (base.width - frame.width) / 2),
        top,
      };
    }
  }
  return { scaleX, scaleY, top, targets, excluded };
}

/**
 * 現在の立ち位置の Y 座標（top）を同一差分の他の立ち位置へ反映し、サイズ変化時も各立ち位置の中心 X 座標を維持する
 * （Tatie の syncCurrentFrameToOtherPositions 互換、center 保存時の自動同期で使用）。
 */
export function syncToOtherPositions(frame: FullFrame, base: CastFrame | undefined, position: string): void {
  const b = cloneFrame(base ?? frame);
  const source = { ...positionOf(frame, position) };
  for (const name of namesOf(b, frame)) {
    if (name === position) {
      frame.positions[name] = { left: Math.round(source.left), top: Math.round(source.top) };
      continue;
    }
    const at = positionOf(b, name);
    frame.positions[name] = { left: Math.round(at.left + (b.width - frame.width) / 2), top: Math.round(source.top) };
  }
}

// ---- Undo / Redo 履歴 ----

/**
 * JSON スナップショットベースの Undo / Redo 履歴スタック（最大 limit 件）。
 * 状態変更の直前に push を呼び、同一 group キーが連続する場合は1ステップにまとめる（ホイール拡縮や矢印キー連打用）。
 */
export class History<T = string> {
  private readonly undoStack: { state: T; group: string | null }[] = [];
  private readonly redoStack: T[] = [];

  constructor(private readonly limit = 100) {}

  push(state: T, group: string | null = null): void {
    const last = this.undoStack.at(-1);
    this.redoStack.length = 0;
    if (group !== null && last?.group === group) return;
    this.undoStack.push({ state, group });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
  }

  /** 直前の変更グループを確定し、次回の push が同じ group でも別ステップとして積まれるようにする。 */
  seal(): void {
    const last = this.undoStack.at(-1);
    if (last) last.group = null;
  }

  undo(current: T): T | null {
    const last = this.undoStack.pop();
    if (!last) return null;
    this.redoStack.push(current);
    return last.state;
  }

  redo(current: T): T | null {
    const next = this.redoStack.pop();
    if (next === undefined) return null;
    this.undoStack.push({ state: current, group: null });
    return next;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get size(): number {
    return this.undoStack.length;
  }
}
