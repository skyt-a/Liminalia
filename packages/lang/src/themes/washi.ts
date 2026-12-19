import type { UiThemePreset } from "./index.ts";

const SUMI = "#262019";
const VERMILION = "#a83824";
const GOLD_LEAF = "#c9a054";

const hishiGlyph = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
<path d="M12 2 L21 12 L12 22 L3 12 Z" fill="${VERMILION}" stroke="${GOLD_LEAF}" stroke-width="1.5"/>
<path d="M12 6.5 L16.8 12 L12 17.5 L7.2 12 Z" fill="none" stroke="#faefe0" stroke-width="1.2"/>
</svg>
`;

const thumb = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
<path d="M12 1.8 L22.2 12 L12 22.2 L1.8 12 Z" fill="${VERMILION}" stroke="${GOLD_LEAF}" stroke-width="1.8"/>
<circle cx="12" cy="12" r="3" fill="#fbf3e4"/>
</svg>
`;

/**
 * 「和紙」テーマ。鳥の子和紙の温かみある紙面に金茶の二重内枠、朱印短冊の話者札、左右に朱縁を配した選択肢札を組み合わせた古典和風プリセット。
 * タイトルメニューは右寄せ縦並びとし、システム画面には繊細な和格子地紋と花菱のつまみを配する。
 */
export const washiTheme: UiThemePreset = {
  id: "washi",
  name: "和紙",
  nameEn: "Washi",
  assets: {
    "glyph.svg": hishiGlyph,
    "thumb.svg": thumb,
  },
  ui: {
    text: {
      font: '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif',
      color: SUMI,
      decoration: "none",
      readColor: "#6e6150",
      letterSpacing: "0.05em",
    },
    message: {
      background: "rgba(245, 238, 223, 0.95)",
      borderColor: "rgba(116, 84, 46, 0.58)",
      radius: 2,
      padding: "28px 46px 30px",
    },
    name: {
      background: VERMILION,
      color: "#fbf4e6",
      borderColor: "none",
      letterSpacing: "0.14em",
      padding: "5px 22px",
      font: '"Hiragino Mincho ProN", "Yu Mincho", serif',
      shadow: "none",
    },
    glyph: { image: "themes/washi/glyph.svg", motion: "breathe", size: 0.66, gap: 0.7 },
    choice: {
      background: "rgba(248, 242, 229, 0.97)",
      hoverBackground: "#f2e3c6",
      color: SUMI,
      hoverColor: "#8c2818",
      borderColor: "rgba(116, 84, 46, 0.5)",
      hoverBorderColor: VERMILION,
      radius: 2,
      padding: "15px 40px",
      letterSpacing: "0.07em",
      font: '"Hiragino Mincho ProN", "Yu Mincho", serif',
      ornament: "underline",
      ornamentColor: "rgba(168, 56, 36, 0.45)",
    },
    menuBar: { color: "rgba(250, 243, 228, 0.92)", shadow: "0 1px 3px rgba(24, 16, 8, 0.9)" },
    title: { menu: { align: "right", gap: 14, width: 272 } },
    chapter: {
      background: "radial-gradient(ellipse at center, #faf3e4 0%, #e4d5b7 100%)",
      color: SUMI,
      accent: VERMILION,
      subtitleColor: "#635544",
      rule: "rgba(168, 56, 36, 0.45)",
    },
    ending: {
      background: "radial-gradient(ellipse at center, #faf3e4 0%, #dfd0b2 100%)",
      color: SUMI,
      kindColor: VERMILION,
      rule: "rgba(168, 56, 36, 0.45)",
      markColor: VERMILION,
    },
    system: {
      theme: "light",
      font: '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif',
      fg: SUMI,
      accent: VERMILION,
      screenBg:
        "repeating-linear-gradient(45deg, rgba(138, 98, 52, 0.03) 0px, rgba(138, 98, 52, 0.03) 1px, transparent 1px, transparent 18px), repeating-linear-gradient(-45deg, rgba(138, 98, 52, 0.03) 0px, rgba(138, 98, 52, 0.03) 1px, transparent 1px, transparent 18px), rgba(245, 238, 223, 0.97)",
      controlBg: "rgba(120, 88, 48, 0.065)",
      border: "rgba(104, 76, 42, 0.34)",
      radius: 2,
      titleBg:
        "radial-gradient(circle at 75% 28%, rgba(168, 56, 36, 0.08) 0%, transparent 42%), radial-gradient(ellipse at center, #fbf5e8 0%, #e2d3b5 100%)",
      titleButtonBg: "rgba(249, 243, 231, 0.95)",
      titleShadow: "0 1px 10px rgba(250, 244, 230, 0.95)",
      images: {
        sliderThumb: "themes/washi/thumb.svg",
      },
    },
  },
};
