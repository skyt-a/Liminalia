import { UI_KEY_ACTIONS, type UiDefaults, type UiSettings } from "@liminalia/lang";
import { COLOR_VISIONS } from "./color-vision.ts";
import { PAD_STYLES } from "./pad-names.ts";
import type { Value } from "@liminalia/runtime";

/**
 * 環境設定（コンフィグ画面）のデータ構造。全セーブスロット共通でシステム変数と同じストレージ（Storage の "config" キー）に永続化する。
 */
export interface Settings {
  /** 1文字あたりのテキスト表示間隔（ミリ秒。0 は一括即時表示）。 */
  textSpeed: number;
  /** オート進行でページの文字表示完了から次へ送るまでの基本待機時間（ミリ秒。文字数比例の加算分は別途加算）。 */
  autoWait: number;
  /** マスター音量（0〜100。BGM・効果音・環境音・ボイス・動画のすべてに乗算される）。 */
  master: number;
  /** 全体ミュートフラグ（各音量スライダーの設定値は保持したまま消音する）。 */
  mute: boolean;
  /** BGM 音量（0〜100）。 */
  bgm: number;
  /** 効果音（SE）音量（0〜100）。 */
  se: number;
  /** 環境音音量（0〜100）。 */
  ambience: number;
  /** 未読ページもスキップ対象にするか（false の場合は既読ページのみスキップし、未読到達時点で停止する）。 */
  skipUnread: boolean;
  /** スキップ速度（"fast" はページ内容を確認できる速度、"fastest" は最速）。 */
  skipSpeed: SkipSpeed;
  /** 既読テキストの色分け設定（"" はプロジェクト設定に従う、"on" でプロジェクト側に ui.text.readColor 未指定時は既定色を適用）。 */
  readColor: "" | "on" | "off";
  /** 本文の行間倍率（プロジェクト基準行間に対する %。LINE_SPACINGS のいずれか）。 */
  lineSpacing: number;
  /** 本文の文字縁取りスタイル（"" はプロジェクト既定、"none" は装飾なし、"shadow" はドロップシャドウ、"edge" はアウトライン）。 */
  textEdge: "" | TextEdge;
  /** 画面揺れ演出（シェイク）を軽減・無効化するか。 */
  reduceShake: boolean;
  /** 激しい画面点滅（フラッシュ）を軽減するか（連続点滅の代わりに穏やかなフェードを1回適用）。 */
  reduceFlash: boolean;
  /** 選択肢決定後もオートモードを継続するか（false の場合は選択肢到達時に解除したままにする）。 */
  autoAfterChoice: boolean;
  /** 選択肢決定後もスキップを継続するか（「次の選択肢へ」「次の未読へ」による一時スキップは継続しない）。 */
  skipAfterChoice: boolean;
  /** 選択肢の制限時間（@choice timeout=）を有効にするか（false の場合は時間切れにせず残り時間バーも非表示）。 */
  choiceTimer: boolean;
  /** 右クリック時の動作上書き（"" はプロジェクトの ui.input.rightClick 設定に従う）。 */
  rightClick: "" | "menu" | "hide";
  /** ボイス全体の音量（0〜100）。 */
  voice: number;
  /** 次ページへ進んだ際に再生中のボイスを停止するか。 */
  voiceStopOnPage: boolean;
  /** キャラクター別のボイス音量マップ（0〜100。未登録の話者は 100）。 */
  speakerVoice: Record<string, number>;
  /** これまでにボイスが再生された話者 ID の履歴（初出順）。設定画面のキャラ別音量で未登場キャラのネタバレを防ぐために使用する。 */
  voiceSpeakers: string[];
  /** プレイ言語コード（liminalia.json の languages 内の値。空文字は未選択でブラウザ言語または原文言語を使用）。 */
  language: string;
  /** フルスクリーン表示フラグ（デスクトップ版では次回起動時にも復元される）。 */
  fullscreen: boolean;
  /** デスクトップ版のウィンドウ表示倍率（ゲーム論理解像度に対する倍率。0 は初期サイズ、画面からはみ出す場合は自動縮小）。 */
  windowScale: number;
  /** メッセージウィンドウ背景の不透明度（0〜100。背景色にのみ乗算し、テキストは透過させない）。 */
  windowOpacity: number;
  /** 文字サイズの拡大率（プロジェクト基準サイズに対する %。ui.screen.textScale === "message" の場合は本文と選択肢のみ対象）。 */
  textScale: number;
  /** 本文フォントの選択値（"" はプロジェクト既定フォント、"mincho" / "gothic" / "maru" / "ud" またはプロジェクト登録フォント名）。 */
  font: string;
  /**
   * 確認ダイアログを表示するか。false の場合はタイトル復帰・終了・ロード・上書き・ジャンプ等の確認を省略する
   * （セーブ削除・インポート・データ引き継ぎ・レポート送信などの重要操作は省略しない）。
   */
  confirm: boolean;
  /**
   * 個別に確認を省略するダイアログ種別一覧（"title" / "exit" / "overwrite" / "load" 等、confirm が true のときに個別スキップする kind）。
   * 取り消せない重要操作（削除・インポート等）はここに含まれていても必ず確認を行う。
   */
  confirmOff: string[];
  /** プレイヤー設定のキーボード割り当て（アクション名 → キー名配列。プロジェクトの ui.keys および既定値より優先）。 */
  keys: Record<string, string[]>;
  /** ゲームパッドのボタン割り当てマップ（物理ボタン → 論理ボタン: a / b / x / y / lb / rb / lt / rt / start / select / l3 / r3）。 */
  pad: Record<string, string>;
  /** ゲームパッドのボタン表記スタイル（"" は接続コントローラから自動判定、"xbox" / "playstation" / "nintendo"。pad-names.ts）。 */
  padStyle: string;
  /** 効果音および BGM の字幕（クローズドキャプション）を表示するか。 */
  captions: boolean;
  /** 色覚サポートフィルタ（"" は補正なし、"protan" / "deutan" / "tritan"。color-vision.ts）。 */
  colorVision: string;
  /**
   * ゲーム本編中にマウス無操作が続いた際、カーソルを自動非表示にするまでの待機時間（ミリ秒。0 は非表示にしない）。
   * 旧バージョンの boolean 保存値（true = 3000ms）は読み込み時に数値へ変換される。
   */
  hideCursor: number;
  /** ボイス再生中に BGM 音量を自動で下げるか（オーディオダッキング）。 */
  duckBgm: boolean;
  /**
   * ウィンドウ最小化時（Web ブラウザではバックグラウンドタブ移行時）の動作。
   * "pause" は音声・動画・オート・選択肢タイマーを一時停止、"mute" は消音して進行継続、"play" はそのまま継続、
   * "" はプロジェクト既定（ui.screen.pauseInBackground === false なら "play"、それ以外は "pause"）。
   */
  whenHidden: "" | InactiveAction;
  /** ゲームウィンドウが非フォーカス状態（背面ウィンドウ）のときの動作（選択肢は whenHidden と同様）。 */
  whenUnfocused: InactiveAction;
  /** 本文・選択肢・UI ボタンを OS の音声合成で読み上げるか（セルフボイシング。ボイス付き台詞は読み上げない）。 */
  selfVoicing: boolean;
  /** テキストと UI 枠を高コントラスト配色で表示するか。 */
  highContrast: boolean;
  /** コンテンツフィルタを有効にするか（プロジェクトが ui.contentFilter を使用する場合）。 */
  contentFilter: boolean;
  /** システムボイスの担当設定（ui.systemVoice 使用時。"" は全候補から抽選、"off" は無効、それ以外は担当キャラクター ID）。 */
  systemVoice: string;
  /**
   * プロジェクト固有のカスタム設定マップ（キー → JSON 互換値。独自エフェクトの ON/OFF 等）。
   * エンジン本体からは参照せず同じ設定レコード内に保存のみ行う（未設定キーの既定値はプロジェクト側で管理）。
   */
  custom: Record<string, Value>;
}

/** スキップ速度の種別。 */
export type SkipSpeed = "fast" | "fastest";
export const SKIP_SPEEDS: readonly SkipSpeed[] = ["fast", "fastest"];
/** スキップ速度ごとの1ページあたり表示維持時間（ミリ秒）。 */
export const SKIP_PAGE_MS: Readonly<Record<SkipSpeed, number>> = { fast: 140, fastest: 16 };
/** 本文の文字縁取り種別。 */
export type TextEdge = "none" | "shadow" | "edge";
export const TEXT_EDGES: readonly TextEdge[] = ["none", "shadow", "edge"];
/** 選択可能な行間倍率一覧（プロジェクト基準行間に対する %）。 */
export const LINE_SPACINGS: readonly number[] = [100, 125, 150];

/** プレイヤー設定の文字縁取りに対応する CSS text-shadow 値を返す（"" はプロジェクト既定を維持。指定時は text-stroke も解除される）。 */
export function playerTextEdge(edge: Settings["textEdge"]): string {
  if (edge === "none") return "none";
  if (edge === "shadow") return "0 2px 4px rgba(0, 0, 0, 0.85)";
  if (edge === "edge") return ["1px 1px", "-1px 1px", "1px -1px", "-1px -1px", "0 1px", "0 -1px", "1px 0", "-1px 0"].map((o) => `${o} 0 #000`).join(", ");
  return "";
}

/** 最小化時・非フォーカス時の動作モード（一時停止 / ミュート / 継続再生）。 */
export type InactiveAction = "pause" | "mute" | "play";
export const INACTIVE_ACTIONS: readonly InactiveAction[] = ["pause", "mute", "play"];

/** updateSettings に渡す部分更新パッチ（custom はキー単位でマージし、値が undefined のキーは削除する）。 */
export type SettingsPatch = Partial<Omit<Settings, "custom">> & { custom?: Record<string, Value | undefined> };

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  textSpeed: 30,
  autoWait: 1500,
  master: 100,
  mute: false,
  bgm: 80,
  se: 80,
  ambience: 80,
  skipUnread: false,
  skipSpeed: "fastest",
  readColor: "",
  lineSpacing: 100,
  textEdge: "",
  reduceShake: false,
  reduceFlash: false,
  autoAfterChoice: false,
  skipAfterChoice: false,
  choiceTimer: true,
  rightClick: "",
  voice: 80,
  voiceStopOnPage: true,
  speakerVoice: {},
  voiceSpeakers: [],
  language: "",
  fullscreen: false,
  windowScale: 0,
  windowOpacity: 100,
  textScale: 100,
  font: "",
  duckBgm: true,
  whenHidden: "",
  whenUnfocused: "play",
  confirm: true,
  confirmOff: [],
  hideCursor: 0,
  colorVision: "",
  captions: false,
  keys: {},
  pad: {},
  padStyle: "",
  selfVoicing: false,
  // OS の高コントラスト設定（prefers-contrast: more）が有効な環境では初期値を true にする
  highContrast: typeof matchMedia === "function" && matchMedia("(prefers-contrast: more)").matches,
  contentFilter: false,
  systemVoice: "",
  custom: {},
};

/**
 * プレイヤーが設定画面で選択できるエンジン組み込みの本文フォント一覧。
 * プロジェクトの ui.fonts に登録されたフォントも family 名で選択可能（fontFamilyOf で解決）。
 */
export const PLAYER_FONTS: Record<string, string> = {
  mincho: '"Hiragino Mincho ProN", "Yu Mincho", "YuMincho", "Noto Serif JP", serif',
  gothic: '"Hiragino Sans", "Yu Gothic", "YuGothic", "Noto Sans JP", sans-serif',
  maru: '"Hiragino Maru Gothic ProN", "Zen Maru Gothic", "M PLUS Rounded 1c", sans-serif',
  // 可読性重視の UD（ユニバーサルデザイン）フォント（未搭載環境ではゴシック体にフォールバック）
  ud: '"BIZ UDPGothic", "BIZ UDGothic", "UD Digi Kyokasho NK-R", "UDデジタル教科書体 NK-R", "Hiragino Sans", "Noto Sans JP", sans-serif',
};
/**
 * 設定のフォント識別子から CSS の font-family 文字列を解決する。
 * 組み込みフォント（PLAYER_FONTS のキー）またはプロジェクトの ui.fonts に含まれる family 名を返し、未指定・該当なしの場合は null（プロジェクト既定フォント）を返す。
 */
export function fontFamilyOf(font: string, projectFamilies: readonly string[] = []): string | null {
  if (font === "") return null;
  if (font in PLAYER_FONTS) return PLAYER_FONTS[font]!;
  if (projectFamilies.includes(font)) return font;
  return null;
}

/** リマップ可能なゲームパッドボタン一覧（十字キーは対象外）。 */
export const PAD_BUTTONS: readonly string[] = ["a", "b", "x", "y", "lb", "rb", "lt", "rt", "start", "select", "l3", "r3"];

/** デスクトップ版で選択可能なウィンドウ表示倍率一覧（0 は画面に合わせた初期サイズ）。 */
export const WINDOW_SCALES: readonly number[] = [0, 0.5, 0.75, 1, 1.25, 1.5, 2];

/** ボイス再生中の BGM ダッキング音量倍率。 */
export const DUCK_LEVEL = 0.4;

type Range = { min: number; max: number; step: number };
type RangedKey = "textSpeed" | "autoWait" | "master" | "bgm" | "se" | "ambience" | "voice" | "windowOpacity" | "textScale";
const BASE_RANGES: Readonly<Record<RangedKey, Readonly<Range>>> = {
  textSpeed: { min: 0, max: 80, step: 5 },
  autoWait: { min: 500, max: 5000, step: 100 },
  master: { min: 0, max: 100, step: 5 },
  bgm: { min: 0, max: 100, step: 5 },
  se: { min: 0, max: 100, step: 5 },
  ambience: { min: 0, max: 100, step: 5 },
  voice: { min: 0, max: 100, step: 5 },
  windowOpacity: { min: 0, max: 100, step: 5 },
  textScale: { min: 80, max: 200, step: 10 },
};

/** 数値設定項目の有効レンジ（設定画面スライダーの範囲にも使用。textSpeed と autoWait は ui.settings でプロジェクト別に変更可能）。 */
export const SETTING_RANGES: Record<RangedKey, Range> = structuredClone(BASE_RANGES) as Record<RangedKey, Range>;

/** オート進行で本文1文字あたりに加算する待機時間（ミリ秒）の既定値。 */
export const AUTO_PER_CHAR = 25;
let autoPerChar = AUTO_PER_CHAR;

/**
 * プロジェクトのスライダー範囲設定（liminalia.json の ui.settings）を反映する（未指定項目は既定レンジへリセット）。
 * 文字表示速度・オート待機時間の最小／最大／刻み幅、およびオート時の1文字あたり加算時間を更新する。
 */
export function configureSettings(s: UiSettings | undefined): void {
  Object.assign(SETTING_RANGES, structuredClone(BASE_RANGES));
  const pick = (key: "textSpeed" | "autoWait") => {
    const base = BASE_RANGES[key];
    const min = s?.[`${key}Min`] ?? base.min;
    const max = Math.max(min, s?.[`${key}Max`] ?? base.max);
    SETTING_RANGES[key] = { min, max, step: s?.[`${key}Step`] ?? base.step };
  };
  pick("textSpeed");
  pick("autoWait");
  autoPerChar = s?.autoPerChar ?? AUTO_PER_CHAR;
}

/** オート進行の待機時間を算出する（chars は表示完了ページの文字数）。 */
export function autoDelay(settings: Settings, chars: number): number {
  return settings.autoWait + Math.max(0, chars) * autoPerChar;
}

/** プロジェクトの初期設定値（liminalia.json の ui.defaults）をエンジン既定値へマージし、有効レンジ内に正規化して返す。 */
export function settingsDefaults(defaults: UiDefaults | undefined): Settings {
  return defaults ? normalizeSettings(defaults) : { ...DEFAULT_SETTINGS };
}

/**
 * ストレージから読み込んだ設定オブジェクト（旧形式や破損値を含む）を現行の Settings 型へ正規化する。
 * 欠落項目は base（既定値: DEFAULT_SETTINGS）で補完し、範囲外の数値は有効レンジへクランプする。
 */
export function normalizeSettings(raw: unknown, base: Readonly<Settings> = DEFAULT_SETTINGS): Settings {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: Settings = { ...base, speakerVoice: { ...base.speakerVoice }, voiceSpeakers: [...base.voiceSpeakers], keys: structuredClone(base.keys ?? {}), pad: { ...(base.pad ?? {}) }, custom: structuredClone(base.custom ?? {}) };
  for (const key of Object.keys(SETTING_RANGES) as (keyof typeof SETTING_RANGES)[]) {
    const v = o[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const { min, max } = SETTING_RANGES[key];
    out[key] = Math.min(max, Math.max(min, Math.round(v)));
  }
  if (typeof o.skipUnread === "boolean") out.skipUnread = o.skipUnread;
  if ((SKIP_SPEEDS as readonly unknown[]).includes(o.skipSpeed)) out.skipSpeed = o.skipSpeed as SkipSpeed;
  if (o.readColor === "" || o.readColor === "on" || o.readColor === "off") out.readColor = o.readColor;
  if (typeof o.lineSpacing === "number" && LINE_SPACINGS.includes(o.lineSpacing)) out.lineSpacing = o.lineSpacing;
  if (o.textEdge === "" || (TEXT_EDGES as readonly unknown[]).includes(o.textEdge)) out.textEdge = o.textEdge as Settings["textEdge"];
  if (typeof o.reduceShake === "boolean") out.reduceShake = o.reduceShake;
  if (typeof o.reduceFlash === "boolean") out.reduceFlash = o.reduceFlash;
  if (typeof o.autoAfterChoice === "boolean") out.autoAfterChoice = o.autoAfterChoice;
  if (typeof o.skipAfterChoice === "boolean") out.skipAfterChoice = o.skipAfterChoice;
  if (typeof o.choiceTimer === "boolean") out.choiceTimer = o.choiceTimer;
  if (typeof o.mute === "boolean") out.mute = o.mute;
  if (o.rightClick === "" || o.rightClick === "menu" || o.rightClick === "hide") out.rightClick = o.rightClick;
  if (typeof o.voiceStopOnPage === "boolean") out.voiceStopOnPage = o.voiceStopOnPage;
  if (typeof o.fullscreen === "boolean") out.fullscreen = o.fullscreen;
  if (typeof o.windowScale === "number" && WINDOW_SCALES.includes(o.windowScale)) out.windowScale = o.windowScale;
  if (typeof o.duckBgm === "boolean") out.duckBgm = o.duckBgm;
  if (o.whenHidden === "" || (INACTIVE_ACTIONS as readonly unknown[]).includes(o.whenHidden)) out.whenHidden = o.whenHidden as Settings["whenHidden"];
  if ((INACTIVE_ACTIONS as readonly unknown[]).includes(o.whenUnfocused)) out.whenUnfocused = o.whenUnfocused as InactiveAction;
  if (typeof o.confirm === "boolean") out.confirm = o.confirm;
  if (Array.isArray(o.confirmOff)) out.confirmOff = o.confirmOff.filter((k): k is string => typeof k === "string");
  // 旧バージョンの boolean 形式（true = 3000ms）をミリ秒数値（0 = 非表示なし）へマイグレーションする
  if (typeof o.hideCursor === "boolean") out.hideCursor = o.hideCursor ? 3000 : 0;
  if (typeof o.hideCursor === "number" && Number.isFinite(o.hideCursor)) out.hideCursor = Math.max(0, Math.min(60000, o.hideCursor));
  if (typeof o.captions === "boolean") out.captions = o.captions;
  if (o.keys && typeof o.keys === "object" && !Array.isArray(o.keys)) {
    for (const [action, list] of Object.entries(o.keys as Record<string, unknown>)) {
      if ((UI_KEY_ACTIONS as readonly string[]).includes(action) && Array.isArray(list)) out.keys[action] = list.filter((k): k is string => typeof k === "string" && k !== "");
    }
  }
  if (o.pad && typeof o.pad === "object" && !Array.isArray(o.pad)) {
    for (const [from, to] of Object.entries(o.pad as Record<string, unknown>)) if (PAD_BUTTONS.includes(from) && typeof to === "string" && PAD_BUTTONS.includes(to)) out.pad[from] = to;
  }
  if (o.padStyle === "" || (typeof o.padStyle === "string" && (PAD_STYLES as readonly string[]).includes(o.padStyle))) out.padStyle = o.padStyle as string;
  if (typeof o.colorVision === "string" && (o.colorVision === "" || (COLOR_VISIONS as readonly string[]).includes(o.colorVision))) out.colorVision = o.colorVision;
  if (typeof o.selfVoicing === "boolean") out.selfVoicing = o.selfVoicing;
  if (typeof o.highContrast === "boolean") out.highContrast = o.highContrast;
  if (typeof o.contentFilter === "boolean") out.contentFilter = o.contentFilter;
  // 組み込みフォント（PLAYER_FONTS）以外にプロジェクトの ui.fonts の family 名も指定可能なため、固定リストでは制限しない
  if (typeof o.font === "string") out.font = o.font;
  if (typeof o.systemVoice === "string") out.systemVoice = o.systemVoice;
  if (o.speakerVoice && typeof o.speakerVoice === "object") {
    for (const [who, v] of Object.entries(o.speakerVoice as Record<string, unknown>)) if (typeof v === "number" && Number.isFinite(v)) out.speakerVoice[who] = Math.min(100, Math.max(0, Math.round(v)));
  }
  if (typeof o.language === "string") out.language = o.language;
  out.voiceSpeakers = Array.isArray(o.voiceSpeakers) ? [...new Set(o.voiceSpeakers.filter((x): x is string => typeof x === "string"))] : [];
  if (o.custom && typeof o.custom === "object" && !Array.isArray(o.custom)) {
    for (const [k, v] of Object.entries(o.custom as Record<string, unknown>)) if (isJson(v)) out.custom[k] = structuredClone(v);
  }
  return out;
}

/** 現在の設定に部分パッチをマージして正規化する（custom はキー単位でマージし、undefined 指定キーは削除する）。 */
export function mergeSettings(now: Readonly<Settings>, patch: SettingsPatch): Settings {
  const { custom, ...rest } = patch;
  const merged: Record<string, unknown> = { ...now, ...rest, custom: { ...now.custom } };
  for (const [k, v] of Object.entries(custom ?? {})) {
    if (v === undefined) delete (merged.custom as Record<string, Value>)[k];
    else (merged.custom as Record<string, Value>)[k] = v;
  }
  return normalizeSettings(merged, { ...now, custom: {} });
}

function isJson(v: unknown): v is Value {
  if (v === null || typeof v === "string" || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(isJson);
  if (typeof v === "object") return Object.values(v as Record<string, unknown>).every(isJson);
  return false;
}
