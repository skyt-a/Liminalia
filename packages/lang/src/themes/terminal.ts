import type { UiThemePreset } from "./index.ts";

const PHOSPHOR = "#52ff86";
const TEXT_GREEN = "#b4f8c0";
const CRT_DARK = "#021005";

const thumb = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="24" viewBox="0 0 20 24">
<rect x="2" y="2" width="16" height="20" fill="${CRT_DARK}" stroke="${PHOSPHOR}" stroke-width="2"/>
<rect x="6" y="6" width="8" height="12" fill="${PHOSPHOR}"/>
</svg>
`;

/** 「端末風」テーマ。CRT 走査線と緑色蛍光体の発光、反転ブラケット話者タグ、プロンプト付きの左寄せ選択肢を組み合わせたレトロコンソール調プリセット。 */
export const terminalTheme: UiThemePreset = {
  id: "terminal",
  name: "端末風",
  nameEn: "Terminal",
  assets: {
    "thumb.svg": thumb,
  },
  ui: {
    text: {
      font: '"JetBrains Mono", "Menlo", "Consolas", "Osaka-Mono", monospace',
      color: TEXT_GREEN,
      shadow: "0 0 7px rgba(82, 255, 134, 0.45)",
      readColor: "#72b880",
      letterSpacing: "0.03em",
    },
    message: {
      background: "rgba(2, 12, 5, 0.93)",
      borderColor: "rgba(82, 255, 134, 0.62)",
      radius: 0,
      padding: "28px 42px 28px",
    },
    name: {
      background: PHOSPHOR,
      color: CRT_DARK,
      borderColor: "none",
      weight: 700,
      size: 18,
      letterSpacing: "0.08em",
      padding: "3px 14px",
      shadow: "none",
    },
    glyph: { shape: "bar", motion: "blink", color: PHOSPHOR, size: 0.72, gap: 0.5 },
    choice: {
      width: 600,
      background: "rgba(2, 12, 5, 0.94)",
      hoverBackground: PHOSPHOR,
      color: TEXT_GREEN,
      hoverColor: CRT_DARK,
      borderColor: "rgba(82, 255, 134, 0.58)",
      hoverBorderColor: PHOSPHOR,
      radius: 0,
      align: "left",
      padding: "14px 28px",
      font: '"JetBrains Mono", "Menlo", "Consolas", "Osaka-Mono", monospace',
      shadow: "none",
      hoverShadow: "0 0 20px rgba(82, 255, 134, 0.45)",
    },
    menuBar: { color: "rgba(180, 248, 192, 0.85)", shadow: "0 0 5px rgba(82, 255, 134, 0.35)" },
    title: { menu: { align: "left", gap: 10, width: 320 } },
    chapter: {
      background: "#020b04",
      color: PHOSPHOR,
      accent: PHOSPHOR,
      subtitleColor: TEXT_GREEN,
      rule: "rgba(82, 255, 134, 0.55)",
      font: '"JetBrains Mono", "Menlo", "Consolas", monospace',
    },
    ending: {
      background: "#010802",
      color: PHOSPHOR,
      kindColor: TEXT_GREEN,
      rule: "rgba(82, 255, 134, 0.55)",
      markColor: PHOSPHOR,
      font: '"JetBrains Mono", "Menlo", "Consolas", monospace',
    },
    system: {
      theme: "dark",
      font: '"JetBrains Mono", "Menlo", "Consolas", "Osaka-Mono", monospace',
      fg: TEXT_GREEN,
      accent: PHOSPHOR,
      screenBg:
        "repeating-linear-gradient(180deg, rgba(82, 255, 134, 0.03) 0px, rgba(82, 255, 134, 0.03) 1px, transparent 1px, transparent 3px), radial-gradient(ellipse at center, rgba(6, 28, 12, 0.96) 0%, rgba(1, 8, 3, 0.98) 100%)",
      controlBg: "rgba(82, 255, 134, 0.065)",
      border: "rgba(82, 255, 134, 0.45)",
      radius: 0,
      titleBg:
        "repeating-linear-gradient(180deg, rgba(82, 255, 134, 0.035) 0px, rgba(82, 255, 134, 0.035) 1px, transparent 1px, transparent 3px), radial-gradient(ellipse at 35% 40%, #082910 0%, #010602 100%)",
      titleButtonBg: "rgba(2, 14, 6, 0.94)",
      titleShadow: "0 0 14px rgba(82, 255, 134, 0.5), 0 0 6px rgba(0, 0, 0, 0.95)",
      images: {
        sliderThumb: "themes/terminal/thumb.svg",
      },
    },
  },
};
