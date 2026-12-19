import type { UiThemePreset } from "./index.ts";

const INK = "#26221f";
const PERSIMMON = "#c94a2e";
const PAPER = "#f3ece2";
const CREAM = "#fffaf4";
const FONT = '"Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif';

const pattern = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160" fill="none" stroke="${INK}" stroke-opacity="0.042" stroke-width="2" stroke-linejoin="round">
<path d="M22 26 h34 a11 11 0 0 1 11 11 v11 a11 11 0 0 1 -11 11 h-23 l-10 9 v-9 a11 11 0 0 1 -11 -11 v-11 a11 11 0 0 1 10 -11 Z"/>
<circle cx="118" cy="40" r="4"/>
<circle cx="40" cy="118" r="3"/>
<path d="M102 96 h28 a10 10 0 0 1 10 10 v9 a10 10 0 0 1 -10 10 v8 l-8 -8 h-20 a10 10 0 0 1 -10 -10 v-9 a10 10 0 0 1 10 -10 Z"/>
</svg>
`;

/**
 * 「チャット」テーマ。台詞を吹き出し、地の文を中央の短い 1 行メッセージとして画面全体のタイムラインに積み上げる縦画面専用プリセット。
 * 温かみある生成りの壁紙に柿色のアクセントを合わせ、返信選択肢やシステム画面もスマートフォンアプリ調のシートで統一する。
 */
export const chatTheme: UiThemePreset = {
  id: "chat",
  name: "チャット",
  nameEn: "Chat",
  orientation: "portrait",
  assets: { "pattern.svg": pattern },
  ui: {
    text: { font: FONT, color: INK, decoration: "none", readColor: "#6e645b", letterSpacing: "0.02em" },
    message: { background: "rgba(255, 250, 244, 0.97)", borderColor: "rgba(38, 34, 31, 0.14)", radius: 24, padding: "30px 34px" },
    name: { background: PERSIMMON, color: "#ffffff", borderColor: "none", weight: 600, size: 20, padding: "4px 18px", shadow: "none" },
    glyph: { shape: "dot", motion: "breathe", color: PERSIMMON, size: 0.42, gap: 0.8 },
    choice: {
      font: FONT,
      size: 25,
      width: 600,
      gap: 12,
      color: PERSIMMON,
      background: CREAM,
      borderColor: "rgba(201, 74, 46, 0.52)",
      hoverColor: "#ffffff",
      hoverBackground: PERSIMMON,
      hoverBorderColor: PERSIMMON,
      hoverShadow: "0 8px 20px -6px rgba(201, 74, 46, 0.42)",
      readColor: "#8a6a5e",
      radius: 30,
      padding: "14px 28px",
      lineHeight: 1.45,
    },
    chat: {
      dialogue: true,
      font: FONT,
      size: 26,
      color: INK,
      background: PAPER,
      image: "themes/chat/pattern.svg",
      headBackground: CREAM,
      headColor: INK,
      otherBackground: "#ffffff",
      otherColor: INK,
      meBackground: PERSIMMON,
      meColor: "#ffffff",
      radius: 24,
      tailRadius: 6,
      nameColor: "#6d6258",
      noteColor: "#70655b",
      showName: "first",
      showFace: true,
      faceSize: 60,
      choiceBackground: "rgba(255, 250, 244, 0.97)",
      typing: 420,
    },
    chapter: {
      background: "linear-gradient(170deg, #fcf6ed 0%, #f5e2d0 100%)",
      color: INK,
      accent: PERSIMMON,
      rule: "rgba(201, 74, 46, 0.4)",
    },
    ending: {
      background: "linear-gradient(170deg, #fcf6ed 0%, #f2dcc7 100%)",
      color: INK,
      kindColor: PERSIMMON,
      rule: "rgba(201, 74, 46, 0.4)",
      markColor: PERSIMMON,
    },
    system: {
      theme: "light",
      font: FONT,
      fg: INK,
      accent: PERSIMMON,
      screenBg: "rgba(247, 241, 232, 0.985)",
      controlBg: "rgba(255, 255, 255, 0.86)",
      border: "rgba(38, 34, 31, 0.18)",
      radius: 22,
      titleBg: "linear-gradient(170deg, #fcf5ec 0%, #f7e4d2 56%, #f0c8b2 100%)",
      titleButtonBg: "rgba(255, 250, 244, 0.95)",
      titleShadow: "0 1px 8px rgba(255, 250, 244, 0.95)",
    },
    menuBar: { color: "rgba(38, 34, 31, 0.72)", shadow: "0 1px 2px rgba(255, 250, 244, 0.95)" },
    title: { menu: { gap: 16, width: 440 } },
  },
};
