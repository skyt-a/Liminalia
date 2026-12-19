import type { UiThemePreset } from "./index.ts";

const CYAN = "#3be6ff";
const BRIGHT_CYAN = "#c4f8ff";

/** 非対称面取りとコーナーレティクル・目盛りを備えた SF HUD フレーム SVG（slice=24）。 */
const hudFrame = /* @__NO_SIDE_EFFECTS__ */ (size: number, cut: number, fillTop: string | null, fillBottom: string | null, stroke: string) => {
  const a = 1.5;
  const b = size - 1.5;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<defs>
  <linearGradient id="h" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="${fillTop}"/>
    <stop offset="100%" stop-color="${fillBottom}"/>
  </linearGradient>
</defs>
<path d="M${a + cut} ${a} H${b} V${b - cut} L${b - cut} ${b} H${a} V${a + cut} Z" fill="${fillTop ? "url(#h)" : "none"}" stroke="${stroke}" stroke-opacity="0.72" stroke-width="1.3"/>
<path d="M${a + cut + 3} ${a + 4} H${b - 4} V${b - cut - 3} L${b - cut - 3} ${b - 4} H${a + 4} V${a + cut + 3} Z" fill="none" stroke="${stroke}" stroke-opacity="0.22" stroke-width="1"/>
<path d="M${a} ${a + cut + 8} V${a + cut} L${a + cut} ${a} H${a + cut + 8} M${b - 16} ${a} H${b} V${a + 16} M${b} ${b - cut - 8} V${b - cut} L${b - cut} ${b} H${b - cut - 8} M${a + 16} ${b} H${a} V${b - 16}" fill="none" stroke="${BRIGHT_CYAN}" stroke-width="2.2"/>
<path d="M${b - 18} ${a + 5} l3 0 m3 0 l3 0 m3 0 l3 0 M${a + 6} ${b - 6} h8" stroke="${CYAN}" stroke-width="1.5"/>
</svg>
`;
};

/** 左端に発光アクセントバーを持つタクティカル ID プレート / コマンドボタン SVG（slice=14）。 */
const hudBar = /* @__NO_SIDE_EFFECTS__ */ (fillTop: string | null, fillBottom: string | null, stroke: string, bar: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="40" viewBox="0 0 64 40">
<defs>
  <linearGradient id="b" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0%" stop-color="${fillTop}"/>
    <stop offset="100%" stop-color="${fillBottom}"/>
  </linearGradient>
</defs>
<path d="M1.5 1.5 H54 L62.5 10 V38.5 H1.5 Z" fill="${fillTop ? "url(#b)" : "none"}" stroke="${stroke}" stroke-width="1.3"/>
<rect x="1.5" y="1.5" width="4.5" height="37" fill="${bar}"/>
<path d="M51 1.5 H54 L62.5 10 V13" fill="none" stroke="${BRIGHT_CYAN}" stroke-width="2"/>
</svg>
`;

const thumb = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
<path d="M7 2.5 H17 L22 12 L17 21.5 H7 L2 12 Z" fill="#062338" stroke="${CYAN}" stroke-width="1.8"/>
<circle cx="12" cy="12" r="3.2" fill="${BRIGHT_CYAN}"/>
</svg>
`;

const glyph = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
<path d="M5 6.5 L12 13 L19 6.5 M5 12.5 L12 19 L19 12.5" fill="none" stroke="${CYAN}" stroke-width="2.2" stroke-linecap="square"/>
</svg>
`;

/** 「近未来」テーマ。シアン発光のコーナーレティクル付き HUD フレーム、左アクセント付き ID タグ、左寄せタクティカル選択肢を組み合わせた SF プリセット。 */
export const futureTheme: UiThemePreset = {
  id: "future",
  name: "近未来",
  nameEn: "Near Future",
  assets: {
    "frame.svg": hudFrame(96, 16, null, null, CYAN),
    "plate.svg": hudBar(null, null, CYAN, CYAN),
    "choice.svg": hudBar(null, null, "rgba(59, 230, 255, 0.65)", "rgba(59, 230, 255, 0.85)"),
    "choice-hover.svg": hudBar(null, null, BRIGHT_CYAN, "#ffffff"),
    "button.svg": hudBar("rgba(7, 30, 54, 0.92)", "rgba(4, 17, 34, 0.92)", "rgba(59, 230, 255, 0.65)", "rgba(59, 230, 255, 0.8)"),
    "button-hover.svg": hudBar("rgba(18, 96, 142, 0.96)", "rgba(9, 48, 82, 0.96)", BRIGHT_CYAN, "#ffffff"),
    "panel.svg": hudFrame(96, 16, "rgba(4, 18, 34, 0.97)", "rgba(2, 10, 20, 0.98)", CYAN),
    "thumb.svg": thumb,
    "glyph.svg": glyph,
  },
  ui: {
    text: {
      font: '"Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif',
      color: "#e6f8ff",
      shadow: "0 0 8px rgba(59, 230, 255, 0.3), 0 1px 3px rgba(0, 0, 0, 0.92)",
      readColor: "#9cc4d8",
      letterSpacing: "0.04em",
    },
    message: { background: "rgba(4, 17, 34, 0.92)", image: "themes/future/frame.svg", imageSlice: 24, padding: "30px 48px" },
    name: {
      background: "rgba(8, 44, 72, 0.96)",
      image: "themes/future/plate.svg",
      imageSlice: 14,
      color: BRIGHT_CYAN,
      size: 19,
      weight: 600,
      letterSpacing: "0.14em",
      padding: "5px 24px 5px 20px",
    },
    glyph: { image: "themes/future/glyph.svg", motion: "bounce", size: 0.72, gap: 0.55 },
    choice: {
      background: "rgba(6, 24, 46, 0.92)",
      hoverBackground: "rgba(16, 82, 126, 0.96)",
      image: "themes/future/choice.svg",
      hoverImage: "themes/future/choice-hover.svg",
      imageSlice: 14,
      width: 600,
      align: "left",
      color: "#e6f8ff",
      hoverColor: "#ffffff",
      size: 21,
      letterSpacing: "0.06em",
      padding: "15px 36px 15px 28px",
    },
    chapter: {
      background: "linear-gradient(155deg, #07203a 0%, #020915 100%)",
      color: "#e6f8ff",
      accent: CYAN,
      rule: "rgba(59, 230, 255, 0.55)",
      letterSpacing: "0.18em",
    },
    ending: {
      background: "linear-gradient(155deg, #061b32 0%, #01060e 100%)",
      color: "#e6f8ff",
      kindColor: CYAN,
      rule: "rgba(59, 230, 255, 0.5)",
      markColor: CYAN,
    },
    system: {
      theme: "dark",
      font: '"Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif',
      fg: "#e6f8ff",
      accent: CYAN,
      screenBg:
        "linear-gradient(rgba(59, 230, 255, 0.04) 1px, transparent 1px) 0 0 / 32px 32px, linear-gradient(90deg, rgba(59, 230, 255, 0.04) 1px, transparent 1px) 0 0 / 32px 32px, radial-gradient(ellipse at 50% 0%, rgba(18, 78, 122, 0.45) 0%, transparent 65%), rgba(3, 11, 22, 0.96)",
      controlBg: "rgba(59, 230, 255, 0.08)",
      border: "rgba(59, 230, 255, 0.48)",
      radius: 0,
      titleBg:
        "linear-gradient(rgba(59, 230, 255, 0.05) 1px, transparent 1px) 0 0 / 40px 40px, linear-gradient(90deg, rgba(59, 230, 255, 0.05) 1px, transparent 1px) 0 0 / 40px 40px, linear-gradient(155deg, #0b2e50 0%, #041122 58%, #01050d 100%)",
      titleButtonBg: "rgba(5, 20, 38, 0.9)",
      titleShadow: "0 0 16px rgba(59, 230, 255, 0.35), 0 2px 10px rgba(0, 0, 0, 0.95)",
      images: {
        button: "themes/future/button.svg",
        buttonHover: "themes/future/button-hover.svg",
        buttonSlice: 14,
        frame: "themes/future/panel.svg",
        frameSlice: 24,
        sliderThumb: "themes/future/thumb.svg",
      },
    },
    menuBar: { color: "rgba(196, 248, 255, 0.86)", shadow: "0 0 6px rgba(0, 8, 18, 0.95)" },
    title: { menu: { align: "left", gap: 12, width: 320 } },
  },
};
