import type { PendingInteraction } from "./interaction.ts";
import type { ChoiceLook, PresentEvent, TextStyle } from "./host.ts";
import type { TextOrigin } from "./retranslate.ts";
import type { Scope, Value } from "./value.ts";
import { jsonSnapshot } from "./json.ts";
import { SAVE_VERSION } from "./save.ts";
export { voiceFile } from "@liminalia/lang";

export interface Position {
  /** Unit の id（"chapter1" や "chapter1::title-card"）。 */
  unit: string;
  /** 次に実行する Instruction のインデックス。 */
  index: number;
  /**
   * セーブ地点の位置追跡用アンカー（本文・選択肢の行番号とコンテンツハッシュキー）。
   * アップデートでシナリオの行番号がずれても、`Runtime.load` 時に一致するページを探索して再開するためにセーブ時のみ付与する。
   */
  anchor?: {
    line: number;
    key: string;
    /** コールスタック戻り先のアンカーである場合、戻り先インデックスの 1 つ前の呼び出し箇所自体（キーはコマンド名と引数）を指していることを示すフラグ。 */
    after?: boolean;
    /** 行末の固定行 ID（`#line:ID`、本文テキストが変更されても同一 ID の行から再開する）。 */
    id?: string;
    /** セーブした時点のラベル名（ファイル先頭のラベルより前なら空文字。@define の中では省略）。 */
    label?: string;
    /** `saves.migrations.scenes` によって移動された位置であることを示す一時フラグ（ロード完了直後に削除）。 */
    migrated?: boolean;
  };
}

/** 吹き出しモードの配置設定（`@balloon on`）。 */
export interface Balloon {
  width?: number;
  /** 話者の立ち絵が非表示のときに吹き出しを配置する左上座標（px、未指定時は立ち絵のない話者の台詞を標準メッセージ枠へ表示）。 */
  x?: number;
  y?: number;
  /** 吹き出しのしっぽの向き（立ち絵非表示時の指定、`auto` は下向き。立ち絵表示中は立ち絵側へ向く。`none` はしっぽ非表示）。 */
  tail?: "auto" | "down" | "up" | "none";
  /** しっぽの水平位置（吹き出し左端からの px、未指定時は立ち絵の中央または吹き出しの中央）。 */
  tailX?: number;
}

export interface Sprite {
  /** 表情・ポーズの差分名。 */
  variant: string;
  /** 立ち絵セット名。空文字列はキャスト既定値（Host 側で `defaultAppearance` → `"default"` → 先頭要素の順に解決）。 */
  appearance: string;
  /** 立ち位置名（差分フレームの `positions` キー、または自動横並びを表す `"auto"`）。 */
  at: string;
  /** 位置未指定で新しい自動配置に入った人物。明示位置の人物と区別し、セーブにも残す。 */
  autoLayout?: boolean;
  /**
   * 自動配置での割り当てスロット（`count` 人並びの左から `index` 番目）。
   * 挿入位置ルール・退場時位置固定・キャラクター別定位置のいずれかを使用する設定時のみ記録される（@liminalia/lang の `assignAutoSlots`）。
   */
  autoSlot?: { index: number; count: number };
  flip: boolean;
  /** 左端・上端の位置（px）。あれば at より優先する。 */
  x?: number;
  y?: number;
  /** 大きさ（px）。あれば差分の大きさより優先する。 */
  width?: number;
  height?: number;
  /** 重なり順（@chara の z）。大きいほど手前。同じなら出した順（挿入順）。省略は 0。 */
  z?: number;
  /**
   * 立ち絵に紐づくプラグイン拡張状態（`@emote` の漫符など）。`@chara` による差分差し替えでは維持され、立ち絵の退場時に一緒に消去される。
   * キーにはプラグイン名をプレフィックスとして付与する（例: `"std.emote"`）。
   */
  extra?: Record<string, Value>;
}

/** 音声再生オプション（`@bgm` / `@se` のパラメータ。ループ位置はミリ秒、`pan` は -100［左］〜100［右］、`rate` は再生速度で 1 が等速）。 */
export interface SoundOptions {
  ambience?: boolean;
  loopStart?: number;
  loopEnd?: number;
  pan?: number;
  rate?: number;
  /** 音響フィルター設定（`@bgm` / `@se` の `filter`: こもり・電話・無線・残響）。 */
  filter?: SoundFilterState;
}

/** 音響フィルターの状態（`type` は `"muffled"` / `"phone"` / `"radio"` / `"hall"`、`strength` は 0〜100）。 */
export interface SoundFilterState {
  type: string;
  strength: number;
}

/** 指定話者のボイスに継続適用中の音響フィルターを返す（`@voice-filter`、話者個別設定が無ければ全体設定 `""` を参照）。 */
export function voiceFilterFor(stage: Pick<StageState, "voiceFilter">, who: string | null): SoundFilterState | null {
  const filters = stage.voiceFilter;
  if (!filters) return null;
  return (who !== null ? filters[who] : undefined) ?? filters[""] ?? null;
}

/** コマンドパラメータの `filter` / `filter-strength` を `SoundFilterState` に正規化する（`"none"`、未指定、強度 0 は null）。 */
export function filterArg(a: Readonly<Record<string, unknown>>): SoundFilterState | null {
  if (typeof a.filter !== "string" || a.filter === "none") return null;
  const strength = typeof a["filter-strength"] === "number" ? Math.max(0, Math.min(100, a["filter-strength"])) : 100;
  return strength === 0 ? null : { type: a.filter, strength };
}

/** NVL モードで蓄積された既読段落の 1 フラグメント。 */
export type NvlPart = { text: string; ruby: string | null; style: TextStyle } | { br: true };
export interface NvlPage {
  speaker: string | null;
  label?: string;
  parts: NvlPart[];
  /**
   * 本文行の原文メタデータ（ファイル名、原文、直前ラベル、`{name ...}` の原文、固定行 ID）。
   * 別言語でのセーブデータロード時や言語切り替え時に `Runtime.retranslate` が本文と話者名を再翻訳するために使用する（旧セーブで未記録の場合は保存時の言語のまま表示）。
   */
  origin?: { file: string; source: string; context?: string; name?: string; id?: string };
  /**
   * 本文中にインライン表示して確定した選択肢の履歴（ui.choice.position: `"inline"` 時、`options` は提示文言、`picked` は選択インデックス）。
   * NVL モード中は通常の段落と並んで蓄積され、ロード時に再描画される。
   */
  choice?: { options: { text: string; origin?: TextOrigin }[]; picked: number };
}

export interface StageState {
  background: string | null;
  backgroundGrade?: string;
  /** 単色背景の色指定（`@bg color=` / `@scene-change bg-color=`、`#rrggbb` 等。`background` 画像がある場合は画像が優先され、背景画像表示コマンドで解除される）。 */
  backgroundColor?: string;
  /**
   * パララックス背景プレーン（`@plane`）。プレーン名 → 画像パス（backgrounds 基準）と奥行き（0 で立ち絵と同量移動、1 に近いほどカメラ移動に対して静止、
   * 負値なら前景側でより大きく移動）。`front: true` は立ち絵より手前に配置し、`@bg` 実行時にクリアされる。
   */
  planes?: Record<string, { image: string; depth: number; front?: boolean }>;
  /** 表示中の立ち絵。キーはキャスト名。重なり順は z、同じなら挿入順。 */
  sprites: Record<string, Sprite>;
  /**
   * 自動配置の並び順履歴（liminalia.json の `autoLayout.remember`）。自動配置キャラクターの左からの並び順を退場後も保持し、
   * 再登場時に元の位置へ戻す。ステージ上の立ち絵が全員退場した後の新規登場時にリセットされる。
   */
  autoOrder?: string[];
  /** 立ち絵を表示していないキャラクターの、顔ウィンドウの表情（@face。立ち絵を消したときは消す前のもの）。キーはキャスト名。 */
  faces?: Record<string, { appearance: string; variant: string }>;
  /** @face で出した顔（ui.face の show が explicit のとき、これだけを出す）。@face-off で消える。 */
  faceShown?: { who: string; appearance: string; variant: string };
  /** メッセージウィンドウの背景の画像（@window-image）。省略は ui.message.image。 */
  windowImage?: string;
  /**
   * paused は @pause-bgm で一時停止しているとき true。pausedAt は止めた位置（秒。描画側が書く）で、ロードしたあとの @resume-bgm はそこから続ける。
   */
  bgm: ({ file: string; volume: number; loop: boolean; paused?: boolean; pausedAt?: number; position?: number } & SoundOptions) | null;
  /** ループ再生中の効果音（チャンネルごと）。単発の効果音は状態に残らない。 */
  loopingSe: Record<string, { file: string; volume: number; paused?: boolean } & SoundOptions>;
  /** 名前付きの音声ミックス（ui.sound.mixes）。 */
  audioMix?: string;
  window: boolean;
  /** 暗転・場面転換などで、次の本文まで一時的に枠を隠している。@window hide とは別。 */
  windowSuppressed?: boolean;
  /** @window hide で消したまま（show するまで true）。消していなければ、本文の前にウィンドウを自動で出す。 */
  windowHidden?: boolean;
  /** 画面全体に文章を積んでいく表示（@nvl on）。省略は false。 */
  nvl?: boolean;
  /** NVL の見た目の名前（@nvl on style=。liminalia.json の ui.nvlStyles）。省略は ui.nvl の見た目。 */
  nvlStyle?: string;
  /** 今の NVL の画面に積んである、読み終えた段落（ロードで出し直す）。@clear や表示の切り替えで消える。 */
  nvlPages?: NvlPage[];
  /**
   * クリックを待たずに次へ進んだページ（行の最後の {noclick}）の本文。次のページを出すまでメッセージウィンドウに残るので、
   * その間のセーブ（選択肢など）をロードしたら出し直す。次のページ、@clear、@window hide、表示の切り替えで消える。
   */
  noclickPage?: NvlPage;
  /** 本文の縦書きモード（`@vertical`、未指定時はプロジェクト設定の `ui.message.vertical` に従う）。 */
  vertical?: boolean;
  mask: string | null;
  camera: { zoom: number; x: number; y: number; rotate: number };
  /** 一文字あたりのミリ秒。null は設定画面の値。 */
  textSpeed: number | null;
  /** 標準プラグインおよびカスタムプラグインが保持する拡張ステージ状態。 */
  extra: Record<string, Value>;
  /** システム UI 操作の有効状態（`@menu-button`、`@shortcuts`、`@backlog`、省略時はすべて true）。 */
  ui?: { menuButton: boolean; shortcuts: boolean; backlog: boolean };
  /** ボイス。next は次の台詞で鳴らすもの（@voice）、auto は話者ごとの連番の自動再生（@voice-auto）。省略は何もない。 */
  voice?: { next?: VoiceCue | null; auto?: Record<string, VoiceAuto> };
  /** ボイスに掛け続ける音のフィルター（@voice-filter）。キーは話者名、"" はすべての話者。省略は掛けない。 */
  voiceFilter?: Record<string, SoundFilterState>;
  /** 立ち絵のフォーカス・演出設定（`@chara-config`、未指定項目はプロジェクト設定の `ui.chara`、さらに無ければ既定値に従う）。 */
  spriteConfig?: SpriteConfig;
  /** 話者の名前欄に出す名前（@name）。キーは話者名。話者ごとの処理（口パク、ボイスなど）は話者名のまま。 */
  names?: Record<string, string>;
  /** 文字を出すときの音（@text-sound）。キーは話者名、"" はほかのすべて。 */
  textSound?: Record<string, { file: string; volume: number; every: number }>;
  /** 吹き出し（@balloon on）。省略・null はメッセージ枠。 */
  balloon?: Balloon | null;
  /** 立ち絵の色調（@tone）。キーはキャスト名、"" はすべての立ち絵。値は色調の名前。背景の色調より先に効く。 */
  tones?: Record<string, string>;
  /**
   * @bg（@scene-change）の tone= で決めた背景の色調（none なら掛けない）。image はその背景で、背景がほかの絵に替わったら効かない。
   * 省略は liminalia.json の ui.backgroundTones（描画側が背景の名前で引く）。
   */
  backgroundTone?: { image: string; tone: string };
  /**
   * 被写界深度エフェクト（`@dof`）。`on` で指定した対象にピントを合わせ、それ以外を `blur`（px）でぼかす（`chara` は `who` の立ち絵のみ合焦、省略・null は無効）。
   */
  dof?: { on: "background" | "sprites" | "chara"; who?: string; blur: number } | null;
  /**
   * 場面の空気感プリセット（`@atmosphere`）。省略時はプロジェクト設定 `ui.atmosphere` に従い、`preset: "none"`（かつ `vignette` / `bloom` なし）は空気感演出を無効化する。
   */
  atmosphere?: { preset: "none" | "cinema" | "morning" | "dusk" | "night" | "indoor" | "rain" | "memory"; vignette?: number; bloom?: number } | null;
  /**
   * 次の場面転換まで送出を遅延させているコマンドキュー（`@notify when=scene-break`、`ctx.atSceneBreak`）。
   * セーブデータに含まれるため待機中のセーブ/ロードでも失われない。`due` は既に場面の区切りを通過した先頭からの件数で、
   * 次の本文または選択肢の直前で Host 側へ送出してキューから除去する（除去後のセーブには残らないため再表示されない）。
   */
  sceneWait?: SceneWait;
}

/** 場面転換まで待機中の遅延送出コマンドキュー（`StageState.sceneWait`）。 */
export interface SceneWait {
  commands: { name: string; args: Record<string, Value> }[];
  due?: number;
}

export interface SpriteConfig {
  /** 非発話キャラクターの減光・ぼかし等の強調解除演出（省略時はプロジェクト設定 `ui.chara.focus`、未設定時は `"none"`）。 */
  focus?: "none" | "dim" | "blur" | "dim-blur" | "lower" | "dim-lower";
  dim?: number;
  /** 下げる量（px）。 */
  lower?: number;
  jump?: boolean;
  /** 自動配置で並べ直す時間（ミリ秒）。 */
  moveTime?: number;
  easing?: string;
}

/** 鳴らすボイス一つ。folder は素材のフォルダ（voice か sound）。 */
export interface VoiceCue {
  file: string;
  volume: number;
  folder: string;
  /** 連番のボイス（@voice-auto）なら番号。 */
  n?: number;
  /** 字幕（@voice の caption。本文に書いていない声）。 */
  caption?: string;
  /** ボイスのチャンネル（1 から。省略は 1）。同じチャンネルのボイスは置き換わり、違うチャンネルなら同時に鳴る。 */
  channel?: number;
  /** このボイスの話者（@voice の who。省略はそのページの話者）。口パクと名前欄に使う。 */
  who?: string;
  /** 音のフィルター（@voice の filter か、@voice-filter で掛け続けているもの）。null は掛けない（@voice filter=none）。 */
  filter?: SoundFilterState | null;
  /** 同じページで同時に鳴らすボイス（二人が同時に話す。二つ目の @voice か channel=2）。 */
  also?: VoiceCue[];
}

/**
 * 話者の連番のボイス。pattern の {n}（{n:3} なら 3 桁）を next に置き換えたファイルを鳴らし、鳴らすたびに next を一つ進める。
 * off は止めている間 true（番号は保つ）。
 */
export interface VoiceAuto {
  pattern: string;
  next: number;
  volume: number;
  folder: string;
  off?: boolean;
}

/**
 * サブルーチン・マクロ呼び出しのコールフレーム（`@call`、マクロ、`@content`）。`return` は復帰位置、`locals` は呼び出し元のローカル変数。
 * `result` はマクロの戻り値（`@return (expr)`）を格納する変数パス、`content` は `@with` で渡されたブロック Unit の ID。
 */
export interface CallFrame {
  return: Position;
  choice?: PresentedChoice;
  dialogue?: PresentedDialogue;
  locals: Scope;
  result?: string;
  content?: string;
  /**
   * `Runtime.callScene` によるシーン呼び出しフレームであることを示すフラグ。明示的な `@return` がなくても次のラベルまたはファイル終端で `return` へ自動復帰し、
   * シーン内で `@jump` や通常選択肢による遷移が行われた場合は自動復帰せずフレームを破棄する。
   */
  scene?: true;
}

/** `@sleep-game` や `@checkpoint` で退避されるランタイム状態スナップショット。 */
export interface Snapshot {
  position: Position;
  locals: Scope;
  callStack: CallFrame[];
  game: Scope;
  plugins?: Record<string, PluginSnapshot>;
  stage: StageState;
  seed: number;
  visits?: Record<string, number>;
  chosen?: Record<string, number>;
  variants?: Record<string, number[]>;
}

/** インライン AST の走査フレーム（文中クリック待ち `{click}` からの再開用）。 */
export interface InlineFrame {
  style: TextStyle;
  index: number;
  alternate: number | null;
}

export interface PresentedDialogue {
  position: Position;
  header: Extract<PresentEvent, { type: "page" }>;
  page: NvlPage;
  language: string;
  speakerName: string;
  /** 文中のクリック待ちでは、次の断片から再開する。 */
  continuation?: { frames: InlineFrame[]; variantIndex: number; noclick: boolean; contentHash: string };
}

export interface PresentedChoice {
  position: Position;
  options: { sourceIndex: number; text: string; original: string; look: ChoiceLook | null; target: string | null; origin: TextOrigin }[];
  timeout: number | null;
  fallback: number | null;
  inline: boolean;
}

export interface SaveData {
  /** セーブの形の版（save.ts の SAVE_VERSION）。読み込むときに今の版へ変換する。 */
  version: number;
  position: Position;
  locals: Scope;
  callStack: CallFrame[];
  game: Scope;
  /** 古いセーブでは省略される。 */
  system?: Scope;
  temp?: Scope;
  plugins?: Record<string, PluginSnapshot>;
  interaction?: PendingInteraction | null;
  choice?: PresentedChoice | null;
  dialogue?: PresentedDialogue | null;
  clock?: { ms: number; offsetMinutes: number };
  stage: StageState;
  seed: number;
  /** @sleep-game で取っておいた状態（@awake-game で戻る）。 */
  sleep?: Snapshot | null;
  /** @checkpoint で名前を付けて取っておいた状態。 */
  checkpoints?: Record<string, Snapshot>;
  /** 現在のプレイ中に各ラベル（`ファイル#ラベル`）およびファイル先頭（`ファイル`）へ到達した回数（式の `visits()` 用、未記録は 0）。 */
  visits?: Record<string, number>;
  /** このプレイで選んだ選択肢の文（飾りを外した原文）→ 回数（式の chosen()）。 */
  chosen?: Record<string, number>;
  /**
   * インライン分岐テキスト（`{seq a|b}` 等）の通過回数と前回選択インデックス（未出力時は -1）。
   * キーは `ファイル#原文ハッシュ:出現番号` 形式で、同一ファイル内の同一原文行はカウンタを共有する。
   */
  variants?: Record<string, number[]>;
  /**
   * セーブ作成時点のプロジェクトバージョン（liminalia.json の version、`options.gameVersion`）。
   * 式の `save.version` から参照される（ロード時はそのセーブが作成されたバージョン、新規開始時は現行バージョン、未記録の旧セーブは空文字列）。
   */
  gameVersion?: string;
}

export interface PluginSnapshot {
  version: number;
  state: Value;
}

/** Runtime インスタンスが内部保持する完全な状態スナップショット（旧形式セーブと異なり `system` / `temp` 等の全スコープを必須とする）。 */
export interface RuntimeSnapshot extends SaveData {
  system: Scope;
  temp: Scope;
  plugins: Record<string, PluginSnapshot>;
  interaction: PendingInteraction | null;
  choice: PresentedChoice | null;
  dialogue: PresentedDialogue | null;
  clock: { ms: number; offsetMinutes: number };
}

export type GameState = RuntimeSnapshot;

export function initialStage(): StageState {
  return {
    background: null,
    sprites: {},
    bgm: null,
    loopingSe: {},
    window: false,
    mask: null,
    camera: { zoom: 1, x: 0, y: 0, rotate: 0 },
    textSpeed: null,
    extra: {},
  };
}

export function createState(unit: string, seed = 1): GameState {
  return {
    version: SAVE_VERSION,
    position: { unit, index: 0 },
    locals: {},
    callStack: [],
    game: {},
    system: {},
    temp: {},
    plugins: {},
    interaction: null,
    choice: null,
    dialogue: null,
    clock: { ms: 0, offsetMinutes: 0 },
    stage: initialStage(),
    seed,
  };
}

export function toSaveData(state: RuntimeSnapshot): RuntimeSnapshot {
  return jsonSnapshot(state);
}

/**
 * JSON シリアライズ可能な状態オブジェクトの高速ディープコピー関数。
 * 配列とプレーンオブジェクトを再帰コピーすることで、台詞行ごとの再開スナップショット生成において `structuredClone` より高速に動作する（Map や Date 等の非プレーン値のみ `structuredClone` に委譲）。
 */
export function clonePlain<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const n = value.length;
    const arr = new Array(n);
    for (let i = 0; i < n; i++) arr[i] = clonePlain(value[i]);
    return arr as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return structuredClone(value);
  const out: Record<string, unknown> = {};
  const src = value as Record<string, unknown>;
  for (const key in src) {
    if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
    const v = clonePlain(src[key]);
    if (key === "__proto__") Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true });
    else out[key] = v;
  }
  return out as T;
}
