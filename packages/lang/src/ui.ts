import type { Diagnostic } from "./ast.ts";
import { ATMOSPHERE_PRESETS, type UiAtmosphere } from "./atmosphere.ts";
import { parseExpr } from "./expr.ts";
import { uiCssPathProblem } from "./ui-css.ts";

/**
 * ゲーム画面の外観と操作に関する設定（liminalia.json の `ui` セクション。すべて省略可能で、未指定時は標準システム画面のデフォルト値を使用）。
 * 長さはゲーム画面の論理ピクセル（px）、色は CSS カラー値、画像は各項目に対応するアセットサブディレクトリからの相対パスで指定する。
 * TyranoBuilder の「ゲームコンフィグ」（文字、メッセージ枠、名前欄、クリック待ちグリフ、既読色、選択肢、タイトル、セーブ、キー割り当て）に相当する。
 */
export interface UiConfig {
  /** 読み込むカスタムフォント一覧（others ディレクトリからの相対パス）。本文、名前欄、選択肢、システム画面の `font` から `family` 名で参照する。 */
  fonts?: UiFont[];
  text?: UiText;
  message?: UiMessage;
  name?: UiName;
  glyph?: UiGlyph;
  choice?: UiChoice;
  /** チャット画面（`@chat-open`、および `dialogue: true` 時の通常会話）の配色とレイアウト設定。未指定時は `@chat` のデフォルト外観を使用する。 */
  chat?: UiChat;
  system?: UiSystem;
  /** エンディングタイトル画面（`@title-screen ending=`）の外観設定。未指定時はシステム画面の配色（`system` の `titleBg`, `fg`, `accent`）と本文フォントで描画する。 */
  ending?: UiEnding;
  /** 章扉・章末画面（`@chapter-card`, `@chapter-end`）の外観設定。未指定時はシステム画面の配色（`system` の `titleBg`, `fg`, `accent`）と本文フォントで描画する。 */
  chapter?: UiChapter;
  /** NVL モード（`@nvl on`）の外観設定。未指定時は暗色半透明の背景上に本文フォント・サイズで下から段落を積み上げる。 */
  nvl?: UiNvl;
  /**
   * 名前付き NVL スタイル定義（スタイル名 → 外観設定）。`@nvl on style=letter` のように指定し、記述した項目のみベース `nvl` 設定に上書きする
   * （手紙、資料文書、端末画面など別紙面にテキストを表示する場面を通常の本文記法のまま表現するために使用する）。
   */
  nvlStyles?: Record<string, UiNvl>;
  title?: UiTitle;
  /** ゲーム画面上のクイックメニューバー（メッセージウィンドウ付近の操作ボタン列）の設定。 */
  menuBar?: UiMenuBar;
  /**
   * オート再生中・スキップ中インジケータの表示位置（`"hidden"` で非表示、デフォルトは `"top-left"`）。
   * プラグインでメニューバーが差し替えられている場合（`screens.menuBar`）、インジケータ自体も差し替え（`screens.indicator`）ていなければ `"hidden"` になる。
   */
  indicator?: (typeof INDICATOR_POSITIONS)[number];
  /**
   * カスタムマウスカーソル画像（image ディレクトリからの相対パス）とホットスポット座標（画像左上からの px）。
   * `animated: true` の場合は OS カーソルではなくゲーム画面上に画像要素を描画してポインタに追従させる（OS カーソルでは再生されないアニメーション GIF / APNG 用）。
   */
  cursor?: { image: string; x?: number; y?: number; animated?: boolean };
  /** クリック・タップ位置に表示するエフェクト設定（image ディレクトリの画像アニメーションおよび sound ディレクトリの効果音）。 */
  tap?: UiTap;
  /**
   * 背景画像をゲーム画面のアスペクト比に合わせてトリミング表示する際の基準位置（backgrounds からのパス → CSS の `object-position` 文字列、例: `"30% 50%"`）。
   * `"*"` は個別指定のない全背景に対するデフォルト位置（未指定時は中央）。縦長画面で横長背景を使う場合など画面とアスペクト比が異なる背景（タイトル背景を含む）に適用される。
   */
  backgroundFocus?: Record<string, string>;
  /**
   * システム画面の HTML テンプレート上書き設定（画面 ID → プロジェクトルートからの HTML ファイル相対パス、例: `"ui/screens/confirm/confirm.html"`）。
   * 標準画面の HTML / CSS をカスタマイズする際に使用し、パーツ（`<template data-part>`）単位で標準テンプレートにマージされるため一部パーツのみの記述も可能。
   * 同一画面をプラグインの `screens.*` が差し替えている場合はプラグイン側が優先される。対象画面: `confirm`, `menu`, `help`, `ending`, `choice`, `saveload`, `backlog`, `title`, `config`。
   */
  templates?: Record<string, string>;
  /**
   * 画面表示・一時停止の挙動設定。
   * - `fullscreen: false`: フルスクリーン切り替えを無効化する（コンフィグの画面項目を非表示にし、Alt+Enter / F11 も無効化）。
   * - `pauseScenario`: 標準システム画面（コンフィグ、セーブ、ロード、バックログなど）を開いている間、シナリオ進行や `@wait` 等の時間経過を一時停止するか（デフォルト `true`）。
   * - `textScale`: コンフィグの「文字サイズ」倍率の適用範囲。`"all"`（本文、選択肢、名前欄、バックログ、システム画面。デフォルト）または `"message"`（本文と選択肢のみ）。
   * - `pauseInBackground: false`: タブやウィンドウが非アクティブになった際も音声、動画、オート再生、選択肢タイマーを一時停止せず継続する（デフォルトは一時停止して復帰時に再開）。
   */
  screen?: { fullscreen?: boolean; pauseScenario?: boolean; textScale?: "all" | "message"; pauseInBackground?: boolean; portraitReader?: boolean };
  /** 通常セーブスロット数（8 の倍数に切り上げ、範囲 8〜200、デフォルト 48）。 */
  saveSlots?: number;
  /**
   * オートセーブ設定。
   * - `slots`: スロット数（0〜10、デフォルト 3。古いスロットをローテーションで上書きし、0 の場合はオートセーブ無効かつ `@autosave` も無視）。
   * - `leave`: ゲーム終了時やバックグラウンド移行時（タブ切り替え、スマートフォンのホーム移動など）にも自動保存するか（デフォルト `true`、プラグインでロード画面を差し替えている場合は `false`）。
   * - `on`: 自動保存のタイミング。`choice` は選択肢表示時（デフォルト `true`）、`chapter` は章開始時（`chapters` のファイル切り替え最初のページおよびおまけの章選択開始時、デフォルト `false`）、`pages` は指定ページ数ごと（0 または未指定で無効）。
   */
  autosave?: UiAutosave;
  /**
   * クイックセーブ設定。`slots` はスロット数（1〜10、デフォルト 3）。
   * クイックセーブは空きスロットまたは最古のスロットへ書き込み、クイックロードは最新のスロットから読み込む（1 の場合は単一スロットを常に上書き）。
   */
  quickSave?: { slots?: number };
  /**
   * セーブ一覧に表示する章・シーン名のマッピング（`"ファイル#ラベル"` または `"ファイル"` → 表示名。現在位置のラベル一致 → ファイル一致の順で検索）。
   * 未指定時はおまけの章定義（`extra.chapters`）に該当すればそのタイトル、なければファイル名を使用する（プラグインの `slotChapter` がある場合はそちらを優先）。
   */
  chapterNames?: Record<string, string>;
  /** バックログ（履歴）に保持する最大ページ数（10〜2000、デフォルト 300）。 */
  backlog?: number;
  /** 選択した選択肢テキストをバックログに記録するか（デフォルト `true`。時間切れで `default` が自動選択された場合も含む）。 */
  backlogChoices?: boolean;
  /** 初回起動時におけるコンフィグ各項目の初期値。 */
  defaults?: UiDefaults;
  /** キーボードショートカット割り当て（`KeyboardEvent.key` の値、例: `"Enter"`, `" "`, `"Escape"`, `"s"`）。指定した操作のみデフォルト割り当てを上書きする。 */
  keys?: Partial<Record<UiKeyAction, string[]>>;
  /**
   * マウス・タッチ・キー入力の挙動設定。
   * - `rightClick`: ゲーム中の右クリック動作（`"menu"`: メニューを開く［デフォルト］、`"hide"`: メッセージウィンドウの表示切り替え）。
   * - `wheelUp`: マウスホイール上回転の動作（`"backlog"`: バックログを開く［デフォルト］、`"rollback"`: 1 ページ巻き戻す。下回転時は巻き戻し中なら進み直し、通常時は読み進める）。
   * - `swipeSide`: 横スワイプ動作（`"rollback"`: 右スワイプで巻き戻し・左スワイプで進み直し［デフォルト］、`"none"`: 無効）。
   * - `skipEffects: false`: クリックや決定キーによる演出スキップ（背景・立ち絵トランジション、カメラ、画面振動、暗転、`@wait` 等の即時完了）を無効化する（個別コマンドでの抑止は `skip=false`）。
   * - `middleClick`: ホイールクリック動作（`"hide"`: メッセージウィンドウの表示切り替え［デフォルト］、`"none"`: 無効）。
   * - `numberKeys: false`: 数字キー（1〜9）による選択肢の直接選択を無効化する（デフォルトは有効）。
   */
  input?: { rightClick?: "menu" | "hide"; wheelUp?: "backlog" | "rollback"; swipeSide?: "rollback" | "none"; skipEffects?: boolean; middleClick?: "hide" | "none"; numberKeys?: boolean };
  /**
   * ロールバック（1 ページ単位の巻き戻し・進み直し）設定。
   * `enabled` で有効・無効を切り替え（デフォルト `true`）、`fixChoices: true` にすると巻き戻し後に同じ選択肢へ到達した際、前回選んだ項目以外を選べなくする（デフォルト `false`）。
   * 最大 100 ページ前まで遡ることができ、既読フラグ、おまけ解放状態、環境設定は巻き戻さない。
   */
  rollback?: UiRollback;
  /**
   * 立ち絵の色調プリセット定義（`@tone` で参照する名前 → 色調パラメータ。組み込みの `sepia`, `mono`, `night`, `evening`, `dark` と同名のものは上書き）。
   * `color`（乗算・ブレンド色）、`amount`（適用強度 0〜1、デフォルト 1）、`saturation`（彩度、1 が原色・0 がグレースケール）、`brightness`（明度、1 が基準）、`contrast`（コントラスト、1 が基準）を指定する。
   */
  tones?: Record<string, UiTone>;
  /**
   * 背景ファイルごとの自動立ち絵色調マッピング（backgrounds からのパス → `tones` または組み込みの色調名）。
   * 対象背景の表示中、個別に `@tone` が指定されていない立ち絵へ自動的にこの色調を適用する（夜景や夕景で立ち絵だけが浮くのを防ぐため。`@bg` の `tone=` 指定がある場合はそちらを優先）。
   */
  backgroundTones?: Record<string, string>;
  backgroundGrades?: Record<string, UiBackgroundGrade>;
  /**
   * 「次の選択肢へジャンプ」の動作設定。`readOnly: true` の場合、次の選択肢までの区間がすべて既読のときのみジャンプする（未読が含まれる場合は通知のみ）。
   * デフォルト（`false`）ではコンフィグのスキップ設定に従い、「既読のみスキップ」時は途中の未読ページで停止する。
   */
  nextChoice?: { readOnly?: boolean };
  /**
   * メッセージウィンドウ内の顔グラフィック表示設定。発話中キャラクターの顔画像をウィンドウ内（`side` 側、デフォルトは左）に表示し、本文領域をその分オフセットする。
   * 画像は `cast.json` の差分 `face` または立ち絵セットの切り出し範囲 `face` を参照し、どちらも未定義の話者では非表示となる。
   * `show: "offstage"` なら対象キャラクターの立ち絵がステージ上に表示されていないときのみ表示する（デフォルトは `"always"`）。縦書き、NVL、吹き出し表示中は非表示。
   */
  face?: UiFace;
  /**
   * 立ち絵の自動演出設定（シナリオ内の `@chara-config` 指定がある場合はそちらが優先される）。
   * `focus` は話者フォーカス演出で、現在発話していないキャラクターの立ち絵を暗くしたり下げたりする（名前欄の話者がキャラクター ID または `cast.json` の `speaker` と一致する立ち絵を発話者と判定し、地の文や発話者の立ち絵がない場面では変化させない）。
   */
  chara?: UiChara;
  /**
   * 画面全体の空気感プリセット（シナリオ内の `@atmosphere` 指定がある場合はそちらを優先）。
   * 背景画像の色調（`backgroundGrade`）、立ち絵の環境色調（`@tone` 未指定時の既定色調）、環境光ベール（`bloom`）、周辺減光（`vignette`）を一括で同期させる。
   */
  atmosphere?: UiAtmosphere;
  /**
   * 効果音・BGM のサウンド字幕設定（コンフィグで「効果音の字幕」を有効にしたプレイヤー向けに画面右上へ一時表示する）。
   * `sounds` は効果音ファイル（sound からのパス）から表示テキストへのマップ（`@se` の `caption=` 指定があればそちらを優先）。`music: true` の場合は BGM 切り替え時に `extra.music` に登録された曲名を表示する。
   */
  captions?: { sounds?: Record<string, string>; music?: boolean };
  /**
   * 操作説明画面（メニューの「操作説明」および `@open-screen help`）の設定。
   * キー・マウス操作一覧は現在の割り当てから自動生成され、`pages`（タイトル、画像、説明文）を追加タブとして並べる。`title: true` ならタイトル画面にも「操作説明」ボタンを表示する。
   */
  help?: { pages?: UiHelpPage[]; title?: boolean };
  /**
   * システムボイス設定（voice ディレクトリ内の音声ファイル）。
   * `title` はタイトル画面表示時（タイトルコール）、`actions` は各 UI 操作時（`"start"`, `"continue"`, `"extra"` やメニューの `"save"`, `"load"`, `"auto"` など）、`confirm` は確認ダイアログ表示時に再生する。
   * 候補が複数ある場合は `if`（`system.*` 変数の条件式、例: クリア後限定）を満たすものからランダムに 1 つ選ぶ。`character` を付与するとプレイヤーがコンフィグ画面で担当キャラクターを選択できる。`volume` は 0〜100（デフォルト 100）。
   */
  systemVoice?: UiSystemVoice;
  /**
   * 表現フィルタ（コンフィグ画面に表示される表現抑制トグル）の設定。
   * シナリオ分岐は `system.content_filter` で判定し、`assets`（`"フォルダ/パス"` → フィルタ有効時に差し替える同フォルダ内の代替パス）で画像・音声アセットを自動置換する。
   * `label` はコンフィグ画面での項目名、`default` は初期状態。
   */
  contentFilter?: { label?: string; default?: boolean; assets?: Record<string, string> };
  /** 起動時・タイトル画面の前に表示するコンテンツ警告画面（年齢制限、表現注意、光過敏性発作の注意など）。文面を変更すると同意済みプレイヤーにも再表示され、`always: true` なら起動ごとに毎回表示する。 */
  contentWarning?: { title?: string; text: string; button?: string; always?: boolean };
  /**
   * 起動スプラッシュ演出（「クリックで開始」の直後、タイトル画面の前に 1 回だけ再生するロゴ・注意書きシーケンス。プラグインの `splash` がある場合はそちらを優先）。
   * クリック、タップ、Enter、Space で次のスライドへスキップできる（`skip: false` の場合はスキップ不可）。
   */
  splash?: UiSplash;
  /** コンフィグ画面のスライダー範囲および設定値のクランプ範囲、試聴サンプル音声の設定。 */
  settings?: UiSettings;
  /**
   * サウンド再生・UI 効果音・ミキシング設定。
   * - `movie`: 動画再生（`@movie`, `@bg-movie`, `@blend-movie`, おまけのムービー鑑賞）に適用するコンフィグ音量系統（`"bgm"`［デフォルト］, `"se"`, `"voice"`, またはマスター音量のみの `"none"`）。実効音量は「コマンドの volume × 該当系統の音量 × マスター音量」となりミュートも連動する。
   * - `streamBgm: false`: 1MB を超える長尺 BGM もストリーミング再生せず事前デコードして再生する（デフォルトはストリーミング再生。シームレスなループ繋ぎ目が必要な場合はデコード再生の方が正確）。
   * - `ui`: システム画面の操作効果音（sound からのパス、SE 音量で再生）。`hover`（ホバー・フォーカス移動）、`select`（決定）、`cancel`（閉じる・Esc・右クリック・パッド B）、`open` / `close`（画面の開閉）、`page`（タブ切り替え）、`choice`（選択肢決定）を指定でき、標準画面とプラグイン UI コンポーネント（`ui.button` 等）の双方で鳴る。
   */
  sound?: { movie?: "bgm" | "se" | "voice" | "none"; streamBgm?: boolean; ui?: UiSounds; mixes?: Record<string, UiAudioMix> };
  /**
   * 表示言語ごとの UI 外観オーバーライド（言語コード → 上書きする設定項目）。
   * 現在のプレイ言語に対応する設定をベースの `ui` 設定にマージする（指定したプロパティのみ上書きし、`fonts` は配列連結する）。
   * 指定可能なグループは `UI_LANGUAGE_GROUPS`（fonts, text, message, name, glyph, choice, chat, system, ending, chapter）で、原文言語に対しても指定可能。
   */
  languages?: Record<string, UiLanguageOverride>;
  /**
   * プロジェクト固有のカスタム CSS ファイル一覧（プロジェクトルートからの相対パス配列、例: `["ui/screens.css"]`）。
   * テーマおよびプラグイン CSS の後に配列順で読み込まれる（エンジンの標準 CSS は `@layer` 内にあるため、詳細度を上げなくてもプロジェクト CSS が優先される）。
   * CSS 内の `url()` と `@import` はプロジェクトディレクトリ内を指す相対パスまたは `data:` URL のみ許可される。ビルド成果物に含まれ、開発サーバーでは保存時にホットリロードされる。
   */
  css?: string[];
}

/** `ui.languages` で言語別にオーバーライド可能な設定グループ名の一覧。 */
export const UI_LANGUAGE_GROUPS = ["fonts", "text", "message", "name", "glyph", "choice", "chat", "system", "ending", "chapter"] as const;

/** システム UI 操作効果音のイベント種別（`ui.sound.ui`）。 */
export const UI_SOUND_KINDS = ["hover", "select", "cancel", "open", "close", "page", "choice"] as const;
export type UiSoundKind = (typeof UI_SOUND_KINDS)[number];
/** システム UI 操作効果音のマッピング（イベント種別 → sound ディレクトリからの相対パス）。 */
export type UiSounds = Partial<Record<UiSoundKind, string>>;

export interface UiBackgroundGrade {
  brightness?: number;
  saturation?: number;
  contrast?: number;
  sepia?: number;
  hue?: number;
  blur?: number;
}

export type UiAudioMix = Partial<Record<"bgm" | "se" | "voice" | "ambience", { volume?: number; lowpass?: number }>>;

/** 単一言語分の UI 外観オーバーライド設定（`ui.languages[lang]`）。 */
export type UiLanguageOverride = Pick<UiConfig, (typeof UI_LANGUAGE_GROUPS)[number]>;

/**
 * 指定されたプレイ言語向けの解決済み `UiConfig` を返す（`ui.languages[language]` をベース設定へマージしたもの。未定義なら `ui` をそのまま返す）。
 * 各グループ内で指定されたプロパティのみを上書きし（例: `text.size` のみ指定なら他の `text` 設定は維持）、`fonts` はベース配列の末尾に追加する。
 */
export function uiForLanguage(ui: UiConfig | undefined, language: string): UiConfig | undefined {
  const o = ui?.languages?.[language];
  if (!ui || !o || typeof o !== "object") return ui;
  const out: UiConfig = { ...ui };
  for (const key of UI_LANGUAGE_GROUPS) {
    const v = o[key];
    if (v === undefined) continue;
    if (key === "fonts") out.fonts = [...(Array.isArray(ui.fonts) ? ui.fonts : []), ...(Array.isArray(v) ? (v as UiFont[]) : [])];
    else if (v && typeof v === "object") (out as Record<string, unknown>)[key] = { ...((ui as Record<string, unknown>)[key] as object | undefined), ...(v as object) };
  }
  return out;
}

/** システムボイス 1 件分の定義（文字列のみの場合は音声ファイルパス）。 */
export type UiVoiceEntry = string | { file: string; if?: string; character?: string };

export interface UiSystemVoice {
  title?: UiVoiceEntry[];
  actions?: Record<string, UiVoiceEntry[]>;
  confirm?: UiVoiceEntry[];
  volume?: number;
}

/** `UiSystemVoice` 内のすべてのボイスエントリをフラットな配列（ファイルパス、条件式、キャラクター名、設定箇所パス）に展開する。 */
export function systemVoiceEntries(v: UiSystemVoice | undefined): { file: string; if?: string; character?: string; where: string }[] {
  const out: { file: string; if?: string; character?: string; where: string }[] = [];
  const add = (list: UiVoiceEntry[] | undefined, where: string) => {
    for (const e of list ?? []) out.push(typeof e === "string" ? { file: e, where } : { ...e, where });
  };
  add(v?.title, "systemVoice.title");
  for (const [k, list] of Object.entries(v?.actions ?? {})) add(list, `systemVoice.actions.${k}`);
  add(v?.confirm, "systemVoice.confirm");
  return out;
}

export interface UiRollback {
  enabled?: boolean;
  fixChoices?: boolean;
}

/**
 * コンフィグ画面のスライダー範囲および自動送り速度の調整パラメータ。
 * 文字表示速度（1 文字あたりのミリ秒、デフォルト 0〜80 / 刻み 5）、オート待機時間（ミリ秒、デフォルト 500〜5000 / 刻み 100）、およびオート時に本文 1 文字あたり加算する待機時間（ミリ秒、デフォルト 25）を制御する。
 */
export interface UiSettings {
  /**
   * コンフィグ画面で音量スライダーを操作した際に再生する試聴用サンプル音声（bgm は bgm、se は sound、voice は voice ディレクトリからの相対パス）。
   * BGM サンプルは現在 BGM が再生されていない場面（タイトル画面など）でのみ再生し、コンフィグ画面を閉じると停止する。
   */
  samples?: { bgm?: string; se?: string; voice?: string };
  textSpeedMin?: number;
  textSpeedMax?: number;
  textSpeedStep?: number;
  autoWaitMin?: number;
  autoWaitMax?: number;
  autoWaitStep?: number;
  autoPerChar?: number;
  /**
   * コンフィグ画面のキャラクター別ボイス音量に一覧表示する話者の範囲。
   * `"heard"`（デフォルト）は一度ボイスを再生した話者のみ、`"all"` は `cast.json` の全話者を最初から表示し、`"masked"` は全話者を表示しつつ未聴取の話者名を「？？？」で伏せる。
   */
  voiceSpeakers?: "heard" | "all" | "masked";
}

export interface UiFont {
  /** CSS の `font-family` で参照するフォント名。 */
  family: string;
  /** フォントファイルのパス（others ディレクトリからの相対パス）。 */
  file: string;
  /** フォントの太さ（CSS の `font-weight`）。 */
  weight?: string | number;
}

/** 9-slice 画像の四辺の切り出し幅（px。単一数値なら四辺共通、4 要素タプルなら `[上, 右, 下, 左]`）。四隅を拡大縮小せず辺と中央のみを伸縮させる。 */
export type UiImageSlice = number | [number, number, number, number];

export interface UiText {
  /** 本文のフォントファミリー（CSS の `font-family`）。 */
  font?: string;
  /** 本文用の単一フォントファイル（others からの相対パス、`.woff2`, `.woff`, `.ttf`, `.otf`）。自動登録され `font` より優先して適用される。 */
  fontFile?: string;
  /** 本文のフォントサイズ（px、デフォルト 26）。 */
  size?: number;
  color?: string;
  /** 行高（フォントサイズに対する倍率、デフォルト 1.75）。 */
  lineHeight?: number;
  /** 文字装飾プリセット（`"none"`: なし、`"shadow"`: ドロップシャドウ、`"edge"`: 縁取り）。 */
  decoration?: "none" | "shadow" | "edge";
  decorationColor?: string;
  /** カスタム文字影（CSS の `text-shadow`。指定時は `decoration` より優先される）。 */
  shadow?: string;
  /** 文字の輪郭線（CSS の `-webkit-text-stroke`、例: `"0.5px #000"`）。 */
  stroke?: string;
  /** 字間（CSS の `letter-spacing`、例: `"1.6px"`, `"0.04em"`）。 */
  letterSpacing?: string;
  /** フォントの太さ（CSS の `font-weight`）。 */
  weight?: string | number;
  /** 本文領域の上端に追加する余白（px）。 */
  topGap?: number;
  /** 既読ページの本文文字色（省略時は未読と同じ色を維持）。 */
  readColor?: string;
  /** 本文の行揃え（デフォルト `"left"`）。`"center"` 指定時も文字送り途中で各行のレイアウト位置がずれない（ルビも同様）。 */
  align?: "left" | "center" | "right";
  /** ルビのフォントサイズ（親文字に対する倍率、デフォルト 0.45。縦書き時のルビ配置オフセットにも連動する）。 */
  rubySize?: number;
  /** NVL モードにおける段落間の余白（フォントサイズに対する倍率、デフォルト 0.5。0 なら通常の改行と同じ 1 行送り。縦書き時も同様）。 */
  paragraphGap?: number;
  /** ルビと親文字の間隔（親文字サイズに対する倍率、デフォルト 0。縦書き時は親文字の右側面との間隔）。 */
  rubyGap?: number;
  /** 1 行あたりの最大文字数（全角換算。縦書き時は 1 列の字数、未指定時はウィンドウ内幅いっぱいで折り返す）。 */
  lineChars?: number;
  /**
   * 禁則処理の強度（CSS の `line-break`）。
   * `"strict"` は促音・拗音（ッ、ゃ等）や長音記号（ー）の行頭配置も禁止、`"normal"` は標準、`"loose"` は緩め、`"anywhere"` は任意位置で折り返し、`"auto"` はブラウザ標準に委ねる。
   * 未指定時はプレイ言語（`<html lang>`）が日本語・中国語なら `"strict"`、それ以外は `"auto"` となる（カスタム禁則文字セットの個別指定は不可）。
   */
  lineBreak?: "auto" | "strict" | "normal" | "loose" | "anywhere";
  /** 行末の句読点（、。）のぶら下げ組版を有効にするか（CSS の `hanging-punctuation`。対応ブラウザである Safari / iOS でのみ有効）。 */
  hangingPunctuation?: boolean;
  /** 傍点（`{dot …}`）のスタイル（CSS の `text-emphasis-style`、デフォルト `"filled sesame"`。`"filled dot"`, `"open circle"` なども指定可）。 */
  emphasis?: string;
  /**
   * 台詞テキスト外側の括弧・引用符の扱い。
   * `"keep"`（デフォルト）は記述どおり表示し、`"strip"` は台詞先頭と末尾が対になる括弧（「…」『…』“…”"…"）で囲まれている場合に外側の 1 組を除去する（心の声を表す（…）は維持する）。
   * メッセージウィンドウ、NVL、バックログ、吹き出し（`@balloon`）に適用され、`ui.languages` で言語別に切り替え可能（チャット画面では吹き出し自体が括弧の役割を持つため `"keep"` でも「…」『…』を除去する）。
   */
  quotes?: "keep" | "strip";
  /**
   * 文字送り時の 1 文字ごとの出現アニメーション。`"fade"`（デフォルト）はその場でフェードイン、`"none"` は即時表示、`"rise"` は少し下から浮かび上がる。
   * `revealTime` は 1 文字の出現完了までの時間（ミリ秒。省略時は文字送り間隔に応じて最大 120ms、`"none"` では不使用）。文字送り間隔自体はコンフィグと `@text-speed` で決まる。
   * カスタム CSS やプラグインからは公開 CSS 変数 `--lm-reveal-animation`, `--lm-reveal-time`, `--lm-reveal-easing` および文字要素（`.ch`, `.ch.shown`）でカスタマイズできる。
   */
  reveal?: "fade" | "none" | "rise";
  revealTime?: number;
}

export interface UiTone {
  color?: string;
  amount?: number;
  saturation?: number;
  brightness?: number;
  contrast?: number;
}

export interface UiHelpPage {
  title: string;
  /** 説明用の挿絵画像（image ディレクトリからの相対パス）。 */
  image?: string;
  text?: string;
}

export interface UiFace {
  /** `"always"`: 発話者の顔を常に表示、`"offstage"`: 立ち絵が非表示のときのみ表示、`"explicit"`: 話者に連動せず `@face` で明示指定したときのみ表示（`@face-off` で消去）。 */
  show?: "always" | "offstage" | "explicit";
  side?: "left" | "right";
  width?: number;
  height?: number;
  /** 顔グラフィックの固定配置座標（メッセージウィンドウ左上からの px、負値も可）。指定時は `side` より優先され、本文の横オフセットを行わない。 */
  x?: number;
  y?: number;
}

/** 非発話キャラクターの立ち絵トーンダウン方式（`@chara-config` の `focus` と共通）。 */
export const SPRITE_FOCUS_MODES = ["none", "dim", "blur", "dim-blur", "lower", "dim-lower"] as const;
export type SpriteFocusMode = (typeof SPRITE_FOCUS_MODES)[number];

export interface UiChara {
  /** 非発話キャラクターの立ち絵演出。`"none"`: 変化なし（デフォルト）、`"dim"`: 暗くする、`"lower"`: 少し下げる、`"dim-lower"`: 暗くして下げる、`"blur"`: ぼかす、`"dim-blur"`: 暗くしてぼかす。 */
  focus?: SpriteFocusMode;
  /** 暗くする（dim）際の明度倍率（0〜1、デフォルト 0.6）。 */
  dim?: number;
  /** 下げる（lower）際の下方向オフセット量（px、デフォルト 12）。 */
  lower?: number;
  /** 発話開始時にキャラクターの立ち絵を軽く跳ねさせるか。 */
  jump?: boolean;
  /**
   * `true` の場合、未登場キャラクターの登場演出待機中（`@chara` の `wait=true`）も前ページの話者名と本文をウィンドウに残す（旧バージョンの挙動）。
   * デフォルト（`false`）では、前ページの話者がそのキャラクター自身でない限り名前欄と本文をクリアしてから登場させる。
   */
  keepText?: boolean;
}

export interface UiMessage {
  /** メッセージウィンドウの座標とサイズ（px）。未指定の項目はデフォルト配置（画面下部に左右 60px のマージンを空けて配置）に従う。 */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** ウィンドウ内部の余白（px 数値または CSS の `padding` 文字列、例: `"48px 148px 18px 122px"`）。 */
  padding?: number | string;
  background?: string;
  /** ウィンドウ背景画像（image ディレクトリからの相対パス）。ウィンドウ全体に伸縮し、`imageSlice` 指定時は 9-slice で四隅を維持する。 */
  image?: string;
  imageSlice?: UiImageSlice;
  /** ウィンドウ枠線の色（`"none"` で枠線非表示）。 */
  borderColor?: string;
  /** メッセージ領域の背面に敷く背景レイヤー（CSS の `background`、グラデーションなど）。ウィンドウ枠とは独立して画面下部に描画される。 */
  backdrop?: string;
  /** 背面背景レイヤー（backdrop）の高さ（px、デフォルトはウィンドウの高さ）。 */
  backdropHeight?: number;
  /** ウィンドウ四隅の角丸半径（px）。 */
  radius?: number;
  /**
   * ウィンドウ高さを超える本文を改ページせず枠内で縦スクロール表示するか（文字送りに追従して自動スクロールし、マウスホイールで遡って閲覧可能）。
   * ウィンドウ自体の高さは `height`（未指定時はデフォルト高さ）に固定される。
   */
  scroll?: boolean;
  /**
   * 本文を縦書き（右から左への行送り、ルビは親文字の右側）で組版するか。シナリオ途中の `@vertical` コマンドで動的に切り替え可能。
   * 座標・サイズ未指定時は画面右側に縦長ウィンドウとして配置される（`@balloon` の吹き出しは横書きのまま）。
   */
  vertical?: boolean;
  /**
   * `true` の場合、クリックでページ送りした後も次の本文行に到達するまで前ページの話者名と本文をウィンドウ上に残す（v0.4.1 以前の挙動）。
   * デフォルト（`false`）では TyranoScript の `[p]` と同様、ページ送り直後の最初の演出コマンド（背景変更、立ち絵操作、待機など）の時点でテキストを消去しウィンドウ枠のみ残す
   * （個別の背景変更でのみテキストを残したい場合は `@bg` の `keep-text=true` を使用）。
   */
  keepText?: boolean;
}

export interface UiTap {
  /** タップ位置に表示するエフェクト画像（image ディレクトリからの相対パス）。 */
  image?: string;
  /** タップ時に再生する効果音（sound ディレクトリからの相対パス）。 */
  se?: string;
  /** エフェクト画像の表示幅（px、デフォルトは元画像のサイズ）。 */
  size?: number;
  /** エフェクトの表示から消滅までの持続時間（ミリ秒、デフォルト 400）。 */
  time?: number;
}

export interface UiName {
  /** 名前欄の表示位置（メッセージウィンドウ左上からの相対 px）。 */
  x?: number;
  y?: number;
  size?: number;
  color?: string;
  background?: string;
  /** 名前欄の背景画像（image ディレクトリからの相対パス）。`imageSlice` 指定時は 9-slice で四隅を維持する。 */
  image?: string;
  imageSlice?: UiImageSlice;
  /** 名前欄の枠線の色（`"none"` で枠線非表示）。 */
  borderColor?: string;
  /** フォントファミリー（CSS の `font-family`）。 */
  font?: string;
  /** フォントの太さ（CSS の `font-weight`）。 */
  weight?: string | number;
  letterSpacing?: string;
  /** 文字影（CSS の `text-shadow`）。 */
  shadow?: string;
  /** 名前欄の内側余白（CSS の `padding`）。 */
  padding?: string;
  /** 行高（フォントサイズに対する倍率、デフォルト 1.4）。 */
  lineHeight?: number;
  /** 話者名の左側に引く縦アクセント線の色。 */
  rule?: string;
}

export const GLYPH_SHAPES = ["diamond", "triangle", "dot", "bar"] as const;

export interface UiGlyph {
  /** クリック待ちグリフとして表示する文字（デフォルト `"▼"`）。 */
  text?: string;
  /** クリック待ちグリフの画像（image ディレクトリからの相対パス。`text` より優先）。 */
  image?: string;
  color?: string;
  /** 文字や画像の代わりに描画する内蔵ベクター形状（`image` や `text` より優先）。 */
  shape?: (typeof GLYPH_SHAPES)[number];
  /** グリフのアニメーション方式（`"breathe"` は緩やかな拡縮と明滅）。 */
  motion?: "bounce" | "blink" | "breathe" | "none";
  /** グリフの表示サイズ（本文フォントサイズに対する倍率、デフォルト 0.7）。 */
  size?: number;
  /** 本文末尾とグリフの間隔（グリフサイズに対する倍率、デフォルト 0.3。縦書き時は上下方向の間隔）。 */
  gap?: number;
}

export const CHOICE_ORNAMENTS = ["none", "brackets", "underline"] as const;
/** 選択肢コンテナの配置モード（`ui.choice.position`）。`"avoid-faces"` は立ち絵の顔領域と重なる場合のみ高さを自動調整し、`"inline"` は本文の末尾に直接選択肢行を並べる（サウンドノベル形式）。 */
export const CHOICE_POSITIONS = ["center", "top", "bottom", "avoid-faces", "inline"] as const;

export interface UiChoice {
  /** 選択肢ボタンの基準幅（px、デフォルト 560）。 */
  width?: number;
  size?: number;
  /** 選択肢ボタン間の縦間隔（px）。 */
  gap?: number;
  color?: string;
  background?: string;
  hoverBackground?: string;
  borderColor?: string;
  /** 通常時およびホバー時のボタン背景画像（image ディレクトリからの相対パス）。`imageSlice` 指定時は 9-slice で四隅を維持する。 */
  image?: string;
  hoverImage?: string;
  imageSlice?: UiImageSlice;
  /** フォントファミリー（CSS の `font-family`）。 */
  font?: string;
  /** フォントの太さ（CSS の `font-weight`）。 */
  weight?: string | number;
  letterSpacing?: string;
  /** 行高（フォントサイズに対する倍率）。 */
  lineHeight?: number;
  /** ボタン内テキストの行揃え（デフォルト `"center"`）。 */
  align?: "left" | "center" | "right";
  /** ボタン内側の余白（CSS の `padding`）。 */
  padding?: string;
  /** ボタン外側の余白（CSS の `margin`）。 */
  margin?: string;
  /** ボタンの最小高さ（px）。 */
  minHeight?: number;
  /** ボタン幅を `width` に固定して長文を折り返すか（デフォルトは `width` を最小幅としてテキスト長に合わせて広がる）。 */
  fixedWidth?: boolean;
  /** ボタン四隅の角丸半径（px）。 */
  radius?: number;
  /** ボタン背面のすりガラスぼかし強度（px 数値または CSS の `backdrop-filter` 文字列）。 */
  blur?: number | string;
  /** 文字影（CSS の `text-shadow`）。 */
  shadow?: string;
  /** ホバー・フォーカス時の文字色、枠線色、およびボックス影（CSS の `box-shadow`）。 */
  hoverColor?: string;
  hoverBorderColor?: string;
  hoverShadow?: string;
  /** ボタンの装飾スタイル（`"brackets"`: 左右括弧、`"underline"`: 下線）。 */
  ornament?: (typeof CHOICE_ORNAMENTS)[number];
  /** 装飾の色（未指定時は枠線色に従う）。 */
  ornamentColor?: string;
  /** 選択肢の表示中にメッセージウィンドウを非表示にするか。 */
  hideMessage?: boolean;
  /** ボタンの固定高さ（px）。 */
  height?: number;
  /** 先頭ボタンの上端 Y 座標（px）。未指定時は `position` に従って垂直配置する。 */
  y?: number;
  /**
   * 選択肢コンテナの配置方式。`"center"` は画面垂直中央、`"top"` は上部、`"bottom"` はメッセージウィンドウ直上（ウィンドウ非表示時は画面下部）。
   * `"avoid-faces"`（デフォルト）は垂直中央を基準とし、立ち絵の顔領域（`cast.json` の立ち絵セットの `face`、未定義時は画像から推定）と重なる場合のみ重ならない最も近い高さへ移動する。
   * `y` が明示されている場合、`"top"` と `"bottom"` は無視され、`"avoid-faces"` は `y` を基準位置として顔回避を行う（`position` 省略かつ `y` 指定時は `y` 固定）。
   * `"inline"` は独立したオーバーレイを出さず現在の本文末尾に選択肢テキストを直接追加し、選択後も本文の一部として残す（NVL 時は段落と同様に蓄積。プラグインの `screens.choice` やチャット画面では無効）。
   */
  position?: (typeof CHOICE_POSITIONS)[number];
  /** 選択肢表示中にステージ全面へ敷くオーバーレイ画像（image ディレクトリからの相対パス）。 */
  backdrop?: string;
  /** 選択済み（遷移先が既読）の選択肢テキスト色（未指定時は通常色より少し薄く表示）。 */
  readColor?: string;
}

/** チャット吹き出し上の話者名表示モード（`ui.chat.showName`）。 */
export const CHAT_NAME_MODES = ["always", "first", "none"] as const;

/**
 * チャット画面（`@liminalia/std` の `@chat-open` / `@chat`）の配色とレイアウト設定（色は CSS カラー値、長さは px）。
 * `dialogue: true` にすると、通常のシナリオ記法のまま台詞を左右の吹き出し、地の文を中央の注記行としてゲーム画面全体のチャットタイムラインに積み上げる
 * （`@nvl on`, `@vertical on`, `@balloon on` の区間は通常のメッセージウィンドウ描画に戻る）。
 */
export interface UiChat {
  /** 通常の台詞・地の文・選択肢をチャット画面形式で描画するか。 */
  dialogue?: boolean;
  /** 自分側（右側吹き出し）として扱う話者名（`@chat-open me=` 指定時はそちらを優先）。テーマ切り替え時も維持される。 */
  me?: string;
  /** チャット画面上部のヘッダータイトル（`dialogue: true` で `@chat-open` 未実行時の表示名。未指定時はヘッダーバーを非表示）。テーマ切り替え時も維持される。 */
  title?: string;
  /** フォントサイズ（px。デフォルトは `@chat` 画面が 16、`dialogue` モードが 26）とフォントファミリー（CSS の `font-family`）。 */
  size?: number;
  font?: string;
  /** 基本文字色（地の文の注記行および `@chat` での相手側吹き出しのデフォルト文字色）。 */
  color?: string;
  /** チャット画面の背景（CSS の `background`、単色やグラデーション）およびその上にタイル反復する背景画像（image からの相対パス）。 */
  background?: string;
  image?: string;
  /** 上部ヘッダーバーの背景色と文字色。 */
  headBackground?: string;
  headColor?: string;
  /** 相手側（左側）吹き出しの背景色と文字色。 */
  otherBackground?: string;
  otherColor?: string;
  /** 自分側（右側）吹き出しの背景色と文字色。 */
  meBackground?: string;
  meColor?: string;
  /** 吹き出しの角丸半径（px、デフォルト 16）と発話者側コーナーの角丸半径（px、デフォルト 4）。 */
  radius?: number;
  tailRadius?: number;
  /** 話者名の文字色と、地の文（注記行）の文字色。 */
  nameColor?: string;
  noteColor?: string;
  /** 相手側話者名の表示頻度。`"always"`: 毎回表示（デフォルト）、`"first"`: 話者が切り替わった最初の吹き出しのみ、`"none"`: 非表示。 */
  showName?: (typeof CHAT_NAME_MODES)[number];
  /** 相手側吹き出しの横に円形アイコンを表示するか（キャストの顔画像、未登録なら話者名の先頭 1 文字）。`faceSize` はアイコン直径（px、デフォルト 56）。 */
  showFace?: boolean;
  faceSize?: number;
  /** `dialogue` モードで選択肢を表示する際の下部パネル背景色（ボタン自体の外観は `ui.choice` に従う）。 */
  choiceBackground?: string;
  /** 相手側吹き出しを表示する前にタイピングインジケータ（「…」）を出す時間（ミリ秒、デフォルト 0 で非表示。スキップ中や既読ページでは省略）。 */
  typing?: number;
}

/** 読了ページをチャット履歴として蓄積するためのランタイムオプション（`options.chatDialogue` 用）を抽出する。`dialogue: true` でなければ `undefined`。 */
export function chatDialogueOption(ui: UiConfig | undefined): { me?: string; title?: string } | undefined {
  const c = ui?.chat;
  if (c?.dialogue !== true) return undefined;
  return { ...(c.me ? { me: c.me } : {}), ...(c.title ? { title: c.title } : {}) };
}

export interface UiSystem {
  /**
   * ベースにした UI テーマプリセット名（Studio の設定画面で選択した `default`, `washi`, `night`, `pastel`, `terminal` など）。
   * 実際の描画スタイルはテーマ適用時に展開された以下の各プロパティで決まり、このフィールドは後から個別調整した際にも元プリセットを識別するために保持される。
   */
  preset?: string;
  /** システム画面（メニュー、セーブ、コンフィグ、バックログなど）のベースカラースキーム。 */
  theme?: "dark" | "light";
  /** 選択状態や強調要素のアクセントカラー。 */
  accent?: string;
  /** システム画面のフォントファミリー。 */
  font?: string;
  /** システム画面の基本文字色（補助テキストはこの色の不透明度を下げて生成される）。 */
  fg?: string;
  /** システム画面の背景色（セーブ、コンフィグ、バックログ等の全画面オーバーレイおよびメニュー・確認ダイアログのパネル背景）。 */
  screenBg?: string;
  /** ボタンやタブの背景色（ホバー・アクティブ時の色はこの色に `accent` を混色して生成される）。 */
  controlBg?: string;
  /** 境界線の色（補助罫線はこの色の不透明度を下げて生成される）。 */
  border?: string;
  /** ボタンおよびパネル四隅の角丸半径（px、デフォルト 4）。 */
  radius?: number;
  /** タイトル画面の背景（CSS の `background`、単色やグラデーション。`ui.title.background` の画像がある場合は背面に敷かれる）。 */
  titleBg?: string;
  /** タイトル画面ボタンの背景色（背景イラスト上での視認性確保用。省略時は `controlBg` を使用）。 */
  titleButtonBg?: string;
  /** タイトルロゴテキストの文字影（CSS の `text-shadow`）。 */
  titleShadow?: string;
  /** システム画面の各パーツに使用するカスタム画像設定。 */
  images?: UiSystemImages;
}

/** エンディング画面における終幕表記（`ui.ending.mark`、例: 「終」）の配置位置（`"below"`: タイトルの下、`"above"`: 上、`"none"`: 非表示）。 */
export const ENDING_MARK_PLACES = ["below", "above", "none"] as const;

/**
 * エンディングタイトル画面（`@title-screen ending=` 実行時、タイトルへ戻る前に表示される画面）の外観設定（色は CSS カラー値、長さは px）。
 * 未指定項目はシステム画面の配色（背景: `system.titleBg`、文字: `system.fg`、種別ラベルと区切り線: `system.accent`、終幕表記: 補助文字色）と本文フォントにフォールバックする。
 * 表示文言（「終」などの終幕表記や種別ラベル）は UI 文字列テーブル（`ending.mark`, `ending.kinds.<種別>`）および liminalia.json の `endingKinds` で変更できる。
 */
export interface UiEnding {
  /** 背景色またはグラデーション（CSS の `background`）。 */
  background?: string;
  /** 背景画像（backgrounds ディレクトリからの相対パス。画面全体に `cover` で配置）。 */
  image?: string;
  /** フォントファミリー（CSS の `font-family`）。 */
  font?: string;
  /** エンディングタイトルの文字色とフォントサイズ（px、デフォルト 48）。 */
  color?: string;
  size?: number;
  /** エンディングタイトルの字間（CSS の `letter-spacing`、デフォルト `0.16em`）。 */
  letterSpacing?: string;
  /** 種別ラベル（`title=` 併用時にタイトル上部に添える "BAD END" など）の文字色。 */
  kindColor?: string;
  /** タイトルと終幕表記の間の区切り線の色（`"none"` で非表示）。 */
  rule?: string;
  /** 終幕表記（「終」など）の文字色とフォントサイズ（px、デフォルト 26）。 */
  markColor?: string;
  markSize?: number;
  /** 終幕表記の配置位置。`"below"`: タイトルの下（デフォルト）、`"above"`: タイトルの上、`"none"`: 非表示（区切り線も非表示）。 */
  mark?: (typeof ENDING_MARK_PLACES)[number];
}

/** NVL モードで段落を積む垂直位置（`"top"`: 上詰め、`"center"`: 中央揃え、`"bottom"`: 下詰めで古い段落を上へ押し上げる）。 */
export const NVL_VALIGNS = ["top", "center", "bottom"] as const;

/** NVL モード（`@nvl on`）の外観設定（色は CSS カラー値、長さは px）。 */
export interface UiNvl {
  /** 背景色またはグラデーション（CSS の `background`、デフォルトは暗色半透明）。 */
  background?: string;
  /** 背景画像（image ディレクトリからの相対パス。`background` の上に画面全体へ `cover` で重ねる）。 */
  image?: string;
  /** テキスト領域の外周余白（px。単一数値なら四辺共通、4 要素なら `[上, 右, 下, 左]`、デフォルト `[72, 150, 96, 150]`）。 */
  padding?: UiImageSlice;
  /** テキストの行揃え（`"left"`, `"center"`, `"right"`）。 */
  align?: "left" | "center" | "right";
  /** 段落の垂直配置位置（デフォルト `"bottom"`）。 */
  valign?: (typeof NVL_VALIGNS)[number];
  /** フォントファミリー（CSS の `font-family`。プレイヤーがコンフィグでフォントを選択している場合はそちらを優先）。 */
  font?: string;
  /** 文字色。 */
  color?: string;
  /** フォントサイズ（px。コンフィグの文字サイズ倍率が乗算される）。 */
  size?: number;
  /** 行高（フォントサイズに対する倍率）。 */
  lineHeight?: number;
  /** 各段落表示時のフェードイン時間（ミリ秒。0 または省略時はフェードなし）。 */
  fade?: number;
  /** 台詞段落の先頭に話者名を表示するか（デフォルト `true`）。 */
  names?: boolean;
}

/**
 * 章扉・章末画面（`@chapter-card`, `@chapter-end`）の外観設定（色は CSS カラー値、長さは px）。
 * 未指定項目はシステム画面の配色（背景: `system.titleBg`、文字: `system.fg`、章番号と区切り線: `system.accent`、副題: 補助文字色）と本文フォントにフォールバックする。
 * 章末の終幕文字（「完」など）は UI 文字列テーブル（`chapter.end`）またはコマンドの `text=` で変更でき、背景画像はコマンド側の `image=` 指定があればそちらを優先する。
 */
export interface UiChapter {
  /** 背景色またはグラデーション（CSS の `background`）。 */
  background?: string;
  /** 背景画像（backgrounds ディレクトリからの相対パス。画面全体に `cover` で配置）。 */
  image?: string;
  /** フォントファミリー（CSS の `font-family`）。 */
  font?: string;
  /** 章タイトルの文字色。 */
  color?: string;
  /** 章タイトルの基準フォントサイズ（px、デフォルト 52。章末タイトルはその 8/13、縦長画面の章扉は 10/13 にスケールされる）。 */
  size?: number;
  /** 章タイトルの字間（CSS の `letter-spacing`、デフォルト `0.12em`）。 */
  letterSpacing?: string;
  /** 章番号（「第一章」など）および区切り線の色。 */
  accent?: string;
  /** 章番号のフォントサイズ（px、デフォルト 22）。 */
  numberSize?: number;
  /** 副題の文字色とフォントサイズ（px、デフォルト 18）。 */
  subtitleColor?: string;
  subtitleSize?: number;
  /** 章タイトルと副題の間の区切り線の色（`"none"` で非表示）。 */
  rule?: string;
  /** 章末表記（「完」など）の文字色とフォントサイズ（px、デフォルト 44）。 */
  endColor?: string;
  endSize?: number;
}

/**
 * システム画面用のカスタム画像アセット設定。
 * `screen` は全画面オーバーレイ（セーブ、ロード、コンフィグ、バックログなど）の背景画像（backgrounds からの相対パス）、
 * `button` / `buttonHover` はボタン背景（タイトル画面を含む）、`frame` はメニューや確認ダイアログのパネル背景（以上 3 つは image からの相対パス）。
 * ボタンとパネル画像は要素サイズに合わせて伸縮し、`buttonSlice` / `frameSlice` 指定時は 9-slice で四隅を維持する。
 */
export interface UiSystemImages {
  screen?: string;
  button?: string;
  buttonHover?: string;
  frame?: string;
  /** ボタンおよびフレーム画像の 9-slice 切り出し幅（指定時は四隅を引き伸ばさない）。 */
  buttonSlice?: UiImageSlice;
  frameSlice?: UiImageSlice;
  /** スライダーつまみ（thumb）のカスタム画像（image ディレクトリからの相対パス）。 */
  sliderThumb?: string;
}

export interface UiTitle {
  /** タイトル画面の背景画像（backgrounds ディレクトリからの相対パス）。 */
  background?: string;
  /** タイトル画面の BGM（bgm ディレクトリからの相対パス）。 */
  bgm?: string;
  /** タイトル画面 BGM の再生音量（0〜100、デフォルト 100）。 */
  bgmVolume?: number;
  /** 「つづきから」選択時にロード画面を開かず、最新セーブ（通常・クイック・オートセーブの中で最新のもの）から即座に再開するか。 */
  resume?: boolean;
  /** 作品タイトルテキストの代わりに表示するロゴ画像（image ディレクトリからの相対パス）。 */
  logo?: string;
  /** 作品タイトルテキストを表示するか（デフォルト `true`。`logo` 指定時はデフォルト非表示）。 */
  showName?: boolean;
  /** タイトル画面メニューボタン群のレイアウト設定。 */
  menu?: UiTitleMenu;
  /**
   * クリア進行状況などに応じたタイトル画面の条件付きバリエーション配列。
   * `if`（`system.*` 変数の条件式）が真となる最初の要素が選ばれ、記述されたプロパティのみベースのタイトル設定を上書きする。
   * 例: `[{ "if": "(system.cleared_true)", "background": "title_after.png", "bgm": "title2.ogg" }]`
   */
  variants?: UiTitleVariant[];
}

export interface UiTitleMenu {
  /** タイトルロゴとメニューボタン群の水平配置（デフォルト `"center"`）。 */
  align?: "left" | "center" | "right";
  /** メニューボタンの並び方向（デフォルト `"column"`）。 */
  direction?: "column" | "row";
  /** メニューボタン間の間隔（px、デフォルト 14）。 */
  gap?: number;
  /** メニューボタンの最小幅（px、デフォルト 280）。 */
  width?: number;
}

export type UiTitleVariant = Omit<UiTitle, "variants" | "menu"> & { if: string };

/** 現在の進行状態（`test` が真を返す最初の `variants` 要素）を反映したタイトル画面設定を返す。 */
export function resolveTitle(title: UiTitle | undefined, test: (condition: string) => boolean): Omit<UiTitle, "variants"> | undefined {
  if (!title) return undefined;
  const { variants, ...base } = title;
  const hit = variants?.find((v) => test(v.if));
  if (!hit) return base;
  const { if: _if, ...over } = hit;
  return { ...base, ...over };
}

/** ゲーム中のメニューバーに配置可能な組み込みアクション一覧。 */
export const MENU_BAR_ITEMS = ["quick-save", "quick-load", "save", "load", "auto", "skip", "rollback", "rollforward", "prev-choice", "next-choice", "next-unread", "backlog", "replay-voice", "items", "config", "help", "screenshot", "hide", "title", "fullscreen"] as const;
/** メニューバーに配置できる項目識別子。組み込みアクションのほか、`"screen:<名前>"` でプラグイン登録画面（`system.defineScreen`）を開くボタンも配置できる。 */
export type MenuBarItem = (typeof MENU_BAR_ITEMS)[number] | `screen:${string}`;
/** 値がプラグインカスタム画面を開くメニューバー項目（`"screen:<名前>"`）か判定する。 */
export function isScreenMenuItem(item: unknown): item is `screen:${string}` {
  return typeof item === "string" && /^screen:[A-Za-z0-9_.-]+$/.test(item);
}
/** `ui.menuBar.items` 未指定時に表示するデフォルト項目一覧（巻き戻し・進み直し・選択肢ジャンプ系は明示指定時のみ表示）。 */
export const DEFAULT_MENU_BAR_ITEMS: readonly MenuBarItem[] = ["quick-save", "quick-load", "save", "load", "auto", "skip", "backlog", "config", "hide", "title"];
export const MENU_BAR_POSITIONS = ["bottom-right", "bottom-left", "bottom-center", "top-right", "top-left", "hidden"] as const;
/** 起動スプラッシュ演出の設定（`ui.splash`）。 */
export interface UiSplash {
  /** 順番に表示するロゴスライド配列。`image` は image ディレクトリからの相対パス、`background` は背景色、`time` は表示時間（ミリ秒、デフォルト 2500）。 */
  logos?: { image: string; background?: string; time?: number }[];
  /** 注意書きスライド設定。`blocks` は見出し（`label`）と本文（`text`、改行区切り）の配列、`time` は自動進行までの時間（ミリ秒、デフォルト 6000）、`auto: false` の場合は入力があるまで待機する。 */
  notice?: { title?: string; blocks?: { label?: string; text: string }[]; background?: string; color?: string; time?: number; auto?: boolean };
  /** クリックやキー入力でスプラッシュをスキップして次へ進めるか（デフォルト `true`）。 */
  skip?: boolean;
  /** スプラッシュ終了時に背景色をフェードアウトさせる時間（ミリ秒、デフォルト 600）。 */
  fade?: number;
}

/** オート再生中・スキップ中インジケータの表示位置候補（`ui.indicator`）。 */
export const INDICATOR_POSITIONS = ["top-left", "top-right", "bottom-left", "bottom-right", "hidden"] as const;

export interface UiMenuBar {
  /** 表示するボタン項目と並び順（指定した項目のみを配列順に配置する）。 */
  items?: MenuBarItem[];
  /** メニューバーの配置位置（`"hidden"` で非表示。非表示時も右クリックや Esc のポーズメニューから各機能を利用可能。デフォルト `"bottom-right"`）。 */
  position?: (typeof MENU_BAR_POSITIONS)[number];
  /**
   * メニューバー左端の X 座標（px、ゲーム画面座標系）。指定時は `position` の左右配置より優先される（`position: "hidden"` の場合は非表示のまま）。
   */
  x?: number;
  /** メニューバー上端の Y 座標（px、ゲーム画面座標系）。指定時は `position` の上下配置より優先される。 */
  y?: number;
  /**
   * タッチデバイス向けに表示するフローティングメニューボタン（メニューバー非表示時でもタッチ操作でメニューを開けるようにするため）。
   * `false` で非表示にする（タッチ長押しやプロジェクト独自のメニューボタンを使う場合）。
   */
  touchButton?: boolean;
  /** 各ボタンの通常時アイコン画像（アクション名 → image ディレクトリからの相対パス。指定したボタンはテキストラベルの代わりに画像を表示）。 */
  images?: Partial<Record<MenuBarItem, string>>;
  /** 画像ボタンの表示幅（px。指定時はこの幅に合わせて元画像のアスペクト比から高さを算出し、未指定時は既定の 44×28 枠内に収める）。 */
  imageWidth?: number;
  /** オート再生・スキップ有効中に差し替えるアクティブ状態のボタン画像。 */
  activeImages?: Partial<Record<MenuBarItem, string>>;
  /** ホバー時（タッチ端末ではタッチ中）のボタン画像。 */
  hoverImages?: Partial<Record<MenuBarItem, string>>;
  /** 押下中（active）のボタン画像。 */
  pressedImages?: Partial<Record<MenuBarItem, string>>;
  /** ボタンの表示テキストラベルの上書きマップ（アクション名 → 表示文字列）。 */
  labels?: Partial<Record<MenuBarItem, string>>;
  /** テキストボタンの文字色（デフォルトは半透明の白）。 */
  color?: string;
  /** メニューバー文字のドロップシャドウ（CSS の `text-shadow`）。 */
  shadow?: string;
  /**
   * メッセージウィンドウ消去時（`@window hide` 等）にメニューバーも連動して隠すか（デフォルト `true`。`false` ならウィンドウ消去中もバーを残す）。
   * シーン転換やトランジション暗転に伴う一時的なウィンドウ非表示中は、この設定に関わらずメニューバーも非表示になる。
   */
  hideWithWindow?: boolean;
}

export interface UiDefaults {
  /** 1 文字あたりの表示間隔（ミリ秒、0〜80）。 */
  textSpeed?: number;
  /** オート再生時のページ待機時間（ミリ秒、500〜5000）。 */
  autoWait?: number;
  /** マスター音量（0〜100）。 */
  master?: number;
  bgm?: number;
  se?: number;
  ambience?: number;
  voice?: number;
  /** 未読テキストもスキップ対象にするか。 */
  skipUnread?: boolean;
  /** 選択肢を選んだ後もオート再生・スキップ状態を継続するか（デフォルト `false`）。 */
  autoAfterChoice?: boolean;
  skipAfterChoice?: boolean;
  /** 初回起動時にフルスクリーン表示で開始するか（デスクトップ版のみ有効）。 */
  fullscreen?: boolean;
  /** メッセージウィンドウ背景の不透明度（0〜100 %、ウィンドウ背景色のアルファ値に乗算）。 */
  windowOpacity?: number;
  /** 文字サイズの拡大率（80〜200 %）。 */
  textScale?: number;
  /** ボイス再生中に BGM 音量を自動で下げる（ダッキングする）か（デフォルト `true`）。 */
  duckBgm?: boolean;
}

export const UI_KEY_ACTIONS = ["advance", "menu", "backlog", "hide", "auto", "skip", "quickSave", "quickLoad", "save", "load", "config", "rollback", "rollforward", "prevChoice", "nextChoice", "nextUnread", "screenshot", "mute", "replayVoice", "copyText"] as const;
export type UiKeyAction = (typeof UI_KEY_ACTIONS)[number];

/**
 * 各操作のデフォルトキー割り当て（`ui.keys` で未指定の操作に適用）。
 * プレイヤー設定またはプロジェクトの `ui.keys` で別の操作に割り当てられたキーは、デフォルト割り当てから自動的に除外される（`resolveKeys`）。
 * 特定の操作のキー割り当てを完全に無効化する場合は `ui.keys` で空配列 `[]` を指定する。
 */
export const DEFAULT_KEYS: Readonly<Record<UiKeyAction, readonly string[]>> = {
  advance: ["Enter", " "],
  menu: ["Escape"],
  backlog: ["b", "B"],
  hide: ["h", "H", "Delete"],
  auto: ["a", "A"],
  // 押すごとにスキップをトグル切り替えする（Ctrl キー押下中の一時スキップとは別枠）
  skip: ["Tab"],
  quickSave: ["s", "S"],
  quickLoad: ["l", "L"],
  save: [],
  load: [],
  config: ["c", "C"],
  rollback: ["PageUp"],
  rollforward: ["PageDown"],
  prevChoice: [],
  nextChoice: [],
  nextUnread: [],
  screenshot: [],
  // プロジェクトやプレイヤーが他操作に割り当てている場合はそちらを優先する
  mute: ["m", "M"],
  // 現在表示中ページのボイスを再生し直す
  replayVoice: ["v", "V"],
  // 現在表示中ページの本文をクリップボードへコピーする（未割り当てでもテキスト未選択時の Ctrl+C / Cmd+C でコピー可能）
  copyText: [],
};

export const SAVE_SLOTS = { min: 8, max: 200, step: 8, default: 48 } as const;
export const BACKLOG_PAGES = { min: 10, max: 2000, default: 300 } as const;
export const AUTOSAVE_SLOTS = { min: 0, max: 10, default: 3 } as const;
export const QUICK_SLOTS = { min: 1, max: 10, default: 3 } as const;

export interface UiAutosave {
  slots?: number;
  leave?: boolean;
  on?: UiAutosaveOn;
}

/** オートセーブを実行する追加トリガー設定（`ui.autosave.on`）。 */
export interface UiAutosaveOn {
  /** 選択肢の表示時にオートセーブするか（デフォルト `true`）。 */
  choice?: boolean;
  /** 章の開始時にオートセーブするか（デフォルト `false`）。 */
  chapter?: boolean;
  /** 指定ページ数を読み進めるごとにオートセーブする間隔（0 または未指定で無効）。 */
  pages?: number;
}

/** `ui.autosave.on` にデフォルト値を補完したオートセーブ実行条件を返す。 */
export function autosaveTimings(ui: UiConfig | undefined): { choice: boolean; chapter: boolean; pages: number } {
  const on = ui?.autosave?.on;
  const pages = on?.pages;
  return { choice: on?.choice !== false, chapter: on?.chapter === true, pages: typeof pages === "number" && Number.isFinite(pages) && pages > 0 ? Math.round(pages) : 0 };
}

/** 有効範囲（0〜10）にクランプしたオートセーブスロット数を返す（0 はオートセーブ無効）。 */
export function autosaveSlotCount(ui: UiConfig | undefined): number {
  const n = ui?.autosave?.slots;
  if (typeof n !== "number" || !Number.isFinite(n)) return AUTOSAVE_SLOTS.default;
  return Math.min(AUTOSAVE_SLOTS.max, Math.max(AUTOSAVE_SLOTS.min, Math.round(n)));
}

/** 有効範囲（1〜10）にクランプしたクイックセーブスロット数を返す。 */
export function quickSlotCount(ui: UiConfig | undefined): number {
  const n = ui?.quickSave?.slots;
  if (typeof n !== "number" || !Number.isFinite(n)) return QUICK_SLOTS.default;
  return Math.min(QUICK_SLOTS.max, Math.max(QUICK_SLOTS.min, Math.round(n)));
}

/** 8 の倍数に切り上げ、有効範囲（8〜200）にクランプした通常セーブスロット数を返す。 */
export function saveSlotCount(ui: UiConfig | undefined): number {
  const n = ui?.saveSlots;
  if (typeof n !== "number" || !Number.isFinite(n)) return SAVE_SLOTS.default;
  return Math.min(SAVE_SLOTS.max, Math.max(SAVE_SLOTS.min, Math.ceil(n / SAVE_SLOTS.step) * SAVE_SLOTS.step));
}

/** 有効範囲（10〜2000）にクランプしたバックログ保持ページ数を返す。 */
export function backlogPages(ui: UiConfig | undefined): number {
  const n = ui?.backlog;
  if (typeof n !== "number" || !Number.isFinite(n)) return BACKLOG_PAGES.default;
  return Math.min(BACKLOG_PAGES.max, Math.max(BACKLOG_PAGES.min, Math.round(n)));
}

/** 指定アクションに対する有効キー配列を返す（プロジェクトの `ui.keys` で他操作に割り当て済みのキーはデフォルトから除外）。 */
export function keysFor(ui: UiConfig | undefined, action: UiKeyAction): readonly string[] {
  return resolveKeys(ui)[action];
}

/**
 * 全アクションのキー割り当てを解決する。優先順位は「プレイヤー設定（コンフィグのキー設定）→ プロジェクトの `ui.keys` → デフォルト割り当て」。
 * プレイヤーまたはプロジェクトがいずれかの操作に明示割り当てしたキーは、他の操作のデフォルト割り当てから自動的に除外される（例: `" "` を `hide` に割り当てた場合、デフォルト `advance` の `" "` は無効化される）。
 */
export function resolveKeys(ui: UiConfig | undefined, player: Readonly<Record<string, readonly string[] | undefined>> = {}): Record<UiKeyAction, readonly string[]> {
  const explicit = (action: UiKeyAction): readonly string[] | undefined => player[action] ?? ui?.keys?.[action];
  const taken = new Set<string>();
  for (const action of UI_KEY_ACTIONS) for (const k of explicit(action) ?? []) taken.add(k);
  const out = {} as Record<UiKeyAction, readonly string[]>;
  for (const action of UI_KEY_ACTIONS) out[action] = explicit(action) ?? DEFAULT_KEYS[action].filter((k) => !taken.has(k));
  return out;
}

/** `ui.system.images` で指定可能なプロパティ名一覧。 */
export const SYSTEM_IMAGE_KEYS = ["screen", "button", "buttonHover", "frame", "buttonSlice", "frameSlice", "sliderThumb"] as const;

/** `UiConfig` 内で参照されている全アセットファイル（対象フォルダ、相対パス、設定箇所パス）を抽出する（未存在アセット検査用）。 */
export function uiAssetReferences(ui: UiConfig | undefined): { folder: string; path: string; where: string }[] {
  const out: { folder: string; path: string; where: string }[] = [];
  const add = (folder: string, path: string | undefined, where: string) => {
    if (typeof path === "string" && path !== "") out.push({ folder, path, where: `ui.${where}` });
  };
  for (const [i, f] of (Array.isArray(ui?.fonts) ? ui.fonts : []).entries()) add("others", f?.file, `fonts[${i}].file`);
  add("others", ui?.text?.fontFile, "text.fontFile");
  add("images", ui?.message?.image, "message.image");
  add("images", ui?.name?.image, "name.image");
  add("images", ui?.glyph?.image, "glyph.image");
  add("images", ui?.choice?.image, "choice.image");
  add("images", ui?.choice?.hoverImage, "choice.hoverImage");
  add("images", ui?.choice?.backdrop, "choice.backdrop");
  add("images", ui?.chat?.image, "chat.image");
  add("backgrounds", ui?.ending?.image, "ending.image");
  add("backgrounds", ui?.chapter?.image, "chapter.image");
  add("images", ui?.nvl?.image, "nvl.image");
  for (const [name, style] of Object.entries(ui?.nvlStyles ?? {})) add("images", style?.image, `nvlStyles.${name}.image`);
  add("backgrounds", ui?.title?.background, "title.background");
  add("bgm", ui?.title?.bgm, "title.bgm");
  add("images", ui?.title?.logo, "title.logo");
  add("backgrounds", ui?.system?.images?.screen, "system.images.screen");
  add("images", ui?.system?.images?.button, "system.images.button");
  add("images", ui?.system?.images?.buttonHover, "system.images.buttonHover");
  add("images", ui?.system?.images?.frame, "system.images.frame");
  add("images", ui?.system?.images?.sliderThumb, "system.images.sliderThumb");
  for (const group of ["images", "activeImages", "hoverImages", "pressedImages"] as const) {
    for (const [item, path] of Object.entries(ui?.menuBar?.[group] ?? {})) add("images", path, `menuBar.${group}.${item}`);
  }
  for (const [i, p] of (Array.isArray(ui?.help?.pages) ? ui.help.pages : []).entries()) add("images", p?.image, `help.pages[${i}].image`);
  for (const [i, l] of (Array.isArray(ui?.splash?.logos) ? ui.splash.logos : []).entries()) add("images", l?.image, `splash.logos[${i}].image`);
  for (const [i, v] of (Array.isArray(ui?.title?.variants) ? ui.title.variants : []).entries()) {
    add("backgrounds", v?.background, `title.variants[${i}].background`);
    add("bgm", v?.bgm, `title.variants[${i}].bgm`);
    add("images", v?.logo, `title.variants[${i}].logo`);
  }
  // backgroundTones はオブジェクトのキー自体が背景画像のファイルパスを表す
  if (ui?.backgroundTones && typeof ui.backgroundTones === "object") for (const image of Object.keys(ui.backgroundTones)) add("backgrounds", image, `backgroundTones.${image}`);
  add("images", ui?.cursor?.image, "cursor.image");
  add("images", ui?.tap?.image, "tap.image");
  add("se", ui?.tap?.se, "tap.se");
  for (const kind of UI_SOUND_KINDS) add("se", ui?.sound?.ui?.[kind], `sound.ui.${kind}`);
  add("bgm", ui?.settings?.samples?.bgm, "settings.samples.bgm");
  add("se", ui?.settings?.samples?.se, "settings.samples.se");
  add("voice", ui?.settings?.samples?.voice, "settings.samples.voice");
  for (const e of systemVoiceEntries(ui?.systemVoice)) add("voice", e.file, e.where);
  // 言語別オーバーライド（ui.languages）内のフォントおよび画像参照も再帰的に収集する
  if (ui?.languages && typeof ui.languages === "object")
    for (const [language, o] of Object.entries(ui.languages)) if (o && typeof o === "object") for (const r of uiAssetReferences(o as UiConfig)) out.push({ ...r, where: r.where.replace(/^ui\./, `ui.languages.${language}.`) });
  return out;
}

/** `ui.nvl` および `ui.nvlStyles.*` の各プロパティに対する型バリデーション定義（`checkUi` 用）。 */
const NVL_SHAPE = { background: "string", image: "string", padding: "slice", align: ["left", "center", "right"], valign: NVL_VALIGNS, font: "string", color: "string", size: "number", lineHeight: "number", fade: "number", names: "boolean" } as const;

export function checkUi(ui: unknown): Diagnostic[] {
  const out: Diagnostic[] = [];
  const bad = (where: string, message: string) => out.push({ severity: "error", code: "bad-ui", message: `ui.${where} ${message}`, file: "liminalia.json", line: 1 });
  if (ui === undefined) return out;
  if (!ui || typeof ui !== "object" || Array.isArray(ui)) {
    out.push({ severity: "error", code: "bad-ui", message: "ui はオブジェクトで書きます", file: "liminalia.json", line: 1 });
    return out;
  }
  const u = ui as Record<string, unknown>;
  const groups: Record<string, Record<string, "number" | "string" | "boolean" | "array" | "object" | "size" | "weight" | "slice" | readonly string[]>> = {
    text: { font: "string", fontFile: "string", size: "number", color: "string", lineHeight: "number", decoration: ["none", "shadow", "edge"], decorationColor: "string", shadow: "string", stroke: "string", letterSpacing: "string", weight: "weight", topGap: "number", readColor: "string", align: ["left", "center", "right"], rubySize: "number", paragraphGap: "number", rubyGap: "number", lineChars: "number", lineBreak: ["auto", "strict", "normal", "loose", "anywhere"], hangingPunctuation: "boolean", emphasis: "string", quotes: ["keep", "strip"], reveal: ["fade", "none", "rise"], revealTime: "number" },
    message: { x: "number", y: "number", width: "number", height: "number", padding: "size", background: "string", image: "string", imageSlice: "slice", backdrop: "string", backdropHeight: "number", borderColor: "string", radius: "number", scroll: "boolean", vertical: "boolean", keepText: "boolean" },
    name: { x: "number", y: "number", size: "number", color: "string", background: "string", image: "string", imageSlice: "slice", borderColor: "string", font: "string", weight: "weight", letterSpacing: "string", shadow: "string", padding: "string", lineHeight: "number", rule: "string" },
    glyph: { text: "string", image: "string", shape: GLYPH_SHAPES, color: "string", motion: ["bounce", "blink", "breathe", "none"], size: "number", gap: "number" },
    choice: { width: "number", size: "number", gap: "number", color: "string", background: "string", hoverBackground: "string", borderColor: "string", image: "string", hoverImage: "string", imageSlice: "slice", height: "number", y: "number", backdrop: "string", font: "string", weight: "weight", letterSpacing: "string", lineHeight: "number", align: ["left", "center", "right"], padding: "string", margin: "string", minHeight: "number", fixedWidth: "boolean", radius: "number", blur: "size", shadow: "string", hoverColor: "string", hoverBorderColor: "string", hoverShadow: "string", ornament: CHOICE_ORNAMENTS, ornamentColor: "string", hideMessage: "boolean", readColor: "string", position: CHOICE_POSITIONS },
    chat: { dialogue: "boolean", me: "string", title: "string", size: "number", font: "string", color: "string", background: "string", image: "string", headBackground: "string", headColor: "string", otherBackground: "string", otherColor: "string", meBackground: "string", meColor: "string", radius: "number", tailRadius: "number", nameColor: "string", noteColor: "string", showName: CHAT_NAME_MODES, showFace: "boolean", faceSize: "number", choiceBackground: "string", typing: "number" },
    system: { preset: "string", theme: ["dark", "light"], accent: "string", font: "string", fg: "string", screenBg: "string", controlBg: "string", border: "string", radius: "number", titleBg: "string", titleButtonBg: "string", titleShadow: "string", images: "object" },
    ending: { background: "string", image: "string", font: "string", color: "string", size: "number", letterSpacing: "string", kindColor: "string", rule: "string", markColor: "string", markSize: "number", mark: ENDING_MARK_PLACES },
    chapter: { background: "string", image: "string", font: "string", color: "string", size: "number", letterSpacing: "string", accent: "string", numberSize: "number", subtitleColor: "string", subtitleSize: "number", rule: "string", endColor: "string", endSize: "number" },
    nvl: NVL_SHAPE,
    title: { background: "string", bgm: "string", bgmVolume: "number", logo: "string", showName: "boolean", resume: "boolean" },
    cursor: { image: "string", x: "number", y: "number", animated: "boolean" },
    tap: { image: "string", se: "string", size: "number", time: "number" },
    screen: { fullscreen: "boolean", pauseScenario: "boolean", textScale: ["all", "message"], pauseInBackground: "boolean", portraitReader: "boolean" },
    atmosphere: { preset: ATMOSPHERE_PRESETS, vignette: "number", bloom: "number" },
    autosave: { slots: "number", leave: "boolean", on: "object" },
    quickSave: { slots: "number" },
    input: { rightClick: ["menu", "hide"], wheelUp: ["backlog", "rollback"], swipeSide: ["rollback", "none"], skipEffects: "boolean", middleClick: ["hide", "none"], numberKeys: "boolean" },
    rollback: { enabled: "boolean", fixChoices: "boolean" },
    nextChoice: { readOnly: "boolean" },
    face: { show: ["always", "offstage", "explicit"], side: ["left", "right"], width: "number", height: "number", x: "number", y: "number" },
    chara: { focus: SPRITE_FOCUS_MODES, dim: "number", lower: "number", jump: "boolean", keepText: "boolean" },
    captions: { sounds: "object", music: "boolean" },
    contentFilter: { label: "string", default: "boolean", assets: "object" },
    contentWarning: { title: "string", text: "string", button: "string", always: "boolean" },
    sound: { movie: ["bgm", "se", "voice", "none"], streamBgm: "boolean" },
    settings: { textSpeedMin: "number", textSpeedMax: "number", textSpeedStep: "number", autoWaitMin: "number", autoWaitMax: "number", autoWaitStep: "number", autoPerChar: "number", voiceSpeakers: ["heard", "all", "masked"] },
    menuBar: { items: "array", position: MENU_BAR_POSITIONS, x: "number", y: "number", touchButton: "boolean", images: "object", activeImages: "object", hoverImages: "object", pressedImages: "object", labels: "object", color: "string", shadow: "string", hideWithWindow: "boolean" },
    defaults: { textSpeed: "number", autoWait: "number", master: "number", bgm: "number", se: "number", voice: "number", skipUnread: "boolean", autoAfterChoice: "boolean", skipAfterChoice: "boolean", fullscreen: "boolean", windowOpacity: "number", textScale: "number", duckBgm: "boolean" },
  };
  for (const [key, value] of Object.entries(u)) {
    if (key === "languages") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        bad(key, "は言語 → { text, name, choice, … } の組で書きます");
        continue;
      }
      for (const [language, o] of Object.entries(value as Record<string, unknown>)) {
        if (!o || typeof o !== "object" || Array.isArray(o)) {
          bad(`languages.${language}`, "はオブジェクトで書きます");
          continue;
        }
        for (const k of Object.keys(o)) if (!(UI_LANGUAGE_GROUPS as readonly string[]).includes(k)) bad(`languages.${language}.${k}`, `は言語ごとに書けません（書けるのは ${UI_LANGUAGE_GROUPS.join("、")}）`);
        // 言語別オーバーライドの中身も通常の ui と同じスキーマで再帰検証し、診断メッセージのパス先頭に言語コードを付与する
        const allowed = Object.fromEntries(Object.entries(o).filter(([k]) => (UI_LANGUAGE_GROUPS as readonly string[]).includes(k)));
        for (const d of checkUi(allowed)) out.push({ ...d, message: d.message.replace(/^ui\./, `ui.languages.${language}.`) });
      }
      continue;
    }
    if (key === "fonts") {
      if (!Array.isArray(value)) bad(key, "は { family, file, weight } の配列で書きます");
      else
        value.forEach((f: unknown, i: number) => {
          const o = f as Record<string, unknown> | null;
          if (!o || typeof o !== "object" || typeof o.family !== "string" || o.family === "" || typeof o.file !== "string" || o.file === "") bad(`fonts[${i}]`, "には family と file を書きます");
        });
      continue;
    }
    const shape = groups[key];
    if (shape) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        bad(key, "はオブジェクトで書きます");
        continue;
      }
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (key === "title" && k === "variants") {
          checkTitleVariants(v, (where, message) => bad(`title.variants${where}`, message));
          continue;
        }
        if (key === "title" && k === "menu") {
          checkTitleMenu(v, (where, message) => bad(`title.menu${where}`, message));
          continue;
        }
        if (key === "autosave" && k === "on") {
          const types: Record<string, string> = { choice: "boolean", chapter: "boolean", pages: "number" };
          if (!v || typeof v !== "object" || Array.isArray(v)) bad("autosave.on", "は { choice, chapter, pages } で書きます");
          else
            for (const [name, x] of Object.entries(v as Record<string, unknown>)) {
              if (!types[name]) bad(`autosave.on.${name}`, "という項目はありません");
              else if (typeof x !== types[name] || (name === "pages" && (!Number.isInteger(x) || (x as number) < 0))) bad(`autosave.on.${name}`, name === "pages" ? "は 0 以上の整数で書きます" : "は true か false で書きます");
            }
          continue;
        }
        if ((key === "sound" && k === "ui") || (key === "settings" && k === "samples")) {
          const names: readonly string[] = key === "sound" ? UI_SOUND_KINDS : ["bgm", "se", "voice"];
          if (!v || typeof v !== "object" || Array.isArray(v)) bad(`${key}.${k}`, `は { ${names.join(", ")} } で書きます`);
          else
            for (const [name, x] of Object.entries(v as Record<string, unknown>)) {
              if (!names.includes(name)) bad(`${key}.${k}.${name}`, "という項目はありません");
              else if (typeof x !== "string") bad(`${key}.${k}.${name}`, "は文字列で書きます");
            }
          continue;
        }
        if (key === "system" && k === "images") {
          if (!v || typeof v !== "object" || Array.isArray(v)) bad("system.images", `は { ${SYSTEM_IMAGE_KEYS.join(", ")} } で書きます`);
          else
            for (const [name, path] of Object.entries(v as Record<string, unknown>)) {
              if (!(SYSTEM_IMAGE_KEYS as readonly string[]).includes(name)) bad(`system.images.${name}`, "という項目はありません");
              else if (name.endsWith("Slice")) {
                if (!isImageSlice(path)) bad(`system.images.${name}`, "は数か四つの数の配列で書きます");
              } else if (typeof path !== "string") bad(`system.images.${name}`, "は文字列で書きます");
            }
          continue;
        }
        const t = shape[k];
        if (!t) bad(`${key}.${k}`, "という項目はありません");
        else if (t === "array") {
          if (!Array.isArray(v) || v.some((x) => !(MENU_BAR_ITEMS as readonly string[]).includes(x as string) && !isScreenMenuItem(x))) bad(`${key}.${k}`, `は ${MENU_BAR_ITEMS.join("、")} と screen:<プロジェクトの画面の名前> の配列で書きます`);
        } else if (t === "size") {
          if (typeof v !== "string" && (typeof v !== "number" || !Number.isFinite(v))) bad(`${key}.${k}`, "は数か CSS の長さで書きます");
        } else if (t === "weight") {
          if (typeof v !== "string" && (typeof v !== "number" || !Number.isFinite(v))) bad(`${key}.${k}`, "は数か CSS の太さで書きます");
        } else if (t === "slice") {
          if (!isImageSlice(v)) bad(`${key}.${k}`, "は数か四つの数の配列で書きます");
        } else if (t === "object") {
          if (!v || typeof v !== "object" || Array.isArray(v) || Object.values(v).some((x) => typeof x !== "string")) bad(`${key}.${k}`, "は名前 → 文字列の組で書きます");
        } else if (Array.isArray(t) ? !t.includes(v as string) : typeof v !== t || (t === "number" && !Number.isFinite(v))) bad(`${key}.${k}`, Array.isArray(t) ? `は ${t.join("、")} のどれかを指定します` : `は${t === "number" ? "数値" : t === "string" ? "文字列" : " true か false "}で書きます`);
      }
      if (key === "cursor" && typeof (value as { image?: unknown }).image !== "string") bad("cursor.image", "がありません");
      if (key === "contentWarning" && typeof (value as { text?: unknown }).text !== "string") bad("contentWarning.text", "がありません");
      if (key === "tap" && typeof (value as { image?: unknown }).image !== "string" && typeof (value as { se?: unknown }).se !== "string") bad("tap", "には image か se を書きます");
      if (key === "atmosphere") {
        for (const field of ["vignette", "bloom"] as const) {
          const n = (value as Record<string, unknown>)[field];
          if (typeof n === "number" && Number.isFinite(n) && (n < 0 || n > 100)) bad(`atmosphere.${field}`, "は 0 から 100 の数値で書きます");
        }
      }
      continue;
    }
    if (key === "chapterNames") {
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some((x) => typeof x !== "string")) bad(key, "は \"ファイル#ラベル\" か \"ファイル\" → 名前 の組で書きます");
      continue;
    }
    if (key === "backgroundTones") {
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some((x) => typeof x !== "string")) bad(key, "は 背景のファイルの名前 → 色調の名前 の組で書きます");
      continue;
    }
    if (key === "templates") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        bad(key, "は 画面の名前 → テンプレートのファイル（ui/screens/confirm/confirm.html など）の組で書きます");
        continue;
      }
      for (const [screen, file] of Object.entries(value as Record<string, unknown>)) {
        if (typeof file !== "string" || !/\.html$/i.test(file)) bad(`templates.${screen}`, "は .html のファイルのパスで書きます");
        else if (/^([\\/]|[a-z]:)/i.test(file) || file.split(/[\\/]/).includes("..")) bad(`templates.${screen}`, "はプロジェクトフォルダの中のパスで書きます（/ で始めず、.. を使わない）");
      }
      continue;
    }
    if (key === "backgroundFocus") {
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some((x) => typeof x !== "string")) bad(key, "は 背景のファイルの名前 → 位置（\"30% 50%\" など）の組で書きます");
      continue;
    }
    if (key === "help") {
      const h = value as { pages?: unknown; title?: unknown } | null;
      if (!h || typeof h !== "object" || Array.isArray(h)) bad(key, "は { pages, title } で書きます");
      else {
        if (h.title !== undefined && typeof h.title !== "boolean") bad("help.title", "は true か false で書きます");
        if (h.pages !== undefined) {
          if (!Array.isArray(h.pages)) bad("help.pages", "は { title, image, text } の配列で書きます");
          else
            h.pages.forEach((p: unknown, i: number) => {
              const o = p as Record<string, unknown> | null;
              if (!o || typeof o !== "object" || typeof o.title !== "string" || o.title === "") bad(`help.pages[${i}]`, "に title がありません");
              else if ((o.image !== undefined && typeof o.image !== "string") || (o.text !== undefined && typeof o.text !== "string")) bad(`help.pages[${i}]`, "の image と text は文字列で書きます");
            });
        }
        for (const k of Object.keys(h)) if (k !== "pages" && k !== "title") bad(`help.${k}`, "という項目はありません");
      }
      continue;
    }
    if (key === "nvlStyles") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        bad(key, "は名前 → { background, image, padding, align, valign, font, color, size, lineHeight, fade, names } の組で書きます");
        continue;
      }
      // 各名前付き NVL スタイルも ui.nvl と同一スキーマで検証する
      for (const [name, style] of Object.entries(value as Record<string, unknown>)) {
        for (const d of checkUi({ nvl: style })) out.push({ ...d, message: d.message.replace(/^ui\.nvl/, `ui.nvlStyles.${name}`) });
      }
      continue;
    }
    if (key === "tones") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        bad(key, "は名前 → { color, amount, saturation, brightness, contrast } の組で書きます");
        continue;
      }
      for (const [name, tone] of Object.entries(value as Record<string, unknown>)) {
        if (!tone || typeof tone !== "object" || Array.isArray(tone)) {
          bad(`tones.${name}`, "は { color, amount, saturation, brightness, contrast } で書きます");
          continue;
        }
        for (const [k, v] of Object.entries(tone as Record<string, unknown>)) {
          if (k === "color") {
            if (typeof v !== "string" || !/^#[0-9a-f]{6}$/i.test(v)) bad(`tones.${name}.color`, "は #rrggbb で書きます");
          } else if (["amount", "saturation", "brightness", "contrast"].includes(k)) {
            if (typeof v !== "number" || !Number.isFinite(v) || v < 0) bad(`tones.${name}.${k}`, "は 0 以上の数値で書きます");
          } else bad(`tones.${name}.${k}`, "という項目はありません");
        }
      }
      continue;
    }
    if (key === "systemVoice") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        bad(key, "はオブジェクトで書きます");
        continue;
      }
      const v = value as Record<string, unknown>;
      const entries = (list: unknown, where: string) => {
        if (!Array.isArray(list)) return bad(where, "は候補の配列で書きます（ファイルか { file, if, character }）");
        for (const e of list) {
          const ok = typeof e === "string" || (!!e && typeof e === "object" && typeof (e as { file?: unknown }).file === "string" && ["if", "character"].every((k) => (e as Record<string, unknown>)[k] === undefined || typeof (e as Record<string, unknown>)[k] === "string"));
          if (!ok) bad(where, "の候補はファイルか { file, if, character } で書きます");
        }
      };
      for (const [k, list] of Object.entries(v)) {
        if (k === "title" || k === "confirm") entries(list, `systemVoice.${k}`);
        else if (k === "actions") {
          if (!list || typeof list !== "object" || Array.isArray(list)) bad("systemVoice.actions", "は操作 → 候補の配列の組で書きます");
          else for (const [a, l] of Object.entries(list as Record<string, unknown>)) entries(l, `systemVoice.actions.${a}`);
        } else if (k === "volume") {
          if (typeof list !== "number" || !Number.isFinite(list)) bad("systemVoice.volume", "は数値で書きます");
        } else bad(`systemVoice.${k}`, "という項目はありません");
      }
      continue;
    }
    if (key === "indicator") {
      if (!(INDICATOR_POSITIONS as readonly unknown[]).includes(value)) bad(key, `は ${INDICATOR_POSITIONS.join("、")} のどれかを指定します`);
      continue;
    }
    if (key === "splash") {
      checkSplash(value, (where, message) => bad(`splash${where}`, message));
      continue;
    }
    if (key === "saveSlots" || key === "backlog") {
      if (typeof value !== "number" || !Number.isFinite(value)) bad(key, "は数値で書きます");
      continue;
    }
    if (key === "css") {
      if (!Array.isArray(value)) {
        bad(key, "はプロジェクトフォルダからの CSS ファイルのパスの配列で書きます");
        continue;
      }
      value.forEach((f: unknown, i: number) => {
        const problem = typeof f === "string" ? uiCssPathProblem(f) : "はプロジェクトフォルダの中のファイルを、プロジェクトフォルダからの相対パスで書きます";
        if (problem) bad(`css[${i}]`, problem);
      });
      continue;
    }
    if (key === "backlogChoices") {
      if (typeof value !== "boolean") bad(key, "は true か false で書きます");
      continue;
    }
    if (key === "keys") {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        bad(key, "はオブジェクトで書きます");
        continue;
      }
      for (const [action, list] of Object.entries(value as Record<string, unknown>)) {
        if (!(UI_KEY_ACTIONS as readonly string[]).includes(action)) bad(`keys.${action}`, `という操作はありません（${UI_KEY_ACTIONS.join("、")}）`);
        else if (!Array.isArray(list) || list.some((k) => typeof k !== "string" || k === "")) bad(`keys.${action}`, "はキーの名前の配列で書きます");
      }
      continue;
    }
    bad(key, "という項目はありません");
  }
  return out;
}

/** 起動スプラッシュ設定（`ui.splash`）のスキーマを検証する。 */
function checkSplash(v: unknown, bad: (where: string, message: string) => void): void {
  if (!v || typeof v !== "object" || Array.isArray(v)) return bad("", "は { logos, notice, skip, fade } で書きます");
  const num = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k === "logos") {
      if (!Array.isArray(x)) {
        bad(".logos", "は { image, background, time } の配列で書きます");
        continue;
      }
      x.forEach((l: unknown, i: number) => {
        const o = l as Record<string, unknown> | null;
        if (!o || typeof o !== "object" || typeof o.image !== "string" || o.image === "") return bad(`.logos[${i}]`, "に image がありません");
        for (const [lk, lv] of Object.entries(o)) {
          if (lk === "image") continue;
          if (lk === "background") {
            if (typeof lv !== "string") bad(`.logos[${i}].background`, "は文字列で書きます");
          } else if (lk === "time") {
            if (!num(lv)) bad(`.logos[${i}].time`, "は 0 以上の数値で書きます");
          } else bad(`.logos[${i}].${lk}`, "という項目はありません");
        }
      });
    } else if (k === "notice") {
      const n = x as Record<string, unknown> | null;
      if (!n || typeof n !== "object" || Array.isArray(n)) {
        bad(".notice", "は { title, blocks, background, color, time, auto } で書きます");
        continue;
      }
      for (const [nk, nv] of Object.entries(n)) {
        if (nk === "title" || nk === "background" || nk === "color") {
          if (typeof nv !== "string") bad(`.notice.${nk}`, "は文字列で書きます");
        } else if (nk === "time") {
          if (!num(nv)) bad(".notice.time", "は 0 以上の数値で書きます");
        } else if (nk === "auto") {
          if (typeof nv !== "boolean") bad(".notice.auto", "は true か false で書きます");
        } else if (nk === "blocks") {
          if (!Array.isArray(nv)) bad(".notice.blocks", "は { label, text } の配列で書きます");
          else
            nv.forEach((b: unknown, i: number) => {
              const o = b as Record<string, unknown> | null;
              if (!o || typeof o !== "object" || typeof o.text !== "string") bad(`.notice.blocks[${i}]`, "に text がありません");
              else if ((o.label !== undefined && typeof o.label !== "string") || Object.keys(o).some((bk) => bk !== "label" && bk !== "text")) bad(`.notice.blocks[${i}]`, "は { label, text } で書きます");
            });
        } else bad(`.notice.${nk}`, "という項目はありません");
      }
    } else if (k === "skip") {
      if (typeof x !== "boolean") bad(".skip", "は true か false で書きます");
    } else if (k === "fade") {
      if (!num(x)) bad(".fade", "は 0 以上の数値で書きます");
    } else bad(`.${k}`, "という項目はありません");
  }
}

/** 値が有効な `UiImageSlice`（0 以上の有限数値、または 4 要素の非負数値配列）か判定する。 */
function isImageSlice(v: unknown): boolean {
  const ok = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  return ok(v) || (Array.isArray(v) && v.length === 4 && v.every(ok));
}

function checkTitleMenu(v: unknown, bad: (where: string, message: string) => void): void {
  if (!v || typeof v !== "object" || Array.isArray(v)) return bad("", "は { align, direction, gap, width } で書きます");
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k === "align") {
      if (x !== "left" && x !== "center" && x !== "right") bad(".align", "は left、center、right のどれかです");
    } else if (k === "direction") {
      if (x !== "column" && x !== "row") bad(".direction", "は column か row です");
    } else if (k === "gap" || k === "width") {
      if (typeof x !== "number" || !Number.isFinite(x)) bad(`.${k}`, "は数値で書きます");
    } else bad(`.${k}`, "という項目はありません");
  }
}

function checkTitleVariants(v: unknown, bad: (where: string, message: string) => void): void {
  if (!Array.isArray(v)) return bad("", "は { if, background, bgm, bgmVolume, logo, showName } の配列で書きます");
  const types: Record<string, string> = { if: "string", background: "string", bgm: "string", bgmVolume: "number", logo: "string", showName: "boolean", resume: "boolean" };
  v.forEach((e, i) => {
    if (!e || typeof e !== "object" || Array.isArray(e)) return bad(`[${i}]`, "はオブジェクトで書きます");
    const o = e as Record<string, unknown>;
    if (typeof o.if !== "string") bad(`[${i}].if`, "がありません（\"(system.cleared)\" のような式）");
    else {
      try {
        parseExpr(o.if);
      } catch (err) {
        bad(`[${i}].if`, `の式が読めません（${(err as Error).message}）`);
      }
    }
    for (const [k, x] of Object.entries(o)) {
      if (!types[k]) bad(`[${i}].${k}`, "という項目はありません");
      else if (typeof x !== types[k]) bad(`[${i}].${k}`, `は${types[k] === "number" ? "数値" : types[k] === "string" ? "文字列" : " true か false "}で書きます`);
    }
  });
}
