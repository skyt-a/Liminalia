import { isPortrait, portraitSpriteScale, positionCenters } from "./screen.ts";
import { DEFAULT_APPEARANCE, DEFAULT_FRAME_SIZE, FRAME_POSITIONS, type Cast, type CastAppearance, type CastEntry, type CastFrame, type CastLayer, type CastPosition, type CastVariant } from "./cast.ts";

/**
 * キャラクター定義（`cast.json`）の編集操作と立ち絵枠（`CastFrame`）の座標計算（Studio のキャラクター画面・位置調整画面から使用される UI 非依存の純粋関数群）。
 * 枠の計算ロジックは Tyrano Tatie の位置調整ツール（`tatie.builder.js`）と互換。
 */

export interface Size {
  width: number;
  height: number;
}

/** `width`、`height` および `left` / `center` / `right` の座標を必ず持つ正規化済みの立ち絵枠。`flipAxis` は左右反転時の基準 X 座標（`CastFrame.flipAxis`）。 */
export interface FullFrame extends Size {
  positions: Record<string, CastPosition>;
  flipAxis?: number;
}

const numberOr = (value: unknown, fallback: number) => {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : fallback;
};

/** 立ち絵枠を複製して正規化する。幅・高さの既定値は 632×843、未定義の `left` / `center` / `right` は `(0, 0)` で補完し、各数値は整数に丸める（tatie の `cloneFrame` 相当）。 */
export function cloneFrame(frame: CastFrame | undefined): FullFrame {
  const positions: Record<string, CastPosition> = {};
  for (const key of new Set([...FRAME_POSITIONS, ...Object.keys(frame?.positions ?? {})])) {
    const p = frame?.positions?.[key];
    positions[key] = { left: Math.round(numberOr(p?.left, 0)), top: Math.round(numberOr(p?.top, 0)) };
  }
  return { width: Math.round(numberOr(frame?.width, DEFAULT_FRAME_SIZE.width)), height: Math.round(numberOr(frame?.height, DEFAULT_FRAME_SIZE.height)), positions };
}

/** 差分の `frame` に幅・高さと `left` / `center` / `right` が揃った状態を保証して返す（引数の `variant` を破壊的に更新する。tatie の `ensureFrame` 相当）。 */
export function ensureFrame(variant: CastVariant): FullFrame {
  const frame = (variant.frame ??= {});
  frame.width ??= DEFAULT_FRAME_SIZE.width;
  frame.height ??= DEFAULT_FRAME_SIZE.height;
  frame.positions ??= {};
  for (const key of FRAME_POSITIONS) frame.positions[key] ??= { left: 0, top: 0 };
  return frame as FullFrame;
}

/** 枠内の指定された立ち位置座標を返す。未定義の位置名は `center`、それも無ければ `(0, 0)` にフォールバックする。 */
export function positionOf(frame: CastFrame, at: string): CastPosition {
  return frame.positions?.[at] ?? frame.positions?.center ?? { left: 0, top: 0 };
}

/**
 * `frame` 未設定の差分（画像の実寸で画面下部中央に表示される差分）に対し、現在の表示位置と一致する初期枠を生成する。
 * 位置調整画面で枠未設定の差分を移動し始めた際に使用する。
 */
export function frameFromNatural(natural: Size, screen: Size): FullFrame {
  const at = { left: Math.round((screen.width - natural.width) / 2), top: Math.round(screen.height - natural.height) };
  return { width: natural.width, height: natural.height, positions: Object.fromEntries(FRAME_POSITIONS.map((k) => [k, { ...at }])) };
}

// ---- 差分追加時の初期枠計算 ----

/** 画像の不透明領域の外接矩形（バウンディングボックス）。 */
export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface ImageInfo extends Size {
  /** 全ピクセルが完全透明の場合は null。 */
  bbox: Bounds | null;
}

/** RGBA ピクセル配列（Canvas `getImageData().data`）から、アルファ値が 0 でない不透明領域の外接矩形を求める。 */
export function opaqueBounds(pixels: ArrayLike<number>, width: number, height: number): Bounds | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] === 0) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0 || maxY < 0) return null;
  return {
    left: minX,
    top: minY,
    right: maxX + 1,
    bottom: maxY + 1,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    centerX: (minX + maxX + 1) / 2,
    centerY: (minY + maxY + 1) / 2,
  };
}

/**
 * 基準立ち絵と新規画像の不透明領域の外接矩形を比較して、新規差分の初期枠を算出する（tatie の `buildInitialFrameFromReference` 相当）。
 * スケールは基準立ち絵の実表示サイズに対する「高さ比 × 0.75 + 幅比 × 0.25」で求め、各立ち位置で外接矩形の中心 X と下端を基準立ち絵に揃える。
 * 画像情報を取得できない場合や全透明の場合は、基準立ち絵の枠の複製をそのまま返す。
 */
export function initialFrameFromReference(reference: { frame: CastFrame; info: ImageInfo | null }, next: ImageInfo | null): FullFrame {
  const fallback = cloneFrame(reference.frame);
  const base = reference.info;
  if (!base?.bbox || !next?.bbox) return fallback;
  const baseScaleX = fallback.width / base.width;
  const baseScaleY = fallback.height / base.height;
  const byHeight = (base.bbox.height * baseScaleY) / next.bbox.height;
  const byWidth = (base.bbox.width * baseScaleX) / next.bbox.width;
  let scale = byHeight;
  if (Number.isFinite(byHeight) && Number.isFinite(byWidth)) scale = byHeight * 0.75 + byWidth * 0.25;
  else if (Number.isFinite(byWidth)) scale = byWidth;
  if (!Number.isFinite(scale) || scale <= 0) return fallback;

  const frame: FullFrame = { width: Math.round(next.width * scale), height: Math.round(next.height * scale), positions: {} };
  for (const name of framePositionNames(fallback)) {
    const at = positionOf(fallback, name);
    const centerX = at.left + base.bbox.centerX * baseScaleX;
    const bottom = at.top + base.bbox.bottom * baseScaleY;
    frame.positions[name] = { left: Math.round(centerX - next.bbox.centerX * scale), top: Math.round(bottom - next.bbox.bottom * scale) };
  }
  return frame;
}

/**
 * 基準となる既存差分がない場合（立ち絵セットへの最初の差分追加時）の初期枠を算出する。
 * 画面の高さに収まるよう縮小し（等倍を超える拡大はしない）、`left` / `center` / `right` の中心を画面幅の 1/4、1/2、3/4 に置いて下端を揃える。
 * 縦長画面では画面幅にも収めつつ立ち絵の高さを画面高の約 7 割までに抑え、左右位置を中央寄りに配置する（`screen.ts` 参照）。
 */
export function initialFrameAlone(natural: Size, screen: Size): FullFrame {
  const scale = Math.min(1, isPortrait(screen) ? portraitSpriteScale(natural, screen) : screen.height / natural.height);
  const width = Math.max(1, Math.round(natural.width * scale));
  const height = Math.max(1, Math.round(natural.height * scale));
  const at = (x: number) => ({ left: Math.round(x - width / 2), top: screen.height - height });
  const c = positionCenters(screen);
  return { width, height, positions: { left: at(screen.width * c.left), center: at(screen.width * c.center), right: at(screen.width * c.right) } };
}

/** 新規差分を追加する際の基準差分キーを返す（`normal` → `default` → 先頭の差分の順で探索し、差分が無ければ `null`）。 */
export function referenceVariantKey(appearance: CastAppearance | undefined): string | null {
  const variants = appearance?.variants ?? {};
  for (const key of ["normal", "default", Object.keys(variants)[0]]) if (key && variants[key]) return key;
  return null;
}

// ---- キーとファイル名の正規化 ----

/** 立ち絵セット名や差分名のキーに使えない記号・空白を `_` に置換する（日本語文字は維持する）。 */
export function normalizeKey(raw: string): string {
  return raw
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, "_")
    .replace(/^_+|_+$/g, "");
}

/** `existing` と重複しない一意なキーを返す。重複時は `preferred_2`、`preferred_3` … と連番を付ける。 */
export function uniqueKey(existing: Readonly<Record<string, unknown>>, preferred: string): string {
  const base = preferred || "variant";
  let key = base;
  for (let i = 2; key in existing; i++) key = `${base}_${i}`;
  return key;
}

/** ファイル名（拡張子を除くベース名）に使えない文字を `_` に置換する（tatie の `sanitizeFileBase` 相当）。 */
export function sanitizeFileBase(name: string): string {
  return (
    name
      .replace(/\.[^.]+$/, "")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .replace(/\s+/g, "_")
      .replace(/^_+|_+$/g, "") || "variant"
  );
}

export const SPRITE_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp"] as const;

/** ファイル名から対応画像形式の拡張子（小文字）を取得する。非対応形式の場合は `null` を返す。 */
export function imageExtension(fileName: string): string | null {
  const ext = /\.([^.]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? "";
  return (SPRITE_IMAGE_EXTENSIONS as readonly string[]).includes(ext) ? ext : null;
}

/** 保存用の画像ファイル名を生成する。元ファイルが対応拡張子を持っていれば維持し、無ければ `png` を付ける。 */
export function imageFileName(base: string, original: string): string {
  return `${sanitizeFileBase(base)}.${imageExtension(original) ?? "png"}`;
}

/** `characters` からの相対パスにおけるディレクトリ部分を返す（例: `"akari/normal.webp"` → `"akari"`）。 */
export function folderOf(image: string): string {
  const i = image.lastIndexOf("/");
  return i < 0 ? "" : image.slice(0, i);
}

// ---- キャラクター定義の編集 ----

/** 新規キャラクターを追加する。初期状態として空の立ち絵セット `default` を 1 つ作成する。 */
export function addCharacter(cast: Cast, name: string): void {
  if (name === "") throw new Error("キャラクター ID が空です");
  if (cast[name]) throw new Error(`キャラクター ${name} はすでにあります`);
  cast[name] = { defaultAppearance: DEFAULT_APPEARANCE, appearances: { [DEFAULT_APPEARANCE]: { variants: {} } } };
}

/** 空の立ち絵セットを追加し、正規化後のキーを返す。 */
export function addAppearance(entry: CastEntry, rawKey: string, label = ""): string {
  const key = normalizeKey(rawKey);
  if (key === "") throw new Error("立ち絵セットの名前が空です");
  if (entry.appearances[key]) throw new Error(`立ち絵セット ${key} はすでにあります`);
  entry.appearances[key] = label ? { label, variants: {} } : { variants: {} };
  entry.defaultAppearance ??= key;
  return key;
}

/** 立ち絵セットを削除する（最後の 1 つは削除不可）。`defaultAppearance` を削除した場合は残りの先頭セットへ切り替える。 */
export function removeAppearance(entry: CastEntry, key: string): void {
  if (!entry.appearances[key]) throw new Error(`立ち絵セット ${key} がありません`);
  if (Object.keys(entry.appearances).length <= 1) throw new Error("最後の立ち絵セットは削除できません");
  delete entry.appearances[key];
  if (entry.defaultAppearance === key) entry.defaultAppearance = Object.keys(entry.appearances)[0]!;
}

/**
 * 立ち絵セットにパーツ合成レイヤーを設定する（PSD インポート用）。対象のキャラクターや立ち絵セットが未作成なら新規作成する。
 * レイヤー定義を置き換えたうえで、既存差分の `parts` から存在しなくなったレイヤーやパーツ指定を除去する。
 * 差分が 1 つもない場合は各レイヤーの既定パーツで構成される `normal` 差分を自動作成し、一枚絵の差分（`parts` なし）はそのまま維持する。
 */
export function applyLayers(cast: Cast, who: string, appearance: string, layers: CastLayer[]): void {
  const entry = (cast[who] ??= { defaultAppearance: appearance, appearances: {} });
  const set = (entry.appearances[appearance] ??= { variants: {} });
  set.layers = layers;
  for (const variant of Object.values(set.variants)) {
    if (!variant.parts) continue;
    for (const [layer, pick] of Object.entries(variant.parts)) {
      const l = layers.find((x) => x.name === layer);
      if (!l || (pick !== "" && !Object.hasOwn(l.options, pick))) delete variant.parts[layer];
    }
  }
  if (Object.keys(set.variants).length === 0) set.variants.normal = { image: "", parts: {} };
}

/** 枠に新しいカスタム立ち位置を追加する（初期座標は `center` と同じ位置）。 */
export function addPosition(frame: FullFrame, rawName: string): string {
  const name = normalizeKey(rawName);
  if (name === "" || name === "auto") throw new Error(`この名前は立ち位置に使えません: ${rawName}`);
  if (frame.positions[name]) throw new Error(`立ち位置 ${name} はすでにあります`);
  frame.positions[name] = { ...positionOf(frame, "center") };
  return name;
}

/** 指定された枠群で利用可能な立ち位置名の一覧を返す（既定の `left` / `center` / `right` と各枠のカスタム位置名）。 */
export function framePositionNames(...frames: CastFrame[]): string[] {
  return [...new Set([...FRAME_POSITIONS, ...frames.flatMap((f) => Object.keys(f.positions ?? {}))])];
}
