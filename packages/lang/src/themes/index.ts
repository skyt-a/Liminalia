import { isPortrait, type ScreenSize } from "../screen.ts";
import type { UiConfig, UiSystem, UiSystemImages, UiText, UiTitle } from "../ui.ts";
import { chatTheme } from "./chat.ts";
import { defaultTheme } from "./default.ts";
import { futureTheme } from "./future.ts";
import { mansionTheme } from "./mansion.ts";
import { nightTheme } from "./night.ts";
import { pastelTheme } from "./pastel.ts";
import { schoolTheme } from "./school.ts";
import { terminalTheme } from "./terminal.ts";
import { washiTheme } from "./washi.ts";

/**
 * ゲーム全体の UI テーマプリセット（本文、メッセージウィンドウ、名前欄、クリック待ちグリフ、選択肢、システム画面、エンディング画面、章タイトル、メニューバー）。
 * 実体は liminalia.json の `ui` 設定のサブセットであり、Studio の「ゲームの設定」で選択するとその設定値が `ui` に展開されて保存される
 * （ランタイムはテーマ名を参照せず展開後の `ui` 値のみで描画するため、適用後も個別の色や画像を自由に調整できる）。
 */
export interface UiThemePreset {
  /** `ui.system.preset` に記録されるテーマ識別子。 */
  id: string;
  name: string;
  nameEn: string;
  /** `ui` に書き込む設定値（`preset` プロパティはテーマ適用時に付与される）。 */
  ui: UiThemeValues;
  /** プロジェクトの `assets/images/themes/<id>/` にコピーする同梱画像アセット（ファイル名 → SVG 等の内容）。 */
  assets?: Readonly<Record<string, string>>;
  /** プロジェクトローカルのカスタムテーマ（`themes/<id>/theme.json`）かどうか。 */
  local?: boolean;
  /** 対応する画面向き（`"portrait"` は縦画面プロジェクト専用。未指定時は縦横どちらのプロジェクトでも選択可能）。 */
  orientation?: "portrait";
}

/** 指定の画面解像度（縦横向き）にこのテーマを適用可能かを判定する（縦画面専用テーマは横画面プロジェクトでは不可）。 */
export function themeFitsScreen(theme: Pick<UiThemePreset, "orientation">, screen: ScreenSize): boolean {
  return theme.orientation !== "portrait" || isPortrait(screen);
}

/** プロジェクトの画面向きで利用可能なテーマを抽出し、Studio での表示順（縦画面では縦画面専用テーマを先頭グループ）に分類する。 */
export function themesForScreen<T extends Pick<UiThemePreset, "orientation">>(themes: readonly T[], screen: ScreenSize): { portrait: T[]; other: T[] } {
  const usable = themes.filter((t) => themeFitsScreen(t, screen));
  return { portrait: usable.filter((t) => t.orientation === "portrait"), other: usable.filter((t) => t.orientation !== "portrait") };
}

/** UI テーマが管理・上書きする `ui` 設定プロパティの型。 */
export type UiThemeValues = Pick<UiConfig, "fonts" | "text" | "message" | "name" | "glyph" | "choice" | "chat" | "ending" | "chapter" | "menuBar"> & {
  system?: Omit<UiSystem, "preset">;
  title?: Pick<UiTitle, "menu">;
};

export const UI_THEMES: readonly UiThemePreset[] = [defaultTheme, washiTheme, nightTheme, pastelTheme, terminalTheme, mansionTheme, futureTheme, schoolTheme, chatTheme];

/** テーマ変更時も維持する本文設定キー（組版・ルビ・括弧処理など、配色デザインではなく可読性・表記ルールに関わる項目）。 */
const KEEP_TEXT = ["rubySize", "paragraphGap", "rubyGap", "lineChars", "lineBreak", "hangingPunctuation", "emphasis", "quotes"] as const;
/** テーマ変更時も維持するメッセージウィンドウ設定キー（スクロールや縦書きの挙動）。 */
const KEEP_MESSAGE = ["scroll", "vertical"] as const;
/** テーマ変更時も維持するメニューバー設定キー（表示項目と配置座標・表示制御）。 */
const KEEP_MENU_BAR = ["items", "position", "x", "y", "touchButton", "hideWithWindow"] as const;
/** テーマ変更時も維持するチャット画面設定キー（主人公話者名やヘッダータイトルなどプロジェクト固有の設定）。 */
const KEEP_CHAT = ["me", "title"] as const;

function picked<T extends object>(from: T | undefined, keys: readonly (keyof T)[]): Partial<T> {
  const out: Partial<T> = {};
  for (const k of keys) if (from?.[k] !== undefined) out[k] = from[k];
  return out;
}

function omitted<T extends object>(from: T | undefined, keys: readonly (keyof T)[]): Partial<T> {
  const out: Partial<T> = { ...from };
  for (const k of keys) delete out[k];
  return out;
}

/** オブジェクトが空でない場合のみ指定キーのプロパティとして包み、空なら空オブジェクトを返す（`ui` に空オブジェクトを残さないため）。 */
function group<K extends string, V extends object>(key: K, value: V): { [P in K]?: V } {
  return (Object.keys(value).length > 0 ? { [key]: value } : {}) as { [P in K]?: V };
}

/**
 * プロジェクト側で独自に設定したシステム画像のみを抽出して残す（直前のテーマ由来の画像は引き継がない）。
 * `assets/images/themes/` 配下はテーマ適用時にコピーされた素材のため、現在選択中のテーマ名にかかわらず独自設定とはみなさない。
 * 9 スライス値（`*Slice`）は対応する画像を残す場合のみ保持する。
 */
function ownImages(images: UiSystemImages | undefined, previous: UiSystemImages | undefined): UiSystemImages | undefined {
  if (!images) return undefined;
  const own: UiSystemImages = {};
  for (const k of ["screen", "button", "buttonHover", "frame", "sliderThumb"] as const) {
    const file = images[k];
    if (file !== undefined && !file.startsWith("themes/") && file !== previous?.[k]) own[k] = file;
  }
  if ((own.button || own.buttonHover) && images.buttonSlice !== undefined) own.buttonSlice = images.buttonSlice;
  if (own.frame && images.frameSlice !== undefined) own.frameSlice = images.frameSlice;
  return Object.keys(own).length > 0 ? own : undefined;
}

/**
 * `ui` 設定をテーマが管理する外観項目（look）と、テーマ変更時も維持する項目（keep）に分離する。
 * テーマの対象範囲の定義をここに一元化し、テーマ適用（applyUiTheme）と現在の外観からのテーマ抽出（uiThemeValues）の双方で共用する。
 */
function splitUi(ui: UiConfig) {
  const { fonts, text, message, name, glyph, choice, chat, ending, chapter, menuBar, title, system, ...rest } = ui;
  const { menu, ...titleRest } = title ?? {};
  const { preset: _preset, ...systemLook } = system ?? {};
  const look: UiThemeValues = {
    ...(fonts ? { fonts } : {}),
    ...group("text", omitted(text, KEEP_TEXT)),
    ...group("message", omitted(message, KEEP_MESSAGE)),
    ...group("name", name ?? {}),
    ...group("glyph", glyph ?? {}),
    ...group("choice", choice ?? {}),
    ...group("chat", omitted(chat, KEEP_CHAT)),
    ...group("ending", ending ?? {}),
    ...group("chapter", chapter ?? {}),
    ...group("system", systemLook),
    ...(menu !== undefined ? { title: { menu } } : {}),
    ...group("menuBar", omitted(menuBar, KEEP_MENU_BAR)),
  };
  const keep = { rest, text: picked(text, KEEP_TEXT), message: picked(message, KEEP_MESSAGE), menuBar: picked(menuBar, KEEP_MENU_BAR), chat: picked(chat, KEEP_CHAT), title: titleRest };
  return { look, keep };
}

/** 現在の `ui` 設定からテーマ保存用の外観項目のみをディープコピーして取り出す（操作設定やプロジェクト固有値、`preset` 名は除外）。 */
export function uiThemeValues(ui: UiConfig): UiThemeValues {
  return structuredClone(splitUi(ui).look);
}

/**
 * UI テーマを適用した新しい `UiConfig` を返す。テーマが管理する外観項目を置き換え、`ui.system.preset` にテーマ ID を記録する。
 * キー割り当て等の操作設定、タイトル画面の背景・BGM、本文の組版設定は維持する。フォントとシステム画像は新テーマ側で指定がない場合に限り
 * プロジェクト独自の設定値を引き継ぐ（直前のテーマが設定していたフォント・画像は引き継がない）。
 * themes には直前のテーマを特定するためのテーマ一覧を渡す（ローカルテーマを含む場合はそれも合わせた一覧を渡す）。
 */
export function applyUiTheme(ui: UiConfig, theme: UiThemePreset, themes: readonly UiThemePreset[] = UI_THEMES): UiConfig {
  const v = structuredClone(theme.ui);
  const before = ui.system ?? {};
  const previous = themes.find((t) => t.id === before.preset)?.ui;
  const system: UiSystem = { preset: theme.id, ...v.system };
  if (system.font === undefined && before.font !== undefined && before.font !== previous?.system?.font) system.font = before.font;
  if (system.images === undefined) {
    const images = ownImages(before.images, previous?.system?.images);
    if (images) system.images = structuredClone(images);
  }

  const { keep } = splitUi(ui);
  const text: UiText = { ...keep.text, ...v.text };
  if (v.text?.font === undefined) {
    if (ui.text?.font !== undefined && ui.text.font !== previous?.text?.font) text.font = ui.text.font;
    if (ui.text?.fontFile !== undefined && ui.text.fontFile !== previous?.text?.fontFile) text.fontFile = ui.text.fontFile;
  }

  const title = { ...keep.title, ...v.title };
  return {
    ...keep.rest,
    ...(v.fonts ? { fonts: v.fonts } : ui.fonts ? { fonts: ui.fonts } : {}),
    ...group("text", text),
    ...group("message", { ...keep.message, ...v.message }),
    ...group("name", v.name ?? {}),
    ...group("glyph", v.glyph ?? {}),
    ...group("choice", v.choice ?? {}),
    ...group("chat", { ...keep.chat, ...v.chat }),
    ...group("ending", v.ending ?? {}),
    ...group("chapter", v.chapter ?? {}),
    system,
    ...group("title", title),
    ...group("menuBar", { ...keep.menuBar, ...v.menuBar }),
  };
}

/** Studio のテーマ選択カードに描画するプレビュー配色（未指定項目は `system/default.css` のデフォルト値で補完）。 */
export interface UiThemeLook {
  preset?: string;
  titleBg: string;
  screenBg: string;
  fg: string;
  accent: string;
  controlBg: string;
  border: string;
  radius: number;
  font: string;
  /** メッセージウィンドウおよび選択肢のプレビュー配色。 */
  messageBg: string;
  messageFg: string;
  messageBorder: string;
  messageRadius: number;
  borderless?: boolean;
  backdrop?: string;
  choiceBg: string;
  choiceBorder: string;
  choiceRadius: number;
  choiceAlign: "left" | "center" | "right";
  name: string;
  nameFg: string;
  /** チャットバブル形式（`ui.chat.dialogue` 有効時）のプレビュー配色。 */
  chat?: { bg: string; head: string; other: string; otherFg: string; me: string; meFg: string; radius: number };
}

/** `system/default.css` の `:root`（ダークテーマ）および `.lm-theme-light`（ライトテーマ）に対応する基準配色。 */
const DARK = {
  titleBg: "radial-gradient(ellipse 90% 75% at 50% 26%, #1f2847 0%, #101526 54%, #070911 100%)",
  screenBg: "rgba(11, 14, 24, 0.86)",
  fg: "#f0eff5",
  accent: "#9ab4ff",
  controlBg: "rgba(255, 255, 255, 0.055)",
  border: "rgba(206, 220, 255, 0.18)",
  radius: 10,
  messageRadius: 16,
  font: "sans-serif",
};
const LIGHT = {
  ...DARK,
  titleBg: "radial-gradient(ellipse 90% 75% at 50% 26%, #ffffff 0%, #edf0f8 62%, #dfe5f2 100%)",
  screenBg: "rgba(247, 248, 252, 0.9)",
  fg: "#202430",
  accent: "#4a66c4",
  controlBg: "rgba(24, 32, 56, 0.045)",
  border: "rgba(28, 38, 68, 0.16)",
};

/** `ui.system` とテーマ設定値からプレビュー配色を算出する（Studio のテーマカード描画および選択中テーマの一致判定で使用）。 */
export function uiThemeLook(system: UiSystem | undefined, values?: UiThemeValues, id?: string): UiThemeLook {
  const preset = id ?? system?.preset;
  const base = system?.theme === "light" ? LIGHT : DARK;
  const screenBg = system?.screenBg ?? base.screenBg;
  const border = system?.border ?? base.border;
  const fg = system?.fg ?? base.fg;
  const visible = (c: string | undefined) => (c === undefined || c === "none" ? undefined : c);
  const borderless = values?.message?.borderColor === "none" && (values.message.background === "transparent" || values.message.background === "none");
  const imageFrameBg =
    preset === "school" ? "#ffffff" : preset === "mansion" ? "rgba(42, 11, 18, 0.96)" : preset === "future" ? "rgba(5, 22, 42, 0.94)" : undefined;
  const imageNameBg =
    preset === "school" ? "#ffd95e" : preset === "mansion" ? "#4c121e" : preset === "future" ? "#0a3858" : undefined;
  return {
    ...(preset ? { preset } : {}),
    titleBg: system?.titleBg ?? base.titleBg,
    screenBg,
    fg,
    accent: system?.accent ?? base.accent,
    controlBg: system?.controlBg ?? base.controlBg,
    border,
    radius: system?.radius ?? base.radius,
    font: system?.font ?? base.font,
    messageBg: values?.message?.background ?? imageFrameBg ?? screenBg,
    messageFg: values?.text?.color ?? fg,
    messageBorder: borderless ? "transparent" : (visible(values?.message?.borderColor) ?? border),
    messageRadius: values?.message?.radius ?? (values?.message?.image ? (preset === "school" ? 6 : 0) : undefined) ?? system?.radius ?? base.messageRadius,
    ...(borderless ? { borderless: true } : {}),
    ...(values?.message?.backdrop ? { backdrop: values.message.backdrop } : {}),
    choiceBg: values?.choice?.background ?? imageFrameBg ?? system?.controlBg ?? base.controlBg,
    choiceBorder: visible(values?.choice?.borderColor) ?? border,
    choiceRadius: values?.choice?.radius ?? (values?.choice?.image ? (preset === "school" ? 6 : 0) : system?.radius ?? base.radius),
    choiceAlign: values?.choice?.align ?? "center",
    name: borderless ? "transparent" : (values?.name?.background ?? imageNameBg ?? system?.accent ?? base.accent),
    nameFg: values?.name?.color ?? fg,
    ...(values?.chat?.dialogue
      ? {
          chat: {
            bg: values.chat.background ?? "#e9edf2",
            head: values.chat.headBackground ?? "#f7f8fa",
            other: values.chat.otherBackground ?? "#fff",
            otherFg: values.chat.otherColor ?? values.chat.color ?? "#1c1c1e",
            me: values.chat.meBackground ?? "#2f7cf6",
            meFg: values.chat.meColor ?? "#fff",
            radius: values.chat.radius ?? 16,
          },
        }
      : {}),
  };
}
