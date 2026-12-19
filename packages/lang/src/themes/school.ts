import type { UiThemePreset } from "./index.ts";

const NAVY = "#243452";
const SKY = "#4d9cf6";
const CORAL = "#ff6464";

/** 背景塗りと外枠は CSS（`message.background` / `borderColor` / `radius`）に委ね、上部の見出しラインと内罫線のみを描く透過オーバーレイ SVG（slice=22）。 */
const notebookCard = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80">
<path d="M2 9 H78" stroke="${SKY}" stroke-width="3"/>
<path d="M2 9 H20" stroke="${CORAL}" stroke-width="3"/>
<rect x="6.5" y="14.5" width="67" height="59" rx="9" fill="none" stroke="rgba(120, 162, 224, 0.34)" stroke-width="1.3"/>
</svg>
`;

/** 左端にコーラルのマスキングテープ留めが付いた透過オーバーレイ付箋タグ SVG（地色は `name.background`、slice=10）。 */
const sticky = `<svg xmlns="http://www.w3.org/2000/svg" width="56" height="36" viewBox="0 0 56 36">
<path d="M7.5 2 V34" stroke="rgba(36, 52, 82, 0.2)" stroke-width="1.2"/>
<rect x="0" y="0" width="6.5" height="36" fill="${CORAL}"/>
</svg>
`;

/** 左ピルアクセントと内罫線のみを描く透過ステッカーボタン SVG（地色・枠線・角丸は `choice.*` に委ねる、slice=16）。 */
const popButton = /* @__NO_SIDE_EFFECTS__ */ (bar: string, inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48" viewBox="0 0 64 48">
<rect x="5.5" y="5.5" width="53" height="37" rx="9" fill="none" stroke="${inner}" stroke-width="1.3"/>
<rect x="7.5" y="13" width="4" height="22" rx="2" fill="${bar}"/>
</svg>
`;

const glyph = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
<circle cx="12" cy="12" r="9" fill="${CORAL}" stroke="${NAVY}" stroke-width="2"/>
<path d="M8.5 10.5 L12 14.5 L15.5 10.5" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;

/** 「学園」テーマ。見出し帯付きノート枠、少し傾いたマスキングテープ付箋タグ、方眼ノート風のシステム画面を合わせた青春プリセット。 */
export const schoolTheme: UiThemePreset = {
  id: "school",
  name: "学園",
  nameEn: "School",
  assets: {
    "paper.svg": notebookCard,
    "sticky.svg": sticky,
    "button.svg": popButton(SKY, "rgba(120, 162, 224, 0.35)"),
    "button-hover.svg": popButton(CORAL, "rgba(255, 116, 106, 0.48)"),
    "glyph.svg": glyph,
  },
  ui: {
    text: {
      font: '"Hiragino Maru Gothic ProN", "Yu Gothic UI", "Meiryo", sans-serif',
      color: NAVY,
      decoration: "none",
      readColor: "#637494",
    },
    message: {
      background: "rgba(255, 255, 255, 0.96)",
      borderColor: NAVY,
      radius: 14,
      image: "themes/school/paper.svg",
      imageSlice: 22,
      padding: "32px 46px 28px",
    },
    name: {
      background: "#ffd95e",
      borderColor: NAVY,
      image: "themes/school/sticky.svg",
      imageSlice: 10,
      color: NAVY,
      weight: 700,
      size: 20,
      padding: "5px 22px 5px 24px",
      shadow: "none",
    },
    glyph: { image: "themes/school/glyph.svg", motion: "bounce", size: 0.76, gap: 0.55 },
    choice: {
      background: "#ffffff",
      hoverBackground: "#fff0ed",
      borderColor: NAVY,
      hoverBorderColor: CORAL,
      radius: 13,
      image: "themes/school/button.svg",
      hoverImage: "themes/school/button-hover.svg",
      imageSlice: 16,
      color: NAVY,
      hoverColor: "#c43535",
      weight: 600,
      size: 22,
      padding: "16px 40px",
    },
    title: { menu: { direction: "row", gap: 16, width: 220 } },
    chapter: {
      background: "linear-gradient(180deg, #d8eeff 0%, #f8fbff 65%, #fff5d9 100%)",
      color: NAVY,
      accent: CORAL,
      subtitleColor: "#5c6f91",
      rule: SKY,
    },
    ending: {
      background: "linear-gradient(180deg, #dff1ff 0%, #fffaf0 100%)",
      color: NAVY,
      kindColor: CORAL,
      rule: SKY,
      markColor: CORAL,
    },
    system: {
      theme: "light",
      font: '"Hiragino Maru Gothic ProN", "Yu Gothic UI", "Meiryo", sans-serif',
      fg: NAVY,
      accent: CORAL,
      screenBg:
        "linear-gradient(rgba(77, 156, 246, 0.09) 1px, transparent 1px) 0 0 / 24px 24px, linear-gradient(90deg, rgba(77, 156, 246, 0.09) 1px, transparent 1px) 0 0 / 24px 24px, rgba(248, 251, 255, 0.97)",
      controlBg: "rgba(36, 52, 82, 0.055)",
      border: "rgba(36, 52, 82, 0.28)",
      radius: 12,
      titleBg: "linear-gradient(180deg, #cbe8ff 0%, #f7fbff 58%, #fff3cf 100%)",
      titleButtonBg: "rgba(255, 255, 255, 0.95)",
      titleShadow: "0 2px 10px rgba(255, 255, 255, 0.96)",
    },
    menuBar: { color: NAVY, shadow: "none" },
  },
};
