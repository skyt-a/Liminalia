import type { UiThemePreset } from "./index.ts";

const GOLD = "#d4af64";
const BRIGHT_GOLD = "#f5dfa4";
const BRONZE = "#8a6830";
const WINE = "#260910";

/** 四隅の 28px スライス領域内に収まるヴィクトリアン金細工フレーム（伸縮してもコーナー装飾が歪まない）。 */
const ornateFrame = /* @__NO_SIDE_EFFECTS__ */ (size: number, fillTop: string | null, fillBottom: string | null, glow = GOLD) => {
  const m = size - 1;
  const c = 13;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<defs>
  <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="${fillTop}"/>
    <stop offset="100%" stop-color="${fillBottom}"/>
  </linearGradient>
</defs>
<rect x="2" y="2" width="${size - 4}" height="${size - 4}" fill="${fillTop ? "url(#g)" : "none"}" stroke="${BRONZE}" stroke-width="1.5"/>
<rect x="5" y="5" width="${size - 10}" height="${size - 10}" fill="none" stroke="${glow}" stroke-width="1.6"/>
<rect x="9" y="9" width="${size - 18}" height="${size - 18}" fill="none" stroke="${glow}" stroke-opacity="0.42" stroke-width="1"/>
<path d="M5 19 H14 V14 H19 V5 M${size - 5} 19 H${size - 14} V14 H${size - 19} V5 M5 ${size - 19} H14 V${size - 14} H19 V${size - 5} M${size - 5} ${size - 19} H${size - 14} V${size - 14} H${size - 19} V${size - 5}" fill="none" stroke="${BRIGHT_GOLD}" stroke-width="1.3"/>
${[
  [c, c],
  [size - c, c],
  [c, size - c],
  [size - c, size - c],
]
  .map(([x, y]) => `<path d="M${x} ${y! - 5.5} L${x! + 5.5} ${y} L${x} ${y! + 5.5} L${x! - 5.5} ${y} Z" fill="${BRIGHT_GOLD}" stroke="${WINE}" stroke-width="0.9"/>`)
  .join("")}
<path d="M1 8 V1 H8 M${m - 7} 1 H${m} V8 M${m} ${m - 7} V${m} H${m - 7} M8 ${m} H1 V${m - 7}" fill="none" stroke="${BRIGHT_GOLD}" stroke-width="1.6"/>
</svg>
`;
};

/** 紋章風の話者プレート・小型ボタン SVG（slice=12）。 */
const plaque = /* @__NO_SIDE_EFFECTS__ */ (fillTop: string, fillBottom: string, stroke = GOLD) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="36" viewBox="0 0 48 36">
<defs>
  <linearGradient id="p" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="${fillTop}"/>
    <stop offset="100%" stop-color="${fillBottom}"/>
  </linearGradient>
</defs>
<path d="M6 1.5 H42 L46.5 6 V30 L42 34.5 H6 L1.5 30 V6 Z" fill="url(#p)" stroke="${stroke}" stroke-width="1.6"/>
<path d="M8 4.5 H40 L43.5 8 V28 L40 31.5 H8 L4.5 28 V8 Z" fill="none" stroke="${BRIGHT_GOLD}" stroke-opacity="0.45" stroke-width="1"/>
<path d="M6.5 14.5 L10 18 L6.5 21.5 L3 18 Z M41.5 14.5 L45 18 L41.5 21.5 L38 18 Z" fill="${BRIGHT_GOLD}"/>
</svg>
`;

const thumb = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
<path d="M12 1.5 L22.5 12 L12 22.5 L1.5 12 Z" fill="#5e1120" stroke="${BRIGHT_GOLD}" stroke-width="1.8"/>
<path d="M12 5.5 L18.5 12 L12 18.5 L5.5 12 Z" fill="#a82038" stroke="${GOLD}" stroke-width="1"/>
</svg>
`;

const glyph = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
<path d="M12 2 L19.5 12 L12 22 L4.5 12 Z" fill="none" stroke="${BRIGHT_GOLD}" stroke-width="1.8"/>
<path d="M12 6.5 L15.8 12 L12 17.5 L8.2 12 Z" fill="${GOLD}"/>
</svg>
`;

/** 「洋館」テーマ。深紅のベルベット調グラデーションにヴィクトリアン金細工の三重装飾枠と紋章プレートを合わせた重厚なゴシックプリセット。 */
export const mansionTheme: UiThemePreset = {
  id: "mansion",
  name: "洋館",
  nameEn: "Mansion",
  assets: {
    "frame.svg": ornateFrame(96, null, null),
    "plate.svg": ornateFrame(48, null, null),
    "choice.svg": ornateFrame(64, null, null),
    "choice-hover.svg": ornateFrame(64, null, null, BRIGHT_GOLD),
    "button.svg": plaque("rgba(62, 15, 25, 0.95)", "rgba(32, 8, 14, 0.97)"),
    "button-hover.svg": plaque("rgba(128, 30, 48, 0.97)", "rgba(68, 14, 24, 0.98)", BRIGHT_GOLD),
    "panel.svg": ornateFrame(96, "rgba(38, 10, 17, 0.98)", "rgba(16, 4, 8, 0.99)"),
    "thumb.svg": thumb,
    "glyph.svg": glyph,
  },
  ui: {
    text: {
      font: '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif',
      color: "#f5ead6",
      decoration: "shadow",
      decorationColor: "rgba(0, 0, 0, 0.88)",
      readColor: "#d6c3a3",
      letterSpacing: "0.05em",
    },
    message: { background: "rgba(32, 8, 14, 0.95)", image: "themes/mansion/frame.svg", imageSlice: 28, padding: "34px 54px 34px" },
    name: {
      background: "rgba(56, 14, 23, 0.98)",
      image: "themes/mansion/plate.svg",
      imageSlice: 18,
      color: BRIGHT_GOLD,
      size: 21,
      letterSpacing: "0.14em",
      padding: "6px 28px",
      font: '"Hiragino Mincho ProN", "Yu Mincho", serif',
    },
    glyph: { image: "themes/mansion/glyph.svg", motion: "breathe", size: 0.72, gap: 0.7 },
    choice: {
      background: "rgba(46, 11, 19, 0.95)",
      hoverBackground: "rgba(104, 24, 38, 0.97)",
      image: "themes/mansion/choice.svg",
      hoverImage: "themes/mansion/choice-hover.svg",
      imageSlice: 22,
      color: "#f5ead6",
      hoverColor: "#fff0c2",
      font: '"Hiragino Mincho ProN", "Yu Mincho", serif',
      size: 22,
      letterSpacing: "0.09em",
      padding: "18px 44px",
    },
    chapter: {
      background: "radial-gradient(ellipse at center, #46121d 0%, #160408 78%)",
      color: "#f6ebd6",
      accent: GOLD,
      rule: "rgba(212, 175, 100, 0.55)",
      letterSpacing: "0.16em",
    },
    ending: {
      background: "radial-gradient(ellipse at center, #3e101a 0%, #100306 82%)",
      color: "#f6ebd6",
      kindColor: GOLD,
      rule: "rgba(212, 175, 100, 0.5)",
      markColor: GOLD,
    },
    system: {
      theme: "dark",
      font: '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif',
      fg: "#f5ead6",
      accent: GOLD,
      screenBg:
        "repeating-linear-gradient(45deg, rgba(212, 175, 100, 0.035) 0px, rgba(212, 175, 100, 0.035) 1px, transparent 1px, transparent 22px), repeating-linear-gradient(-45deg, rgba(212, 175, 100, 0.035) 0px, rgba(212, 175, 100, 0.035) 1px, transparent 1px, transparent 22px), radial-gradient(ellipse at center, rgba(54, 14, 23, 0.97) 0%, rgba(18, 4, 8, 0.99) 100%)",
      controlBg: "rgba(212, 175, 100, 0.09)",
      border: "rgba(212, 175, 100, 0.55)",
      radius: 0,
      titleBg: `radial-gradient(ellipse at 50% 35%, #591726 0%, ${WINE} 56%, #0b0204 100%)`,
      titleButtonBg: "rgba(38, 9, 16, 0.92)",
      titleShadow: "0 4px 20px rgba(0, 0, 0, 0.92)",
      images: {
        button: "themes/mansion/button.svg",
        buttonHover: "themes/mansion/button-hover.svg",
        buttonSlice: 12,
        frame: "themes/mansion/panel.svg",
        frameSlice: 28,
        sliderThumb: "themes/mansion/thumb.svg",
      },
    },
    menuBar: { color: "rgba(245, 223, 164, 0.84)" },
  },
};
