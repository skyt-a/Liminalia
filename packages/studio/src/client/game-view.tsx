import { createMemo, createSignal, flush, For, Show, useContext } from "solid-js";
import { LANGUAGE_NAMES, NVL_VALIGNS, INDICATOR_POSITIONS, type UiConfig, type UiKeyAction } from "@liminalia/lang";
import { UI_THEMES, applyUiTheme, type UiThemePreset } from "@liminalia/lang";
import { workScreen } from "./work-screen.ts";
import type { ThemeTools } from "./theme-save.tsx";
import type { Replaceable, UiReport } from "../protocol.ts";
import type { Api } from "./api.ts";
import { S, studioLanguage } from "./strings.ts";
import { errorText } from "./errors.ts";
import { PartSync } from "./part-sync.ts";
import { commandDefaultsModel } from "./command-defaults-view.tsx";
import { FONTS, type Field, type Path } from "./game-fields.tsx";
import { askConfirm, openDialog } from "./confirm-dialog.tsx";
import { appearanceKey, baseVariant, positionNames, type Cast, type CommandSpec } from "@liminalia/lang";
import type { LayoutItem, LayoutSprite } from "../protocol.ts";
import type { UndoStep } from "./edit-undo.ts";
import { CAST_PART, castPartText, fetchCastState, postCast, type CastState } from "./asset-import.ts";
import { LayoutLayerView, layoutLayer, type LayoutLayer, type LayoutOverlayHost } from "./layout-overlay.tsx";
import { currentValues, fieldPaths, hudEdits, hudPreviewLines, hudValues, moveSprite, readHudLine, spriteValues, uiGroup, writeUi, type HudLine, type Values } from "./model/layout.ts";
import { rewriteCommandLine } from "./model/rewrite.ts";
import type { LineEdit } from "./model/line-edits.ts";
import type { ScriptWriter } from "./script-writer.ts";
import { followChanges } from "./view-sources.ts";
import { createPlainState } from "./ui/plain-state.ts";
import { GameContext, PREVIEWS, type Bar, type GameController, type LayoutSelection, type Marks, type Preview, type Shown } from "./game-view/context.ts";
import { GameSearchContext, type GameSearch } from "./game-view/section.tsx";
import { GameLeft } from "./game-view/form.tsx";
import { LayoutFields } from "./game-view/layout-fields.tsx";
import { currentTheme, ThemeDialog, themeName, type ThemeTab } from "./game-view/theme.tsx";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";
import { fromGame, gameUrl } from "./game-origin.ts";

/** ゲーム設定画面が Studio 本体から受け取る依存オブジェクト。 */
export interface GameSource {
  api: Api;
  notify(text: string, action?: { label: string; run: () => void }): void;
  /** プレビュー表示のサンプル背景パスを返す（なければ `null`）。 */
  sampleBackground(): string | null;
  /** `liminalia.json` の変更履歴モーダルを開く（選択した世代へ復元可能）。 */
  history?(): void;
  /** 「画面パーツとCSS」画面へ遷移する。 */
  openScreens?(): void;
  /** 編集内容をこの画面の ⌘Z 履歴へ記録する（レイアウト編集で移動した `cast.json` の立ち位置 `"@cast"` など）。 */
  recordUndo?(steps: UndoStep[]): void;
  /** `cast.json` 更新完了を通知し、プロジェクト情報を再取得して他画面のキャラクター情報を最新化する。 */
  castChanged?(): void;
  /** シナリオ行書き換えライター（レイアウト編集で移動した常駐 HUD `@hud-button` / `@hud-text` の座標更新用、⌘Z 対応）。 */
  writer?: ScriptWriter;
  /** コマンド仕様一覧を返す（HUD コマンド行の引数書き換えに使用）。 */
  commands?(): readonly CommandSpec[];
}

const G = S.game.sub;

const F = S.game.fields;
const O = S.game.options;

/** NVL モードでテキスト段落を配置する縦位置の選択肢。 */
const NVL_VALIGN_OPTIONS: [string, string][] = [["", S.game.unset], ...NVL_VALIGNS.map((v): [string, string] => [v, O[v === "top" ? "nvlTop" : v === "center" ? "nvlCenter" : "nvlBottom"]!])];

/** プロジェクト側でテーマ関連の見た目設定がすでにカスタマイズされているか判定する（プリセット未使用状態からのテーマ適用時に上書き確認を出すため）。 */
function hasLook(ui: UiConfig): boolean {
  const { preset: _p, font: _f, images: _i, ...system } = ui.system ?? {};
  return Object.keys(system).length > 0 || !!ui.message || !!ui.name || !!ui.glyph || !!ui.choice || !!(ui.chat && Object.keys(ui.chat).some((k) => k !== "me" && k !== "title"));
}

/** ゲーム設定のカテゴリ・フィールド定義一覧（テストからも参照）。 */
export const SECTIONS: { id: string; preview: string; fields: Field[] }[] = [
  {
    id: "text",
    preview: "page",
    fields: [
      { path: ["text", "font"], label: F.font!, type: "font" },
      { path: ["text", "fontFile"], label: F.fontFile!, type: "asset", folder: "others" },
      { path: ["text", "size"], label: F.size!, type: "number", min: 10, max: 80, unit: "px", placeholder: "26" },
      { path: ["text", "color"], label: F.color!, type: "color" },
      { path: ["text", "lineHeight"], label: F.lineHeight!, type: "number", min: 1, max: 3, step: 0.05, placeholder: "1.75" },
      { path: ["text", "decoration"], label: F.decoration!, type: "select", options: [["", S.game.unset], ["none", O.none!], ["shadow", O.shadow!], ["edge", O.edge!]] },
      { path: ["text", "decorationColor"], label: F.decorationColor!, type: "color" },
      { path: ["text", "shadow"], label: F.cssShadow!, type: "shadow" },
      { path: ["text", "stroke"], label: F.cssStroke!, type: "stroke" },
      { path: ["text", "letterSpacing"], label: F.letterSpacing!, type: "em", placeholder: "0.04em" },
      { path: ["text", "reveal"], label: F.reveal!, type: "select", options: [["", S.game.unset], ["fade", O.revealFade!], ["none", O.revealNone!], ["rise", O.revealRise!]] },
      { path: ["text", "revealTime"], label: F.revealTime!, type: "number", min: 0, max: 2000, step: 10, unit: "ms", placeholder: "120" },
      { path: ["text", "weight"], label: F.weight!, type: "text", placeholder: "400", advanced: true },
      { path: ["text", "topGap"], label: F.topGap!, type: "number", min: 0, unit: "px", placeholder: "0", advanced: true },
      { path: ["text", "readColor"], label: F.readColor!, type: "color", advanced: true },
      { path: ["text", "align"], label: F.align!, type: "select", options: [["", S.game.unset], ["left", O.left!], ["center", O.center!], ["right", O.right!]], advanced: true },
      { path: ["text", "rubySize"], label: F.rubySize!, type: "number", min: 0.2, max: 1, step: 0.05, placeholder: "0.45", advanced: true },
      { path: ["text", "paragraphGap"], label: F.paragraphGap!, type: "number", min: 0, max: 3, step: 0.1, placeholder: "0.5", advanced: true },
      { path: ["text", "rubyGap"], label: F.rubyGap!, type: "number", min: -0.5, max: 1, step: 0.05, placeholder: "0", advanced: true },
      { path: ["text", "lineChars"], label: F.lineChars!, type: "number", min: 5, max: 80, step: 1, placeholder: "", advanced: true },
      { path: ["text", "lineBreak"], label: F.lineBreak!, type: "select", options: [["", S.game.unset], ["strict", O.strict!], ["normal", O.normal!], ["loose", O.loose!], ["anywhere", O.anywhere!], ["auto", O.lineBreakAuto!]], advanced: true },
      { path: ["text", "hangingPunctuation"], label: F.hangingPunctuation!, type: "bool", default: false, advanced: true },
      { path: ["text", "emphasis"], label: F.emphasis!, type: "select", options: [["", S.game.unset], ["filled sesame", O.sesame!], ["filled dot", O.dot!], ["open circle", O.openCircle!], ["filled circle", O.filledCircle!], ["filled triangle", O.triangle!]], advanced: true },
      { path: ["text", "quotes"], label: F.quotes!, type: "select", options: [["", S.game.unset], ["keep", O.quotesKeep!], ["strip", O.quotesStrip!]], advanced: true },
    ],
  },
  {
    id: "message",
    preview: "page",
    fields: [
      { path: ["message", "x"], label: F.x!, type: "number", unit: "px" },
      { path: ["message", "y"], label: F.y!, type: "number", unit: "px" },
      { path: ["message", "width"], label: F.width!, type: "number", min: 100, unit: "px" },
      { path: ["message", "height"], label: F.height!, type: "number", min: 40, unit: "px", placeholder: "150" },
      { path: ["message", "padding"], label: F.padding!, type: "number", min: 0, unit: "px" },
      { path: ["message", "background"], label: F.background!, type: "color" },
      { path: ["message", "image"], label: F.image!, type: "asset", folder: "images" },
      { path: ["message", "borderColor"], label: F.borderColor!, type: "color" },
      { path: ["message", "radius"], label: F.radius!, type: "number", min: 0, unit: "px", placeholder: "0" },
      { path: ["message", "imageSlice"], label: F.imageSlice!, type: "slice", advanced: true },
      { path: ["message", "backdrop"], label: F.backdrop!, type: "text", placeholder: "linear-gradient(transparent, #000)", advanced: true },
      { path: ["message", "backdropHeight"], label: F.backdropHeight!, type: "number", min: 0, unit: "px", advanced: true },
      { path: ["message", "scroll"], label: F.scroll!, type: "bool", default: false, advanced: true },
      { path: ["message", "vertical"], label: F.vertical!, type: "bool", default: false, advanced: true },
      { path: ["message", "keepText"], label: F.messageKeepText!, type: "bool", default: false, advanced: true },
    ],
  },
  {
    id: "name",
    preview: "page",
    fields: [
      { path: ["name", "x"], label: F.nameX!, type: "number", unit: "px", placeholder: "28" },
      { path: ["name", "y"], label: F.nameY!, type: "number", unit: "px", placeholder: "-22" },
      { path: ["name", "size"], label: F.size!, type: "number", min: 10, max: 60, unit: "px", placeholder: "22" },
      { path: ["name", "color"], label: F.color!, type: "color" },
      { path: ["name", "background"], label: F.background!, type: "color" },
      { path: ["name", "image"], label: F.image!, type: "asset", folder: "images" },
      { path: ["name", "borderColor"], label: F.borderColor!, type: "color" },
      { path: ["name", "font"], label: F.font!, type: "font" },
      { path: ["name", "imageSlice"], label: F.imageSlice!, type: "slice", advanced: true },
      { path: ["name", "weight"], label: F.weight!, type: "text", placeholder: "400", advanced: true },
      { path: ["name", "letterSpacing"], label: F.letterSpacing!, type: "em", placeholder: "0.1em", advanced: true },
      { path: ["name", "shadow"], label: F.cssShadow!, type: "shadow", advanced: true },
      { path: ["name", "padding"], label: F.cssPadding!, type: "text", placeholder: "4px 18px", advanced: true },
      { path: ["name", "lineHeight"], label: F.lineHeight!, type: "number", min: 1, max: 3, step: 0.05, placeholder: "1.4", advanced: true },
      { path: ["name", "rule"], label: F.nameRule!, type: "color", advanced: true },
    ],
  },
  {
    id: "glyph",
    preview: "page",
    fields: [
      { path: ["glyph", "text"], label: F.text!, type: "text", placeholder: "▼" },
      { path: ["glyph", "image"], label: F.image!, type: "asset", folder: "images" },
      { path: ["glyph", "shape"], label: F.glyphShape!, type: "select", options: [["", S.game.unset], ["diamond", O.diamond!], ["triangle", O.triangle!], ["dot", O.dot!], ["bar", O.bar!]] },
      { path: ["glyph", "color"], label: F.color!, type: "color" },
      { path: ["glyph", "motion"], label: F.motion!, type: "select", options: [["", S.game.unset], ["bounce", O.bounce!], ["blink", O.blink!], ["breathe", O.breathe!], ["none", O.still!]] },
      { path: ["glyph", "size"], label: F.glyphSize!, type: "number", min: 0.2, max: 2, step: 0.05, placeholder: "0.7" },
      { path: ["glyph", "gap"], label: F.glyphGap!, type: "number", min: 0, max: 2, step: 0.05, placeholder: "0.3" },
    ],
  },
  {
    id: "choice",
    preview: "choice",
    fields: [
      { path: ["choice", "width"], label: F.width!, type: "number", min: 100, unit: "px", placeholder: "560" },
      { path: ["choice", "y"], label: F.choiceY!, type: "number", unit: "px" },
      { path: ["choice", "size"], label: F.size!, type: "number", min: 10, max: 60, unit: "px", placeholder: "24" },
      { path: ["choice", "gap"], label: F.gap!, type: "number", min: 0, unit: "px", placeholder: "18" },
      { path: ["choice", "color"], label: F.color!, type: "color" },
      { path: ["choice", "background"], label: F.background!, type: "color" },
      { path: ["choice", "hoverBackground"], label: F.hoverBackground!, type: "color" },
      { path: ["choice", "borderColor"], label: F.borderColor!, type: "color" },
      { path: ["choice", "image"], label: F.image!, type: "asset", folder: "images" },
      { path: ["choice", "hoverImage"], label: F.hoverImage!, type: "asset", folder: "images" },
      { path: ["choice", "font"], label: F.font!, type: "font" },
      { path: ["choice", "radius"], label: F.radius!, type: "number", min: 0, unit: "px", placeholder: "0" },
      { path: ["choice", "position"], label: F.choicePosition!, type: "select", options: [["", S.game.unset], ["center", O.center!], ["top", O.choiceTop!], ["bottom", O.choiceBottom!], ["avoid-faces", O.avoidFaces!], ["inline", O.choiceInline!]] },
      { path: ["choice", "imageSlice"], label: F.imageSlice!, type: "slice", advanced: true },
      { path: ["choice", "weight"], label: F.weight!, type: "text", placeholder: "400", advanced: true },
      { path: ["choice", "letterSpacing"], label: F.letterSpacing!, type: "em", placeholder: "0.1em", advanced: true },
      { path: ["choice", "lineHeight"], label: F.lineHeight!, type: "number", min: 1, max: 3, step: 0.05, advanced: true },
      { path: ["choice", "align"], label: F.align!, type: "select", options: [["", S.game.unset], ["left", O.left!], ["center", O.center!], ["right", O.right!]], advanced: true },
      { path: ["choice", "padding"], label: F.cssPadding!, type: "text", placeholder: "14px 32px", advanced: true },
      { path: ["choice", "margin"], label: F.cssMargin!, type: "text", placeholder: "0", advanced: true },
      { path: ["choice", "minHeight"], label: F.minHeight!, type: "number", min: 0, unit: "px", advanced: true },
      { path: ["choice", "fixedWidth"], label: F.fixedWidth!, type: "bool", default: false, advanced: true },
      { path: ["choice", "blur"], label: F.blur!, type: "number", min: 0, unit: "px", placeholder: "0", advanced: true },
      { path: ["choice", "shadow"], label: F.cssShadow!, type: "shadow", advanced: true },
      { path: ["choice", "hoverColor"], label: F.hoverColor!, type: "color", advanced: true },
      { path: ["choice", "hoverBorderColor"], label: F.hoverBorderColor!, type: "color", advanced: true },
      { path: ["choice", "hoverShadow"], label: F.hoverShadow!, type: "text", placeholder: "0 0 18px rgba(255, 255, 255, 0.2)", advanced: true },
      { path: ["choice", "ornament"], label: F.ornament!, type: "select", options: [["", S.game.unset], ["none", O.none!], ["brackets", O.brackets!], ["underline", O.underline!]], advanced: true },
      { path: ["choice", "ornamentColor"], label: F.ornamentColor!, type: "color", advanced: true },
      { path: ["choice", "hideMessage"], label: F.hideMessage!, type: "bool", default: false, advanced: true },
      { path: ["choice", "readColor"], label: F.choiceReadColor!, type: "color", advanced: true },
    ],
  },
  {
    id: "chat",
    preview: "page",
    fields: [
      { path: ["chat", "dialogue"], label: F.chatDialogue!, type: "bool", default: false },
      { path: ["chat", "me"], label: F.chatMe!, type: "text" },
      { path: ["chat", "title"], label: F.chatTitle!, type: "text" },
      { path: ["chat", "size"], label: F.size!, type: "number", min: 10, max: 60, unit: "px", placeholder: "26" },
      { path: ["chat", "font"], label: F.font!, type: "font" },
      { path: ["chat", "color"], label: F.color!, type: "color" },
      { path: ["chat", "background"], label: F.background!, type: "text", placeholder: "#e9edf2" },
      { path: ["chat", "image"], label: F.image!, type: "asset", folder: "images" },
      { path: ["chat", "headBackground"], label: F.chatHeadBackground!, type: "color" },
      { path: ["chat", "headColor"], label: F.chatHeadColor!, type: "color" },
      { path: ["chat", "otherBackground"], label: F.chatOtherBackground!, type: "color" },
      { path: ["chat", "otherColor"], label: F.chatOtherColor!, type: "color" },
      { path: ["chat", "meBackground"], label: F.chatMeBackground!, type: "color" },
      { path: ["chat", "meColor"], label: F.chatMeColor!, type: "color" },
      { path: ["chat", "radius"], label: F.radius!, type: "number", min: 0, unit: "px", placeholder: "16" },
      { path: ["chat", "showFace"], label: F.chatShowFace!, type: "bool", default: false },
      { path: ["chat", "tailRadius"], label: F.chatTailRadius!, type: "number", min: 0, unit: "px", placeholder: "4", advanced: true },
      { path: ["chat", "nameColor"], label: F.chatNameColor!, type: "color", advanced: true },
      { path: ["chat", "noteColor"], label: F.chatNoteColor!, type: "color", advanced: true },
      { path: ["chat", "showName"], label: F.chatShowName!, type: "select", options: [["", S.game.unset], ["always", O.chatNameAlways!], ["first", O.chatNameFirst!], ["none", O.none!]], advanced: true },
      { path: ["chat", "faceSize"], label: F.chatFaceSize!, type: "number", min: 16, max: 160, unit: "px", placeholder: "56", advanced: true },
      { path: ["chat", "choiceBackground"], label: F.chatChoiceBackground!, type: "color", advanced: true },
      { path: ["chat", "typing"], label: F.chatTyping!, type: "number", min: 0, max: 3000, step: 50, placeholder: "0", advanced: true },
    ],
  },
  {
    // NVL モード（`@nvl on` 時の `ui.nvl`）および `@nvl on style=` で切り替える名前付きスタイル（`ui.nvlStyles`、指定項目のみ `ui.nvl` に上書き）
    id: "nvl",
    preview: "nvl",
    fields: [
      { path: ["nvl", "background"], label: F.endingBg!, type: "text", placeholder: "rgba(6, 8, 12, 0.72)" },
      { path: ["nvl", "image"], label: F.endingImage!, type: "asset", folder: "images" },
      { path: ["nvl", "padding"], label: F.padding!, type: "slice", placeholder: "72" },
      { path: ["nvl", "align"], label: F.align!, type: "select", options: [["", S.game.unset], ["left", O.left!], ["center", O.center!], ["right", O.right!]] },
      { path: ["nvl", "valign"], label: F.nvlValign!, type: "select", options: NVL_VALIGN_OPTIONS },
      { path: ["nvl", "font"], label: F.font!, type: "font" },
      { path: ["nvl", "color"], label: F.color!, type: "color" },
      { path: ["nvl", "size"], label: F.size!, type: "number", min: 10, max: 80, unit: "px", placeholder: "26" },
      { path: ["nvl", "lineHeight"], label: F.lineHeight!, type: "number", min: 1, max: 3, step: 0.05, placeholder: "1.75" },
      { path: ["nvl", "fade"], label: F.nvlFade!, type: "number", min: 0, max: 3000, step: 50, unit: "ms", placeholder: "0" },
      { path: ["nvl", "names"], label: F.nvlNames!, type: "bool", default: true },
      {
        path: ["nvlStyles"],
        label: F.nvlStyles!,
        type: "record",
        add: G.addNvlStyle,
        keyField: { key: "name", label: G.name, kind: "text", mono: true, placeholder: "letter" },
        fields: [
          { key: "background", label: G.nvlBackground, kind: "text", mono: true, placeholder: "rgb(240, 230, 210)" },
          { key: "image", label: G.image, kind: "asset", folder: "images" },
          { key: "padding", label: G.padding, kind: "slice", placeholder: "72" },
          { key: "align", label: G.textAlign, kind: "select", options: [["", S.game.unset], ["left", O.left!], ["center", O.center!], ["right", O.right!]] },
          { key: "valign", label: G.valign, kind: "select", options: NVL_VALIGN_OPTIONS },
          { key: "font", label: G.font, kind: "select", options: FONTS },
          { key: "color", label: G.textColor, kind: "color" },
          { key: "size", label: G.size, kind: "number", min: 10, max: 80, placeholder: "26" },
          { key: "lineHeight", label: G.lineHeight, kind: "number", min: 1, max: 3, step: 0.05, placeholder: "1.75" },
          { key: "fade", label: G.fade, kind: "number", min: 0, max: 3000, step: 50, placeholder: "0" },
          { key: "names", label: G.names, kind: "select", boolean: true, options: [["", S.game.unset], ["true", O.nvlNamesShow!], ["false", O.nvlNamesHide!]] },
        ],
      },
    ],
  },
  {
    id: "system",
    preview: "menu",
    fields: [
      { path: ["system", "theme"], label: F.theme!, type: "select", options: [["", S.game.unset], ["dark", O.dark!], ["light", O.light!]] },
      { path: ["system", "accent"], label: F.accent!, type: "color" },
      { path: ["system", "font"], label: F.systemFont!, type: "font" },
      { path: ["system", "fg"], label: F.systemFg!, type: "color" },
      { path: ["system", "screenBg"], label: F.screenBg!, type: "color" },
      { path: ["system", "controlBg"], label: F.controlBg!, type: "color" },
      { path: ["system", "border"], label: F.systemBorder!, type: "color" },
      { path: ["system", "radius"], label: F.systemRadius!, type: "number", min: 0, max: 40, unit: "px", placeholder: "4" },
      { path: ["system", "images", "screen"], label: F.screenImage!, type: "asset", folder: "backgrounds" },
      { path: ["system", "images", "button"], label: F.buttonImage!, type: "asset", folder: "images" },
      { path: ["system", "images", "buttonHover"], label: F.buttonHoverImage!, type: "asset", folder: "images" },
      { path: ["system", "images", "frame"], label: F.frameImage!, type: "asset", folder: "images" },
      { path: ["system", "titleBg"], label: F.titleBg!, type: "text", placeholder: "radial-gradient(#1d1f27, #08090c)", advanced: true },
      { path: ["system", "titleButtonBg"], label: F.titleButtonBg!, type: "color", advanced: true },
      { path: ["system", "titleShadow"], label: F.titleShadow!, type: "text", placeholder: "0 2px 8px rgba(0, 0, 0, 0.8)", advanced: true },
      { path: ["system", "images", "buttonSlice"], label: F.buttonSlice!, type: "slice", advanced: true },
      { path: ["system", "images", "frameSlice"], label: F.frameSlice!, type: "slice", advanced: true },
      { path: ["system", "images", "sliderThumb"], label: F.sliderThumb!, type: "asset", folder: "images", advanced: true },
    ],
  },
  {
    id: "title",
    preview: "title",
    fields: [
      { path: ["title", "background"], label: F.titleBackground!, type: "asset", folder: "backgrounds" },
      { path: ["title", "bgm"], label: F.bgm!, type: "asset", folder: "bgm" },
      { path: ["title", "bgmVolume"], label: F.titleBgmVolume!, type: "number", min: 0, max: 100, step: 5, placeholder: "100" },
      { path: ["title", "logo"], label: F.logo!, type: "asset", folder: "images" },
      { path: ["title", "showName"], label: F.showName!, type: "bool", default: true },
      { path: ["title", "resume"], label: F.titleResume!, type: "bool", default: false },
      {
        path: ["title", "menu"],
        label: F.titleMenu!,
        type: "object",
        fields: [
          { key: "align", label: G.align, kind: "select", options: [["", S.game.unset], ["left", G.left], ["center", G.center], ["right", G.rightSide]] },
          { key: "direction", label: G.direction, kind: "select", options: [["", S.game.unset], ["column", G.column], ["row", G.row]] },
          { key: "gap", label: G.gap, kind: "number", min: 0, step: 1, placeholder: "14" },
          { key: "width", label: G.width, kind: "number", min: 0, step: 1, placeholder: "280" },
        ],
      },
      {
        path: ["title", "variants"],
        label: F.titleVariants!,
        type: "list",
        add: G.addVariant,
        required: "if",
        fields: [
          { key: "if", label: G.if, kind: "text", mono: true, placeholder: "(system.cleared)" },
          { key: "background", label: F.titleBackground!, kind: "asset", folder: "backgrounds" },
          { key: "bgm", label: F.bgm!, kind: "asset", folder: "bgm" },
          { key: "logo", label: F.logo!, kind: "asset", folder: "images" },
        ],
      },
    ],
  },
  {
    // エンディング表示（`@title-screen ending=` でゲームクリアした際の画面設定 `ui.ending`）
    id: "ending",
    preview: "ending",
    fields: [
      { path: ["ending", "background"], label: F.endingBg!, type: "text", placeholder: "#0b0c10" },
      { path: ["ending", "image"], label: F.endingImage!, type: "asset", folder: "backgrounds" },
      { path: ["ending", "font"], label: F.font!, type: "font" },
      { path: ["ending", "color"], label: F.endingColor!, type: "color" },
      { path: ["ending", "size"], label: F.endingSize!, type: "number", min: 10, max: 200, unit: "px", placeholder: "48" },
      { path: ["ending", "letterSpacing"], label: F.endingLetterSpacing!, type: "em", placeholder: "0.16em" },
      { path: ["ending", "kindColor"], label: F.endingKindColor!, type: "color" },
      { path: ["ending", "rule"], label: F.endingRule!, type: "color" },
      { path: ["ending", "markColor"], label: F.endingMarkColor!, type: "color" },
      { path: ["ending", "markSize"], label: F.endingMarkSize!, type: "number", min: 10, max: 200, unit: "px", placeholder: "26" },
      { path: ["ending", "mark"], label: F.endingMark!, type: "select", options: [["", S.game.unset], ["below", O.endingBelow!], ["above", O.endingAbove!], ["none", O.none!]] },
    ],
  },
  {
    // 章扉・章末画面（`@chapter-card`・`@chapter-end` の表示設定 `ui.chapter`）
    id: "chapter",
    preview: "chapter",
    fields: [
      { path: ["chapter", "background"], label: F.endingBg!, type: "text", placeholder: "#0b0c10" },
      { path: ["chapter", "image"], label: F.endingImage!, type: "asset", folder: "backgrounds" },
      { path: ["chapter", "font"], label: F.font!, type: "font" },
      { path: ["chapter", "color"], label: F.color!, type: "color" },
      { path: ["chapter", "size"], label: F.chapterSize!, type: "number", min: 10, max: 200, unit: "px", placeholder: "52" },
      { path: ["chapter", "letterSpacing"], label: F.chapterLetterSpacing!, type: "em", placeholder: "0.12em" },
      { path: ["chapter", "accent"], label: F.chapterAccent!, type: "color" },
      { path: ["chapter", "numberSize"], label: F.chapterNumberSize!, type: "number", min: 8, max: 200, unit: "px", placeholder: "22" },
      { path: ["chapter", "subtitleColor"], label: F.chapterSubtitleColor!, type: "color" },
      { path: ["chapter", "subtitleSize"], label: F.chapterSubtitleSize!, type: "number", min: 8, max: 200, unit: "px", placeholder: "18" },
      { path: ["chapter", "rule"], label: F.endingRule!, type: "color" },
      { path: ["chapter", "endColor"], label: F.endingMarkColor!, type: "color" },
      { path: ["chapter", "endSize"], label: F.endingMarkSize!, type: "number", min: 10, max: 200, unit: "px", placeholder: "44" },
    ],
  },
  {
    id: "cursor",
    preview: "page",
    fields: [
      { path: ["cursor", "image"], label: F.image!, type: "asset", folder: "images" },
      { path: ["cursor", "x"], label: F.cursorX!, type: "number", min: 0, unit: "px", placeholder: "0" },
      { path: ["cursor", "y"], label: F.cursorY!, type: "number", min: 0, unit: "px", placeholder: "0" },
      { path: ["cursor", "animated"], label: F.animated!, type: "bool", default: false },
    ],
  },
  {
    id: "tap",
    preview: "page",
    fields: [
      { path: ["tap", "image"], label: F.tapImage!, type: "asset", folder: "images" },
      { path: ["tap", "se"], label: F.tapSe!, type: "asset", folder: "se" },
      { path: ["tap", "size"], label: F.tapSize!, type: "number", min: 8, unit: "px" },
      { path: ["tap", "time"], label: F.tapTime!, type: "number", min: 50, max: 3000, step: 50, placeholder: "400" },
    ],
  },
  {
    id: "save",
    preview: "save",
    fields: [
      { path: ["saveSlots"], label: F.saveSlots!, type: "number", min: 8, max: 200, step: 8, placeholder: "48" },
      { path: ["autosave", "slots"], label: F.autosaveSlots!, type: "number", min: 0, max: 10, placeholder: "3" },
      { path: ["quickSave", "slots"], label: F.quickSlots!, type: "number", min: 1, max: 10, placeholder: "3" },
      { path: ["backlog"], label: F.backlog!, type: "number", min: 10, max: 2000, placeholder: "300" },
      { path: ["autosave", "leave"], label: F.autosaveLeave!, type: "bool", default: true, advanced: true },
      { path: ["autosave", "on", "choice"], label: F.autosaveChoice!, type: "bool", default: true, advanced: true },
      { path: ["autosave", "on", "chapter"], label: F.autosaveChapter!, type: "bool", default: false, advanced: true },
      { path: ["autosave", "on", "pages"], label: F.autosavePages!, type: "number", min: 0, max: 1000, placeholder: "0", advanced: true },
      { path: ["chapterNames"], label: F.chapterNames!, type: "map", placeholder: S.game.chapterNamesPlaceholder, advanced: true },
      { path: ["backlogChoices"], label: F.backlogChoices!, type: "bool", default: true, advanced: true },
    ],
  },
  {
    id: "defaults",
    preview: "config",
    fields: [
      { path: ["defaults", "textSpeed"], label: F.textSpeed!, type: "number", min: 0, max: 80, step: 5, placeholder: "30" },
      { path: ["defaults", "autoWait"], label: F.autoWait!, type: "number", min: 500, max: 5000, step: 100, placeholder: "1500" },
      { path: ["defaults", "master"], label: F.masterVolume!, type: "number", min: 0, max: 100, step: 5, placeholder: "100" },
      { path: ["defaults", "bgm"], label: F.bgmVolume!, type: "number", min: 0, max: 100, step: 5, placeholder: "80" },
      { path: ["defaults", "se"], label: F.seVolume!, type: "number", min: 0, max: 100, step: 5, placeholder: "80" },
      { path: ["defaults", "voice"], label: F.voiceVolume!, type: "number", min: 0, max: 100, step: 5, placeholder: "80" },
      { path: ["defaults", "skipUnread"], label: F.skipUnread!, type: "bool", default: false },
      { path: ["defaults", "autoAfterChoice"], label: F.autoAfterChoice!, type: "bool", default: false },
      { path: ["defaults", "skipAfterChoice"], label: F.skipAfterChoice!, type: "bool", default: false },
      { path: ["defaults", "fullscreen"], label: F.fullscreen!, type: "bool", default: false },
      { path: ["defaults", "windowOpacity"], label: F.windowOpacity!, type: "number", min: 0, max: 100, step: 5, placeholder: "100", advanced: true },
      { path: ["defaults", "textScale"], label: F.textScale!, type: "number", min: 80, max: 200, step: 10, placeholder: "100", advanced: true },
      { path: ["defaults", "duckBgm"], label: F.duckBgm!, type: "bool", default: true, advanced: true },
      { path: ["sound", "movie"], label: F.movieVolume!, type: "select", options: [["", S.game.unset], ["bgm", O.movieBgm!], ["se", O.movieSe!], ["voice", O.movieVoice!], ["none", O.movieNone!]], advanced: true },
      { path: ["screen", "fullscreen"], label: F.allowFullscreen!, type: "bool", default: true, advanced: true },
      { path: ["screen", "pauseScenario"], label: F.pauseScenario!, type: "bool", default: true, advanced: true },
      { path: ["screen", "pauseInBackground"], label: F.pauseInBackground!, type: "bool", default: true, advanced: true },
      { path: ["screen", "textScale"], label: F.textScaleRange!, type: "select", options: [["", S.game.unset], ["all", O.textScaleAll!], ["message", O.textScaleMessage!]], advanced: true },
    ],
  },
  {
    id: "settings",
    preview: "config",
    fields: [
      { path: ["settings", "textSpeedMin"], label: F.textSpeedMin!, type: "number", min: 0, placeholder: "0" },
      { path: ["settings", "textSpeedMax"], label: F.textSpeedMax!, type: "number", min: 1, placeholder: "80" },
      { path: ["settings", "textSpeedStep"], label: F.textSpeedStep!, type: "number", min: 1, placeholder: "5" },
      { path: ["settings", "autoWaitMin"], label: F.autoWaitMin!, type: "number", min: 0, step: 100, placeholder: "500" },
      { path: ["settings", "autoWaitMax"], label: F.autoWaitMax!, type: "number", min: 100, step: 100, placeholder: "5000" },
      { path: ["settings", "autoWaitStep"], label: F.autoWaitStep!, type: "number", min: 1, placeholder: "100" },
      { path: ["settings", "autoPerChar"], label: F.autoPerChar!, type: "number", min: 0, placeholder: "25" },
      { path: ["settings", "voiceSpeakers"], label: F.voiceSpeakers!, type: "select", options: [["", S.game.unset], ["heard", O.voiceHeard!], ["all", O.voiceAll!], ["masked", O.voiceMasked!]] },
      { path: ["settings", "samples", "bgm"], label: F.sampleBgm!, type: "asset", folder: "bgm" },
      { path: ["settings", "samples", "se"], label: F.sampleSe!, type: "asset", folder: "se" },
      { path: ["settings", "samples", "voice"], label: F.sampleVoice!, type: "asset", folder: "voice" },
    ],
  },
  {
    id: "input",
    preview: "page",
    fields: [
      { path: ["input", "rightClick"], label: F.rightClick!, type: "select", options: [["", S.game.unset], ["menu", O.rightClickMenu!], ["hide", O.rightClickHide!]] },
      { path: ["input", "wheelUp"], label: F.wheelUp!, type: "select", options: [["", S.game.unset], ["backlog", O.wheelBacklog!], ["rollback", O.wheelRollback!]] },
      { path: ["input", "swipeSide"], label: F.swipeSide!, type: "select", options: [["", S.game.unset], ["rollback", O.swipeRollback!], ["none", O.none!]] },
      { path: ["indicator"], label: F.indicator!, type: "select", options: [["", S.game.unset], ...INDICATOR_POSITIONS.map((p): [string, string] => [p, S.game.menuPositions[p]!])] },
      { path: ["input", "skipEffects"], label: F.skipEffects!, type: "bool", default: true },
      { path: ["input", "middleClick"], label: F.middleClick!, type: "select", options: [["", S.game.unset], ["hide", O.middleHide!], ["none", O.none!]] },
      { path: ["input", "numberKeys"], label: F.numberKeys!, type: "bool", default: true },
    ],
  },
  {
    id: "content",
    preview: "page",
    fields: [
      { path: ["contentWarning", "title"], label: F.warningTitle!, type: "text" },
      { path: ["contentWarning", "text"], label: F.warningText!, type: "textarea" },
      { path: ["contentWarning", "button"], label: F.warningButton!, type: "text" },
      { path: ["contentWarning", "always"], label: F.warningAlways!, type: "bool", default: false },
      { path: ["contentFilter", "label"], label: F.filterLabel!, type: "text" },
      { path: ["contentFilter", "default"], label: F.filterDefault!, type: "bool", default: false },
      { path: ["contentFilter", "assets"], label: F.filterAssets!, type: "map", placeholder: "backgrounds/a.png -> backgrounds/a_safe.png" },
    ],
  },
  {
    id: "splash",
    preview: "splash",
    fields: [
      {
        path: ["splash", "logos"],
        label: F.splashLogos!,
        type: "list",
        add: G.addLogo,
        required: "image",
        fields: [
          { key: "image", label: G.image, kind: "asset", folder: "images" },
          { key: "background", label: G.background, kind: "color", placeholder: "#000000" },
          { key: "time", label: G.timeMs, kind: "number", min: 0, step: 100, placeholder: "2500" },
        ],
      },
      { path: ["splash", "notice", "title"], label: F.splashNoticeTitle!, type: "text" },
      {
        path: ["splash", "notice", "blocks"],
        label: F.splashNoticeBlocks!,
        type: "list",
        add: G.addNoticeBlock,
        required: "text",
        fields: [
          { key: "label", label: G.pageTitle, kind: "text" },
          { key: "text", label: G.text, kind: "textarea" },
        ],
      },
      { path: ["splash", "notice", "background"], label: F.splashNoticeBackground!, type: "color" },
      { path: ["splash", "notice", "color"], label: F.splashNoticeColor!, type: "color" },
      { path: ["splash", "notice", "time"], label: F.splashNoticeTime!, type: "number", min: 0, step: 100, unit: "ms", placeholder: "6000" },
      { path: ["splash", "notice", "auto"], label: F.splashNoticeAuto!, type: "bool", default: true },
      { path: ["splash", "skip"], label: F.splashSkip!, type: "bool", default: true },
      { path: ["splash", "fade"], label: F.splashFade!, type: "number", min: 0, step: 100, unit: "ms", placeholder: "600" },
    ],
  },
  {
    id: "rollback",
    preview: "page",
    fields: [
      { path: ["rollback", "enabled"], label: F.rollbackEnabled!, type: "bool", default: true },
      { path: ["rollback", "fixChoices"], label: F.rollbackFixChoices!, type: "bool", default: false },
    ],
  },
  {
    id: "systemVoice",
    preview: "title",
    fields: [{ path: ["systemVoice"], label: F.systemVoice!, type: "voices" }],
  },
  {
    id: "uiSounds",
    preview: "menu",
    fields: (["hover", "select", "cancel", "open", "close", "page", "choice"] as const).map((kind): Field => ({ path: ["sound", "ui", kind], label: S.game.uiSounds[kind]!, type: "asset", folder: "se" })),
  },
  {
    id: "nextChoice",
    preview: "page",
    fields: [{ path: ["nextChoice", "readOnly"], label: F.nextChoiceReadOnly!, type: "bool", default: false }],
  },
  {
    id: "help",
    preview: "title",
    fields: [
      { path: ["help", "title"], label: F.helpTitle!, type: "bool", default: false },
      {
        path: ["help", "pages"],
        label: F.helpPages!,
        type: "list",
        add: G.addPage,
        required: "title",
        fields: [
          { key: "title", label: G.pageTitle, kind: "text" },
          { key: "image", label: G.image, kind: "asset", folder: "images" },
          { key: "text", label: G.text, kind: "textarea" },
        ],
      },
    ],
  },
  {
    id: "captions",
    preview: "page",
    fields: [
      { path: ["captions", "music"], label: F.captionsMusic!, type: "bool", default: false },
      { path: ["captions", "sounds"], label: F.captionsSounds!, type: "record", add: G.addCaption, keyField: { key: "file", label: G.sound, kind: "asset", folder: "se" }, valueField: { key: "text", label: G.caption, kind: "text" } },
    ],
  },
  {
    id: "tones",
    preview: "page",
    fields: [
      {
        path: ["tones"],
        label: F.tones!,
        type: "record",
        add: G.addTone,
        keyField: { key: "name", label: G.name, kind: "text", mono: true, placeholder: "rain" },
        fields: [
          { key: "color", label: G.color, kind: "color", placeholder: "#a0b0c8" },
          { key: "amount", label: G.amount, kind: "number", min: 0, max: 1, step: 0.05, placeholder: "0.5" },
          { key: "saturation", label: G.saturation, kind: "number", min: 0, step: 0.05, placeholder: "1" },
          { key: "brightness", label: G.brightness, kind: "number", min: 0, step: 0.05, placeholder: "1" },
          { key: "contrast", label: G.contrast, kind: "number", min: 0, step: 0.05, placeholder: "1" },
        ],
      },
      // 背景別の自動色調（該当背景の表示中、`@tone` 未指定の立ち絵へ適用されるフィルタ）
      { path: ["backgroundTones"], label: F.backgroundTones!, type: "record", add: G.addBackgroundTone, keyField: { key: "image", label: G.backgroundImage, kind: "asset", folder: "backgrounds" }, valueField: { key: "tone", label: G.tone, kind: "text", mono: true, placeholder: "night" } },
    ],
  },
  {
    id: "face",
    preview: "page",
    fields: [
      { path: ["face", "show"], label: F.faceShow!, type: "select", options: [["", S.game.unset], ["always", O.faceAlways!], ["offstage", O.faceOffstage!]] },
      { path: ["face", "side"], label: F.faceSide!, type: "select", options: [["", S.game.unset], ["left", O.left!], ["right", O.right!]] },
      { path: ["face", "width"], label: F.faceWidth!, type: "number", min: 16, max: 1000, unit: "px", placeholder: "180" },
      { path: ["face", "height"], label: F.faceHeight!, type: "number", min: 16, max: 1000, unit: "px", placeholder: "180" },
      { path: ["face", "x"], label: F.faceX!, type: "number", unit: "px" },
      { path: ["face", "y"], label: F.faceY!, type: "number", unit: "px" },
    ],
  },
  {
    // 画面全体の空気感プリセット（`ui.atmosphere`: 背景・立ち絵の色調同期、環境光ベール、周辺減光）
    id: "atmosphere",
    preview: "page",
    fields: [
      {
        path: ["atmosphere", "preset"],
        label: F.atmospherePreset!,
        type: "select",
        options: [
          ["", S.game.unset],
          ["none", O.none!],
          ["cinema", O.atmoCinema!],
          ["morning", O.atmoMorning!],
          ["dusk", O.atmoDusk!],
          ["night", O.atmoNight!],
          ["indoor", O.atmoIndoor!],
          ["rain", O.atmoRain!],
          ["memory", O.atmoMemory!],
        ],
      },
      { path: ["atmosphere", "vignette"], label: F.atmosphereVignette!, type: "number", min: 0, max: 100, step: 2, placeholder: "36" },
      { path: ["atmosphere", "bloom"], label: F.atmosphereBloom!, type: "number", min: 0, max: 100, step: 2, placeholder: "26" },
    ],
  },
  {
    // 立ち絵演出（`ui.chara`: 発話中キャラ強調や、新規立ち絵登場アニメーション中の名前欄・本文の表示タイミング）
    id: "chara",
    preview: "page",
    fields: [
      {
        path: ["chara", "focus"],
        label: F.charaFocus!,
        type: "select",
        options: [["", S.game.unset], ["none", O.none!], ["dim", O.focusDim!], ["lower", O.focusLower!], ["dim-lower", O.focusDimLower!], ["blur", O.focusBlur!], ["dim-blur", O.focusDimBlur!]],
      },
      { path: ["chara", "dim"], label: F.charaDim!, type: "number", min: 0, max: 1, step: 0.05, placeholder: "0.6" },
      { path: ["chara", "lower"], label: F.charaLower!, type: "number", min: 0, max: 200, unit: "px", placeholder: "12" },
      { path: ["chara", "jump"], label: F.charaJump!, type: "bool", default: false },
      { path: ["chara", "keepText"], label: F.charaKeepText!, type: "bool", default: false },
    ],
  },
  {
    // 言語別のフォント・文字サイズ上書き設定（`ui.languages`: プレイ中の表示言語に対応する設定をベース設定へ重ねる）
    id: "languages",
    preview: "page",
    fields: [
      {
        path: ["languages"],
        label: F.languageLooks!,
        type: "record",
        nested: true,
        add: G.addLanguageLook,
        keyField: { key: "language", label: G.language, kind: "select", options: [["", S.game.unset], ...Object.entries(LANGUAGE_NAMES).map(([code, name]): [string, string] => [code, `${name}${S.paren(code)}`])] },
        fields: [
          { key: "text.font", label: G.textFont, kind: "text", placeholder: '"Noto Sans", sans-serif' },
          { key: "text.fontFile", label: G.textFontFile, kind: "asset", folder: "others" },
          { key: "text.size", label: G.textSize, kind: "number", min: 10, max: 80, placeholder: "26" },
          { key: "text.lineHeight", label: G.textLineHeight, kind: "number", min: 1, max: 3, step: 0.05, placeholder: "1.75" },
          { key: "text.quotes", label: G.textQuotes, kind: "select", options: [["", S.game.unset], ["keep", S.game.options.quotesKeep!], ["strip", S.game.options.quotesStrip!]] },
          { key: "name.font", label: G.nameFont, kind: "text" },
          { key: "name.size", label: G.nameSize, kind: "number", min: 8, max: 80 },
          { key: "choice.font", label: G.choiceFont, kind: "text" },
          { key: "choice.size", label: G.choiceSize, kind: "number", min: 8, max: 80 },
          { key: "chat.size", label: G.chatSize, kind: "number", min: 8, max: 80 },
          { key: "system.font", label: G.systemFont, kind: "text" },
        ],
      },
    ],
  },
];

/** システム UI テーマ（`ui.system` およびテーマプリセット）が外観を制御する対象画面一覧。 */
const SYSTEM_LOOK: Replaceable[] = ["config", "saveload", "backlog", "menu", "confirm", "extra", "flowchart", "title", "ending", "help", "items", "archive", "dialog", "toast", "indicator"];

/**
 * 設定セクション ID → 対応する差し替え可能画面一覧（プラグイン等で画面自体が差し替えられている場合に注意バッジを表示するために使用）。
 * すべての `Replaceable` 画面がいずれかのセクションに網羅されていることを `test/replaced-screens.test.ts` で検証する。
 */
export const SECTION_SCREENS: Record<string, Replaceable[]> = {
  name: ["name"],
  glyph: ["glyph"],
  choice: ["choice"],
  system: SYSTEM_LOOK,
  theme: SYSTEM_LOOK,
  title: ["title"],
  save: ["saveload", "backlog"],
  settings: ["config"],
  input: ["indicator"],
  menuBar: ["menuBar"],
  splash: ["splash"],
  help: ["help"],
  ending: ["ending"],
};

/** JSON 等価比較用にオブジェクトのキーを辞書順にソートする。 */
const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

/** 設定競合マージ画面に表示する `ui` 設定パスに対応する日本語・英語項目ラベルを返す。 */
export function uiPathLabel(path: readonly string[]): string {
  for (const sec of SECTIONS) for (const f of sec.fields) if (f.path.every((k, i) => path[i] === k)) return `${S.game.sections[sec.id] ?? ""} ${f.label}`;
  const [group, key] = path;
  if (group === "keys" && key) return `${S.game.sections.keys ?? ""} ${S.game.keyActions[key as UiKeyAction] ?? key}`;
  if (group && S.game.sections[group]) return S.game.sections[group]!;
  return S.gameView;
}

/**
 * Studio 標準の「ゲームの設定」タブ（`liminalia.json` の `ui` および `commandDefaults` を編集）。
 * 左ペインに各設定項目（文字・メッセージ枠・名前欄・クリック待ちアイコン・選択肢・システム画面・タイトル画面・カーソル・セーブと履歴・
 * 初期環境設定・キー割当）、右ペインに実ランタイムによるライブプレビューを配置する。編集内容は即座に保存されてプレビューへ反映され、
 * 空欄にした項目は設定から削除されてエンジン既定値に戻る。
 */
export function gameView(src: GameSource): BuiltinView {
  const screen: Screen = { component: (p) => <GameScreen screen={p} src={src} />, class: ["game-view"] };
  const view: BuiltinView = {
    id: "game",
    title: S.gameView,
    screen,
  };
  return view;
}

/**
 * ゲーム設定画面のルートコンポーネント（`section.view-surface.game-view`）。
 * 設定値の読み書きとレイアウト編集状態は内部変数で管理し、左フォーム描画用のスナップショット（`shown`）と座標欄用の選択状態（`layout`）を Signal / Memo で公開する。
 */
export function GameScreen(props: { screen: ScreenProps; src: GameSource }) {
  const src = props.src;
  const ctx = props.screen;
  const el = props.screen.host;
  let ui: UiConfig | null = null;
  let themes: readonly UiThemePreset[] = UI_THEMES;
  let assets: Record<string, string[]> = {};
  let preview: Preview = "page";
  /** NVL プレビューで表示する名前付きスタイル名（`ui.nvlStyles` のキー、空文字なら標準の `ui.nvl`）。 */
  let nvlStyle = "";
  /** スプラッシュプレビューで優先表示する部位（`""` = ロゴから順再生、`"notice"` = 注意書きを直接表示）。 */
  let splashPart = "";
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** フィールド編集カウンタ（非同期リロード中に発生したローカル編集を検知するため）。 */
  let edits = 0;
  let pending: Promise<void> | null = null;
  /** `ui` セクションを読み込み時点のベース値・ハッシュ付きで同期保存するヘルパー（外部更新との競合時は項目単位で3方向マージ: `part-sync.ts`）。 */
  let part: PartSync<UiConfig> | null = null;
  const uiPart = (base: UiConfig, hash: string) =>
    new PartSync<UiConfig>(
      {
        name: "liminalia.json",
        write: (value, baseHash) => src.api.setUi(value, baseHash ?? ""),
        describe: uiPathLabel,
        merged: (value) => {
          ui = value;
          setShown(drawn());
          src.notify(S.merge.mergedSaved);
        },
      },
      base,
      hash,
    );
  /** プレビュー側から報告されたカスタム差し替え画面情報と、現在の CSS 等で無効化されている設定項目のマップ。 */
  let replaced: UiReport["replaced"] = {};
  const ignored = new Map<string, boolean>();

  // ---- フォーム描画用スナップショット ----

  /** 左ペインのフォームが参照する設定スナップショット（リロード・マージ・全リセット・テーマ適用・メニューバーやキー割当変更時に更新してフォームを再構築）。 */
  const [shown, setShown] = createSignal<Shown | null>(null);
  /** 現在の `ui`・テーマ一覧・素材一覧から `Shown` スナップショットを組み立てる。 */
  const drawn = (): Shown => ({ ui: ui ?? {}, themes, assets });
  /** 初回ロードを開始済みか（最初のスナップショットが揃うまで「読み込み中」を表示する）。 */
  const [asked, setAsked] = createSignal(false);
  const loading = createMemo(() => asked() && shown() === null);
  const [marks, setMarks] = createSignal<Marks>({ replaced: {}, ignored: new Map() });
  const [linked, setLinked] = createSignal<ReadonlySet<string>>(new Set());
  const [bar, setBar] = createPlainState<Bar>({ tabs: false, preview, layoutOn: false });
  /** レイアウト編集の数値欄に表示する選択中アイテム（`values` はドラッグ中の暫定座標、省略時は現在値）。 */
  const [layoutPick, setLayoutPick] = createSignal<{ item: LayoutItem | null; values?: Values }>({ item: null }, { equals: false });
  const [query, setQuery] = createSignal("");
  /** 左ペインで現在展開しているカテゴリ ID（検索クエリが空のときのみ有効）。 */
  const [selected, setSelected] = createSignal<string | null>(null);
  let frame!: HTMLIFrameElement;
  let form!: HTMLElement;

  const fail = (e: unknown) => src.notify(S.game.failed(errorText(e)));
  // コマンドの既定値（liminalia.json の commandDefaults）は ui とは独立したパートとして読み書きする
  const commandDefaults = commandDefaultsModel({ api: src.api, fail, notify: (text) => src.notify(text) });

  window.addEventListener("message", (e: MessageEvent<UiReport>) => {
    if (!fromGame(e, frame.contentWindow) || e.data?.type !== "liminalia:ui-report") return;
    replaced = e.data.replaced;
    const off = new Set(e.data.ignored);
    for (const f of e.data.probed) ignored.set(f, off.has(f));
    // 入力途中のフォームを破棄しないよう、プラグイン差し替え・無効項目の警告バッジだけをリアクティブに更新する
    setMarks({ replaced, ignored: new Map(ignored) });
  });

  // ---- レイアウト編集（プレビュー上のドラッグ操作でメッセージ枠等の位置・サイズや立ち絵の立ち位置を調整） ----

  let layoutOn = false;
  let overlay: LayoutLayer | null = null;
  /** プレビュー上に重ねるレイアウト編集オーバーレイインスタンス（UI コンポーネントから参照）。 */
  const [layer, setLayer] = createSignal<LayoutLayer | null>(null, { ownedWrite: true });
  /** レイアウト編集用に読み込んだ `cast.json` 状態（立ち位置ドラッグ時は即座にメモリ更新し、デバウンスして保存）。 */
  let layoutCast: CastState | null = null;
  /** レイアウト編集プレビューに表示するサンプル立ち絵ペア（`[キャラクター ID, 立ち位置名]`）。 */
  let layoutSprites: [string, string][] = [];
  /** 未保存の立ち位置移動キュー（矢印キーでの連続微調整を1回の保存にまとめる）。 */
  let castMoves: { sprite: LayoutSprite; from: Values; to: Values }[] = [];
  let castTimer: ReturnType<typeof setTimeout> | null = null;
  let castSaving: Promise<void> = Promise.resolve();
  /** シナリオ内の常駐 HUD コマンド行一覧（`@hud-button`・`@hud-text`）。プレビューに表示し、ドラッグ確定時にコマンド引数を書き換える。 */
  let hudLines: HudLine[] = [];
  /** 未保存の常駐 HUD 移動マップ（`"button:<名前>"` → 移動前座標と移動後座標）。 */
  const hudMoves = new Map<string, { kind: LayoutItem["kind"]; name: string; start: Values; next: Values }>();
  let hudTimer: ReturnType<typeof setTimeout> | null = null;
  let hudSaving: Promise<void> = Promise.resolve();
  const hudKey = (item: Pick<LayoutItem, "kind" | "hud">) => `${item.kind === "hudButton" ? "button" : "text"}:${item.hud ?? ""}`;

  /** レイアウト編集対象の日本語・英語表示ラベルを返す（メッセージ枠、キャラクター ID＋立ち位置名など）。 */
  const layoutLabel = (item: LayoutItem) =>
    item.sprite ? S.game.layout.sprite(item.sprite.who, item.sprite.at) : item.kind === "hudButton" ? S.game.layout.hudButton(item.hud ?? "") : item.kind === "hudText" ? S.game.layout.hudText(item.hud ?? "") : (S.game.layout.items[item.kind] ?? item.kind);

  /** 全シナリオから常駐 HUD コマンド行を再検索する（失敗時は空配列）。 */
  async function findHud(): Promise<void> {
    try {
      const r = await src.api.search({ query: "^\\s*@hud-(button|text)\\b", regex: true, caseSensitive: true });
      hudLines = r.files.flatMap((f) => f.lines.flatMap((l) => readHudLine(f.file, l.line, l.text) ?? []));
    } catch {
      // 検索に失敗した場合は常駐 HUD 枠のみ非表示にし、メッセージ枠等のレイアウト編集はそのまま継続する
      hudLines = [];
    }
  }

  /** 常駐 HUD 要素のドラッグ・キー移動ハンドラ（ドラッグ中はプレビューへ即時反映し、確定時にシナリオ行の `x` / `y`・サイズ引数を更新）。 */
  function changeHud(item: LayoutItem, start: Values, next: Values, phase: "draft" | "commit" | "cancel", via: "pointer" | "key"): void {
    const key = hudKey(item);
    overlay?.post({ type: "liminalia:layout-draft", hud: { [key]: phase === "cancel" ? start : next } });
    const selectedItem = overlay?.selectedItem;
    if (phase !== "commit") {
      if (selectedItem?.id === item.id) setLayoutPick({ item: selectedItem, values: phase === "draft" ? next : start });
      return;
    }
    const was = hudMoves.get(key);
    hudMoves.set(key, { kind: item.kind, name: item.hud ?? "", start: was?.start ?? start, next });
    if (selectedItem?.id === item.id) setLayoutPick({ item: selectedItem });
    if (hudTimer) clearTimeout(hudTimer);
    hudTimer = setTimeout(() => void flushHud(), via === "pointer" ? 0 : 300);
  }

  /** 未保存の常駐 HUD 移動をシナリオファイルへ書き込む（同名かつ同一座標にあるコマンド行を一括更新）。 */
  function flushHud(): Promise<void> {
    if (hudTimer) clearTimeout(hudTimer);
    hudTimer = null;
    const moves = [...hudMoves.values()];
    hudMoves.clear();
    if (moves.length === 0) return hudSaving;
    hudSaving = hudSaving.then(async () => {
      const specs = new Map((src.commands?.() ?? []).map((c) => [c.name, c]));
      const edits = new Map<string, LineEdit[]>();
      for (const m of moves) {
        for (const { line, args } of hudEdits(hudLines, m.kind, m.name, m.start, m.next)) {
          const spec = specs.get(`hud-${line.kind}`);
          if (!spec) continue;
          const list = edits.get(line.file) ?? [];
          list.push({ from: line.line, to: line.line, expect: line.text, text: rewriteCommandLine(line.text, spec, args) });
          edits.set(line.file, list);
        }
      }
      if (!src.writer || edits.size === 0) {
        src.notify(S.game.layout.hudFailed);
      } else {
        try {
          const r = await src.writer.apply(edits);
          if (r.failed.length > 0) src.notify(S.game.layout.hudFailed);
        } catch (e) {
          src.notify(S.game.failed(errorText(e)));
        }
      }
      await findHud();
      // 書き込みに失敗した場合も、プレビュー表示を現在のシナリオ上の座標へ戻して整合させる
      overlay?.post({ type: "liminalia:layout-draft", hud: hudPlaces() });
      overlay?.refresh();
    });
    return hudSaving;
  }

  /** シナリオ上に記述されている常駐 HUD の現在の位置・サイズ一覧を返す（プレビュー再同期用）。 */
  function hudPlaces(): Record<string, Partial<Values>> {
    const out: Record<string, Partial<Values>> = {};
    for (const l of hudLines) {
      const key = `${l.kind}:${l.name}`;
      if (out[key]) continue;
      out[key] = { x: l.x ?? 0, y: l.y ?? 0, ...(l.width !== undefined ? { width: l.width } : {}), ...(l.height !== undefined ? { height: l.height } : {}) };
    }
    return out;
  }

  /** レイアウト編集プレビューに表示するサンプル立ち絵を先頭キャストから最大3名選ぶ（2名なら左右、1名なら中央）。 */
  function pickSprites(cast: Cast): [string, string][] {
    const who = Object.keys(cast).filter((w) => {
      const entry = cast[w]!;
      const set = entry.appearances?.[appearanceKey(entry)];
      return !!set && baseVariant(set) !== null;
    });
    const slots = who.length >= 3 ? ["left", "center", "right"] : who.length === 2 ? ["left", "right"] : ["center"];
    return who.slice(0, slots.length).map((w, i): [string, string] => [w, slots[i]!]);
  }

  const layoutHost: LayoutOverlayHost = {
    values: (item) =>
      item.sprite
        ? spriteValues(layoutCast?.file.cast ?? null, item.sprite, item.values)
        : item.hud !== undefined
          ? (hudMoves.get(hudKey(item))?.next ?? hudValues(hudLines, item.kind, item.hud, item.values))
          : currentValues(item, ui),
    label: layoutLabel,
    selected: (item) => {
      setLayoutPick({ item });
      markLinkedFields(item);
    },
    refreshed: (item) => setLayoutPick({ item }),
    change: (item, start, next, phase, via) => {
      if (item.sprite) return void changeSprite(item.sprite, start, next, phase, via);
      if (item.hud !== undefined) return void changeHud(item, start, next, phase, via);
      if (!ui) return;
      if (phase === "draft") {
        const draft = writeUi(ui, item.kind, start, next);
        overlay?.post({ type: "liminalia:layout-draft", ui: draft });
        syncLayoutFields(item, next, draft);
        return;
      }
      if (phase === "cancel") {
        overlay?.post({ type: "liminalia:layout-draft", ui });
        syncLayoutFields(item, start, ui);
        return;
      }
      ui = writeUi(ui, item.kind, start, next);
      overlay?.post({ type: "liminalia:layout-draft", ui });
      overlay?.probe();
      syncLayoutFields(item, next, ui);
      // マウスドラッグはボタンを離した時点で即保存し、キーボード微調整は連続入力をデバウンスして1操作にまとめる
      if (via === "pointer") {
        if (saveTimer) clearTimeout(saveTimer);
        void save();
      } else scheduleSave();
    },
  };

  /** 立ち絵の立ち位置ドラッグ・キー移動ハンドラ（ドラッグ中はプレビュー上で移動表示し、確定時に `cast.json` の立ち位置定義を更新）。 */
  function changeSprite(sprite: LayoutSprite, start: Values, next: Values, phase: "draft" | "commit" | "cancel", via: "pointer" | "key"): void {
    if (phase !== "commit") {
      const sprites = phase === "draft" ? { [sprite.who]: { dx: (next.x ?? 0) - (start.x ?? 0), dy: (next.y ?? 0) - (start.y ?? 0) } } : {};
      overlay?.post({ type: "liminalia:layout-draft", sprites });
      const selectedItem = overlay?.selectedItem;
      if (selectedItem?.sprite?.who === sprite.who) setLayoutPick({ item: selectedItem, values: phase === "draft" ? next : start });
      return;
    }
    if (layoutCast) moveSprite(layoutCast.file.cast, sprite, start, next, workScreen());
    const last = castMoves.at(-1);
    if (last && last.sprite.who === sprite.who && last.sprite.appearance === sprite.appearance && last.sprite.variant === sprite.variant && last.sprite.at === sprite.at) last.to = next;
    else castMoves.push({ sprite, from: start, to: next });
    const selectedItem = overlay?.selectedItem;
    if (selectedItem?.sprite?.who === sprite.who) setLayoutPick({ item: selectedItem });
    if (castTimer) clearTimeout(castTimer);
    castTimer = setTimeout(() => void flushCast(), via === "pointer" ? 0 : 300);
  }

  /** 未保存の立ち位置変更を最新の `cast.json` に適用して保存し、⌘Z 履歴へ記録する。 */
  function flushCast(): Promise<void> {
    if (castTimer) clearTimeout(castTimer);
    castTimer = null;
    const moves = castMoves;
    castMoves = [];
    if (moves.length === 0) return castSaving;
    castSaving = castSaving.then(async () => {
      try {
        for (let tries = 0; tries < 2; tries++) {
          const state = await fetchCastState();
          const next = structuredClone(state.file);
          let changed = false;
          for (const m of moves) changed = moveSprite(next.cast, m.sprite, m.from, m.to, state.project.screen) || changed;
          if (!changed) return;
          const r = await postCast(next, state.version);
          if (r.status === 409 && tries === 0) continue;
          if (r.error || r.status !== 200) throw new Error(r.error ?? S.cast.conflict);
          const after = await fetchCastState();
          src.recordUndo?.([{ file: CAST_PART, before: castPartText(state.file), after: castPartText(after.file), depth: null }]);
          // 保存リクエスト中に追加で発生した移動があれば、再取得した最新キャスト状態にも適用する
          layoutCast = after;
          for (const m of castMoves) moveSprite(after.file.cast, m.sprite, m.from, m.to, after.project.screen);
          src.castChanged?.();
          return;
        }
      } catch (e) {
        src.notify(S.game.layout.castFailed(errorText(e)));
        overlay?.post({ type: "liminalia:layout-draft", sprites: {} });
        // 再取得に失敗した場合は直前のキャスト状態を維持する（エラー通知は上で表示済み）
        layoutCast = await fetchCastState().catch(() => layoutCast);
        overlay?.refresh();
      }
    });
    return castSaving;
  }

  /** レイアウト編集モードの開始・終了を切り替える（プレビューを立ち絵・レイアウト通信有効モードで再読み込みする）。 */
  async function setLayout(on: boolean): Promise<void> {
    if (on === layoutOn) return;
    layoutOn = on;
    setBar((s) => {
      s.layoutOn = on;
    });
    if (on) {
      // cast.json の取得に失敗した場合は立ち絵枠のみ省略し、UI 枠の編集は続行する
      layoutCast = await fetchCastState().catch(() => null);
      if (!layoutOn) return;
      layoutSprites = pickSprites(layoutCast?.file.cast ?? {});
      await findHud();
      // プレビュー iframe の直後にレイアウト編集オーバーレイ層をマウントする
      overlay = layoutLayer(frame, layoutHost);
      setLayer(overlay);
      setLayoutPick({ item: null });
    } else {
      await flushCast();
      await flushHud();
      overlay?.destroy();
      overlay = null;
      setLayer(null);
      setLayoutPick({ item: null });
      markLinkedFields(null);
    }
    // 開始時は本文または選択肢プレビューへ切り替え、終了時は現在のプレビューを通常モードで開き直す
    showPreview(on && preview !== "page" && preview !== "choice" ? "page" : preview);
  }

  /** 座標・サイズ数値欄の確定ハンドラ（フォーム再構築による DOM 取り外し時の `change` と競合しないよう microtask で適用する）。 */
  function layoutInput(item: LayoutItem, key: string, value: string, input: HTMLInputElement): void {
    queueMicrotask(() => {
      const n = Number(value);
      const now = overlay?.items.find((i) => i.id === item.id) ?? item;
      const start = layoutHost.values(now);
      if (value.trim() === "" || !Number.isFinite(n) || Math.round(n) === start[key]) {
        input.value = String(Math.round(start[key] ?? 0));
        return;
      }
      layoutHost.change(now, start, { ...start, [key]: Math.round(n) }, "commit", "key");
      overlay?.refresh();
    });
  }

  /** 選択中立ち絵で選択可能な立ち位置名一覧を返す（`cast.json` 定義の立ち位置＋現在の立ち位置）。 */
  function spritePositions(item: LayoutItem): string[] | null {
    const sprite = item.sprite;
    if (!sprite) return null;
    const variant = layoutCast?.file.cast[sprite.who]?.appearances?.[sprite.appearance]?.variants[sprite.variant];
    if (!variant) return null;
    const names = positionNames(variant);
    if (!names.includes(sprite.at)) names.push(sprite.at);
    return names;
  }

  /** レイアウト編集対象とする立ち位置を切り替える（すでに別キャラがその立ち位置にいれば入れ替えてプレビューを更新）。 */
  function pickPosition(item: LayoutItem, at: string): void {
    const sprite = item.sprite;
    if (!sprite) return;
    const was = layoutSprites.find(([w]) => w === sprite.who)?.[1] ?? sprite.at;
    layoutSprites = layoutSprites.map(([w, a]): [string, string] => (w === sprite.who ? [w, at] : a === at ? [w, was] : [w, a]));
    void flushCast().then(() => showPreview(preview));
  }

  /** レイアウト編集で選択した要素に対応する左ペインの設定項目をハイライトし、必要に応じて画面内へスクロールする。 */
  function markLinkedFields(item: LayoutItem | null, scroll = true): void {
    const paths = item ? fieldPaths(item.kind) : [];
    setLinked(new Set(paths));
    // 末尾項目 → 先頭項目の順に scrollIntoView し、全項目が収まらなくても先頭項目が確実に見えるようにする
    if (!scroll) return;
    const rows = paths.map((path) => form.querySelector<HTMLElement>(`[data-field="${path}"]`)).filter((row): row is HTMLElement => !!row);
    const section = rows[0]?.closest<HTMLElement>(".game-section");
    if (section?.dataset.section) {
      setSelected(section.dataset.section);
      setQuery("");
    }
    // 自動展開したカテゴリの同期描画を完了させてからスクロールする
    flush();
    for (const row of rows) {
      const details = row.closest("details");
      if (details) details.open = true;
    }
    rows.at(-1)?.scrollIntoView({ block: "nearest" });
    rows[0]?.scrollIntoView({ block: "nearest" });
  }

  /**
   * レイアウト編集で変化した座標・サイズ値を、フォーム全体を再構築せずに左ペインの対応入力欄と上部数値欄へ直接反映する
   * （現在フォーカスして手入力中の欄は上書きしない）。
   */
  function syncLayoutFields(item: LayoutItem, values: Values, next: UiConfig): void {
    const group = uiGroup(item.kind);
    if (group) {
      const written = ((next as Record<string, unknown>)[group] ?? {}) as Record<string, unknown>;
      for (const path of fieldPaths(item.kind)) {
        const input = form.querySelector<HTMLInputElement>(`[data-field="${path}"] input.game-number`);
        const v = written[path.slice(group.length + 1)];
        if (input && document.activeElement !== input) input.value = typeof v === "number" ? String(v) : "";
      }
    }
    const selectedItem = overlay?.selectedItem;
    if (selectedItem?.id === item.id) setLayoutPick({ item: selectedItem, values });
  }

  async function load(): Promise<void> {
    for (;;) {
      // デバウンス待機中の未保存変更があれば先に書き込んでから再読み込みする
      if (saveTimer) {
        clearTimeout(saveTimer);
        await save();
      }
      await pending;
      if (!ui) setAsked(true);
      const seen = edits;
      try {
        const [state, list, listed] = await Promise.all([src.api.uiState(), src.api.assetList(), src.api.uiThemes()]);
        // 読み込み待機中にローカル編集が発生していた場合は、古い取得値で上書きしないよう先に保存してから再取得する
        if (edits !== seen) continue;
        ui = structuredClone(state.ui);
        part = uiPart(state.ui, state.hash);
        themes = listed;
        assets = Object.fromEntries(list.map((f) => [f.kind, f.files.map((x) => x.path)]));
      } catch (e) {
        fail(e);
        return;
      }
      break;
    }
    if (layoutOn) {
      await flushCast();
      await flushHud();
      // 再取得失敗時は直前のキャスト状態を維持する
      layoutCast = await fetchCastState().catch(() => layoutCast);
      await findHud();
    }
    setShown(drawn());
    void commandDefaults.load();
    if (!frame.src) showPreview(preview);
    else if (overlay) {
      // Undo 等で再読み込みした設定値を、保存イベントを待たずに即座にプレビューと編集枠へ反映する
      overlay.post({ type: "liminalia:layout-draft", ui: ui ?? {}, hud: hudPlaces() });
      overlay.refresh();
      overlay.probe();
    }
  }

  function showPreview(p: Preview): void {
    // レイアウト編集は本文・選択肢プレビュー専用のため、他プレビューへ切り替えた場合はレイアウト編集を終了する
    if (layoutOn && p !== "page" && p !== "choice") {
      preview = p;
      return void setLayout(false);
    }
    preview = p;
    // 章扉プレビューはスクリーン単体プレビューモード（?ui-preview=screen）で開く
    const q = new URLSearchParams(p === "chapter" || p === "splash" ? { "ui-preview": "screen", screen: p, still: "1", "sample-lang": studioLanguage() } : { "ui-preview": p, "sample-lang": studioLanguage() });
    if (p === "nvl" && nvlStyle) q.set("nvl-style", nvlStyle);
    if (p === "splash" && splashPart) q.set("splash-part", splashPart);
    const bg = src.sampleBackground();
    if (bg) q.set("bg", bg);
    if (layoutOn) {
      q.set("layout", "1");
      if (layoutSprites.length > 0) q.set("sprites", JSON.stringify(layoutSprites));
      const hud = hudPreviewLines(hudLines);
      if (hud.length > 0) q.set("hud", JSON.stringify(hud));
    }
    overlay?.reset();
    // 同一プレビュー種別の再選択時も強制リロードされるよう iframe.src を再設定する
    frame.src = gameUrl(`/?${q}`);
    setBar((s) => {
      s.tabs = true;
      s.preview = p;
    });
  }

  // ---- 設定値の読み書きヘルパー ----

  /** ネストされたパスに値を設定した新しいオブジェクトを返す（削除によって空になった親オブジェクトも再帰的に除去）。 */
  const setIn = (o: Record<string, unknown>, path: readonly string[], value: unknown): Record<string, unknown> => {
    const [k, ...rest] = path as [string, ...string[]];
    const out = { ...o };
    const next = rest.length === 0 ? value : setIn((o[k] as Record<string, unknown> | undefined) ?? {}, rest, value);
    if (next === undefined || (rest.length > 0 && Object.keys(next as object).length === 0)) delete out[k];
    else out[k] = next;
    return out;
  };

  const put = (path: Path, value: unknown) => {
    if (!ui) return;
    ui = setIn(ui as Record<string, unknown>, path, value) as UiConfig;
    edits++;
    scheduleSave();
    // レイアウト編集中は保存完了を待たずにプレビューと編集枠へ即時反映する。オーバーレイ更新は内部で flush を呼ぶため、
    // 再描画途中の change イベントからリエントラントに描画が走らないよう microtask へ遅延させる
    if (overlay) {
      queueMicrotask(() => {
        if (!overlay || !ui) return;
        overlay.post({ type: "liminalia:layout-draft", ui });
        overlay.refresh();
        overlay.probe();
      });
    }
  };

  function scheduleSave(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void save(), 250);
  }

  async function save(): Promise<void> {
    saveTimer = null;
    if (!ui || !part) return;
    pending = part.save(ui).catch(fail);
    await pending;
    pending = null;
  }

  /** ゲーム UI 設定とコマンド既定値をすべて初期状態へリセットする（1つの操作として記録し、通知の「元に戻す」および ⌘Z で復元可能）。 */
  async function resetAll(): Promise<void> {
    if (!(await askConfirm(S.game.resetConfirm))) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    await pending;
    ui = {};
    setShown(drawn());
    await src.api.undoGroup("game", S.game.resetDone, async () => {
      await save();
      await commandDefaults.reset();
    });
  }

  // ---- プレビュー連動とテーマ適用 ----

  /** 設定項目にフォーカスが当たった際、対応する画面プレビューへ自動で切り替える（名前付き NVL スタイル行ならそのスタイルを表示）。 */
  function sectionFocused(p: Preview, target: EventTarget | null): void {
    if (layoutOn && p !== "page" && p !== "choice") return;
    const style = p === "nvl" ? nvlStyleAt(target) : nvlStyle;
    const part = p === "splash" ? splashPartAt(target) : splashPart;
    if (preview === p && style === nvlStyle && part === splashPart) return;
    nvlStyle = style;
    splashPart = part;
    showPreview(p);
  }

  /** イベント発火元が名前付き NVL スタイル行の内部であればそのスタイル名を返す（それ以外は空文字）。 */
  function nvlStyleAt(target: EventTarget | null): string {
    const row = target instanceof Element ? target.closest('[data-field="nvlStyles"] .game-list-row') : null;
    const name = row?.querySelector<HTMLInputElement>(".game-sub-field input")?.value.trim() ?? "";
    return /^[\p{L}\p{N}_-]+$/u.test(name) ? name : "";
  }

  /** イベント発火元が注意書き項目内なら `"notice"`、ロゴ一覧内なら `""` を返す。 */
  function splashPartAt(target: EventTarget | null): string {
    const field = target instanceof Element ? target.closest<HTMLElement>("[data-field]")?.dataset.field : undefined;
    if (field?.startsWith("splash.notice")) return "notice";
    if (field === "splash.logos") return "";
    return splashPart;
  }

  /**
   * UI テーマ選択ダイアログ（`game-view/theme.tsx`）を開く。テーマカードを選択して「適用」で反映し、一覧は `shown` の更新に追従する。
   */
  function openThemes(): void {
    const current = currentTheme(shown()?.ui.system as Record<string, unknown> | undefined);
    const tab: ThemeTab = themes.find((theme) => theme.id === current)?.local ? "original" : "preset";
    void openDialog<void>(
      (_answer, cancel) => (
        <ThemeDialog
          themes={shown()?.themes ?? themes}
          current={currentTheme(shown()?.ui.system as Record<string, unknown> | undefined)}
          tab={tab}
          tools={themeTools}
          apply={async (theme) => {
            if (!(await pickTheme(theme, themeName(theme)))) return false;
            cancel();
            setShown(drawn());
            return true;
          }}
          close={cancel}
        />
      ),
      { fallback: undefined },
    );
  }

  /** カスタムテーマの保存・削除ツール（`theme-save.tsx`）。サーバー側がディスク上の `ui` を読むため、保存前に未保存変更をフラッシュする。 */
  const themeTools: ThemeTools = {
    api: src.api,
    notify: (text: string, action?: { label: string; run: () => void }) => {
      if (action) document.querySelector<HTMLDialogElement>(".game-theme-dialog[open]")?.close();
      src.notify(text, action);
    },
    fail,
    flush: async () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        await save();
      }
      await pending;
    },
    reload: () => load(),
  };

  async function pickTheme(theme: UiThemePreset, name: string): Promise<boolean> {
    if (!ui) return false;
    // 既存プリセットから未編集のままなら即切り替え、手動カスタマイズがある場合は上書き確認ダイアログを出す
    const was = themes.find((t) => t.id === ui!.system?.preset);
    const edited = was ? JSON.stringify(sorted(applyUiTheme(ui, was, themes) as Record<string, unknown>)) !== JSON.stringify(sorted(ui as Record<string, unknown>)) : hasLook(ui);
    if (edited && !(await askConfirm(S.game.themeConfirm(name)))) return false;
    // テーマ画像のプロジェクトへのコピーを伴うため、適用処理は開発サーバー API で実行する
    await themeTools.flush();
    try {
      // 適用前の設定へは通知トーストの「元に戻す」および ⌘Z で巻き戻せる。
      // コピーされたテーマ画像やごみ箱へ退避した旧テーマ画像も、開発サーバー側のファイル操作履歴を通じて ui 設定と一緒に復元する
      await src.api.undoGroup("game", S.game.themeApplied(name), () => src.api.applyTheme(theme.id), []);
      // テーマ適用後の最新 ui とハッシュを再取得してフォームに反映する
      const state = await src.api.uiState();
      ui = structuredClone(state.ui);
      part = uiPart(state.ui, state.hash);
    } catch (e: unknown) {
      fail(e);
      return false;
    }
    // テーマの配色・形状が確認しやすいメニュー画面プレビューへ切り替える
    if (preview === "page" || preview === "choice") showPreview("menu");
    return true;
  }

  /** 上部バーの座標数値欄に表示するレイアウト選択状態（選択要素・現在値・画面外はみ出し判定）。 */
  const layout = createMemo<LayoutSelection>(() => {
    const pick = layoutPick();
    if (!pick.item) return { on: layoutOn, item: null, values: {}, outside: false };
    const values = pick.values ?? layoutHost.values(pick.item);
    return { on: layoutOn, item: pick.item, values, outside: !!overlay?.outside(pick.item, values) };
  });

  const controller: GameController = {
    shown,
    loading,
    marks,
    linked,
    bar,
    layout,
    liveUi: () => ui,
    put,
    render: () => setShown(drawn()),
    flagOf: (id) => {
      const m = marks();
      const owners = [...new Set((SECTION_SCREENS[id] ?? []).flatMap((k) => (m.replaced[k] ? [m.replaced[k]!] : [])))];
      return owners.length > 0 ? owners.join(S.listSep) : null;
    },
    sectionFocused,
    showPreview,
    toggleLayout: () => void setLayout(!layoutOn),
    layoutInput,
    layoutLabel,
    spritePositions,
    pickPosition,
    openThemes: () => openThemes(),
    resetAll: () => void resetAll(),
    history: src.history ? () => src.history?.() : null,
    openScreens: src.openScreens ? () => src.openScreens?.() : null,
    commandDefaults,
    frame: (f) => {
      frame = f;
    },
    layer,
    form: (f) => {
      form = f;
    },
  };
  const search: GameSearch = {
    query,
    selected,
    toggle: (id) => {
      setQuery("");
      setSelected((now) => (now === id ? null : id));
    },
  };
  const page = (
    <GameContext value={controller}>
      <GameSearchContext value={search}>
        <GameView query={query()} setQuery={setQuery} />
      </GameSearchContext>
    </GameContext>
  );

  /** この画面が現在表示中か（外部変更監視は表示中のみ即時リロードする）。 */
  let visible = false;
  // liminalia.json が外部（別アプリ・AI・別ウィンドウ）で変更されたら、未保存分をフラッシュしてから再読み込みする。
  // 万一古いベースから保存しても part-sync.ts の3方向マージで外部変更と統合される
  followChanges(ctx, el, () => visible, () => void load());

  ctx.handle({
    show: () => {
      visible = true;
      void load();
    },
    hide: () => {
      visible = false;
    },
    flush: async () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        await save();
      }
      await pending;
      // レイアウト編集で移動したままデバウンス待機中の立ち位置と常駐 HUD 変更をフラッシュする
      await flushCast();
      await flushHud();
    },
    refresh: () => load(),
  });
  return page;
}

/** ゲーム設定画面のメインビュー（左: 設定検索とカテゴリ別フォーム、右: プレビュー切替・レイアウト編集ツールバー・ライブプレビュー）。 */
function GameView(props: { query: string; setQuery(q: string): void }) {
  const game = useContext(GameContext);
  return (
    <>
      <GameLeft sections={SECTIONS} query={props.query} setQuery={props.setQuery} />
      <div class="game-right">
        <div class="game-bar">
          <div class="segmented" role="group">
            <For each={game.bar().tabs ? PREVIEWS : []}>
              {(x) => (
                <button type="button" class="seg" aria-pressed={game.bar().preview === x ? "true" : "false"} onClick={() => game.showPreview(x)}>
                  {S.game.previews[x]!}
                </button>
              )}
            </For>
          </div>
          {/* 上段にプレビュー画面切替タブ、下段にレイアウト編集トグル・座標数値欄・変更履歴ボタンを常設し、レイアウト編集の開始や要素選択でプレビュー領域の高さが変動しないようにする */}
          <div class="game-tools">
            <button type="button" class="ghost toggle game-layout-toggle" aria-pressed={game.bar().layoutOn ? "true" : "false"} onClick={() => game.toggleLayout()}>
              {S.game.layout.toggle}
            </button>
            <LayoutFields />
            <Show when={game.history}>
              {(open) => (
                <button type="button" class="ghost view-history" title={S.history.openTitle} onClick={() => open()()}>
                  {S.history.open}
                </button>
              )}
            </Show>
          </div>
        </div>
        <div class={["game-stage", { "is-layout": game.bar().layoutOn }]}>
          <iframe class="game-frame" title={S.gameView} ref={(f) => game.frame(f)} />
          <Show when={game.layer()} keyed>
            {(l) => <LayoutLayerView layer={l} />}
          </Show>
        </div>
      </div>
    </>
  );
}
