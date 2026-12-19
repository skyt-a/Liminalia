import type { UiThemePreset } from "./index.ts";

const BERRY = "#e46898";
const COCOA = "#4f3f58";

const heartSvg = /* @__NO_SIDE_EFFECTS__ */ (strokeWidth: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
<path d="M12 20.6 C12 20.6 3.2 15 3.2 8.9 C3.2 5.9 5.5 3.8 8.3 3.8 C10.1 3.8 11.4 4.7 12 5.9 C12.6 4.7 13.9 3.8 15.7 3.8 C18.5 3.8 20.8 5.9 20.8 8.9 C20.8 15 12 20.6 12 20.6 Z" fill="#ff84b0" stroke="#ffffff" stroke-width="${strokeWidth}" stroke-linejoin="round"/>
<circle cx="8.2" cy="8.1" r="1.3" fill="#ffffff" fill-opacity="0.75"/>
</svg>
`;

/** 「パステル」テーマ。ミルク白の二重ステッチ枠にベリーピンクのリボンバッジ、ハート型のつまみとクリック待ち印を合わせたスイートなプリセット。 */
export const pastelTheme: UiThemePreset = {
  id: "pastel",
  name: "パステル",
  nameEn: "Pastel",
  assets: {
    "glyph.svg": heartSvg(1.6),
    "thumb.svg": heartSvg(2),
  },
  ui: {
    text: {
      font: '"Hiragino Maru Gothic ProN", "Yu Gothic UI", "Meiryo", sans-serif',
      color: COCOA,
      decoration: "none",
      readColor: "#8a7894",
      letterSpacing: "0.03em",
    },
    message: {
      background: "rgba(255, 250, 253, 0.94)",
      borderColor: "rgba(236, 150, 186, 0.85)",
      radius: 26,
      padding: "28px 46px 30px",
    },
    name: {
      background: BERRY,
      color: "#ffffff",
      borderColor: "none",
      weight: 600,
      letterSpacing: "0.08em",
      padding: "5px 24px",
      shadow: "0 1px 2px rgba(146, 54, 92, 0.45)",
    },
    glyph: { image: "themes/pastel/glyph.svg", motion: "bounce", size: 0.78, gap: 0.55 },
    choice: {
      background: "linear-gradient(180deg, rgba(255, 255, 255, 0.98) 0%, rgba(255, 241, 247, 0.98) 100%)",
      hoverBackground: "linear-gradient(180deg, #ff9ec2 0%, #e46898 100%)",
      color: COCOA,
      hoverColor: "#ffffff",
      borderColor: "rgba(236, 150, 186, 0.85)",
      hoverBorderColor: BERRY,
      radius: 30,
      padding: "15px 40px",
      hoverShadow: "0 10px 24px -6px rgba(228, 104, 152, 0.48), 0 0 0 3px #ffffff",
    },
    menuBar: { color: "#6b5375", shadow: "0 1px 0 rgba(255, 255, 255, 0.95)" },
    chapter: {
      background: "linear-gradient(160deg, #ffe8f2 0%, #eeeaff 52%, #e6fbf4 100%)",
      color: COCOA,
      accent: BERRY,
      subtitleColor: "#846f8f",
      rule: "rgba(228, 104, 152, 0.45)",
    },
    ending: {
      background: "linear-gradient(160deg, #ffe8f2 0%, #f2ecff 55%, #fff6ea 100%)",
      color: COCOA,
      kindColor: BERRY,
      rule: "rgba(228, 104, 152, 0.45)",
      markColor: BERRY,
    },
    system: {
      theme: "light",
      font: '"Hiragino Maru Gothic ProN", "Zen Maru Gothic", "M PLUS Rounded 1c", sans-serif',
      fg: COCOA,
      accent: BERRY,
      screenBg:
        "radial-gradient(circle at 15% 18%, rgba(255, 174, 206, 0.25) 0%, transparent 38%), radial-gradient(circle at 86% 20%, rgba(182, 196, 255, 0.26) 0%, transparent 40%), radial-gradient(circle at 75% 84%, rgba(178, 242, 220, 0.25) 0%, transparent 42%), rgba(255, 247, 251, 0.96)",
      controlBg: "rgba(236, 148, 188, 0.14)",
      border: "rgba(222, 140, 180, 0.52)",
      radius: 20,
      titleBg:
        "radial-gradient(circle at 22% 24%, rgba(255, 255, 255, 0.8) 0%, transparent 34%), linear-gradient(155deg, #ffe2ef 0%, #eaeaff 54%, #e2fbf1 100%)",
      titleButtonBg: "rgba(255, 252, 254, 0.94)",
      titleShadow: "0 2px 12px rgba(255, 255, 255, 0.98)",
      images: {
        sliderThumb: "themes/pastel/thumb.svg",
      },
    },
  },
};
