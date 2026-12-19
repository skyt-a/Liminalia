import type { UiThemePreset } from "./index.ts";

const GOLD = "#f0dca2";
const STAR_BLUE = "#9cb8ff";

const starGlyph = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
<path d="M12 1.5 L14.4 9.6 L22.5 12 L14.4 14.4 L12 22.5 L9.6 14.4 L1.5 12 L9.6 9.6 Z" fill="${GOLD}" fill-opacity="0.92"/>
<circle cx="12" cy="12" r="2.1" fill="#ffffff"/>
</svg>
`;

/**
 * 「夜」テーマ。ウィンドウの箱枠を排し、画面下端いっぱいに広がる夜色のグラデーションベール上に明朝体と星彩の水平ラインを浮かべる映画字幕調プリセット。
 * 選択肢は左右端が闇へ溶けるリボンバー、タイトル画面は下部横並びのメニューで構成する。
 */
export const nightTheme: UiThemePreset = {
  id: "night",
  name: "夜",
  nameEn: "Night",
  assets: {
    "star-glyph.svg": starGlyph,
  },
  ui: {
    text: {
      font: '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif',
      color: "#eef1fa",
      shadow: "0 2px 10px rgba(0, 2, 10, 0.92), 0 1px 2px rgba(0, 0, 0, 0.95)",
      readColor: "#aab4d2",
      letterSpacing: "0.06em",
    },
    message: {
      background: "transparent",
      borderColor: "none",
      radius: 0,
      backdrop: "linear-gradient(180deg, rgba(3, 6, 18, 0) 0%, rgba(4, 8, 22, 0.58) 28%, rgba(4, 8, 24, 0.9) 64%, rgba(2, 4, 14, 0.98) 100%)",
      backdropHeight: 276,
      padding: "24px 44px 30px",
    },
    name: {
      background: "transparent",
      borderColor: "none",
      color: GOLD,
      size: 21,
      letterSpacing: "0.14em",
      shadow: "0 2px 10px rgba(0, 0, 0, 0.95)",
    },
    glyph: { image: "themes/night/star-glyph.svg", motion: "breathe", size: 0.68, gap: 0.65 },
    choice: {
      width: 640,
      background: "linear-gradient(90deg, rgba(6, 10, 28, 0) 0%, rgba(10, 16, 42, 0.88) 16%, rgba(10, 16, 42, 0.88) 84%, rgba(6, 10, 28, 0) 100%)",
      hoverBackground: "linear-gradient(90deg, rgba(24, 38, 86, 0) 0%, rgba(34, 50, 112, 0.95) 14%, rgba(34, 50, 112, 0.95) 86%, rgba(24, 38, 86, 0) 100%)",
      color: "#edf0fa",
      hoverColor: "#fff4cc",
      borderColor: "rgba(240, 220, 162, 0.34)",
      hoverBorderColor: GOLD,
      radius: 0,
      padding: "14px 52px",
      letterSpacing: "0.08em",
      hoverShadow: "0 10px 28px -8px rgba(0, 4, 18, 0.85)",
      ornament: "underline",
      ornamentColor: "rgba(240, 220, 162, 0.55)",
    },
    menuBar: { color: "rgba(236, 224, 184, 0.72)", shadow: "0 1px 6px rgba(0, 0, 8, 0.95)" },
    title: { menu: { direction: "row", gap: 14, width: 200 } },
    chapter: {
      background: "radial-gradient(ellipse at 50% 35%, #162044 0%, #050814 75%)",
      color: "#f2f4fc",
      accent: GOLD,
      rule: "rgba(240, 220, 162, 0.45)",
      letterSpacing: "0.18em",
    },
    ending: {
      background: "radial-gradient(ellipse at 50% 40%, #141d3d 0%, #040610 80%)",
      color: "#f2f4fc",
      kindColor: GOLD,
      rule: "rgba(240, 220, 162, 0.4)",
      markColor: GOLD,
    },
    system: {
      theme: "dark",
      fg: "#e4eaf8",
      accent: STAR_BLUE,
      screenBg:
        "radial-gradient(circle at 18% 22%, rgba(140, 170, 255, 0.1) 0%, transparent 42%), radial-gradient(circle at 82% 14%, rgba(240, 220, 162, 0.08) 0%, transparent 36%), rgba(6, 10, 24, 0.94)",
      controlBg: "rgba(140, 170, 255, 0.065)",
      border: "rgba(176, 198, 255, 0.22)",
      radius: 2,
      titleBg:
        "radial-gradient(circle at 50% 22%, rgba(120, 154, 245, 0.22) 0%, transparent 45%), radial-gradient(ellipse at 50% 35%, #18234a 0%, #080c1c 62%, #03050c 100%)",
      titleButtonBg: "rgba(8, 13, 32, 0.78)",
      titleShadow: "0 4px 24px rgba(0, 2, 12, 0.92)",
    },
  },
};
