import { HEAVY_IMAGE_SCALE } from "./assets.ts";

/** Studio 内で再エンコード圧縮に対応している画像・音声拡張子（SVG・GIF・AVIF はベクタ劣化やアニメーション欠損を避けるため対象外）。 */
const COMPRESSIBLE_IMAGE = /\.(png|jpe?g|webp|bmp)$/i;
const COMPRESSIBLE_AUDIO = /\.(wav|flac|ogg|mp3|m4a|aac|opus)$/i;

export type CompressMedia = "image" | "audio";
export type ImageCompressFormat = "webp" | "jpeg" | "png";
export type ImageResizePreset = "keep" | "screen" | "screen2x" | "75" | "50";
export type AudioCompressFormat = "opus" | "m4a";
export type AudioCompressBitrate = "64k" | "96k" | "128k" | "192k";

export const IMAGE_COMPRESS_FORMATS: readonly ImageCompressFormat[] = ["webp", "jpeg", "png"];
export const IMAGE_RESIZE_PRESETS: readonly ImageResizePreset[] = ["keep", "screen", "screen2x", "75", "50"];
export const AUDIO_COMPRESS_FORMATS: readonly AudioCompressFormat[] = ["opus", "m4a"];
export const AUDIO_COMPRESS_BITRATES: readonly AudioCompressBitrate[] = ["64k", "96k", "128k", "192k"];

/** パスの拡張子から圧縮可能なメディア種別（`"image"` / `"audio"`）を返す（非対応なら `null`）。 */
export function canCompressAsset(path: string): CompressMedia | null {
  if (COMPRESSIBLE_IMAGE.test(path)) return "image";
  if (COMPRESSIBLE_AUDIO.test(path)) return "audio";
  return null;
}

/** 画像出力フォーマットごとの MIME タイプ・拡張子・非可逆フラグを返す。 */
export function imageFormatInfo(format: ImageCompressFormat): { mime: string; ext: string; lossy: boolean } {
  if (format === "jpeg") return { mime: "image/jpeg", ext: ".jpg", lossy: true };
  if (format === "png") return { mime: "image/png", ext: ".png", lossy: false };
  return { mime: "image/webp", ext: ".webp", lossy: true };
}

/** ファイルパスの拡張子を指定拡張子へ置き換える（元が大文字の同拡張子の場合はそのまま維持）。 */
export function replacedAssetPath(path: string, nextExt: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  if (dot <= slash) return `${path}${nextExt}`;
  const currentExt = path.slice(dot).toLowerCase();
  if (currentExt === nextExt.toLowerCase() || (currentExt === ".jpeg" && nextExt === ".jpg")) return path;
  return `${path.slice(0, dot)}${nextExt}`;
}

/** リサイズプリセットに応じた出力解像度を算出する（元画像より拡大はせず、アスペクト比を維持）。 */
export function targetDimensions(width: number, height: number, preset: ImageResizePreset, screen: { width: number; height: number }): { width: number; height: number } {
  if (width <= 0 || height <= 0 || preset === "keep") return { width: Math.max(1, width), height: Math.max(1, height) };
  let scale = 1;
  if (preset === "75") scale = 0.75;
  else if (preset === "50") scale = 0.5;
  else if (preset === "screen") scale = Math.min(1, screen.width / width, screen.height / height);
  else if (preset === "screen2x") scale = Math.min(1, (screen.width * 2) / width, (screen.height * 2) / height);
  if (scale >= 1) return { width, height };
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** 素材カテゴリと元解像度に応じた既定の画像圧縮オプションを返す。 */
export function defaultImageOptions(
  kind: string,
  width: number | undefined,
  height: number | undefined,
  screen: { width: number; height: number },
): { format: ImageCompressFormat; quality: number; resize: ImageResizePreset } {
  const oversized = (width ?? 0) > screen.width * HEAVY_IMAGE_SCALE || (height ?? 0) > screen.height * HEAVY_IMAGE_SCALE;
  const resize: ImageResizePreset = oversized && kind === "backgrounds" ? "screen" : "keep";
  return { format: "webp", quality: 82, resize };
}

/** 圧縮前後のバイト数から削減量・削減率・縮小成功フラグを計算する。 */
export function compressionDelta(beforeBytes: number, afterBytes: number): { savedBytes: number; percent: number; smaller: boolean } {
  const savedBytes = beforeBytes - afterBytes;
  const percent = beforeBytes > 0 ? Math.round((savedBytes / beforeBytes) * 100) : 0;
  return { savedBytes, percent, smaller: afterBytes < beforeBytes };
}

export interface DiffStats {
  /** 全ピクセルにおける最大チャンネル差の平均値（0〜255）。 */
  meanDiff: number;
  /** 全ピクセル中で最も大きく変化したチャンネル差の最大値（0〜255）。 */
  maxDiff: number;
  /** いずれかのチャンネル差が 4 以上変化したピクセルの割合（0〜100%）。 */
  changedPercent: number;
}

/**
 * 圧縮前後の同サイズ RGBA ピクセルバッファから差分ヒートマップ画像を生成し、誤差統計を返す。
 * 変化のない領域は元の輝度を暗く抑えて残し、変化箇所は差の大きさに応じて青緑→黄→赤のグラデーションで可視化する。
 */
export function computeImageDiff(before: Uint8ClampedArray, after: Uint8ClampedArray, out: Uint8ClampedArray, amplify = 6): DiffStats {
  const pixels = Math.min(before.length, after.length, out.length) >>> 2;
  if (pixels === 0) return { meanDiff: 0, maxDiff: 0, changedPercent: 0 };
  let sum = 0;
  let max = 0;
  let changed = 0;
  for (let i = 0; i < pixels * 4; i += 4) {
    const dr = Math.abs(before[i]! - after[i]!);
    const dg = Math.abs(before[i + 1]! - after[i + 1]!);
    const db = Math.abs(before[i + 2]! - after[i + 2]!);
    const da = Math.abs(before[i + 3]! - after[i + 3]!);
    const d = Math.max(dr, dg, db, da);
    sum += d;
    if (d > max) max = d;
    if (d >= 4) changed++;
    if (d === 0) {
      // 差分がないピクセルも元の輪郭が把握できるよう輝度を薄く残す
      const lum = Math.round((before[i]! * 77 + before[i + 1]! * 150 + before[i + 2]! * 29) >> 8);
      const base = Math.round(lum * 0.22);
      out[i] = base;
      out[i + 1] = base;
      out[i + 2] = base;
      out[i + 3] = 255;
    } else {
      const level = Math.min(255, d * amplify);
      if (level < 128) {
        const t = level / 127;
        out[i] = Math.round(40 + 215 * t);
        out[i + 1] = Math.round(180 + 55 * t);
        out[i + 2] = Math.round(220 * (1 - t));
      } else {
        const t = (level - 128) / 127;
        out[i] = 255;
        out[i + 1] = Math.round(235 * (1 - t));
        out[i + 2] = Math.round(30 * (1 - t));
      }
      out[i + 3] = 255;
    }
  }
  return {
    meanDiff: Math.round((sum / pixels) * 10) / 10,
    maxDiff: max,
    changedPercent: Math.round((changed / pixels) * 1000) / 10,
  };
}
