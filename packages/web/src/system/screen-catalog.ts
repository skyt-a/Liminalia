/**
 * 標準システム画面のカタログ定義および 4 段階のカスタマイズ手段（1: 文言キー、2: テーマ値、3: CSS、4: 画面差し替えフック）の対応表。
 * docs/screens.md のリファレンス表の生成元であり（packages/web/scripts/screen-catalog.ts）、test/screen-catalog.test.ts で実装コードと突合される
 * （新規画面・文言グループ・テーマ項目・差し替えフックを追加した際にここへ未登録だとテストで検知される）。
 * ランタイムからは参照されず、ビルド後のゲームバンドルには含まれない。
 */

/** カスタマイズ段階の種別名。 */
export type ScreenTier = "texts" | "theme" | "css" | "replace";

/** 日本語・英語の対訳テキスト。 */
export interface Bilingual {
  ja: string;
  en: string;
}

export interface ScreenCatalogEntry {
  /** 画面の識別 ID（system.status.screen や openScreen 名が存在する場合はその名前）。 */
  id: string;
  name: Bilingual;
  /** 実装元パッケージ（"web" は @liminalia/web、"std" は標準コマンドパッケージ @liminalia/std）。 */
  owner: "web" | "std";
  /**
   * 段階 1（文言キー）: プロジェクト側で上書き可能な文言キー（WebPlugin.texts や翻訳ファイルの ui セクション、system/strings.ts の TEXT 階層）。
   * 末尾が ".*" の場合はそのグループ配下の全キーを表す。
   */
  texts: readonly string[];
  /** 段階 2（テーマ値）: liminalia.json および theme.json の ui 配下の設定パス（グループ全体なら "ending"、個別項目なら "system.titleBg"）。 */
  theme: readonly string[];
  /** 段階 3（CSS クラス）: スタイル上書き対象の主要 CSS クラス名一覧。 */
  classes: readonly string[];
  /** 段階 3（画面固有の CSS 変数）: その画面専用の CSS カスタムプロパティ一覧（全画面共通変数は systemVars で示す）。 */
  vars: readonly string[];
  /** システム画面共通の CSS 変数（SYSTEM_SCREEN_VARS）を参照して配色・形状が決まる画面かどうか。 */
  systemVars?: boolean;
  /** 段階 4（画面差し替えフック）: WebPlugin 上の差し替えプロパティパス（"screens.ending"、"title"、"extensions.text.glyph" 等）。 */
  replace: readonly string[];
  /** 画面オープン時に渡される内部画面名一覧（default.ts の openStandard や std の openScreen の name。未登録画面のテスト検出用）。 */
  opens?: readonly string[];
  /** 特定のカスタマイズ段階を提供しない画面における対象外理由の説明。 */
  without?: Partial<Record<Exclude<ScreenTier, "css">, Bilingual>>;
  /**
   * 画面内の構成パーツ定義一覧（Studio の「ゲームの画面」エディタでプレビュー上の要素をクリック選択するために使用）。
   * クリック位置から closest で探索するため、より内側・具体的なセレクタを先に並べること。
   * サンプルデータ充填状態（filled）で開いた際に全パーツが DOM に出現することが studio の test/screen-preview-e2e.test.ts で検証される。
   */
  parts: readonly ScreenPart[];
}

/** 画面パーツの見た目を制御する単一のテーマ設定項目。 */
export interface PartValue {
  /** liminalia.json および theme.json の ui セクション内のプロパティパス（例: "ending.color"、"system.accent"）。 */
  path: string;
  /** 設定値が反映される対応 CSS カスタムプロパティ名（ui-style.ts が出力。インライン style や DOM 構造で直接反映する項目は省略）。 */
  var?: string;
}

/** 画面内の選択可能な単一 UI パーツ定義。 */
export interface ScreenPart {
  name: Bilingual;
  /** パーツを特定する CSS セレクタ（例: ".lm-slot-name"、".choices > button"）。クリック要素から closest() で照合する。 */
  selector: string;
  /** このパーツの見た目を制御するテーマ項目一覧。空配列の場合はテーマ値を持たず、プロジェクト CSS でセレクタを直接上書きする。 */
  values: readonly PartValue[];
}

/** システム画面（メニュー、セーブ、設定など）が共通で参照する CSS カスタムプロパティ一覧（ui.system から生成）。 */
export const SYSTEM_SCREEN_VARS = [
  "--lm-fg",
  "--lm-fg-muted",
  "--lm-accent",
  "--lm-ui-font",
  "--lm-text-font",
  "--lm-screen-bg",
  "--lm-control-bg",
  "--lm-control-hover",
  "--lm-control-active",
  "--lm-border",
  "--lm-border-faint",
  "--lm-radius",
  "--lm-screen-image",
  "--lm-button-image",
  "--lm-frame-image",
] as const;

// ---- 複数画面で共有されるテーマ値および共通 UI パーツ定義 ----

const v = (path: string, cssVar?: string): PartValue => (cssVar ? { path, var: cssVar } : { path });
const part = (selector: string, ja: string, en: string, values: readonly PartValue[]): ScreenPart => ({ name: { ja, en }, selector, values });

const FG = v("system.fg", "--lm-fg");
/** 補助テキスト色（ui.system.fg から派生生成）。 */
const FG_MUTED = v("system.fg", "--lm-fg-muted");
const ACCENT = v("system.accent", "--lm-accent");
const UI_FONT = v("system.font", "--lm-ui-font");
const SCREEN_BG = v("system.screenBg", "--lm-screen-bg");
const SCREEN_IMAGE = v("system.images.screen", "--lm-screen-image");
const CONTROL_BG = v("system.controlBg", "--lm-control-bg");
const BORDER = v("system.border", "--lm-border");
/** 薄い境界線色（ui.system.border から派生生成）。 */
const BORDER_FAINT = v("system.border", "--lm-border-faint");
const RADIUS = v("system.radius", "--lm-radius");
const BUTTON_IMAGE = v("system.images.button", "--lm-button-image");
const FRAME_IMAGE = v("system.images.frame", "--lm-frame-image");

const SCREEN_PART = part(".lm-screen", "画面背景", "Screen background", [SCREEN_BG, SCREEN_IMAGE, FG, UI_FONT]);
const HEADING_PART = part(".lm-screen-title", "見出し", "Heading", [FG]);
const BUTTON_PART = part(".lm-button", "ボタン", "Buttons", [CONTROL_BG, BORDER, RADIUS, ACCENT, BUTTON_IMAGE, UI_FONT]);
const TAB_PART = part(".lm-tab", "タブ", "Tabs", [CONTROL_BG, BORDER, RADIUS, ACCENT, BUTTON_IMAGE]);

/** 特定の単一画面に属さない共通文言グループ（閉じるボタン、アクセシビリティ読み上げ等）。 */
export const SHARED_TEXT_GROUPS: Readonly<Record<string, Bilingual>> = {
  close: { ja: "閉じるボタン（全画面共通）", en: "Close buttons (every screen)" },
  a11y: { ja: "スクリーンリーダー、テキスト読み上げ用の文言", en: "Text handed to screen readers and text-to-speech" },
};

export const SCREEN_CATALOG: readonly ScreenCatalogEntry[] = [
  {
    id: "gate",
    name: { ja: "クリックで開始", en: "Click to start" },
    owner: "web",
    texts: ["gate", "gateTouch"],
    theme: [],
    classes: [".lm-gate"],
    vars: [],
    replace: [],
    parts: [part(".lm-gate", "開始画面", "Click-to-start layer", [])],
    without: {
      theme: { ja: "音声再生の許可を得る初回クリック用の画面で、プロジェクト設定の読み込み前に表示する", en: "A black layer that takes the first press so sound can play; it shows before the game's values are read" },
      replace: { ja: "同じ理由で差し替え不可。起動ロゴと注意書きは splash で差し替える", en: "Not replaceable for the same reason; replace the opening sequence with splash" },
    },
  },
  {
    id: "splash",
    name: { ja: "起動ロゴと注意書き", en: "Startup logos and notice" },
    owner: "web",
    texts: [],
    theme: ["splash"],
    classes: [".lm-splash", ".lm-splash-screen", ".lm-splash-logo-image", ".lm-splash-block", ".lm-splash-label", ".lm-splash-text", ".lm-splash-rule"],
    vars: [],
    replace: ["splash", "endSplash"],
    parts: [
      part(".lm-splash-logo-image", "ロゴ", "Logo", [v("splash.logos")]),
      part(".lm-splash-screen", "スプラッシュ画面", "Splash screen", [v("splash.notice.background"), v("splash.notice.color")]),
    ],
    without: { texts: { ja: "テキストはすべてプロジェクト側で ui.splash に記述する", en: "All text is written by the game in ui.splash" } },
  },
  {
    id: "warning",
    name: { ja: "注意書き", en: "Content warning" },
    owner: "web",
    texts: ["warning.*"],
    theme: ["contentWarning", "system"],
    classes: [".lm-warning", ".lm-warning-panel", ".lm-warning-text", ".lm-warning-buttons"],
    vars: [],
    systemVars: true,
    replace: [],
    parts: [
      part(".lm-warning-text", "注意書き本文", "Warning text", [v("contentWarning.text"), FG, UI_FONT]),
      BUTTON_PART,
      SCREEN_PART,
    ],
    without: { replace: { ja: "同意確認用のため差し替え不可。本文は ui.contentWarning で変更する", en: "Not replaceable because it collects consent; change the text with ui.contentWarning" } },
  },
  {
    id: "title",
    name: { ja: "タイトル", en: "Title" },
    owner: "web",
    texts: ["title.*"],
    theme: ["title.menu", "title.background", "title.logo", "title.showName", "system.titleBg", "system.titleButtonBg", "system.titleShadow"],
    classes: [".lm-title", ".lm-title-name", ".lm-title-logo", ".lm-title-menu", ".lm-title-button"],
    vars: ["--lm-title-bg", "--lm-title-button-bg", "--lm-title-shadow", "--lm-title-align", "--lm-title-direction", "--lm-title-gap", "--lm-title-button-width"],
    systemVars: true,
    replace: ["title", "system"],
    parts: [
      part(".lm-title-name", "作品タイトル", "Game title", [v("system.titleShadow", "--lm-title-shadow"), FG]),
      part(".lm-title-logo", "ロゴ", "Logo", [v("title.logo")]),
      part(".lm-title-button", "タイトルボタン", "Title buttons", [v("system.titleButtonBg", "--lm-title-button-bg"), BORDER, RADIUS, BUTTON_IMAGE, UI_FONT]),
      part(".lm-title-menu", "ボタン配置", "Button layout", [v("title.menu")]),
      part(".lm-title", "タイトル背景", "Title background", [v("title.background"), v("system.titleBg", "--lm-title-bg")]),
    ],
  },
  {
    id: "message",
    name: { ja: "メッセージウィンドウと本文", en: "Message window and text" },
    owner: "web",
    texts: [],
    theme: ["message", "text", "fonts", "face"],
    classes: [".message", ".text", ".ch", ".message-frame"],
    vars: ["--message-bg", "--message-fg", "--message-border", "--message-radius", "--message-image", "--message-padding", "--font", "--text-size", "--text-line", "--text-shadow", "--read-fg", "--lm-reveal-animation", "--lm-reveal-time", "--lm-reveal-easing"],
    replace: ["extensions.text", "extensions.dialogue"],
    parts: [
      part(".text", "本文", "Text", [v("text.font", "--font"), v("text.size", "--text-size"), v("text.color", "--message-fg"), v("text.lineHeight", "--text-line"), v("text.letterSpacing", "--text-letter-spacing"), v("text.shadow", "--text-shadow"), v("text.readColor", "--read-fg")]),
      part(".message", "メッセージウィンドウ", "Message window", [v("message.background", "--message-bg"), v("message.borderColor", "--message-border"), v("message.radius", "--message-radius"), v("message.padding", "--message-padding"), v("message.image", "--message-image")]),
    ],
    without: { texts: { ja: "本文はシナリオから表示するため、固定文言なし", en: "The text comes from the script; the window has no fixed wording" } },
  },
  {
    id: "name",
    name: { ja: "名前欄", en: "Name box" },
    owner: "web",
    texts: [],
    theme: ["name"],
    classes: [".name", ".lm-name-custom"],
    vars: ["--name-fg", "--name-bg", "--name-size", "--name-border", "--name-image", "--name-font", "--name-padding", "--name-rule"],
    replace: ["screens.name"],
    parts: [
      part(".name", "名前欄", "Name box", [v("name.color", "--name-fg"), v("name.size", "--name-size"), v("name.font", "--name-font"), v("name.background", "--name-bg"), v("name.borderColor", "--name-border"), v("name.letterSpacing", "--name-letter-spacing"), v("name.shadow", "--name-shadow"), v("name.image", "--name-image"), v("name.rule", "--name-rule")]),
    ],
    without: { texts: { ja: "話者名はシナリオと cast.json から取得する", en: "Names come from the script and cast.json" } },
  },
  {
    id: "glyph",
    name: { ja: "クリック待ちアイコン", en: "Click-wait icon" },
    owner: "web",
    texts: [],
    theme: ["glyph"],
    classes: [".glyph", ".glyph-shape"],
    vars: ["--glyph-fg", "--glyph-size", "--glyph-gap"],
    replace: ["extensions.text.glyph"],
    parts: [
      part(".glyph", "クリック待ちアイコン", "Click-wait icon", [v("glyph.color", "--glyph-fg"), v("glyph.size", "--glyph-size"), v("glyph.gap", "--glyph-gap"), v("glyph.shape"), v("glyph.text"), v("glyph.image"), v("glyph.motion")]),
    ],
    without: { texts: { ja: "テキスト形式のアイコンは ui.glyph.text で変更する", en: "A text icon is set with ui.glyph.text" } },
  },
  {
    id: "choice",
    name: { ja: "選択肢", en: "Choices" },
    owner: "web",
    texts: ["choice.*"],
    theme: ["choice"],
    classes: [".choices", ".choice-image", ".choice-area", ".choice-timer", ".is-locked", ".is-read", ".lm-choices-custom"],
    vars: ["--choice-width", "--choice-size", "--choice-gap", "--choice-fg", "--choice-bg", "--choice-hover-bg", "--choice-border", "--choice-image", "--choice-radius", "--choice-font"],
    replace: ["screens.choice"],
    parts: [
      part(".choices > button", "選択肢ボタン", "Choice buttons", [v("choice.font", "--choice-font"), v("choice.size", "--choice-size"), v("choice.color", "--choice-fg"), v("choice.background", "--choice-bg"), v("choice.borderColor", "--choice-border"), v("choice.radius", "--choice-radius"), v("choice.letterSpacing", "--choice-letter-spacing"), v("choice.shadow", "--choice-shadow"), v("choice.image", "--choice-image")]),
      part(".choices", "選択肢リスト", "Choice list", [v("choice.width", "--choice-width"), v("choice.gap", "--choice-gap"), v("choice.y", "--choice-y")]),
    ],
  },
  {
    id: "menuBar",
    name: { ja: "クイックメニュー", en: "Quick menu" },
    owner: "web",
    texts: ["menu.*"],
    theme: ["menuBar"],
    classes: [".lm-menubar"],
    vars: ["--lm-bar-fg", "--lm-bar-shadow", "--lm-bar-image", "--lm-bar-active-image"],
    replace: ["screens.menuBar"],
    parts: [part(".lm-menubar", "クイックメニュー", "Quick menu", [v("menuBar.color", "--lm-bar-fg"), v("menuBar.shadow", "--lm-bar-shadow")])],
  },
  {
    id: "indicator",
    name: { ja: "オート、スキップ表示", en: "Auto and skip indicator" },
    owner: "web",
    texts: ["menu.auto", "menu.skip"],
    theme: ["indicator", "menuBar.color", "menuBar.shadow"],
    classes: [".lm-indicator", ".lm-indicator-mark", ".lm-indicator-at-top-left"],
    vars: [],
    systemVars: true,
    replace: ["screens.indicator"],
    parts: [part(".lm-indicator", "オート、スキップ表示", "Auto and skip indicator", [v("menuBar.color", "--lm-bar-fg"), v("menuBar.shadow", "--lm-bar-shadow")])],
  },
  {
    id: "menu",
    name: { ja: "メニュー", en: "Menu" },
    owner: "web",
    texts: ["menu.*"],
    theme: ["system"],
    classes: [".lm-menu", ".lm-menu-panel", ".lm-menu-list"],
    vars: [],
    systemVars: true,
    replace: ["screens.menu"],
    parts: [
      HEADING_PART,
      BUTTON_PART,
      part(".lm-menu-panel", "メニューパネル", "Menu panel", [SCREEN_BG, FRAME_IMAGE, BORDER, RADIUS, FG, UI_FONT]),
      part(".lm-menu", "背景オーバーレイ", "Backdrop", []),
    ],
    opens: ["menu"],
  },
  {
    id: "saveload",
    name: { ja: "セーブとロード", en: "Save and load" },
    owner: "web",
    texts: ["saveload.*", "saves.*"],
    theme: ["system", "saveSlots", "chapterNames"],
    classes: [".lm-saveload", ".lm-slots", ".lm-slot-thumb", ".lm-slot-name", ".lm-slot-text", ".lm-slot-date", ".lm-slot-tools"],
    vars: ["--lm-thumb-bg"],
    systemVars: true,
    replace: ["screens.saveload"],
    parts: [
      part(".lm-slot-name", "スロット番号", "Slot number", [ACCENT]),
      part(".lm-slot-date", "日時", "Date", [FG_MUTED]),
      part(".lm-slot-chapter", "章タイトル", "Chapter name", [v("chapterNames"), FG_MUTED]),
      part(".lm-slot-text", "本文の先頭", "Text", [FG_MUTED]),
      part(".lm-slot-memo", "メモ", "Memo", [ACCENT]),
      part(".lm-slot-tool", "メモ、保護ボタン", "Memo and lock buttons", [CONTROL_BG, BORDER_FAINT, RADIUS, FG_MUTED]),
      part(".lm-slot-thumb", "サムネイル", "Thumbnail", [BORDER_FAINT]),
      part(".lm-slot", "セーブスロット", "Save slot", [CONTROL_BG, BORDER_FAINT, RADIUS, ACCENT]),
      part(".lm-slots", "スロット一覧", "Slot grid", [v("saveSlots")]),
      HEADING_PART,
      TAB_PART,
      BUTTON_PART,
      SCREEN_PART,
    ],
    opens: ["save", "load"],
  },
  {
    id: "config",
    name: { ja: "コンフィグ", en: "Settings" },
    owner: "web",
    texts: ["config.*", "saves.*"],
    theme: ["system", "system.images.sliderThumb", "defaults", "settings", "message.background"],
    classes: [".lm-config", ".lm-config-row", ".lm-config-label", ".lm-config-control", ".lm-config-value", ".lm-preview"],
    vars: ["--lm-slider-thumb"],
    systemVars: true,
    replace: ["screens.config"],
    parts: [
      part(".lm-config-label", "項目名", "Item name", [FG]),
      part(".lm-config-value", "値", "Value", [FG_MUTED]),
      part(".lm-range", "スライダー", "Slider", [v("system.images.sliderThumb", "--lm-slider-thumb"), ACCENT]),
      part(".lm-preview", "テキストプレビュー", "Text preview", [v("message.background", "--message-bg"), BORDER]),
      part(".lm-toggle", "切り替えボタン", "Toggle buttons", [CONTROL_BG, BORDER, RADIUS, ACCENT, BUTTON_IMAGE]),
      HEADING_PART,
      TAB_PART,
      BUTTON_PART,
      SCREEN_PART,
    ],
    opens: ["config"],
  },
  {
    id: "backlog",
    name: { ja: "バックログ", en: "Log" },
    owner: "web",
    texts: ["backlog.*"],
    theme: ["system", "backlog", "backlogChoices"],
    classes: [".lm-backlog", ".lm-log", ".lm-log-name", ".lm-log-text", ".lm-log-search"],
    vars: ["--lm-speaker-fg", "--lm-speaker-font"],
    systemVars: true,
    replace: ["screens.backlog"],
    parts: [
      part(".lm-log-name", "話者名", "Speaker", [ACCENT]),
      part(".lm-log-text", "本文", "Text", [FG]),
      part(".lm-log-search", "検索ボックス", "Search box", [CONTROL_BG, BORDER, RADIUS, FG, UI_FONT]),
      HEADING_PART,
      BUTTON_PART,
      SCREEN_PART,
    ],
    opens: ["backlog"],
  },
  {
    id: "confirm",
    name: { ja: "確認", en: "Confirmation" },
    owner: "web",
    texts: ["confirm.*", "analytics.*", "crash.*", "update.*", "quitUnavailable"],
    theme: ["system", "system.images.frame"],
    classes: [".lm-dialog-backdrop", ".lm-dialog", ".lm-dialog-message", ".lm-dialog-buttons"],
    vars: ["--lm-frame-bg", "--lm-frame-border", "--lm-backdrop"],
    systemVars: true,
    replace: ["screens.confirm"],
    parts: [
      part(".lm-dialog-message", "確認メッセージ", "Message", [FG]),
      BUTTON_PART,
      part(".lm-dialog", "ダイアログ本体", "Dialog", [SCREEN_BG, FRAME_IMAGE, BORDER, RADIUS, UI_FONT]),
      part(".lm-dialog-backdrop", "背景オーバーレイ", "Backdrop", []),
    ],
    opens: ["confirm"],
  },
  {
    id: "ending",
    name: { ja: "エンディング画面", en: "Ending screen" },
    owner: "web",
    texts: ["ending.*"],
    theme: ["ending", "system.titleBg", "system.fg", "system.accent"],
    classes: [".lm-ending", ".lm-ending-go", ".lm-ending-kind", ".lm-ending-name", ".lm-ending-rule", ".lm-ending-mark", ".lm-ending-mark-above", ".lm-ending-mark-none"],
    vars: ["--lm-ending-bg", "--lm-ending-image", "--lm-ending-font", "--lm-ending-fg", "--lm-ending-size", "--lm-ending-letter-spacing", "--lm-ending-kind-fg", "--lm-ending-rule", "--lm-ending-mark-fg", "--lm-ending-mark-size"],
    replace: ["screens.ending"],
    parts: [
      part(".lm-ending-kind", "種類", "Kind", [v("ending.kindColor", "--lm-ending-kind-fg"), ACCENT]),
      part(".lm-ending-name", "エンディング名", "Ending name", [v("ending.font", "--lm-ending-font"), v("ending.color", "--lm-ending-fg"), v("ending.size", "--lm-ending-size"), v("ending.letterSpacing", "--lm-ending-letter-spacing")]),
      part(".lm-ending-rule", "区切り線", "Divider", [v("ending.rule", "--lm-ending-rule"), ACCENT]),
      part(".lm-ending-mark", "終了表記", "End mark", [v("ending.mark"), v("ending.markColor", "--lm-ending-mark-fg"), v("ending.markSize", "--lm-ending-mark-size")]),
      part(".lm-ending", "背景", "Background", [v("ending.background", "--lm-ending-bg"), v("ending.image", "--lm-ending-image"), v("system.titleBg", "--lm-title-bg")]),
    ],
    opens: ["ending"],
  },
  {
    id: "extra",
    name: { ja: "おまけ", en: "Extras" },
    owner: "web",
    texts: ["extra.*"],
    theme: ["system"],
    classes: [".lm-extra", ".lm-extra-grid", ".lm-extra-thumb", ".lm-extra-viewer", ".lm-extra-list", ".lm-music"],
    vars: [],
    systemVars: true,
    replace: ["screens.extra"],
    parts: [
      part(".lm-extra-thumb", "CG サムネイル", "CG thumbnail", [CONTROL_BG, BORDER, RADIUS]),
      HEADING_PART,
      TAB_PART,
      BUTTON_PART,
      SCREEN_PART,
    ],
    opens: ["extra"],
  },
  {
    id: "flowchart",
    name: { ja: "フローチャート", en: "Flowchart" },
    owner: "web",
    texts: ["flowchart.*"],
    theme: ["system"],
    classes: [".lm-flow", ".lm-flow-canvas", ".lm-flow-summary", ".lm-flow-ending"],
    vars: [],
    systemVars: true,
    replace: ["screens.flowchart"],
    parts: [
      part(".lm-flow-summary", "到達数", "Progress", [FG_MUTED, UI_FONT]),
      HEADING_PART,
      TAB_PART,
      BUTTON_PART,
      SCREEN_PART,
    ],
    opens: ["flowchart"],
  },
  {
    id: "help",
    name: { ja: "操作説明", en: "Controls help" },
    owner: "web",
    texts: ["help.*"],
    theme: ["system", "help"],
    classes: [".lm-help", ".lm-help-body", ".lm-help-table", ".lm-help-page"],
    vars: [],
    systemVars: true,
    replace: ["screens.help"],
    parts: [
      part(".lm-help-table", "操作一覧", "Controls table", [BORDER_FAINT, FG_MUTED]),
      HEADING_PART,
      TAB_PART,
      BUTTON_PART,
      SCREEN_PART,
    ],
    opens: ["help"],
  },
  {
    id: "items",
    name: { ja: "持ち物", en: "Inventory" },
    owner: "web",
    texts: ["items.*"],
    theme: ["system"],
    classes: [".lm-items", ".lm-items-grid", ".lm-items-detail"],
    vars: [],
    systemVars: true,
    replace: ["screens.items"],
    parts: [
      part(".lm-items-tile", "持ち物", "Item", [CONTROL_BG, BORDER, RADIUS, ACCENT]),
      part(".lm-items-name", "名前", "Name", [FG]),
      part(".lm-items-desc", "説明", "Description", [FG]),
      part(".lm-items-picture", "画像", "Picture", []),
      HEADING_PART,
      BUTTON_PART,
      SCREEN_PART,
    ],
    opens: ["items"],
  },
  {
    id: "dialog",
    name: { ja: "ダイアログと文字入力（@dialog、@text-input）", en: "Dialog and text input (@dialog, @text-input)" },
    owner: "web",
    texts: ["dialog.*"],
    theme: ["system.border", "system.controlBg", "system.fg", "message.background", "text.color", "text.font"],
    classes: [".lm-panel", ".lm-panel-box", ".lm-panel-buttons", ".lm-panel-custom", ".lm-keyboard"],
    vars: ["--lm-dialog-border", "--lm-dialog-button-bg", "--lm-dialog-button-fg"],
    replace: ["screens.dialog"],
    parts: [
      part(".lm-panel-buttons", "ボタン", "Buttons", [v("system.controlBg", "--lm-dialog-button-bg"), v("system.fg", "--lm-dialog-button-fg"), v("system.border", "--lm-dialog-border")]),
      part(".lm-panel-box", "ダイアログ", "Dialog", [v("message.background", "--message-bg"), v("system.border", "--lm-dialog-border"), v("text.font", "--font"), v("text.color", "--message-fg")]),
    ],
  },
  {
    id: "notice",
    name: { ja: "通知（@notify）", en: "Notifications (@notify)" },
    owner: "web",
    texts: [],
    theme: ["system.screenBg", "system.fg", "system.accent", "text.font"],
    classes: [".lm-notices", ".lm-notice", ".lm-notice-title"],
    vars: ["--lm-notice-bg", "--lm-notice-fg", "--lm-notice-accent", "--lm-notice-top", "--lm-notice-right", "--lm-notice-gap", "--lm-notice-width"],
    replace: ["screens.toast"],
    parts: [part(".lm-notice", "通知", "Notification", [v("system.screenBg", "--lm-notice-bg"), v("system.fg", "--lm-notice-fg"), v("system.accent", "--lm-notice-theme-accent"), v("text.font", "--font")])],
    without: { texts: { ja: "本文は @notify やプロジェクト側から指定する", en: "The text comes from @notify and the game" } },
  },
  {
    id: "toast",
    name: { ja: "トースト通知（セーブ完了など）", en: "Short messages (Saved, etc.)" },
    owner: "web",
    texts: ["toast.*", "store.*"],
    theme: ["system.screenBg", "system.fg", "system.border", "system.radius"],
    classes: [".lm-toast"],
    vars: ["--lm-toast-bg"],
    replace: [],
    parts: [part(".lm-toast", "トースト通知", "Short message", [v("system.screenBg", "--lm-toast-bg"), BORDER, RADIUS, FG])],
    without: { replace: { ja: "1 行通知のため、文言テーブルと CSS で対応する。プロジェクト独自の通知は @notify と screens.toast を使う", en: "A one-line message; the text table and CSS cover it. Use @notify and screens.toast for the game's own messages" } },
  },
  {
    id: "term",
    name: { ja: "用語ポップアップ", en: "Glossary popup" },
    owner: "web",
    texts: ["extra.termAdded"],
    theme: ["system"],
    classes: [".lm-term-pop", ".lm-term-name", ".lm-term-desc", ".lm-term"],
    vars: [],
    systemVars: true,
    replace: [],
    parts: [
      part(".lm-term-name", "用語", "Term", [ACCENT]),
      part(".lm-term-pop", "用語ポップアップ", "Glossary popup", [SCREEN_BG, FG, BORDER, RADIUS, UI_FONT]),
      part(".lm-term", "本文中の用語", "Term in the text", []),
    ],
    without: { replace: { ja: "本文中の語句に表示する小さなポップアップのため、CSS で対応する。用語集一覧はおまけ画面（screens.extra）に含まれる", en: "A small popup on a word; CSS covers it. The glossary list is part of the extras (screens.extra)" } },
  },
  {
    id: "captions",
    name: { ja: "効果音の字幕", en: "Sound captions" },
    owner: "web",
    texts: ["captions.*"],
    theme: ["captions"],
    classes: [".lm-caption"],
    vars: [],
    replace: [],
    parts: [part(".lm-caption", "字幕", "Caption", [])],
    without: { replace: { ja: "アクセシビリティ用の表示のため差し替え不可。白文字と暗色背景を既定とする（CSS での上書きは可能）", en: "An accessibility aid that stays white on dark (CSS can still change it)" } },
  },
  {
    id: "rotate",
    name: { ja: "端末回転の案内", en: "Rotate-device hint" },
    owner: "web",
    texts: ["rotate", "rotateKeep"],
    theme: [],
    classes: [".lm-rotate"],
    vars: [],
    replace: [],
    parts: [part(".lm-rotate", "端末回転の案内", "Rotate-device hint", [])],
    without: {
      theme: { ja: "端末操作の案内であり、作品テーマの対象外", en: "A device hint that does not follow the game's look" },
      replace: { ja: "同じ理由で差し替え不可", en: "Not replaceable for the same reason" },
    },
  },
  {
    id: "feedback",
    name: { ja: "テスト版フィードバック", en: "Playtest feedback" },
    owner: "web",
    texts: ["feedback.*"],
    theme: [],
    classes: [".lm-feedback"],
    vars: [],
    replace: [],
    parts: [part(".lm-feedback", "フィードバックフォーム", "Feedback form", [])],
    without: {
      theme: { ja: "lim build --feedback で出力したテスト版のみに表示する開発用ツール", en: "A development tool shown only in playtest builds made with lim build --feedback" },
      replace: { ja: "同じ理由で差し替え不可", en: "Not replaceable for the same reason" },
    },
  },
  {
    id: "archive",
    name: { ja: "図鑑（@archive）", en: "Archive (@archive)" },
    owner: "std",
    texts: ["archive.*"],
    theme: ["system"],
    classes: [".lm-archive", ".lm-archive-list", ".lm-archive-item", ".lm-archive-detail", ".lm-archive-fresh", ".lm-archive-related"],
    vars: [],
    systemVars: true,
    replace: ["screens.archive"],
    parts: [
      part(".lm-archive-fresh", "新着バッジ", "New badge", [ACCENT, RADIUS, SCREEN_BG]),
      part(".lm-archive-node", "関係図ノード", "Person on the chart", [RADIUS, ACCENT, BORDER, SCREEN_BG]),
      part(".lm-archive-list", "一覧", "List", [BORDER]),
      HEADING_PART,
      BUTTON_PART,
      part(".lm-archive", "画面背景", "Screen background", [SCREEN_BG, SCREEN_IMAGE, FG]),
    ],
    opens: ["archive"],
  },
  {
    id: "investigate",
    name: { ja: "調べる画面（@investigate）", en: "Investigation (@investigate)" },
    owner: "std",
    texts: ["investigate.*"],
    theme: ["system"],
    classes: [".lm-investigate", ".lm-investigate-spot", ".lm-investigate-tip", ".lm-investigate-finish", ".lm-investigate-reveal", ".lm-investigate-progress", ".lm-investigate-opening"],
    vars: [],
    systemVars: true,
    replace: ["extensions.renderers.investigate"],
    parts: [
      part(".lm-investigate-tip", "スポット名", "Spot name", [SCREEN_BG, BORDER, RADIUS]),
      part(".lm-investigate-spot", "調査スポット", "Spot", [RADIUS, FG_MUTED]),
      part(".lm-investigate", "調べる画面", "Investigation", [FG, UI_FONT]),
    ],
    opens: ["investigate"],
  },
  {
    id: "map-choice",
    name: { ja: "地図選択（@map-choice）", en: "Map choice (@map-choice)" },
    owner: "std",
    texts: ["mapChoice.*"],
    theme: ["system"],
    classes: [".lm-map-choice", ".lm-map-choice-spot", ".lm-map-choice-panel", ".lm-map-choice-locked", ".lm-map-choice-go"],
    vars: [],
    systemVars: true,
    replace: ["extensions.renderers.map-choice"],
    parts: [
      part(".lm-map-choice-panel", "詳細パネル", "Detail panel", [SCREEN_BG, BORDER, RADIUS]),
      part(".lm-map-choice-spot", "スポット", "Spot", [RADIUS, FG]),
      part(".lm-map-choice", "地図", "Map", [FG, UI_FONT]),
    ],
    opens: ["map-choice"],
  },
  {
    id: "chapter",
    name: { ja: "章タイトル画面（@chapter-card、@chapter-end）", en: "Chapter title screen (@chapter-card, @chapter-end)" },
    owner: "std",
    texts: ["chapter.*"],
    theme: ["chapter", "system.titleBg", "system.fg", "system.accent"],
    classes: [".lim-chapter", ".lim-chapter-number", ".lim-chapter-title", ".lim-chapter-rule", ".lim-chapter-subtitle", ".lim-chapter-end", ".lm-chapter-no-rule"],
    vars: [
      "--lim-chapter-bg",
      "--lim-chapter-image",
      "--lim-chapter-font",
      "--lim-chapter-fg",
      "--lim-chapter-size",
      "--lim-chapter-letter-spacing",
      "--lim-chapter-accent",
      "--lim-chapter-number-size",
      "--lim-chapter-subtitle-fg",
      "--lim-chapter-subtitle-size",
      "--lim-chapter-rule",
      "--lim-chapter-end-fg",
      "--lim-chapter-end-size",
    ],
    replace: ["extensions.renderers.chapter-card", "extensions.renderers.chapter-end"],
    parts: [
      part(".lim-chapter-number", "章番号", "Chapter number", [v("chapter.accent", "--lim-chapter-accent"), v("chapter.numberSize", "--lim-chapter-number-size")]),
      part(".lim-chapter-title", "章タイトル", "Chapter title", [v("chapter.size", "--lim-chapter-size"), v("chapter.letterSpacing", "--lim-chapter-letter-spacing"), v("chapter.color", "--lim-chapter-fg"), v("chapter.font", "--lim-chapter-font")]),
      part(".lim-chapter-rule", "区切り線", "Divider", [v("chapter.rule", "--lim-chapter-rule"), v("chapter.accent", "--lim-chapter-accent")]),
      part(".lim-chapter-subtitle", "副題", "Subtitle", [v("chapter.subtitleColor", "--lim-chapter-subtitle-fg"), v("chapter.subtitleSize", "--lim-chapter-subtitle-size")]),
      part(".lim-chapter", "背景", "Background", [v("chapter.background", "--lim-chapter-bg"), v("chapter.image", "--lim-chapter-image"), v("system.titleBg", "--lm-title-bg")]),
    ],
  },
  {
    id: "cutin",
    name: { ja: "カットイン（@cutin）", en: "Cut-in (@cutin)" },
    owner: "std",
    texts: [],
    theme: [],
    classes: [".lim-cutin-frame", ".lim-cutin-image"],
    vars: [],
    replace: ["extensions.renderers.cutin"],
    parts: [part(".lim-cutin-frame", "カットイン", "Cut-in", [])],
    without: {
      texts: { ja: "画像のみの演出のため、固定文言なし", en: "An image-only effect with no wording" },
      theme: { ja: "画像とコマンドのパラメータで指定する", en: "Its look comes from the image and the command's parameters" },
    },
  },
  {
    id: "hud",
    name: { ja: "HUD（@hud）", en: "HUD (@hud)" },
    owner: "std",
    texts: [],
    theme: ["message.background", "message.borderColor", "text.color", "text.shadow", "text.size", "text.font"],
    classes: [".lim-hud", ".lim-hud-button", ".lim-hud-text"],
    vars: ["--message-bg", "--message-fg", "--message-border", "--text-shadow"],
    replace: ["extensions.renderers.hud"],
    parts: [
      part(".lim-hud-button", "ボタン", "Buttons", [v("message.background", "--message-bg"), v("message.borderColor", "--message-border"), v("text.color", "--message-fg"), v("text.size", "--text-size")]),
      part(".lim-hud-text", "テキスト", "Text", [v("text.color", "--message-fg"), v("text.font", "--font"), v("text.size", "--text-size"), v("text.shadow", "--text-shadow")]),
    ],
    without: { texts: { ja: "テキストや画像はプロジェクト側で @hud に記述する", en: "The game writes the text and images in @hud" } },
  },
  {
    id: "chat",
    name: { ja: "チャット画面（@chat-open、ui.chat.dialogue）", en: "Chat screen (@chat-open, ui.chat.dialogue)" },
    owner: "std",
    texts: [],
    theme: ["chat"],
    classes: [".lim-chat", ".lim-chat-head", ".lim-chat-list", ".lim-chat-row", ".lim-chat-bubble", ".lim-chat-name", ".lim-chat-note"],
    vars: ["--chat-bg", "--chat-fg", "--chat-other-bg", "--chat-me-bg", "--chat-radius", "--chat-font"],
    replace: ["extensions.dialogue"],
    parts: [
      part(".lim-chat-name", "名前", "Name", [v("chat.nameColor", "--chat-name")]),
      part(".lim-chat-note", "地の文", "Narration", [v("chat.noteColor", "--chat-note")]),
      part(".lim-chat-row.is-me .lim-chat-bubble", "自分の吹き出し", "Own bubble", [v("chat.meBackground", "--chat-me-bg"), v("chat.meColor", "--chat-me-fg"), v("chat.radius", "--chat-radius"), v("chat.tailRadius", "--chat-tail-radius")]),
      part(".lim-chat-bubble", "相手の吹き出し", "Other's bubble", [v("chat.otherBackground", "--chat-other-bg"), v("chat.otherColor", "--chat-other-fg"), v("chat.radius", "--chat-radius"), v("chat.tailRadius", "--chat-tail-radius")]),
      part(".lim-chat-head", "ヘッダー", "Header", [v("chat.headBackground", "--chat-head-bg"), v("chat.headColor", "--chat-head-fg")]),
      part(".lim-chat", "チャット画面", "Chat screen", [v("chat.background", "--chat-bg"), v("chat.image", "--chat-image"), v("chat.font", "--chat-font"), v("chat.size", "--chat-size"), v("chat.color", "--chat-fg")]),
    ],
    without: { texts: { ja: "テキストはシナリオと ui.chat.title から取得する", en: "The text comes from the script and ui.chat.title" } },
  },
];

/** Markdown テーブルの列見出し。 */
const HEAD: Record<"ja" | "en", string[]> = {
  ja: ["画面", "1 文言キー", "2 テーマ値（ui）", "3 CSS クラスと変数", "4 差し替えフック"],
  en: ["Screen", "1 Text keys", "2 Theme values (ui)", "3 CSS classes and variables", "4 Replacement hook"],
};

const code = (s: string) => `\`${s}\``;
const list = (items: readonly string[]) => items.map(code).join("、");
const listEn = (items: readonly string[]) => items.map(code).join(", ");

/** docs/screens.md（日本語版・英語版）に埋め込むカスタマイズ対応表と段階別補足説明の Markdown を生成する。 */
export function screenCatalogMarkdown(lang: "ja" | "en"): string {
  const join = lang === "ja" ? list : listEn;
  const none = "—";
  const rows = SCREEN_CATALOG.map((e) => {
    const css = [join(e.classes), e.vars.length > 0 ? join(e.vars) : "", e.systemVars ? (lang === "ja" ? "共通変数" : "shared variables") : ""].filter(Boolean).join(lang === "ja" ? "、" : ", ");
    const cells = [e.name[lang], e.texts.length > 0 ? join(e.texts) : none, e.theme.length > 0 ? join(e.theme) : none, css || none, e.replace.length > 0 ? join(e.replace) : none];
    return `| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;
  });
  const head = `| ${HEAD[lang].join(" | ")} |\n|${HEAD[lang].map(() => "---").join("|")}|`;
  const tierName: Record<Exclude<ScreenTier, "css">, Bilingual> = {
    texts: { ja: "文言", en: "Text" },
    theme: { ja: "テーマ値", en: "Theme values" },
    replace: { ja: "差し替え", en: "Replacement" },
  };
  const gaps = SCREEN_CATALOG.flatMap((e) =>
    (Object.entries(e.without ?? {}) as [Exclude<ScreenTier, "css">, Bilingual][]).map(([tier, why]) => (lang === "ja" ? `- ${e.name.ja}（${tierName[tier].ja}）: ${why.ja}` : `- ${e.name.en}, ${tierName[tier].en.toLowerCase()}: ${why.en}`)),
  );
  const shared = Object.entries(SHARED_TEXT_GROUPS).map(([k, v]) => `- ${code(k)}: ${v[lang]}`);
  const sharedHead = lang === "ja" ? "### 全画面共通の文言キー" : "Text keys shared by every screen:";
  const varsHead = lang === "ja" ? "### 共通変数\n\n`ui.system` の値が入り、すべてのシステム画面が参照する。" : "Shared variables (filled from ui.system and read by every system screen):";
  const gapsHead = lang === "ja" ? "### 対応しない段階と理由" : "Tiers a screen does not have, and why:";
  // 画面パーツとテーマ値の対応表（Studio の画面エディタでパーツ選択時に表示される項目に対応）
  const partsHead = lang === "ja" ? "### 画面パーツとテーマ値の対応\n\n括弧内は対応する CSS 変数。「—」はテーマ値がないパーツで、プロジェクト CSS でセレクタを直接上書きする。" : "Screen parts and the theme values that set their look (the CSS variable each value goes into is in parentheses; a dash marks a part with no theme value, styled by overriding its selector in the game's CSS):";
  const partsCols = lang === "ja" ? ["画面", "パーツ", "セレクタ", "テーマ値（ui）"] : ["Screen", "Part", "Selector", "Theme values (ui)"];
  const value = (p: PartValue) => (p.var ? `${code(p.path)}${lang === "ja" ? `（${code(p.var)}）` : ` (${code(p.var)})`}` : code(p.path));
  const partRows = SCREEN_CATALOG.flatMap((e) =>
    e.parts.map((p, i) => {
      const cells = [i === 0 ? e.name[lang] : "", p.name[lang], code(p.selector), p.values.length > 0 ? p.values.map(value).join(lang === "ja" ? "、" : ", ") : none];
      return `| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;
    }),
  );
  const partsTable = [`| ${partsCols.join(" | ")} |`, `|${partsCols.map(() => "---").join("|")}|`, ...partRows];
  return [head, ...rows, "", varsHead, "", join(SYSTEM_SCREEN_VARS), "", sharedHead, "", ...shared, "", gapsHead, "", ...gaps, "", partsHead, "", ...partsTable].join("\n");
}

/** ドキュメント内の自動生成テーブル差し込み範囲を示す HTML コメントマーカー。 */
export const CATALOG_MARKERS = { start: "<!-- screen-catalog:start -->", end: "<!-- screen-catalog:end -->" } as const;

/** ドキュメント文字列内のマーカー間を最新の自動生成テーブルに置換して返す（マーカーが存在しない場合は null）。 */
export function withScreenCatalog(doc: string, lang: "ja" | "en"): string | null {
  const a = doc.indexOf(CATALOG_MARKERS.start);
  const b = doc.indexOf(CATALOG_MARKERS.end);
  if (a < 0 || b < a) return null;
  return `${doc.slice(0, a + CATALOG_MARKERS.start.length)}\n${screenCatalogMarkdown(lang)}\n${doc.slice(b)}`;
}
