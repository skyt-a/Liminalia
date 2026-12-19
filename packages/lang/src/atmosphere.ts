/**
 * 場面の空気感プリセット（`ui.atmosphere` / `@atmosphere`）。
 * 背景画像の色調（`backgroundGrade`）、立ち絵の環境色調（`@tone` 未指定時の既定色調）、
 * 環境光の拡散ベール（`bloom`）、および周辺減光（`vignette`）を一括で同期させ、背景と立ち絵の浮きを抑える。
 */

export const ATMOSPHERE_PRESETS = ["none", "cinema", "morning", "dusk", "night", "indoor", "rain", "memory"] as const;
export type AtmospherePreset = (typeof ATMOSPHERE_PRESETS)[number];

export interface UiAtmosphere {
  /** 空気感プリセット名（省略時は `"none"`）。 */
  preset?: AtmospherePreset;
  /** 周辺減光の強さ（0〜100。省略時はプリセットごとの既定値）。 */
  vignette?: number;
  /** 環境光ベールの強さ（0〜100。省略時はプリセットごとの既定値）。 */
  bloom?: number;
}

export interface AtmosphereDefinition {
  vignette: number;
  bloom: number;
  bloomBg: string;
  vignetteBg: string;
  bgGrade?: string;
  spriteTone?: string;
}

export interface ResolvedAtmosphere extends AtmosphereDefinition {
  preset: AtmospherePreset;
}

const DEFAULT_VIGNETTE_BG = "radial-gradient(ellipse 80% 76% at 50% 46%, rgba(0, 0, 0, 0) 46%, rgba(5, 8, 18, 0.42) 78%, rgba(3, 5, 12, 0.88) 100%)";

export const ATMOSPHERE_DEFINITIONS: Readonly<Record<AtmospherePreset, AtmosphereDefinition>> = {
  none: {
    vignette: 0,
    bloom: 0,
    bloomBg: "radial-gradient(ellipse 90% 65% at 50% 0%, rgba(226, 234, 255, 0.34) 0%, rgba(226, 234, 255, 0) 70%)",
    vignetteBg: DEFAULT_VIGNETTE_BG,
  },
  cinema: {
    vignette: 36,
    bloom: 26,
    bloomBg:
      "radial-gradient(ellipse 88% 60% at 50% -4%, rgba(224, 234, 255, 0.32) 0%, rgba(168, 188, 240, 0.1) 42%, rgba(0, 0, 0, 0) 74%), linear-gradient(180deg, rgba(235, 242, 255, 0.08) 0%, rgba(0, 0, 0, 0) 38%)",
    vignetteBg: DEFAULT_VIGNETTE_BG,
  },
  morning: {
    vignette: 24,
    bloom: 46,
    bloomBg:
      "radial-gradient(ellipse 92% 72% at 16% -6%, rgba(255, 248, 224, 0.56) 0%, rgba(196, 228, 255, 0.22) 44%, rgba(0, 0, 0, 0) 76%), linear-gradient(155deg, rgba(255, 250, 236, 0.18) 0%, rgba(0, 0, 0, 0) 48%)",
    vignetteBg: "radial-gradient(ellipse 84% 80% at 50% 46%, rgba(0, 0, 0, 0) 52%, rgba(18, 30, 52, 0.34) 82%, rgba(10, 18, 34, 0.72) 100%)",
    bgGrade: "morning",
    spriteTone: "morning",
  },
  dusk: {
    vignette: 44,
    bloom: 54,
    bloomBg:
      "radial-gradient(ellipse 96% 74% at 84% 8%, rgba(255, 170, 96, 0.54) 0%, rgba(255, 118, 88, 0.22) 45%, rgba(0, 0, 0, 0) 78%), linear-gradient(195deg, rgba(255, 182, 112, 0.18) 0%, rgba(72, 34, 68, 0.08) 62%, rgba(0, 0, 0, 0) 100%)",
    vignetteBg: "radial-gradient(ellipse 78% 74% at 50% 46%, rgba(0, 0, 0, 0) 44%, rgba(36, 16, 32, 0.46) 78%, rgba(16, 7, 18, 0.88) 100%)",
    bgGrade: "dusk",
    spriteTone: "dusk",
  },
  night: {
    vignette: 54,
    bloom: 38,
    bloomBg:
      "radial-gradient(ellipse 86% 64% at 50% -8%, rgba(142, 174, 255, 0.42) 0%, rgba(78, 108, 204, 0.16) 46%, rgba(0, 0, 0, 0) 76%)",
    vignetteBg: "radial-gradient(ellipse 76% 72% at 50% 45%, rgba(0, 0, 0, 0) 40%, rgba(6, 11, 28, 0.54) 75%, rgba(2, 5, 15, 0.92) 100%)",
    bgGrade: "night",
    spriteTone: "night",
  },
  indoor: {
    vignette: 36,
    bloom: 40,
    bloomBg:
      "radial-gradient(ellipse 78% 58% at 50% -4%, rgba(255, 224, 176, 0.46) 0%, rgba(255, 198, 136, 0.16) 46%, rgba(0, 0, 0, 0) 76%)",
    vignetteBg: "radial-gradient(ellipse 80% 76% at 50% 46%, rgba(0, 0, 0, 0) 46%, rgba(24, 16, 12, 0.42) 78%, rgba(12, 8, 6, 0.84) 100%)",
    bgGrade: "indoor",
    spriteTone: "indoor",
  },
  rain: {
    vignette: 48,
    bloom: 36,
    bloomBg:
      "radial-gradient(ellipse 96% 68% at 50% -8%, rgba(176, 204, 236, 0.42) 0%, rgba(118, 148, 186, 0.18) 48%, rgba(0, 0, 0, 0) 78%), linear-gradient(180deg, rgba(164, 190, 220, 0.12) 0%, rgba(0, 0, 0, 0) 46%)",
    vignetteBg: "radial-gradient(ellipse 78% 74% at 50% 46%, rgba(0, 0, 0, 0) 42%, rgba(10, 18, 30, 0.48) 76%, rgba(5, 10, 18, 0.9) 100%)",
    bgGrade: "rain",
    spriteTone: "rain",
  },
  memory: {
    vignette: 50,
    bloom: 52,
    bloomBg:
      "radial-gradient(ellipse 92% 76% at 50% 18%, rgba(255, 240, 212, 0.48) 0%, rgba(244, 214, 172, 0.2) 52%, rgba(0, 0, 0, 0) 82%)",
    vignetteBg: "radial-gradient(ellipse 74% 70% at 50% 46%, rgba(0, 0, 0, 0) 38%, rgba(44, 32, 20, 0.42) 74%, rgba(24, 16, 10, 0.84) 100%)",
    bgGrade: "memory",
    spriteTone: "sepia",
  },
};

function clampPercent(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, value));
}

/**
 * シナリオ状態（`@atmosphere`）とプロジェクト設定（`ui.atmosphere`）から実効的な空気感パラメータを解決する。
 * シナリオ側で `@atmosphere` が指定されていればそちらを優先し、未指定時は `ui.atmosphere` を用いる（実効効果がない場合は `null`）。
 */
export function resolveAtmosphere(stage: UiAtmosphere | null | undefined, ui: UiAtmosphere | undefined): ResolvedAtmosphere | null {
  const source = stage ?? ui;
  if (!source) return null;
  const preset: AtmospherePreset = source.preset && Object.hasOwn(ATMOSPHERE_DEFINITIONS, source.preset) ? source.preset : "none";
  const base = ATMOSPHERE_DEFINITIONS[preset];
  const vignette = clampPercent(source.vignette, base.vignette);
  const bloom = clampPercent(source.bloom, base.bloom);
  if (preset === "none" && vignette <= 0 && bloom <= 0) return null;
  return {
    preset,
    vignette,
    bloom,
    bloomBg: base.bloomBg,
    vignetteBg: base.vignetteBg,
    ...(base.bgGrade ? { bgGrade: base.bgGrade } : {}),
    ...(base.spriteTone ? { spriteTone: base.spriteTone } : {}),
  };
}
