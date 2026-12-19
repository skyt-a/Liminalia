import type { Cast } from "@liminalia/lang";
import type { StageState } from "@liminalia/runtime";

/**
 * プレビュー中のシーン（背景画像・話者カラー）から Studio 全体の環境光（--scene-ambient）を算出して反映する。
 * 画像サンプリングは 16×9 の極小キャンバスで 1 パス 1 回だけ行い、結果をメモリにキャッシュする。
 */

const bgColorCache = new Map<string, string | null>();
const bgLoading = new Set<string>();
let lastApplied = "";
let activeToken = 0;

/** 16 進カラー（#rgb / #rrggbb）を rgb 数値に変換する。 */
export function parseHexColor(hex: string): [number, number, number] | null {
  const s = hex.trim().replace(/^#/, "");
  if (s.length === 3) {
    const r = parseInt(s[0]! + s[0]!, 16);
    const g = parseInt(s[1]! + s[1]!, 16);
    const b = parseInt(s[2]! + s[2]!, 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return [r, g, b];
  }
  if (s.length === 6) {
    const r = parseInt(s.slice(0, 2), 16);
    const g = parseInt(s.slice(2, 4), 16);
    const b = parseInt(s.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return [r, g, b];
  }
  return null;
}

/** RGBA ピクセル配列から、彩度と明るさのバランスが良い代表色を抽出する。 */
export function extractDominantColor(data: Uint8ClampedArray): [number, number, number] | null {
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let wSum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] ?? 0;
    if (a < 128) continue;
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const lum = (max + min) / 510;
    // 極端に暗い影・白飛びを除き、彩度のある色へ重みを置く
    if (lum < 0.08 || lum > 0.94) continue;
    const sat = max === 0 ? 0 : (max - min) / max;
    const weight = 0.25 + sat * 2.2;
    rSum += r * weight;
    gSum += g * weight;
    bSum += b * weight;
    wSum += weight;
  }
  if (wSum <= 0) return null;
  return [Math.round(rSum / wSum), Math.round(gSum / wSum), Math.round(bSum / wSum)];
}

/** CSS の環境光オーブに使う半透明の rgb() カラー文字列を生成する。 */
export function formatAmbientColor(rgb: readonly [number, number, number], alpha = 0.22): string {
  return `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]} / ${alpha})`;
}

function applyAmbient(value: string): void {
  if (typeof document === "undefined") return;
  if (value === lastApplied) return;
  lastApplied = value;
  if (value) document.documentElement.style.setProperty("--scene-ambient", value);
  else document.documentElement.style.removeProperty("--scene-ambient");
}

function bgAssetUrl(path: string): string {
  return `/assets/backgrounds/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function sampleBackground(path: string, token: number): void {
  if (typeof document === "undefined" || typeof Image === "undefined") return;
  if (bgColorCache.has(path)) {
    const cached = bgColorCache.get(path);
    if (token === activeToken) applyAmbient(cached ?? "");
    return;
  }
  if (bgLoading.has(path)) return;
  bgLoading.add(path);
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    bgLoading.delete(path);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 16;
      canvas.height = 9;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        bgColorCache.set(path, null);
        return;
      }
      ctx.drawImage(img, 0, 0, 16, 9);
      const rgb = extractDominantColor(ctx.getImageData(0, 0, 16, 9).data);
      const color = rgb ? formatAmbientColor(rgb, 0.24) : null;
      bgColorCache.set(path, color);
      if (token === activeToken) applyAmbient(color ?? "");
    } catch {
      // クロスオリジン等でピクセル取得できない画像はスキップする
      bgColorCache.set(path, null);
    }
  };
  img.onerror = () => {
    bgLoading.delete(path);
    bgColorCache.set(path, null);
  };
  img.src = bgAssetUrl(path);
}

/** 現在のステージ状態と話者カラーから Studio 背景の環境光オーブを更新する。 */
export function updateSceneAmbient(stage: StageState | null | undefined, cast: Cast | null, speaker?: string | null): void {
  const token = ++activeToken;
  if (!stage) {
    applyAmbient("");
    return;
  }
  // 1. 話者に cast.json のカラーがあれば優先してほのかに灯す
  if (speaker && cast) {
    const sp = cast[speaker] ?? Object.values(cast).find((entry) => entry.speaker === speaker);
    const rgb = sp?.color ? parseHexColor(sp.color) : null;
    if (rgb) {
      applyAmbient(formatAmbientColor(rgb, 0.20));
      return;
    }
  }
  // 2. 背景画像があれば代表色をサンプリング（キャッシュ済みなら即反映）
  if (stage.background) {
    sampleBackground(stage.background, token);
    return;
  }
  applyAmbient("");
}

/** 環境光をリセットする。 */
export function resetSceneAmbient(): void {
  activeToken++;
  applyAmbient("");
}
