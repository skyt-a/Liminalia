import {
  type AutoLayoutRules,
  applyCommandDefaults,
  booleanShorthandConflicts,
  normalizeBooleanArgs,
  chapterOf,
  check,
  countEndings,
  endingKinds,
  endingRecordKey,
  endingRef,
  ENDINGS_KEY,
  translatableSetValue,
  type EndingKinds,
  CHOICE_BLOCK,
  CHOICE_OPTION,
  CORE_COMMANDS,
  castForSpeaker,
  createRegistry,
  paramLocalName,
  parse,
  parseInline,
  parseLiteral,
  parseTargetText,
  paramTypeFromName,
  printInline,
  printLiteral,
  plainText,
  runtimeDiagnostic,
  stripSpeechQuotes,
  textHash,
  translationKey,
  READ_KEY,
  type Argument,
  type CastEntry,
  type ChapterInfo,
  type CommandDefaults,
  type CommandSpec,
  type Diagnostic,
  type Expr,
  type Inline,
  type Literal,
  type ParamType,
  type Registry,
  type Script,
  type Target,
  type VoiceLock,
} from "@liminalia/lang";
import { chatDialogueActive, chatPartsText, pushChatMessage, type ChatDialogue } from "./chat.ts";
import { CORE_IMPLEMENTATIONS } from "./commands.ts";
import { assertJson, interactionContext, type PluginContract } from "./interaction.ts";
import { createStep, planAssignment, recordVisit, type StageInput, type UserInput } from "./transition.ts";
import type { ChoiceLook, CoSpeaker, Host, PresentEvent, TextStyle } from "./host.ts";
import { buildPageEdit, parsePageEdit, reusePageDiagnostics, sameDiagnosticRegistry } from "./page-edit.ts";
import { buildProgram, unitContextAt, type Instruction, type Program, type Unit, type UserFunction } from "./program.ts";
import { collectPrefetch } from "./prefetch.ts";
import { argOrigin, noteArgOrigin, noteWrittenArgs, textOrigins, withOrigins, type TextOrigin } from "./retranslate.ts";
import { migrateProjectSave, migrateSave, readSaveMigrations, splitTargetsFromMigrations } from "./save.ts";
import { clonePlain, createState, toSaveData, voiceFile, voiceFilterFor, type NvlPage, type NvlPart, type InlineFrame, type GameState, type Position, type PresentedChoice, type PresentedDialogue, type RuntimeSnapshot, type SaveData, type StageState, type Snapshot, type VoiceAuto, type VoiceCue } from "./state.ts";
import { display, equals, evaluate, EvalError, truthy, type EvalEnv, type Scope, type Value } from "./value.ts";

export type Args = Record<string, Value>;

export interface CommandContext {
  runtime: Runtime;
  state: GameState;
  /** ランタイム状態を更新したあとに呼び出し、Host（描画側）へ表示イベントを送出する。 */
  present(args: Args, wait: boolean): Promise<Value | void>;
  /** 宣言的・組み込みインタラクション画面の状態遷移を実行する（UI 操作とヘッドレス探索で同一の遷移イベントを使用）。 */
  interact(args: Args): Promise<Value | undefined>;
  applyStage(input: StageInput): void;
  signal: AbortSignal;
  /** `@end` までの生テキストブロックを持つコマンド（`@html` 等）のインデント正規化済み本文（通常コマンドでは undefined）。 */
  body?: string;
  /**
   * 式（`(...)`）で指定されたパラメータの式ソース文字列（パラメータ名 → 括弧内の式文字列）。
   * `args` には初回評価済みの値が入るが、変数変化のたびに再評価したいコマンド（常駐 HUD の `if=` 等）が式自体を状態に保持するために使用する。
   */
  sources?: Readonly<Record<string, string>>;
  /**
   * このコマンドの実行待機中にセーブされた場合、ロード時にこのコマンド自身から再実行させる（入力待ち UI を出すコマンド用。コマンド完了時に自動解除）。
   */
  resumeHere(): void;
  /**
   * 選択肢を提示して選ばれたインデックスを返す（実行中断時は null）。
   * プラグインコマンドが独自 UI で遷移先を選ばせる際、Host 側が返値を返さないヘッドレス実行（経路探索・カバレッジ・`lim trace`）ではこのメソッドへフォールバックすることで、
   * 通常の `@choice` と同様に全分岐を自動探索できる。targets は各選択肢のジャンプ先（`"file"` または `"file#label"`、判明している場合）。
   */
  choose(options: string[], targets?: (string | null)[]): Promise<number | null>;
  /**
   * 分岐を伴う対話コマンドの選択結果を確定する。outcomes には起こり得る結果一覧（表示ラベル、ジャンプ先、結果値）を定義する。
   * Host 側から返された選択結果（answer）があればそのまま返し、undefined の場合（ヘッドレス実行時）は outcomes を `choose` に渡して選ばれた結果値を返す。
   * これにより経路探索やカバレッジ実行で全分岐を網羅できる。中断時または outcomes が空の場合は null を返す。
   */
  pick<T>(outcomes: readonly PickOutcome<T>[], answer?: T | null): Promise<T | null>;
  /**
   * ギャラリー用の CG 画像を解放済みに記録する（`@cg-unlock` と同等、全セーブ共通の `system.cg_unlocked` を更新）。
   * 調査ポイントの一時画像表示など、コマンドが独自に描画した画像を system 変数を直接操作せず CG 登録する際に使用する（ヘッドレス実行時も同様に記録される）。
   */
  unlockCg(image: string): void;
  /**
   * プロジェクトデータ（paths.data 配下の JSON、`items` と `items.json` のどちらでも指定可）を読み込む（未存在・読み込み不可時は undefined）。
   * 同一 Runtime インスタンス内では初回読み込み結果をキャッシュするため、返されたオブジェクトを破壊的変更しないこと。
   */
  data(name: string): Promise<unknown>;
  /**
   * コマンドイベントの Host 送出を次の場面転換（シーンの区切り）まで遅延させる（`@notify when=scene-break` 用、`present` の代わりに呼ぶ）。
   * 場面転換とみなすのは `@scene-change`、別画像への `@bg`、`@mask`、および `@jump` や選択肢による別ファイルへの遷移。
   * 区切りを通過した直後の本文または選択肢の直前で Host へ非同期送出する。待機キューはセーブ状態に含まれるため、待機中のセーブ/ロードでも欠落や重複表示が起きない。
   */
  atSceneBreak(args: Args): void;
}

/** `ctx.pick` に渡す選択結果候補。target はその候補を選んだ際のジャンプ先（`"file"` または `"file#label"`、不明時は null）。 */
export interface PickOutcome<T> {
  label: string;
  target: string | null;
  value: T;
}

/** 組み込み対話画面の契約プロバイダ（該当コマンドの初回実行時または途中セーブのロード時にのみ遅延ロードする）。 */
export interface NativeInteractionProvider {
  readonly id: string;
  load(): Promise<PluginContract>;
}

/** コマンドの実行実装。コマンド仕様（spec）はレジストリと共有する。 */
export interface CommandImpl {
  spec: CommandSpec;
  interaction?: PluginContract;
  /** 組み込みコマンドが外部データを読み込んで `ctx.interact` を駆動するための遅延ロード契約。 */
  nativeInteraction?: NativeInteractionProvider;
  run(args: Args, ctx: CommandContext): void | Promise<void>;
  /**
   * 自動実行モード（`Host.automated`: `lim playtest`、`lim shot`、全ルートテスト等）での即時進行ハンドラ。
   * 定義されている場合、`ctx.present` は UI 描画を行わずこの関数を呼び出し、その返値を Host の返値の代わりに使用する。
   * undefined を返した場合は `ctx.pick` / `ctx.choose` 側の選択肢分岐に委ねられる。プレイヤー操作待ち UI やスキップ対象の動画コマンドに実装する。
   */
  autoplay?(args: Args, ctx: CommandContext): Value | void | Promise<Value | void>;
}

/**
 * Runtime インスタンス間で共有するパース・コンパイル済みシナリオのキャッシュ（ファイル名 → ソース文字列とコンパイル結果）。
 * ロードや巻き戻しで Runtime を再生成してもソースが同一なら再パースを省略し、開発中にソースが更新されていれば再コンパイルする（キャッシュ内容は読み取り専用）。
 */
export type ProgramCache = Map<string, { source: string; speakers: string; program: Program; script: Script; diagnostics?: Diagnostic[]; diagnosticsRegistry?: Registry }> & {
  /** Studio のプレビュー用キャッシュで、単一本文行の変更時に他の行の構文木を再利用する。 */
  readonly incrementalText?: boolean;
};

export interface RuntimeOptions {
  /** Runtime 再生成を跨いで共有するシナリオコンパイルキャッシュ。 */
  programCache?: ProgramCache;
  /** ヘッドレス探索・sweep 用の高速モード（各台詞行ごとの再開スナップショット生成や dialogue 検証を省く）。 */
  fastHeadless?: boolean;
  /** 話者として認識する名前の一覧（cast.json の speakers）。 */
  speakers?: Iterable<string>;
  /** 追加コマンド実装の一覧（コア組み込みコマンドと同名の場合は上書きする）。 */
  commands?: CommandImpl[];
  /**
   * プロジェクト単位のコマンドパラメータ既定値（liminalia.json の commandDefaults）。シナリオ上で省略されたパラメータに適用される。
   * 組み込みコマンド・プラグインコマンドの双方に効く（不正な既定値は無視され、`lim check` で警告される）。
   */
  commandDefaults?: CommandDefaults;
  /** 乱数のシード。 */
  seed?: number;
  /** 無限ループ防止用の最大実行ステップ数（既定は 1,000,000 ステップ）。 */
  maxSteps?: number;
  /**
   * プロジェクトデータの同期読み込み関数（`ctx.data` 用。Host が `loadData` を持たないヘッドレスカバレッジや経路探索時に渡す）。
   * name は paths.data 基準の `.json` 付きファイル名で、存在しない場合は undefined を返す。
   */
  loadData?(name: string): unknown;
  /** 実行時エラーで止めるか（既定）、報告して続けるか。 */
  onError?: "stop" | "continue";
  /**
   * `@call` スタックが空の状態で `@return` に到達した際の挙動（既定は `"error"`）。
   * ファイル単位カバレッジ（`lim coverage` や全ルートテスト）ではサブルーチン専用ファイルも先頭から流すため `"continue"` を指定して後続行へ進める。
   */
  returnWithoutCall?: "error" | "continue";
  /**
   * 変数代入時に呼ばれるフック（`@set`、`@let`、コマンド結果の `setVariable`）。Studio が変数の最終更新行を追跡するために使用する。
   * path は `game.x` / `system.x` / `temp.x`（ネスト時は `game.a.b`）またはローカル変数名、value は代入後の値、at は実行位置。
   */
  onAssign?(path: string, value: Value, at: { file: string; line: number }): void;
  /**
   * 各ステップ（本文・選択肢・ラベル・`@if` 等の Instruction）の実行直前に呼ばれるフック。
   * この時点での `save()` は直前ステップの完了後・当該ステップから再開するスナップショットになる（Studio の行単位状態記録で使用）。
   */
  onStep?(at: { file: string; line: number }): void;
  /**
   * 各ステップ（Instruction）の実行直前に呼ばれる非同期フック。Promise を返すと解決されるまで実行を一時停止する（Studio のブレークポイント制御用）。
   * 待機中に `dispose()` された場合はそのまま実行を終了する。
   */
  beforeStep?(at: { file: string; line: number }): Promise<void> | void;
  /** 変数の初期値（liminalia.json の variables。"game.x"・"system.x" → 値）。 */
  variables?: Readonly<Record<string, Value>>;
  /** 式の `lang()` が返す現在の言語コード（省略時は `""`。Web プレイヤーは表示言語、ヘッドレス実行は原文言語を渡す）。実行中に `runtime.language` で変更可能。 */
  language?: string;
  /** 多言語翻訳プロバイダ（`runtime.translator` で実行中に切り替え可能。省略時は原文のまま出力）。 */
  translator?: Translator | null;
  /** 式の `platform()` / `app()` が参照する実行プラットフォーム情報（省略時はデスクトップブラウザ相当）。 */
  platform?: Platform;
  /** 章定義リスト（liminalia.json の chapters、式の `chapter()` と `runtime.chapter` が参照）。 */
  chapters?: readonly ChapterInfo[];
  /** 進捗カウント型実績の目標値マップ（extra.achievements の id → goal、`@achieve-progress` が到達判定に使用）。 */
  achievementGoals?: Readonly<Record<string, number>>;
  /**
   * 到達済みエンディング数に連動する実績定義（extra.achievements の endings 設定、id → 対象種別 `"*"` 等と goal）。
   * 終了コマンド実行時に該当種別の既読エンディング数を集計し、goal に達したら実績を解除する。
   */
  endingAchievements?: Readonly<Record<string, { endings: string; goal: number }>>;
  /** プロジェクト固有のエンディング種別定義（liminalia.json の endingKinds、`ending=` 指定値が種別 ID か旧形式の表示文言かを判別するために使用）。 */
  endingKinds?: unknown;
  /**
   * キャラクター定義マップ（cast.json の cast）。
   * 指定時は `@chara` 実行のたびに未定義の立ち絵セット・差分・立ち位置を検証し、静的チェックでは検出できない状態引き継ぎ後の不正な組み合わせも実行時診断として報告する。
   */
  cast?: Readonly<Record<string, CastEntry>>;
  /** 立ち絵の自動配置ルール（liminalia.json の autoLayout を `autoLayoutRules` で正規化した設定。省略時は従来の均等配置）。 */
  autoLayout?: AutoLayoutRules;
  /**
   * 自動ボイス連番の固定マッピング（voice-lock.json）。
   * 指定時は `@voice-auto` が行ごとの固定番号を再生し、未登録の追加行では再生をスキップする（行挿入による後続ボイスの番号ずれを防ぐ）。
   */
  voiceLock?: VoiceLock | null;
  /**
   * 指定アセットがギャラリー登録対象の CG か判定する関数（@liminalia/lang の `cgMatcher(extra)`）。
   * CG 対象パラメータ（`@bg` の image 等）で表示された画像を `system.cg_unlocked` に記録する（ヘッドレス探索やスキップ中も有効）。
   */
  cg?: (folder: string, image: string) => boolean;
  /**
   * 既読ページと選択済み選択肢をチャット履歴（stage.extra の `"std.chat"`）へ自動蓄積する設定（ui.chat.dialogue 有効時）。
   * セーブデータからの画面復元に使用するため、ヘッドレス経路探索側にも同じ設定を渡す。
   */
  chatDialogue?: ChatDialogue;
  /**
   * 選択肢を本文の流れの中にインライン表示する設定（ui.choice.position: `"inline"`）。
   * NVL モード中は選択確定した選択肢を `stage.nvlPages` に記録し、ロード時に Host 側で再描画できるようにする。
   */
  inlineChoices?: boolean;
  /**
   * 台詞ページの外側を囲む鉤括弧・引用符を除去するか返す関数（ui.text.quotes: `"strip"`、言語別オーバーライド適用後）。
   * true を返す場合、翻訳適用後の台詞先頭・末尾の対応する括弧（「…」『…』“…”"…"）を 1 組取り除いてから Host へ送出する。
   */
  stripQuotes?: () => boolean;
  /** プロジェクトのバージョン文字列（liminalia.json の version。セーブデータに記録され、式の `save.version` で参照可能）。 */
  gameVersion?: string;
  saveMigrations?: unknown;
}

/** `Runtime.start` の起動オプション。 */
export interface StartOptions {
  /** シーン回想モードとして再生する場合の回想 ID（指定中は式の `replaying()` が true になる）。 */
  replay?: string;
  /** 開始前に初期値の上から適用する変数マップ（`"game.x"` / `"temp.x"` → 値、回想シーン用の初期状態設定など）。 */
  variables?: Readonly<Record<string, Value>>;
}

/**
 * 多言語翻訳プロバイダ。本文行と選択肢はファイル名・正規化済み原文・直前ラベル（context）・固定行 ID（`#line:ID`）から翻訳 AST を引く（未翻訳時は null を返して原文を使用）。
 * - `speaker`: 話者名・表示名の翻訳（画面表示時のみ適用）
 * - `arg`: コマンド仕様で `translate: "text"` が指定されたパラメータ文字列の翻訳
 * - `text`: プロジェクト設定内の文字列（章タイトル等）の翻訳
 * 固定行 ID（id）が付与されている場合は原文テキストではなく ID 優先で照合するため、原文の微修正でも翻訳リンクが維持される。
 */
export interface Translator {
  line(file: string, source: string, context?: string, id?: string): Inline[] | null;
  option(file: string, source: string, context?: string, id?: string): Inline[] | null;
  speaker(name: string): string | null;
  arg?(file: string, source: string, context?: string): string | null;
  text?(source: string): string | null;
}

export type RunResult =
  | { reason: "end"; at: Position }
  | { reason: "stopped"; at: Position }
  | { reason: "max-steps"; at: Position }
  | { reason: "error"; at: Position; message: string };


/**
 * ビルド済みゲームバンドル実行時に `lim build`（Vite の define）によって true に置換される定数（Node.js や開発サーバーでは未定義）。
 * 静的チェック（`check`）はビルド前に完了しているため、製品ビルドではパースエラーのみ報告し静的チェッカー本体をバンドルから除外する。
 */
declare const __LIMINALIA_EXPORT__: boolean | undefined;
declare const __LIMINALIA_SAVE_MIGRATIONS__: boolean | undefined;
export class Runtime {
  state: GameState;
  private revision = 0;
  private reconciledDialogue: PresentedDialogue | null = null;
  /** 同一 Runtime インスタンス上で新規開始やロード・状態復元が行われた世代番号。 */
  get restoreRevision(): number { return this.revision; }
  /** システム変数スコープ（代入時は外部参照の混入を防ぐためプレーンオブジェクトとしてディープコピーする）。 */
  get system(): Scope { return this.state.system; }
  set system(value: Scope) { this.state.system = clonePlain(value); }
  /** 現在適用中の翻訳プロバイダ（null なら原文表示。プレイ中に切り替えた場合は次ページおよび `retranslate()` から反映）。 */
  translator: Translator | null = null;

  private readonly programs = new Map<string, Program>();
  private readonly implementations = new Map<string, CommandImpl>();
  private step: ReturnType<typeof createStep>;
  private readonly pluginContracts = new Map<string, PluginContract>();
  private readonly nativeProviders = new Map<string, NativeInteractionProvider>();
  readonly registry: Registry;
  private readonly speakers: string[];
  private readonly maxSteps: number;
  private readonly onError: "stop" | "continue";
  private readonly returnWithoutCall: "error" | "continue";
  private readonly onAssign: RuntimeOptions["onAssign"];
  private readonly onStep: RuntimeOptions["onStep"];
  private readonly beforeStep: RuntimeOptions["beforeStep"];
  /** プロジェクト設定のコマンド既定値（`@define` マクロ呼び出し時のパラメータ解決にも適用）。 */
  private readonly commandDefaults: CommandDefaults | undefined;
  /** スコープ別に振り分けた変数の初期値（`options.variables` の `game.*` と `system.*`）。 */
  private readonly gameDefaults: Scope = {};
  private readonly systemDefaults: Scope = {};
  /** 現在実行中の Unit と行番号（`runtime.at` が参照）。 */
  private currentUnit: Unit | null = null;
  private currentLine = 0;
  private halt: RunResult | null = null;
  /** 現在表示待機中のページや選択肢の再開位置（待機中にセーブされた場合はこの位置から再開する）。 */
  private resumeAt: Position | null = null;
  /**
   * 通常メッセージ枠のページがクリック送りされた直後で、まだ後続コマンドを Host へ送出していない状態を示すフラグ。
   * 次に送出するコマンドへ `afterPage: true` を付与して Host 側に前ページの本文を消去させる（NVL、チャットモード、`{noclick}` ページでは立てない）。
   */
  private pageRead = false;
  /**
   * `resumeAt` 到達時点のランタイムスナップショット。
   * ページ表示途中のセーブでは実行位置だけでなく状態もページ先頭時点のものを保存し、ロード後の再実行でインラインコマンド（`{@...}`）が二重適用されるのを防ぐ。
   */
  private resumeState: RuntimeSnapshot | null = null;
  private steps = 0;
  /** 本文ページの出力処理中か（インラインコマンド実行中などに true）。 */
  private inPage = false;
  /** 現在出力中のページの話者 ID（地の文またはページ出力外では null）。 */
  private pageSpeaker: string | null = null;
  /** 現在ページの表示開始時刻（インラインコマンドの `after=` 遅延をページ開始基準で計算するためのタイムスタンプ）。 */
  private pageClockStart = 0;
  /** `after=` 指定で予約実行待ちのインラインコマンドのタイマー集合（ページ送りや状態復元時に一括キャンセルする）。 */
  private readonly scheduledInline = new Set<ReturnType<typeof setTimeout>>();
  private readonly abort = new AbortController();
  private readonly voiceLock: VoiceLock | null;
  /** 指定画像がギャラリー登録対象の CG か判定する関数（`options.cg`）。 */
  private readonly isCg: ((folder: string, image: string) => boolean) | null;
  /** 通常台詞をチャット履歴へ蓄積するモードの設定（`options.chatDialogue`、無効時は null）。 */
  readonly chatDialogue: ChatDialogue | null;
  /** 台詞外側の鉤括弧・引用符を除去するか返す関数（`options.stripQuotes`）。 */
  private readonly stripQuotes: () => boolean;
  /** プロジェクトのバージョン文字列（`options.gameVersion`、未指定時は空文字列）。 */
  private readonly gameVersion: string;

  /**
   * インスタンス生成時に渡された RuntimeOptions。
   * 「次の選択肢へスキップ」「次の未読へスキップ」などで現在プレイと同じ設定のヘッドレス Runtime を複製するために公開する（動的に変わり得る `language` と `translator` は現在プロパティを参照すること）。
   */
  readonly options: Readonly<RuntimeOptions>;

  constructor(
    private readonly host: Host,
    options: RuntimeOptions = {},
  ) {
    this.options = options;
    for (const impl of [...CORE_IMPLEMENTATIONS, ...(options.commands ?? [])]) {
      // プロジェクト固有の commandDefaults をマージした CommandSpec でパラメータを解決できるようにする（実行関数自体は共有）
      const spec = applyCommandDefaults(impl.spec, options.commandDefaults);
      this.implementations.set(impl.spec.name, spec === impl.spec ? impl : { ...impl, spec });
    }
    for (const impl of this.implementations.values()) {
      if (impl.nativeInteraction) this.nativeProviders.set(impl.nativeInteraction.id, impl.nativeInteraction);
      const interaction = impl.interaction;
      if (!interaction) continue;
      const prior = this.pluginContracts.get(interaction.id);
      if (prior && prior !== interaction) throw new EvalError(`Duplicate plugin id: ${interaction.id}`);
      this.pluginContracts.set(interaction.id, interaction);
    }
    this.step = createStep([...this.pluginContracts.values()]);
    this.registry = createRegistry([...this.implementations.values()].map((i) => i.spec));
    this.speakers = [...(options.speakers ?? [])];
    this.maxSteps = options.maxSteps ?? 1_000_000;
    this.onError = options.onError ?? "stop";
    this.returnWithoutCall = options.returnWithoutCall ?? "error";
    this.onAssign = options.onAssign;
    this.onStep = options.onStep;
    this.beforeStep = options.beforeStep;
    this.commandDefaults = options.commandDefaults;
    this.isCg = options.cg ?? null;
    this.cast = options.cast;
    this.autoLayout = options.autoLayout;
    this.voiceLock = options.voiceLock ?? null;
    this.chatDialogue = options.chatDialogue ?? null;
    this.stripQuotes = options.stripQuotes ?? (() => false);
    this.gameVersion = options.gameVersion ?? "";
    for (const [path, value] of Object.entries(options.variables ?? {})) {
      const [scope, name] = path.split(".");
      if (name && scope === "game") this.gameDefaults[name] = value;
      if (name && scope === "system") this.systemDefaults[name] = value;
    }
    this.state = createState("", options.seed ?? 1);
    this.language = options.language ?? "";
    this.translator = options.translator ?? null;
    this.platform = options.platform ?? { device: "pc", app: false };
    this.chapters = options.chapters ?? [];
    this.dataLoader = options.loadData;
    this.achievementGoals = options.achievementGoals ?? {};
    this.endingAchievements = options.endingAchievements ?? {};
    this.endingKinds = endingKinds(options.endingKinds);
  }

  // ---- 開始・再開 ----

  /**
   * 指定したターゲット（`chapter1` や `chapter1#start`）からシナリオ実行を開始する。
   * タイトル画面等で開始前に設定された一時変数（`temp`）を受け取れるよう、`state.temp` はクリアせず引き継ぐ（`load` と同様）。
   */
  async start(target: string, options: StartOptions = {}): Promise<RunResult> {
    const [file = "", label = null] = target.split("#");
    this.revision++;
    this.state = { ...createState(file, this.state.seed), system: this.system, temp: this.state.temp };
    this.updateClock();
    if (this.gameVersion) this.state.gameVersion = this.gameVersion;
    this.state.game = structuredClone(this.gameDefaults);
    this.fillSystemDefaults();
    this.replay = options.replay ?? null;
    // 回想モード用の上書き変数（extra.replay の variables）を既定値の適用後に設定する
    for (const [path, value] of Object.entries(options.variables ?? {})) {
      const [scope] = path.split(".");
      if (scope === "game" || scope === "temp") this.setVariable(path, structuredClone(value));
    }
    await this.goto({ file, label }, file);
    return this.run();
  }

  /** `system` スコープ内で未定義のキーに初期値を補完する。 */
  private fillSystemDefaults(): void {
    for (const [k, v] of Object.entries(this.systemDefaults)) if (!(k in this.system)) this.system[k] = structuredClone(v);
  }

  /** 現在のランタイム状態からセーブ用スナップショットを生成する（ページや選択肢の待機中であればその先頭から再開する位置を記録）。 */
  save(sample?: { choiceRemaining?: number; bgm?: { file: string; position: number } }): RuntimeSnapshot {
    return this.saveData(sample);
  }

  private previewProgress: { visits: RuntimeSnapshot["visits"]; read: Value | undefined; saved: RuntimeSnapshot } | undefined;

  /** バックログ・行プレビュー用。共有する辞書は読み取り専用。
   * trackVisits は Studio が標準コマンドのみをヘッドレスで実行し、訪問辞書を直接変更しない場合に限る。
   * 追加コマンドや外部の呼び出しでは辞書の中身まで照合する。
   */
  historySnapshot(previous?: RuntimeSnapshot, trackVisits = false): RuntimeSnapshot {
    // 配布ゲームのバックログでは Studio の探索用の履歴追跡をバンドルから外す。
    if ((typeof __LIMINALIA_EXPORT__ !== "undefined" && __LIMINALIA_EXPORT__) || !trackVisits || !this.options.fastHeadless) return this.saveData(undefined, previous);
    const last = this.previewProgress;
    const visits = this.state.visits;
    const read = this.state.system[READ_KEY];
    const stable = !!last && previous === last.saved && visits === last.visits && read === last.read;
    const saved = this.saveData(undefined, previous, stable);
    this.previewProgress = { visits, read, saved };
    return saved;
  }

  private saveData(sample?: { choiceRemaining?: number; bgm?: { file: string; position: number } }, previous?: RuntimeSnapshot, stableProgress = false): RuntimeSnapshot {
    let data: RuntimeSnapshot;
    if (!this.state.dialogue && this.resumeAt && this.resumeState) {
      data = previous ? copyForHistory(this.resumeState, previous) : clonePlain(this.resumeState);
    } else if (this.options.fastHeadless) {
      data = previous ? copyForHistory(this.state, previous, stableProgress) : clonePlain(this.state);
      if (!this.state.dialogue && this.resumeAt && this.resumeStagePatch) {
        const p = this.resumeStagePatch;
        data.stage.window = p.window;
        if (p.noclickPage === undefined) delete data.stage.noclickPage;
        else data.stage.noclickPage = clonePlain(p.noclickPage);
        if (p.windowSuppressed === undefined) delete data.stage.windowSuppressed;
        else data.stage.windowSuppressed = p.windowSuppressed;
      }
    } else {
      data = toSaveData(this.state);
    }
    if (data.interaction) data.position = { ...data.interaction.position };
    else if (data.dialogue) data.position = { ...data.dialogue.position };
    else if (data.choice) data.position = { ...data.choice.position };
    else if (this.resumeAt) data.position = { ...this.resumeAt };
    if (!this.options.fastHeadless || Object.keys(data.plugins).length > 0) this.validatePlugins(data.plugins);
    if (data.choice && data.choice.timeout !== null && sample?.choiceRemaining !== undefined && Number.isFinite(sample.choiceRemaining)) {
      data.choice.timeout = Math.max(0, Math.min(data.choice.timeout, sample.choiceRemaining));
    }
    if (data.stage.bgm && !data.stage.bgm.paused && sample?.bgm?.file === data.stage.bgm.file
      && Number.isFinite(sample.bgm.position) && sample.bgm.position >= 0) {
      data.stage.bgm.position = sample.bgm.position;
    }
    // 現在のプロジェクトバージョンを記録する（旧バージョンのセーブをロードして再セーブした場合も現行バージョンに更新される）
    if (this.gameVersion) data.gameVersion = this.gameVersion;
    const anchor = this.anchorOf(data.position);
    if (anchor) data.position.anchor = anchor;
    // シナリオ編集で行番号がずれても元の呼び出し箇所の直後へ戻れるよう、コールスタックの各戻り先にも位置アンカーを付与する
    data.callStack = data.callStack.map((frame) => {
      const a = this.returnAnchor(frame.return);
      return a ? { ...frame, return: { ...frame.return, anchor: a } } : frame;
    });
    return data;
  }

  private async loadNativeContract(provider: NativeInteractionProvider): Promise<PluginContract> {
    const previous = this.pluginContracts.get(provider.id);
    if (previous) return previous;
    const contract = await provider.load();
    if (contract.id !== provider.id) throw new EvalError(`Invalid native interaction: ${provider.id}`);
    this.pluginContracts.set(provider.id, contract);
    this.step = createStep([...this.pluginContracts.values()]);
    return contract;
  }

  private validatePlugins(plugins: RuntimeSnapshot["plugins"]): void {
    assertJson(plugins);
    for (const [id, slot] of Object.entries(plugins)) {
      const contract = this.pluginContracts.get(id);
      if (!contract || !slot || slot.version !== contract.version) throw new EvalError(`Invalid or incompatible plugin state: ${id}`);
      contract.validate(slot.state as Parameters<PluginContract["validate"]>[0]);
    }
  }

  /** 既にメモリ上に読み込み済みの Unit を取得する（`save()` は同期処理のため未読み込みなら新規ロードせず undefined を返す）。 */
  private loadedUnit(id: string): Unit | undefined {
    const program = this.programs.get(fileOf(id));
    if (!program) return undefined;
    return id === program.main.id ? program.main : program.defines.get(id.slice(id.indexOf("::") + 2));
  }

  /**
   * コールスタックの戻り先位置に対する追跡アンカーを生成する。
   * 戻り先の 1 つ前が呼び出し箇所（`@call`、マクロ、`@content`）であればその直後（`after: true`）を指し、`call=true` の選択肢からの呼び出しであればその選択肢自体を指す。
   */
  private returnAnchor(at: Position): Position["anchor"] | undefined {
    const unit = this.loadedUnit(at.unit);
    if (!unit) return undefined;
    const isMain = unit.id === unit.file;
    const before = unit.instructions[at.index - 1];
    const beforeKey = before && callSite(before) ? siteKey(before) : undefined;
    if (before && beforeKey) {
      const label = isMain ? unitContextAt(unit, Math.max(0, at.index - 1)) : undefined;
      return { line: before.line, key: beforeKey, after: true, ...(label !== undefined ? { label } : {}) };
    }
    const here = unit.instructions[at.index];
    const key = here ? instructionKey(here) : undefined;
    if (!here || !key) return undefined;
    const label = isMain ? unitContextAt(unit, at.index) : undefined;
    return { line: here.line, key, ...(label !== undefined ? { label } : {}) };
  }

  /** 指定位置の Instruction に対する追跡アンカー（本文・選択肢のハッシュキー、固定行 ID、直前ラベル名）を生成する（同期処理のため読み込み済み Unit のみ対象）。 */
  private anchorOf(at: Position): Position["anchor"] | undefined {
    const program = this.programs.get(fileOf(at.unit));
    if (!program) return undefined;
    const isMain = at.unit === program.main.id;
    const unit = isMain ? program.main : program.defines.get(at.unit.slice(at.unit.indexOf("::") + 2));
    const ins = unit?.instructions[at.index];
    if (!unit || !ins) return undefined;
    const key = instructionKey(ins);
    if (!key) return undefined;
    const id = ins.op === "say" ? ins.id : undefined;
    const label = isMain ? unitContextAt(unit, at.index) : undefined;
    return {
      line: ins.line,
      key,
      ...(id ? { id } : {}),
      ...(label !== undefined ? { label } : {}),
    };
  }

  /** 読み込みを試み、ファイルやマクロが存在しなければ null を返す。 */
  private async tryUnit(id: string): Promise<Unit | null> {
    try {
      const program = await this.program(fileOf(id));
      if (id === program.main.id) return program.main;
      return program.defines.get(id.slice(id.indexOf("::") + 2)) ?? null;
    } catch {
      // 分割や削除で旧ファイルが無くなっている場合は呼び出し側で移動先を探す
      return null;
    }
  }

  /**
   * セーブデータの記録位置を現在のシナリオに合わせて再配置（リロケート）する。
   * 1. 固定行 ID（`#line:ID`）が一致する行があればそこへ合わせる（本文テキストを変更しても追従する）
   * 2. アンカーのハッシュキー（本文・選択肢文言）が一致する Instruction を探す（同一ラベル内を優先し、複数あれば元の行番号に最も近い箇所）
   * 3. ラベル記録のない旧セーブでファイル分割設定（saves.migrations の scenes）がある場合は分割先ファイルから 1・2 を探索する
   * 4. いずれも一致しない場合は別ラベルや `@if` 等の分岐内部へ誤って入らないよう、同一ラベル内のトップレベル行またはラベル先頭へ安全にフォールバックする
   */
  private async relocate(at: Position, splitTargets: ReadonlyMap<string, readonly string[]> = new Map()): Promise<Position> {
    const anchor = at.anchor;
    let unit = await this.tryUnit(at.unit);
    if (!unit) {
      if (at.unit.includes("::") && this.state.callStack.length > 0) {
        const popped = this.state.callStack.pop()!;
        return this.relocate(popped.return, splitTargets);
      }
      const split = splitTargets.get(fileOf(at.unit)) ?? [];
      let firstLoaded: { unit: Unit; label: string } | null = null;
      for (const ref of split) {
        const sep = ref.indexOf("#");
        const destFile = sep < 0 ? ref : ref.slice(0, sep);
        const destLabel = sep < 0 ? "" : ref.slice(sep + 1);
        const destUnit = await this.tryUnit(destFile);
        if (!destUnit) continue;
        firstLoaded ??= { unit: destUnit, label: destLabel };
        if (anchor) {
          const hit = matchAnchorInUnit(destUnit, destLabel ? { ...anchor, label: destLabel } : anchor);
          if (hit) {
            this.diagnostic("warning", "save-relocated", `セーブした位置（${anchor.line} 行目）がシナリオの変更でずれたため、${hit.ins.line} 行目から再開します`, destUnit, hit.ins.line);
            return { unit: destUnit.id, index: hit.index };
          }
        }
      }
      if (firstLoaded) {
        const fb = safeFallbackInUnit(firstLoaded.unit, { line: anchor?.line ?? 1, key: "", label: firstLoaded.label, migrated: true });
        this.diagnostic("warning", "save-relocated", `セーブした位置（${anchor?.line ?? 1} 行目）がシナリオの変更でずれたため、${fb.line} 行目から再開します`, firstLoaded.unit, fb.line);
        return { unit: firstLoaded.unit.id, index: fb.index };
      }
      unit = await this.unit(at.unit);
    }

    if (!anchor?.key && !anchor?.id && !anchor?.migrated) {
      if (unit.instructions.length === 0 || (at.index >= 0 && at.index < unit.instructions.length)) return at;
      const fb = safeFallbackInUnit(unit, undefined);
      this.diagnostic("warning", "save-relocated", `セーブした位置がシナリオの変更でずれたため、${fb.line} 行目から再開します`, unit, fb.line);
      return { unit: unit.id, index: fb.index };
    }

    const here = unit.instructions[at.index];
    const labelMatchesHere = unit.id !== unit.file || anchor.label === undefined || unitContextAt(unit, at.index) === anchor.label;
    const idMatchesHere = Boolean(anchor.id && here?.op === "say" && here.id === anchor.id);
    const keyMatchesHere = Boolean(!anchor.id && anchor.key && here && instructionKey(here) === anchor.key);
    if (!anchor.migrated && here && labelMatchesHere && (idMatchesHere || keyMatchesHere)) return at;

    const hit = matchAnchorInUnit(unit, anchor);
    if (hit) {
      if (!anchor.migrated && hit.index === at.index) return at;
      this.diagnostic("warning", "save-relocated", `セーブした位置（${anchor.line} 行目）がシナリオの変更でずれたため、${hit.ins.line} 行目から再開します`, unit, hit.ins.line);
      return { unit: unit.id, index: hit.index };
    }

    if (!anchor.migrated) {
      for (const ref of splitTargets.get(unit.file) ?? []) {
        const sep = ref.indexOf("#");
        const destFile = sep < 0 ? ref : ref.slice(0, sep);
        const destLabel = sep < 0 ? undefined : ref.slice(sep + 1);
        const destUnit = destFile === unit.file ? unit : await this.tryUnit(destFile);
        if (!destUnit) continue;
        const splitHit = matchAnchorInUnit(destUnit, destLabel !== undefined ? { ...anchor, label: destLabel } : anchor);
        if (splitHit) {
          this.diagnostic("warning", "save-relocated", `セーブした位置（${anchor.line} 行目）がシナリオの変更でずれたため、${splitHit.ins.line} 行目から再開します`, destUnit, splitHit.ins.line);
          return { unit: destUnit.id, index: splitHit.index };
        }
      }
    }

    const fb = safeFallbackInUnit(unit, anchor);
    this.diagnostic("warning", "save-relocated", `セーブした位置（${anchor.line} 行目）がシナリオの変更でずれたため、${fb.line} 行目から再開します`, unit, fb.line);
    return { unit: unit.id, index: fb.index };
  }

  /**
   * コールスタック上の各戻り先を現在のシナリオに合わせて再配置（リロケート）する。
   * アンカー記録がある場合は一致する呼び出し箇所の直後（または `call=true` の選択肢）を探し、複数候補があれば元の行番号に最も近い箇所を選ぶ。
   * アンカーを持たない旧形式セーブでは、戻り先の直前が呼び出し箇所でも選択肢でもない（行ずれが起きている）場合のみ、呼び出し先と一致する最も近い箇所の直後へ補正し `save-relocated` を通知する。
   */
  private async relocateReturns(): Promise<void> {
    const stack = this.state.callStack;
    for (let i = 0; i < stack.length; i++) {
      const frame = stack[i]!;
      const at = frame.return;
      const anchor = at.anchor;
      delete at.anchor;
      let unit: Unit;
      try {
        unit = await this.unit(at.unit);
      } catch {
        // 戻り先ファイルが削除されている場合は現在のフレーム位置をそのまま維持する
        continue;
      }
      const ins = unit.instructions.map((x, index) => ({ x, index }));
      let to: { index: number; line: number } | null = null;
      if (anchor) {
        const offset = anchor.after ? 1 : 0;
        const key = (x: Instruction) => (anchor.after ? (callSite(x) ? siteKey(x) : undefined) : instructionKey(x));
        const here = unit.instructions[at.index - offset];
        if (!anchor.migrated && here && key(here) === anchor.key) continue;
        let pool = ins.filter(({ x }) => key(x) === anchor.key);
        if (pool.length > 0 && unit.id === unit.file && anchor.label !== undefined) {
          const inLabel = pool.filter(({ index }) => unitContextAt(unit, index) === anchor.label);
          if (inLabel.length > 0) pool = inLabel;
        }
        if (pool.length === 0) {
          if (anchor.migrated || at.index < 0 || at.index > unit.instructions.length) {
            const fb = safeFallbackInUnit(unit, anchor);
            to = { index: fb.index, line: fb.line };
          } else {
            continue;
          }
        } else {
          const best = pool.reduce((a, b) => (Math.abs(b.x.line - anchor.line) < Math.abs(a.x.line - anchor.line) ? b : a));
          if (!anchor.migrated && best.index + offset === at.index) continue;
          to = { index: best.index + offset, line: best.x.line };
        }
      } else {
        const before = unit.instructions[at.index - 1];
        const here = unit.instructions[at.index];
        if ((before && callSite(before)) || here?.op === "choice") continue;
        const callee = i + 1 < stack.length ? stack[i + 1]!.return.unit : this.state.position.unit;
        const pool = ins.filter(({ x }) => calls(x, unit.file, callee));
        if (pool.length === 0) continue;
        const best = pool.reduce((a, b) => (Math.abs(b.index - at.index) < Math.abs(a.index - at.index) ? b : a));
        to = { index: best.index + (best.x.op === "choice" ? 0 : 1), line: best.x.line };
      }
      const from = anchor?.line ?? unit.instructions[at.index]?.line ?? 0;
      this.diagnostic("warning", "save-relocated", `呼び出しの戻り先（${from} 行目）がシナリオの変更でずれたため、${to.line} 行目の次へ戻ります`, unit, to.line);
      frame.return = { unit: at.unit, index: to.index };
    }
  }

  /**
   * セーブデータから実行を再開し、Host 側へ現在のステージ状態を復元させる。
   * `options.call` が指定された場合は再開ページ上にサブルーチン（`#ラベル` または `ファイル#ラベル`、常駐 HUD ボタンの `call=` 用）を積み、
   * `@return` または次ラベル・ファイル終端で元のページ表示へ復帰させる。
   */
  async load(raw: SaveData, options: {
    call?: string;
    /** 通常のスロットロードでは、ストレージ層から最新のプロフィールを渡す。 */
    system?: Scope;
    /** Studio のライブプレビュー用。遷移先と同一ページを表示中でステージ状態をそのまま再利用できた場合に true を返すコールバック。 */
    reusePage?(stage: StageState, file: string, line: number): boolean;
  } = {}): Promise<RunResult> {
    // 旧形式のセーブデータは現行スキーマへマイグレーションし、未知の将来バージョンや破損データはエラーにする
    let save: SaveData;
    let splitTargets = new Map<string, string[]>();
    try {
      save = migrateSave(raw);
      if (typeof __LIMINALIA_SAVE_MIGRATIONS__ === "undefined" || __LIMINALIA_SAVE_MIGRATIONS__) {
        const rules = readSaveMigrations(this.options.saveMigrations);
        splitTargets = splitTargetsFromMigrations(rules, save.gameVersion ?? "", this.gameVersion);
        save = migrateProjectSave(save, rules, this.gameVersion);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.host.onDiagnostic?.({ severity: "error", code: "save-version", message, file: "", line: 0 });
      return { reason: "error", at: { unit: "", index: 0 }, message };
    }
    const initialFile = fileOf(save.position.unit);
    if (splitTargets.has(initialFile)) {
      try {
        await this.program(initialFile);
      } catch {
        // 旧ファイルが分割で消えている場合は relocate で移動先ファイルを読み込む
      }
    } else {
      await this.program(initialFile);
    }
    // 非同期ロード中に破棄（dispose）されていた場合は他のアクティブ画面を上書きしないよう即座に中断する
    if (this.abort.signal.aborted) return { reason: "stopped", at: { ...save.position } };
    const loaded = { ...save, temp: save.temp ?? this.state.temp, system: clonePlain(options.system ?? save.system ?? this.system), plugins: { ...save.plugins }, interaction: save.interaction ?? null, choice: save.choice ?? null, dialogue: save.dialogue ?? null, clock: save.clock ?? this.state.clock };
    try {
      await Promise.all(Object.keys(loaded.plugins).flatMap((id) => {
        const provider = this.nativeProviders.get(id);
        return provider ? [this.loadNativeContract(provider)] : [];
      }));
      if (this.abort.signal.aborted) return { reason: "stopped", at: { ...save.position } };
      assertJson(loaded.plugins);
      for (const [id, slot] of Object.entries(loaded.plugins)) {
        const contract = this.pluginContracts.get(id);
        if (contract?.migrate && slot && slot.version !== contract.version) {
          loaded.plugins[id] = { version: contract.version, state: contract.migrate(slot.version, slot.state) };
        }
      }
      this.validatePlugins(loaded.plugins);
      if (loaded.interaction) {
        const { command } = loaded.interaction;
        const impl = this.implementations.get(command);
        const contract = impl?.interaction ?? (impl?.nativeInteraction && this.pluginContracts.get(impl.nativeInteraction.id));
        if (!contract) throw new EvalError(`Missing plugin for @${command}`);
        interactionContext(contract, loaded);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.host.onDiagnostic?.({ severity: "error", code: "save-plugin", message, file: fileOf(save.position.unit), line: 0 });
      return { reason: "error", at: { ...save.position }, message };
    }
    this.revision++;
    this.replay = null;
    this.steps = 0;
    this.state = loaded;
    const beforeRelocate = this.state.position;
    const wasMigrated = Boolean(beforeRelocate.anchor?.migrated);
    this.state.position = await this.relocate(this.state.position, splitTargets);
    delete this.state.position.anchor;
    const relocated = wasMigrated || this.state.position.unit !== beforeRelocate.unit || this.state.position.index !== beforeRelocate.index;
    if (this.state.choice) {
      if (relocated) this.state.choice = null;
      else this.state.choice.position = { ...this.state.position };
    }
    if (this.state.dialogue) {
      if (relocated) {
        const u = this.loadedUnit(this.state.position.unit);
        const ins = u?.instructions[this.state.position.index];
        if (ins?.op === "say" && this.state.dialogue.page.origin?.source === printInline(ins.content) && this.state.dialogue.header.speaker === ins.speaker) {
          this.state.dialogue.position = { ...this.state.position };
        } else {
          this.state.dialogue = null;
        }
      } else {
        this.state.dialogue.position = { ...this.state.position };
      }
    }
    if (this.state.interaction) {
      const pos = this.state.position;
      const unit = await this.unit(pos.unit);
      const current = unit.instructions[pos.index];
      if (current?.op !== "command" || current.name !== this.state.interaction.command) {
        const previous = this.state.interaction;
        const candidates = unit.instructions.flatMap((ins, index) => ins.op === "command" && ins.name === previous.command ? [index] : []);
        if (candidates.length !== 1) {
          const message = `Cannot locate saved interaction @${previous.command}`;
          this.host.onDiagnostic?.({ severity: "error", code: "save-plugin", message, file: unit.file, line: current?.line ?? 0 });
          return { reason: "error", at: { ...pos }, message };
        }
        pos.index = candidates[0]!;
      }
      this.state.interaction.position = { ...pos };
    }
    await this.relocateReturns();
    // セーブ後にプロジェクト設定へ新規追加された game / system 変数があれば初期値で補完する
    for (const [k, v] of Object.entries(this.gameDefaults)) if (!(k in this.state.game)) this.state.game[k] = structuredClone(v);
    this.fillSystemDefaults();
    // セーブ時点と異なる言語でロードされた場合に備え、stage.extra 内の継続表示テキストを現在言語で再翻訳する
    this.retranslate();
    this.pageRead = false;
    const pos = this.state.position;
    const unit = this.loadedUnit(pos.unit);
    const instruction = unit?.instructions[pos.index];
    const reused = !options.call && unit && instruction?.op === "say" && options.reusePage?.(this.state.stage, unit.file, instruction.line);
    this.reconciledDialogue = null;
    if (!reused) {
      const saved = this.state.dialogue;
      const dialogue = !options.call && unit && instruction?.op === "say" && saved?.language === this.language
        && saved.page.origin?.source === printInline(instruction.content) && saved.header.speaker === instruction.speaker
        ? { ...saved, header: { ...saved.header, at: { file: unit.file, line: instruction.line } } }
        : null;
      await this.reconcileStage(dialogue);
      if (dialogue && this.host.reconcile) this.reconciledDialogue = saved;
    }
    // 再開ページ上から指定シーンをサブルーチン呼び出しする（終了後は元の再開ページを再表示する）
    if (options.call) await this.callScene(options.call, false, "here");
    return this.run();
  }

  stop(): void {
    this.clearScheduledInline();
    this.halt ??= { reason: "stopped", at: { ...this.state.position } };
  }

  /**
   * コマンド実装から指定シーン（`#ラベル` または `ファイル#ラベル`）をサブルーチン呼び出しする。
   * 呼び出し先が明示的な `@return` なしで次のラベルまたはファイル終端に到達した場合も自動的に呼び出し元へ復帰する。
   * `again` が true なら復帰時に呼び出し元コマンド自身を再実行し（調査マップの再表示など）、false なら次のステップへ進む。
   * シーン内で `@jump` や通常選択肢による遷移が行われた場合は自動復帰フレームを破棄する（明示的な `@return` があれば復帰する）。
   */
  async callScene(target: string, again = false, from: "command" | "here" = "command"): Promise<void> {
    const at = this.state.position;
    // from === "here" は現在位置（未実行の Instruction）自身へ戻す（ロード直後の再開ページを再表示する用途）
    const back = from === "here" ? { ...at } : again ? { unit: at.unit, index: Math.max(0, at.index - 1) } : { ...at };
    this.applyControl({
      type: "call",
      frame: {
        return: back, locals: this.state.locals, scene: true,
        ...(from === "here" && this.state.choice ? { choice: this.state.choice } : {}),
        ...(from === "here" && this.state.dialogue ? { dialogue: this.state.dialogue } : {}),
      },
    });
    await this.jump(target);
    // ジャンプ直後の開始ラベル自体で「次ラベル到達による自動復帰」が発火しないよう、開始ラベルの Instruction を先に 1 つ消化しておく（訪問回数は記録する）
    const unit = await this.unit(this.state.position.unit);
    const ins = unit.instructions[this.state.position.index];
    if (ins?.op === "label") {
      if (unit.id === unit.file) this.visited(`${unit.file}#${ins.name}`);
      this.state.position.index++;
    }
  }

  /** シーン呼び出し（`callScene`）フレームから呼び出し元へ復帰する（次ラベルまたはファイル終端到達時）。 */
  private returnFromScene(): void {
    this.applyControl({ type: "return" });
  }

  /** シーン呼び出し中に `@jump` 等で別シーンへ遷移した際、自動復帰フレームを破棄する。 */
  private leaveScene(): void {
    this.applyControl({ type: "leave-scene" });
  }

  /** 読み込み済みプロジェクトデータのキャッシュ（ファイル名 → Promise）。 */
  private readonly dataCache = new Map<string, Promise<unknown>>();
  private readonly dataLoader: ((name: string) => unknown) | undefined;

  /** プロジェクトデータ（`ctx.data`）を読み込んでキャッシュする（Host 側が非対応の場合は undefined）。 */
  loadData(name: string): Promise<unknown> {
    const key = name.endsWith(".json") ? name : `${name}.json`;
    let p = this.dataCache.get(key);
    if (!p) {
      const loader = this.dataLoader;
      const host = this.host;
      p = (async () => {
        const v = host.loadData ? await host.loadData(key) : undefined;
        return v !== undefined ? v : loader ? await loader(key) : undefined;
      })().catch(() => undefined);
      this.dataCache.set(key, p);
    }
    return p;
  }

  /** コマンド実装から指定ターゲット（`ファイル`、`#ラベル`、`ファイル#ラベル`）へジャンプする。 */
  async jump(target: string): Promise<void> {
    const [file = "", label] = target.split("#");
    await this.goto({ file: file === "" ? null : file, label: label ?? null }, fileOf(this.state.position.unit));
  }

  /** `game.x` / `system.x` / `temp.x` などの変数パスへ値を代入する（コマンドの選択結果格納用）。 */
  setVariable(path: string, value: Value): void {
    const [root, ...parts] = path.split(".");
    if (root !== "game" && root !== "system" && root !== "temp") throw new EvalError(`変数 ${path} には代入できません`);
    this.applyAssignment({ type: "assign", scope: root, keys: parts, operator: "=", value });
  }

  /** キャストの定義（options.cast）。開発中に cast.json を書き換えたときは、プレイヤーが差し替える。 */
  cast: Readonly<Record<string, CastEntry>> | undefined;
  /** 立ち絵の自動配置ルール（`options.autoLayout`、開発中に liminalia.json が更新された場合はプレイヤー側から差し替えられる）。 */
  autoLayout: AutoLayoutRules | undefined;

  /** 現在実行中のコマンド行に対する診断メッセージを報告する（実行を停止せず警告・エラーを通知したいコマンド実装用）。 */
  report(severity: Diagnostic["severity"], code: string, message: string): void {
    if (this.currentUnit) this.diagnostic(severity, code, message, this.currentUnit, this.currentLine);
  }

  /** 現在実行中のファイル名と行番号（実行開始前は null）。 */
  get at(): { file: string; line: number } | null {
    return this.currentUnit ? { file: this.currentUnit.file, line: this.currentLine } : null;
  }

  /**
   * 現在位置のファイル名と直近のラベル名（最初のラベルより前なら label: null、`@define` マクロ実行中は呼び出し元ファイル上の位置で判定）。
   * セーブスロット一覧の章・シーン名表示などに使用する（プログラム未ロード時は null）。
   */
  get label(): { file: string; label: string | null } | null {
    const unit = this.currentUnit;
    const program = unit ? this.programs.get(unit.file) : undefined;
    if (!unit || !program) return null;
    let line = this.currentLine;
    if (unit !== program.main) {
      // `@define` マクロ実行中の場合は、ファイル本体のどの行から呼び出されたか（戻り先インデックスの 1 つ前の Instruction）を基準にする
      const back = [...this.state.callStack].reverse().find((f) => f.return.unit === program.main.id);
      const call = back ? program.main.instructions[back.return.index - 1] : undefined;
      if (!call) return { file: unit.file, label: null };
      line = call.line;
    }
    // labels マップのインデックスは label の次の Instruction を指すため、現在行より後ろにあるラベルにはまだ到達していない
    let label: string | null = null;
    let best = -1;
    for (const [name, index] of Object.entries(program.main.labels)) {
      const first = program.main.instructions[index];
      if (first && first.line <= line && index > best) {
        label = name;
        best = index;
      }
    }
    return { file: unit.file, label };
  }

  async waitClick(): Promise<void> {
    await this.host.waitClick(this.abort.signal);
    if (!this.abort.signal.aborted && !this.halt) this.updateClock();
  }

  /** 読み込み済みシナリオファイルの本文行番号 → 既読管理用ページキーのマップを返す（未読み込み時は undefined）。 */
  pageKeysOf(file: string): ReadonlyMap<number, string> | undefined {
    return this.programs.get(file)?.pageKeys;
  }

  /** 本文ページの出力処理中か（`@voice` を現在ページで即時再生するか次ページ用に予約するかの判定に使用）。 */
  get speaking(): boolean {
    return this.inPage;
  }

  /** 現在出力中のページの話者 ID（地の文やページ外では null、インライン `@voice` の話者別フィルター解決に使用）。 */
  get speakerNow(): string | null {
    return this.inPage ? this.pageSpeaker : null;
  }

  dispose(): void {
    this.abort.abort();
    this.stop();
  }

  // ---- ステージ・実行状態の退避と復元（@sleep-game / @checkpoint） ----

  /** 現在のランタイム状態をディープコピーして退避スナップショットを作成する（再開位置は現在実行中コマンドの次）。 */
  snapshot(): Snapshot {
    const { position, locals, callStack, game, plugins, stage, seed, visits, chosen, variants } = this.state;
    return structuredClone({ position, locals, callStack, game, plugins, stage, seed, ...(visits ? { visits } : {}), ...(chosen ? { chosen } : {}), ...(variants ? { variants } : {}) });
  }

  /**
   * 退避していたスナップショットから状態を復元し、Host 側にステージを再構築させる。
   * `keepVariables` が true なら `game.*` と進行履歴を現在値のまま維持し、`keepBgm` が true なら現在再生中の BGM を維持する。
   */
  async restoreSnapshot(snapshot: Snapshot, o: { keepVariables: boolean; keepBgm: boolean }): Promise<void> {
    const s = structuredClone(snapshot);
    // ラベル訪問回数・選択履歴・バリアント進行状態もゲーム変数と同じスコープとして扱う
    if (o.keepVariables) Object.assign(s, { game: this.state.game, visits: this.state.visits, chosen: this.state.chosen, variants: this.state.variants });
    else Object.assign(s, { visits: s.visits, chosen: s.chosen, variants: s.variants });
    if (o.keepBgm) s.stage.bgm = this.state.stage.bgm;
    this.revision++;
    Object.assign(this.state, s, { plugins: s.plugins ?? {}, interaction: null, choice: null, dialogue: null });
    this.resumeAt = null;
    this.retranslate();
    this.pageRead = false;
    this.reconciledDialogue = null;
    await this.reconcileStage(null);
  }

  private async reconcileStage(dialogue: PresentedDialogue | null): Promise<void> {
    const signal = this.abort.signal;
    this.clearScheduledInline();
    if (signal.aborted) return;
    if (this.host.reconcile) await this.host.reconcile({ stage: this.state.stage, dialogue }, signal);
    else await this.host.present({ type: "command", name: "restore", args: {}, wait: false, stage: this.state.stage }, signal);
  }

  // ---- 実行 ----

  async run(): Promise<RunResult> {
    // 破棄済み（dispose 済み）の Runtime は実行しない
    if (this.abort.signal.aborted) return { reason: "stopped", at: { ...this.state.position } };
    this.halt = null;
    while (this.halt === null) {
      if (++this.steps > this.maxSteps) return { reason: "max-steps", at: { ...this.state.position } };
      const unit = await this.unit(this.state.position.unit);
      const instruction = unit.instructions[this.state.position.index];
      if (!instruction) {
        // `callScene` によるシーン呼び出し中はファイル終端への到達で自動的に呼び出し元へ復帰する
        if (this.state.callStack.at(-1)?.scene && unit.id === unit.file) {
          this.returnFromScene();
          continue;
        }
        return { reason: "end", at: { ...this.state.position } };
      }
      this.onStep?.({ file: unit.file, line: instruction.line });
      if (this.halt !== null) break;
      const hold = this.beforeStep?.({ file: unit.file, line: instruction.line });
      if (hold) {
        await hold;
        if (this.abort.signal.aborted) return { reason: "stopped", at: { ...this.state.position } };
        if (this.halt !== null) break;
      }
      this.state.position = this.step(this.state, { type: "advance-to", index: this.state.position.index + 1 }).next.position;
      this.currentUnit = unit;
      this.currentLine = instruction.line;
      try {
        await this.execute(instruction, unit);
      } catch (e) {
        if (e instanceof EvalError) this.fail(e.message, unit, instruction.line);
        else throw e;
      }
    }
    return this.halt;
  }

  private async execute(ins: Instruction, unit: Unit): Promise<void> {
    const signal = this.abort.signal;
    switch (ins.op) {
      case "label":
        // `callScene` によるシーン呼び出し中は次のラベルに到達した時点で呼び出し元へ復帰する
        if (unit.id === unit.file && this.state.callStack.at(-1)?.scene) return this.returnFromScene();
        // ファイル本体のラベル到達回数と既読状態を記録する（式の `visits()` / `read()` 用）
        if (unit.id === unit.file) this.visited(`${unit.file}#${ins.name}`);
        return;
      case "say":
        await this.flushSceneWait();
        this.holdResume({ unit: unit.id, index: this.state.position.index - 1 });
        if (this.state.dialogue) {
          const source = printInline(ins.content);
          const saved = this.state.dialogue;
          if (saved.position.unit === unit.id && saved.position.index === this.state.position.index - 1
            && saved.page.origin?.source === source && saved.header.speaker === ins.speaker) {
            await this.resumeDialogue(saved, unit, ins);
          } else {
            this.state.dialogue = null;
            await this.say(ins.speaker, ins.content, unit, ins.line, ins.name, ins.id, source);
          }
        } else {
          await this.say(ins.speaker, ins.content, unit, ins.line, ins.name, ins.id);
        }
        this.holdResume(null);
        return;
      case "command":
        return this.command(ins.name, ins.args, unit, ins.line, ins.body, ins.content);
      case "content": {
        // マクロに `@with` で渡されたブロックを、呼び出し元のローカル変数スコープ上で実行する（ブロック未指定時は何もしない）
        const frame = this.state.callStack.at(-1);
        if (!frame?.content) return;
        this.applyControl({
          type: "call", frame: { return: this.state.position, locals: this.state.locals },
          locals: frame.locals, position: { unit: frame.content, index: 0 },
        });
        return;
      }
      case "branch":
        if (!this.condition(ins.condition, unit, ins.line)) this.applyControl({ type: "advance-to", index: ins.otherwise });
        return;
      case "goto":
        this.state.position = this.step(this.state, { type: "advance-to", index: ins.to }).next.position;
        return;
      case "set": {
        // `@set 変数 = "文字列"` の文字列リテラルは、翻訳辞書にエントリがあれば翻訳後の文字列を代入する（`lim i18n` がコマンド文字列と同じキー形式で抽出）
        const source = this.translator?.arg ? translatableSetValue(ins.operator, ins.value) : null;
        const translated = source !== null ? this.translator?.arg?.(unit.file, source, unitContextAt(unit, this.state.position.index - 1)) : null;
        return this.assign(ins.target, ins.operator, translated || this.eval(ins.value));
      }
      case "let":
        this.applyAssignment({ type: "assign", scope: "locals", keys: [ins.name], operator: "=", value: this.eval(ins.value) });
        return;
      case "choice": {
        await this.flushSceneWait();
        if (signal.aborted || this.halt) return;
        const at = { unit: unit.id, index: this.state.position.index - 1 };
        const saved = this.state.choice;
        const choice = saved?.position.unit === at.unit && saved.position.index === at.index
          && saved.options.every(({ sourceIndex, origin }) => {
            const opt = ins.options[sourceIndex];
            return opt && (!origin || printInline(opt.content) === origin.source);
          })
          ? saved : this.prepareChoice(ins, unit, at);
        if (!choice) {
          this.state.choice = null;
          this.diagnostic("warning", "no-choice-shown", "選択肢の条件（if=）がすべて偽で、表示する選択肢がないため止まりました", unit, ins.line);
          this.stop();
          return;
        }
        this.state.choice = choice;
        const { timeout, options } = choice;
        const texts = options.map(({ text }) => text);
        const looks = options.map(({ look }) => look);
        const targets = options.map(({ target }) => target);
        let timedOut = timeout === 0;
        const counting = timeout !== null && timeout > 0 ? new AbortController() : null;
        let chooseSignal = signal;
        // 選択完了後に abort リスナーを解除する（Runtime 全体の signal は 1 プレイ中共有されるため、解除しないと選択肢の回数分リスナーが蓄積する）
        let stopLimit = (): void => undefined;
        if (counting && timeout !== null) {
          const limit = new AbortController();
          stopLimit = () => limit.abort();
          signal.addEventListener("abort", stopLimit, { once: true });
          chooseSignal = limit.signal;
          await this.host.present({ type: "command", name: "choice-timer", args: { time: timeout }, wait: false, stage: this.state.stage }, signal);
          if (signal.aborted || this.halt) {
            signal.removeEventListener("abort", stopLimit);
            return;
          }
          // カウントダウンは Host 側に委譲してシステムメニュー表示中の一時停止を可能にし、未実装時のみ実時間タイマーへフォールバックする
          const elapsed = this.host.countdown ? this.host.countdown(timeout, counting.signal) : realCountdown(timeout, counting.signal);
          void elapsed.then(() => {
            if (counting.signal.aborted) return;
            timedOut = true;
            limit.abort();
          });
        }
        const picked = timedOut ? null : await this.host.choose(texts, chooseSignal, looks.some((look) => look !== null) ? looks : undefined, targets);
        counting?.abort();
        signal.removeEventListener("abort", stopLimit);
        if (signal.aborted || this.halt) return;
        this.updateClock();
        const { next, effects } = this.step(this.state, { type: "choose", selected: picked, timedOut });
        const result = effects.find((effect) => effect.type === "choice-result")!;
        this.state = next;
        if (result.stop) this.stop();
        const selected = result.selected;
        if (selected === null) return;
        const presented = options[selected]!;
        const option = ins.options[presented.sourceIndex]!;
        this.variablesChanged("chosen");
        const calls = this.optionFlag(option.args, "call", false, unit, option.line);
        if (!calls) this.host.chosen?.({ text: texts[selected] ?? "", index: selected });
        await this.chatChosen(presented.text, presented.look, presented.origin);
        if (!calls) this.leaveScene();
        if (calls) {
          // call=true の選択肢: サブルーチンとしてジャンプし、`@return` でこの選択肢自身の再表示へ戻す（トグル切り替えメニュー等）
          const returnPos = { unit: unit.id, index: this.state.position.index - 1 };
          const savedLocals = this.state.locals;
          if (await this.goto(option.target, unit.file, option.line)) {
            this.applyControl({ type: "call", frame: { return: returnPos, locals: savedLocals } });
          }
          return;
        }
        return this.moveTo(option.target, unit.file, option.line);
      }
      case "jump":
        this.leaveScene();
        return this.moveTo(ins.target, unit.file, ins.line);
      case "call": {
        const returnPos = this.state.position;
        const savedLocals = this.state.locals;
        if (await this.goto(ins.target, unit.file, ins.line)) {
          this.applyControl({ type: "call", frame: { return: returnPos, locals: savedLocals } });
        }
        return;
      }
      case "return": {
        // マクロの戻り値式（`@return (expr)`）はローカル変数スコープをポップする前に評価する
        const value = ins.value ? this.eval(ins.value) : undefined;
        const frame = this.state.callStack.at(-1);
        if (!frame) return this.returnWithoutCall === "continue" ? undefined : this.fail("@call されていない場所で @return が実行されました", unit, ins.line);
        this.applyControl({ type: "return" });
        if (value !== undefined && frame.result) this.setVariable(frame.result, value);
        return;
      }
      case "script":
        this.fail("@script は使えません。式かプラグインのコマンドに書き換えます", unit, ins.line);
        return;
    }
  }

  // ---- 本文 ----

  private async say(speaker: string | null, content: Inline[], unit: Unit, line: number, name?: Inline[], id?: string, preprintedSource?: string): Promise<void> {
    this.inPage = true;
    this.pageSpeaker = speaker;
    try {
      await this.sayPage(speaker, content, unit, line, name, id, preprintedSource);
    } finally {
      this.pageSpeaker = null;
      this.inPage = false;
    }
  }

  private async sayPage(speaker: string | null, content: Inline[], unit: Unit, line: number, name?: Inline[], id?: string, preprintedSource?: string): Promise<void> {
    const signal = this.abort.signal;
    const index = this.state.position.index - 1;
    const fast = !!this.options.fastHeadless;
    if (!fast) {
      this.host.prefetch?.([...collectPrefetch(unit, index, this.registry), ...this.voicePrefetch(unit, index)]);
      this.prefetchTargets(unit, index);
    }
    const voice = this.takeVoice(speaker, unit.file, line);
    // 行末の `{noclick}` 指定は翻訳文の記述にかかわらず原文 AST の末尾ノードで判定し、クリック待ちせず次へ進める
    const noclick = content.at(-1)?.kind === "noclick";
    // 前ページが `{noclick}` で残していた継続表示テキストはこの新規ページ開始時点でクリアされる
    delete this.state.stage.noclickPage;
    this.pageRead = false;
    const source = preprintedSource ?? printInline(content);
    const context = unitContextAt(unit, index);
    const translated = this.translator ? this.translator.line(unit.file, source, context, id) : undefined;
    let contentChanged = false;
    if (translated) {
      content = translated;
      contentChanged = true;
    }
    // 台詞の外側の括弧と引用符を外す（ui.text.quotes: strip）
    if (speaker !== null && this.stripQuotes()) {
      content = stripSpeechQuotes(content);
      contentChanged = true;
    }
    const label = speaker === null ? null : this.speakerLabel(speaker, name);
    delete this.state.stage.windowSuppressed;
    // `@window hide` で明示的に非表示にされていない限り、本文出力前にメッセージウィンドウを自動表示する
    if (!this.state.stage.window && !this.state.stage.windowHidden) {
      this.state.stage.window = true;
      await this.host.present({ type: "command", name: "window", args: { mode: "show" }, wait: false, stage: this.state.stage }, signal);
    }
    const key = this.programs.get(unit.file)?.pageKeys.get(line);
    // 同時再生ボイス（voice.also）で主話者と異なる who が指定されている場合は同時発話者リスト（CoSpeaker）を構築し、名前欄・履歴・既読話者に反映する
    const together = [...new Set((voice?.also ?? []).flatMap((c) => (c.who && c.who !== speaker ? [c.who] : [])))].map((who): CoSpeaker => {
      const shown = this.speakerLabel(who);
      return shown ? { speaker: who, label: shown } : { speaker: who };
    });
    const header: PresentedDialogue["header"] = {
      type: "page", speaker, at: { file: unit.file, line }, ...(key ? { key } : {}), ...(label ? { label } : {}),
      ...(voice ? { voice } : {}), ...(together.length > 0 ? { with: together } : {}),
    };
    await this.host.present(header, signal);
    const base: TextStyle = { bold: false, italic: false, color: null, perChar: null, size: null, mark: null };
    const origin = { file: unit.file, source, ...(context ? { context } : {}), ...(name ? { name: printInline(name) } : {}), ...(id ? { id } : {}) };
    const dialogue: PresentedDialogue = {
      position: { unit: unit.id, index }, header, language: this.language,
      page: { speaker, ...(label ? { label } : {}), parts: [], origin },
      speakerName: speaker === null ? "" : this.shownName(speaker, name),
    };
    // 途中のクリック待ちを保存するときだけ、再開時の照合に使うハッシュを求める。
    this.pageClockStart = Date.now();
    await this.continueDialogue(dialogue, unit, line, [{ nodes: content, style: base, index: 0, alternate: null }], {
      variantIndex: 0, noclick, contentHash: "",
    }, () => textHash(contentChanged ? printInline(content) : source));
  }

  private async continueDialogue(
    dialogue: PresentedDialogue,
    unit: Unit,
    line: number,
    frames: (InlineFrame & { nodes: Inline[] })[],
    continuation: Omit<NonNullable<PresentedDialogue["continuation"]>, "frames">,
    contentHash?: () => string,
  ): Promise<void> {
    const signal = this.abort.signal;
    const { noclick } = continuation;
    const parts = dialogue.page.parts;
    let variantBase: string | null = null;
    const getVariantBase = () => (variantBase ??= `${unit.file}#${textHash(dialogue.page.origin?.source ?? "")}`);
    while (frames.length > 0 && !signal.aborted) {
      const current = frames.at(-1)!;
      const node = current.nodes[current.index++];
      if (!node) {
        frames.pop();
        continue;
      }
      const { style } = current;
      const push = (nodes: Inline[], next: TextStyle, alternate: number | null = null) => {
        if (nodes.length) frames.push({ nodes, style: next, index: 0, alternate });
      };
      const render = async (part: NvlPart) => {
        parts.push(part);
        await this.host.present("br" in part ? { type: "br" } : { type: "text", ...part }, signal);
      };
      switch (node.kind) {
        case "text":
          await render({ text: node.text, ruby: null, style });
          break;
        case "ruby":
          await render({ text: node.base, ruby: node.reading, style });
          break;
        case "value":
          await render({ text: display(this.eval(node.expr)), ruby: null, style });
          break;
        case "br":
          await render({ br: true });
          break;
        case "click":
          if (continuation.contentHash === "" && contentHash) continuation.contentHash = contentHash();
          this.captureDialogue({
            ...dialogue,
            continuation: { ...continuation, frames: frames.map(({ index, style, alternate }) => ({ index, style, alternate })) },
          });
          await this.waitClick();
          if (this.halt || signal.aborted) return;
          this.state.dialogue = null;
          break;
        case "command": {
          const wasHalted = this.halt;
          const after = inlineAfter(node.args, (expr) => this.eval(expr));
          if (after !== null) {
            const args = node.args.filter((a) => a.key !== "after");
            const wait = this.pageClockStart + after - Date.now();
            // fastHeadless 時は待機時間を消費せず即時実行し、通常プレイで残り時間がある場合はタイマー予約にして本文の文字送りをブロックしない
            if (!this.options.fastHeadless && wait > 0) {
              this.scheduleInlineCommand(node.name, args, unit, line, wait);
              break;
            }
            await this.command(node.name, args, unit, line);
          } else {
            await this.command(node.name, node.args, unit, line);
          }
          if (!wasHalted && this.halt) return;
          break;
        }
        case "style":
          push(node.children, { ...style, [node.style]: true });
          break;
        case "color":
          push(node.children, { ...style, color: node.color });
          break;
        case "speed":
          push(node.children, { ...style, perChar: node.perChar });
          break;
        case "size":
          push(node.children, { ...style, size: node.size });
          break;
        case "mark":
          push(node.children, { ...style, mark: node.color });
          break;
        case "fx": {
          const { fxStrength: _strength, fxSpeed: _speed, ...rest } = style;
          push(node.children, { ...rest, fx: node.effect, ...(node.strength !== undefined ? { fxStrength: node.strength } : {}), ...(node.speed !== undefined ? { fxSpeed: node.speed } : {}) });
          break;
        }
        case "emphasis":
          push(node.children, { ...style, emphasis: true });
          break;
        case "variants": {
          const selected = this.variantItem(node, `${getVariantBase()}:${continuation.variantIndex++}`, true);
          push(selected, style, node.items.indexOf(selected));
          break;
        }
        case "image":
          await render({ text: "\uFFFC", ruby: null, style: { ...style, image: node.path, ...(node.height !== undefined ? { imageHeight: node.height } : {}) } });
          break;
      }
    }
    if (signal.aborted) return;
    if (this.options.fastHeadless) this.state.dialogue = dialogue;
    else this.captureDialogue(dialogue);
    if (!noclick) await this.waitClick();
    if (!signal.aborted) this.finishDialogue(noclick);
  }

  /**
   * インラインコマンドを `after=` 指定時間（ページ開始からの経過ミリ秒）後に非同期実行するよう予約する。
   * 文字送りやクリック待ちとは独立して進行し、ページ送り・状態復元・実行停止が起きた時点で未発火の予約は破棄する。
   */
  private scheduleInlineCommand(name: string, args: Argument[], unit: Unit, line: number, wait: number): void {
    const timer = setTimeout(() => {
      this.scheduledInline.delete(timer);
      if (this.abort.signal.aborted || this.halt) return;
      this.command(name, args, unit, line).catch((error) => {
        if (!this.abort.signal.aborted) {
          const message = error instanceof Error ? error.message : String(error);
          this.diagnostic("error", "inline-after-error", `after= で時間を置いて実行した @${name} が失敗しました: ${message}`, unit, line);
        }
      });
    }, wait);
    this.scheduledInline.add(timer);
  }

  /** `after=` で予約中の未発火インラインコマンドをすべてキャンセルする。 */
  private clearScheduledInline(): void {
    for (const timer of this.scheduledInline) clearTimeout(timer);
    this.scheduledInline.clear();
  }

  private captureDialogue(dialogue: PresentedDialogue): void {
    this.state.dialogue = this.step(this.state, { type: "show-dialogue", dialogue }).next.dialogue;
  }

  private async resumeDialogue(dialogue: PresentedDialogue, unit: Unit, instruction: Extract<Instruction, { op: "say" }>): Promise<void> {
    const signal = this.abort.signal;
    const { line } = instruction;
    const header = { ...dialogue.header, at: { file: unit.file, line }, revealed: true };
    const frames = dialogue.continuation ? this.continuationFrames(dialogue, instruction) : [];
    if (!dialogue.continuation && dialogue.language !== this.language) {
      const seed = this.state.seed;
      try { this.retranslatePage(dialogue.page); }
      finally { this.state.seed = seed; }
      dialogue.language = this.language;
      if (dialogue.page.label) header.label = dialogue.page.label;
      else delete header.label;
    }
    if (this.reconciledDialogue !== dialogue) {
      await this.host.present(header, signal);
      for (const part of dialogue.page.parts) {
        if (signal.aborted) return;
        await this.host.present("br" in part ? { type: "br" } : { type: "text", ...part }, signal);
      }
    }
    this.reconciledDialogue = null;
    if (signal.aborted || this.halt) return;
    await this.waitClick();
    if (signal.aborted) return;
    const { continuation, ...page } = structuredClone(dialogue);
    if (!continuation) {
      this.finishDialogue(false);
      return;
    }
    if (this.halt) return;
    this.state.dialogue = null;
    this.inPage = true;
    this.pageSpeaker = page.header.speaker;
    this.pageClockStart = Date.now();
    try {
      await this.continueDialogue(page, unit, line, frames, continuation);
    } finally {
      this.inPage = false;
      this.pageSpeaker = null;
    }
  }

  private continuationFrames(dialogue: PresentedDialogue, instruction: Extract<Instruction, { op: "say" }>): (InlineFrame & { nodes: Inline[] })[] {
    const continuation = dialogue.continuation!;
    const origin = dialogue.page.origin;
    let content = origin ? this.translator?.line(origin.file, origin.source, origin.context, origin.id) ?? instruction.content : instruction.content;
    if (instruction.speaker !== null && this.stripQuotes()) content = stripSpeechQuotes(content);
    if (textHash(printInline(content)) !== continuation.contentHash) {
      // 言語切り替えや括弧除去設定の変更で本文ハッシュが変わった場合でも、`{click}` より前のインラインコマンドを再実行せず `{click}` 直後から再開する
      const base: TextStyle = { bold: false, italic: false, color: null, perChar: null, size: null, mark: null };
      const stack: (InlineFrame & { nodes: Inline[] })[] = [{ nodes: content, style: base, index: 0, alternate: null }];
      while (stack.length > 0) {
        const cur = stack.at(-1)!;
        const node = cur.nodes[cur.index++];
        if (!node) {
          stack.pop();
          continue;
        }
        if (node.kind === "click") return stack;
        if ("children" in node && node.children.length > 0) {
          stack.push({ nodes: node.children, style: cur.style, index: 0, alternate: null });
        }
      }
      return [];
    }
    const frames: (InlineFrame & { nodes: Inline[] })[] = [];
    for (const bookmark of continuation.frames) {
      const parent = frames.at(-1);
      const node = parent?.nodes[parent.index - 1];
      const nodes = !parent ? content
        : node?.kind === "variants" && bookmark.alternate !== null ? node.items[bookmark.alternate]
        : node && "children" in node && bookmark.alternate === null ? node.children
        : undefined;
      if (!nodes || !Number.isInteger(bookmark.index) || bookmark.index < 0 || bookmark.index > nodes.length) {
        throw new EvalError("Invalid dialogue continuation");
      }
      frames.push({ ...bookmark, nodes });
    }
    return frames;
  }

  private finishDialogue(noclick: boolean): void {
    this.clearScheduledInline();
    const dialogue = this.state.dialogue;
    if (!dialogue) return;
    const stage = this.state.stage;
    const chat = this.chatDialogue && chatDialogueActive(stage) ? this.chatDialogue : null;
    const { speaker, label, parts, origin } = dialogue.page;
    const keep = stage.nvl === true ? "nvl" : noclick && !chat ? "window" : "none";
    const { next } = this.step(this.state, { type: "advance-dialogue", keep });
    Object.assign(this.state, next);
    if (!noclick && stage.nvl !== true && !chat) this.pageRead = true;

    if (stage.nvl !== true && chat && origin) {
      const who = speaker !== null && this.cast ? castForSpeaker(this.cast, speaker) : null;
      const pose = who ? (stage.sprites[who] ?? stage.faces?.[who]) : undefined;
      pushChatMessage(this.state.stage.extra, chat, (view) => ({
        speaker: speaker ?? "",
        text: chatPartsText(parts), image: "",
        me: speaker !== null && speaker === (view.me || chat.me),
        ...(speaker === null ? { note: true } : {}),
        ...(label ? { label } : {}),
        parts,
        ...(who && pose ? { face: { who, appearance: pose.appearance, variant: pose.variant } } : {}),
        i18n: textOrigins({
          text: { kind: "line", file: origin.file, source: origin.source, ...(origin.context ? { context: origin.context } : {}), ...(origin.id ? { id: origin.id } : {}) },
          label: speaker === null ? undefined : { kind: "speaker", source: dialogue.speakerName },
        })!,
      }));
    }
  }

  /**
   * 名前欄に表示する翻訳適用後の話者ラベルを返す（`speaker` と同一になる場合は省略のため null）。
   * 優先順位は行内の `{name ...}` → `@name` による表示名上書き → 元の話者名で、翻訳辞書の `speakers` に該当があれば翻訳する。
   */
  private speakerLabel(speaker: string, name?: Inline[]): string | null {
    const shown = this.shownName(speaker, name);
    const label = this.translator?.speaker(shown) ?? shown;
    return label === speaker ? null : label;
  }

  /** 翻訳適用前の表示話者名を解決する（行内の `{name ...}` → `@name` の上書き → 元の話者名の順）。 */
  private shownName(speaker: string, name?: Inline[]): string {
    return name ? this.plain(name) : (this.state.stage.names?.[speaker] ?? speaker);
  }

  /**
   * `stage.extra` 内の `i18n` メタデータ付き継続表示テキストおよび NVL / `{noclick}` 保持ページを、現在の `translator` の言語で再翻訳する。
   * セーブデータのロード時・巻き戻し時・システム画面での言語切り替え時に呼ばれ、1 箇所でも表示内容が変化した場合は true を返す。
   */
  retranslate(): boolean {
    let changed = false;
    for (const { target, origins } of withOrigins(this.state.stage.extra)) {
      for (const [field, origin] of Object.entries(origins)) {
        try {
          if (this.retranslateField(target, field, origin)) changed = true;
        } catch {
          // 埋め込み式の評価失敗時などは該当フィールドを現在値のまま維持する
        }
      }
    }
    // NVL の蓄積済みページと `{noclick}` で保持中の継続ページも再翻訳する
    const stage = this.state.stage;
    for (const page of [...(stage.nvlPages ?? []), ...(stage.noclickPage ? [stage.noclickPage] : [])]) {
      try {
        if (this.retranslatePage(page)) changed = true;
      } catch {
        // 埋め込み式の評価失敗時などは該当ページを現在値のまま維持する
      }
    }
    return changed;
  }

  /** 保持済みの NVL ページ 1 件を原文情報（origin）から現在言語で再構築する（内容が変化したら true）。 */
  private retranslatePage(page: NvlPage): boolean {
    // インライン選択肢（ui.choice.position: "inline"）の履歴行は各選択肢ラベルを個別に再翻訳する
    if (page.choice) {
      let changed = false;
      for (const option of page.choice.options) {
        const o = option.origin;
        if (!o) continue;
        const target: Record<string, Value> = { text: option.text };
        if (this.retranslateField(target, "text", o) && typeof target.text === "string") {
          option.text = target.text;
          changed = true;
        }
      }
      return changed;
    }
    const o = page.origin;
    if (!o || typeof o.source !== "string" || typeof o.file !== "string") return false;
    const before = JSON.stringify([page.parts, page.label ?? null]);
    let content = this.translator?.line(o.file, o.source, o.context, o.id) ?? parseInline(o.source).content;
    if (page.speaker !== null && this.stripQuotes()) content = stripSpeechQuotes(content);
    page.parts = this.withVariants(o.file, o.source, false, () => this.partsOf(content));
    if (page.speaker !== null) {
      const label = this.speakerLabel(page.speaker, typeof o.name === "string" ? parseInline(o.name).content : undefined);
      if (label) page.label = label;
      else delete page.label;
    }
    return JSON.stringify([page.parts, page.label ?? null]) !== before;
  }

  private retranslateField(target: Record<string, Value>, field: string, o: TextOrigin): boolean {
    if (!o || typeof o.source !== "string") return false;
    const tr = this.translator;
    const before = JSON.stringify([target[field] ?? null, target.parts ?? null]);
    switch (o.kind) {
      case "arg":
        target[field] = (o.file !== undefined ? tr?.arg?.(o.file, o.source, o.context) : null) || o.source;
        break;
      case "option":
        target[field] = this.withVariants(o.file ?? "", o.source, false, () => this.plain((o.file !== undefined ? tr?.option(o.file, o.source, o.context, o.id) : null) ?? parseInline(o.source).content));
        break;
      case "speaker": {
        const label = tr?.speaker(o.source) ?? o.source;
        if (field === "label" && label === target.speaker) delete target[field];
        else target[field] = label;
        break;
      }
      case "line": {
        const content = (o.file !== undefined ? tr?.line(o.file, o.source, o.context, o.id) : null) ?? parseInline(o.source).content;
        // 地の文注記（note）ではない台詞吹き出しは、初回出力時と同様に外側の括弧・引用符除去設定（stripQuotes）を適用する
        const parts = this.withVariants(o.file ?? "", o.source, false, () => this.partsOf(target.note !== true && typeof target.speaker === "string" && target.speaker !== "" && this.stripQuotes() ? stripSpeechQuotes(content) : content));
        target.parts = parts as unknown as Value;
        target[field] = chatPartsText(parts);
        break;
      }
      default:
        return false;
    }
    return JSON.stringify([target[field] ?? null, target.parts ?? null]) !== before;
  }

  /** インライン AST を Host 送出と同等の描画フラグメント配列（NvlPart[]）へ変換する（インラインコマンドとクリック待ちは除外し、式は現在値で評価）。 */
  private partsOf(nodes: Inline[], style: TextStyle = { bold: false, italic: false, color: null, perChar: null, size: null, mark: null }, out: NvlPart[] = []): NvlPart[] {
    for (const n of nodes) {
      switch (n.kind) {
        case "text":
          out.push({ text: n.text, ruby: null, style });
          break;
        case "ruby":
          out.push({ text: n.base, ruby: n.reading, style });
          break;
        case "value":
          out.push({ text: display(this.eval(n.expr)), ruby: null, style });
          break;
        case "br":
          out.push({ br: true });
          break;
        case "style":
          this.partsOf(n.children, { ...style, [n.style]: true }, out);
          break;
        case "color":
          this.partsOf(n.children, { ...style, color: n.color }, out);
          break;
        case "speed":
          this.partsOf(n.children, { ...style, perChar: n.perChar }, out);
          break;
        case "size":
          this.partsOf(n.children, { ...style, size: n.size }, out);
          break;
        case "mark":
          this.partsOf(n.children, { ...style, mark: n.color }, out);
          break;
        case "fx": {
          const { fxStrength: _s, fxSpeed: _v, ...rest } = style;
          this.partsOf(n.children, { ...rest, fx: n.effect, ...(n.strength !== undefined ? { fxStrength: n.strength } : {}), ...(n.speed !== undefined ? { fxSpeed: n.speed } : {}) }, out);
          break;
        }
        case "emphasis":
          this.partsOf(n.children, { ...style, emphasis: true }, out);
          break;
        case "variants":
          this.partsOf(this.scopedVariant(n), style, out);
          break;
        case "image":
          out.push({ text: "\uFFFC", ruby: null, style: { ...style, image: n.path, ...(n.height !== undefined ? { imageHeight: n.height } : {}) } });
          break;
        default:
          break;
      }
    }
    return out;
  }

  /** 台詞チャットモード（ui.chat.dialogue）時に、確定したテキスト選択肢を自分側の吹き出しとして履歴へ追加し Host 側へ通知する（画像ボタンや領域選択は除外）。 */
  private async chatChosen(text: string, look: ChoiceLook | null, origin?: TextOrigin): Promise<void> {
    const stage = this.state.stage;
    if (!this.chatDialogue || text === "" || !chatDialogueActive(stage) || look?.image || (look?.width !== undefined && look.height !== undefined)) return;
    pushChatMessage(stage.extra, this.chatDialogue, (chat) => ({ speaker: chat.me || (this.chatDialogue?.me ?? ""), text, image: "", me: true, ...(origin ? { i18n: { text: origin } } : {}) }));
    await this.host.present({ type: "command", name: "chat-chosen", args: {}, wait: false, stage }, this.abort.signal);
  }

  /**
   * 現在ページで再生するボイスを決定する。直前の `@voice` 指定があればそれを優先し、無ければ話者の自動連番（`@voice-auto`）を 1 つ進めて割り当てる。
   * `voice-lock.json` が有効な場合は当該台詞に固定された番号を使用し、未登録の台詞では自動連番ボイスを再生しない。
   */
  private takeVoice(speaker: string | null, file: string, line: number): VoiceCue | null {
    const cue = this.nextVoice(speaker, file, line);
    if (!cue || !this.state.stage.voiceFilter) return cue;
    // 個別 filter 指定のないボイスには `@voice-filter` で継続設定中のフィルターを付与する
    const withFilter = (c: VoiceCue, who: string | null): VoiceCue => {
      if (c.filter !== undefined) return c;
      const filter = voiceFilterFor(this.state.stage, who);
      return filter ? { ...c, filter } : c;
    };
    const main = withFilter(cue, cue.who ?? speaker);
    // who 省略のボイスは当該ページの話者の発言として話者別フィルターを解決する
    return cue.also ? { ...main, also: cue.also.map((c) => withFilter(c, c.who ?? speaker)) } : main;
  }

  private nextVoice(speaker: string | null, file: string, line: number): VoiceCue | null {
    const v = this.state.stage.voice;
    if (!v) return null;
    if (v.next) {
      const cue = v.next;
      v.next = null;
      if (!cue.also) return cue;
      // 同時再生ボイスのチャンネル番号が重複した場合は、上書きされないよう未使用の空きチャンネルへ自動で振り替える
      const used = new Set<number>();
      const [first, ...rest] = [cue, ...cue.also].map((c) => {
        let channel = c.channel ?? 1;
        while (used.has(channel)) channel++;
        used.add(channel);
        return channel === (c.channel ?? 1) ? c : { ...c, channel };
      });
      return { ...first!, also: rest };
    }
    const auto = speaker === null ? undefined : v.auto?.[speaker];
    if (!auto || auto.off) return null;
    const n = this.lockedVoice(file, line) ?? (this.voiceLock ? null : auto.next);
    if (n === null) return null;
    auto.next = n + 1;
    return { file: voiceFile(auto.pattern, n), volume: auto.volume, folder: auto.folder, n };
  }

  /** `voice-lock.json` から指定台詞行に固定されたボイス連番を取得する（ロック未使用または未登録行は null）。 */
  private lockedVoice(file: string, line: number): number | null {
    const lock = this.voiceLock;
    if (!lock) return null;
    const key = this.programs.get(file)?.voiceKeys.get(line);
    return (key !== undefined ? lock.lines[key]?.n : undefined) ?? null;
  }

  private readonly voicePositions = new WeakMap<Unit, Map<string, number[]>>();

  private speakerPositions(unit: Unit): Map<string, number[]> {
    let bySpeaker = this.voicePositions.get(unit);
    if (bySpeaker) return bySpeaker;
    bySpeaker = new Map();
    for (const [index, ins] of unit.instructions.entries()) {
      if (ins.op !== "say" || ins.speaker === null) continue;
      const positions = bySpeaker.get(ins.speaker);
      if (positions) positions.push(index);
      else bySpeaker.set(ins.speaker, [index]);
    }
    this.voicePositions.set(unit, bySpeaker);
    return bySpeaker;
  }

  /** 自動ボイス対象話者の台詞が存在しない区間を一括スキップするための次位置を返す（有効話者設定は動的に変わるためインデックスは位置のみキャッシュする）。 */
  private nextVoicePosition(unit: Unit, from: number, auto: Readonly<Record<string, VoiceAuto>>): number {
    let next = unit.instructions.length;
    const bySpeaker = this.speakerPositions(unit);
    for (const [speaker, settings] of Object.entries(auto)) {
      const positions = bySpeaker.get(speaker);
      if (settings.off || !positions) continue;
      let lo = 0;
      let hi = positions.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (positions[mid]! < from) lo = mid + 1;
        else hi = mid;
      }
      next = Math.min(next, positions[lo] ?? next);
    }
    return next;
  }

  /** 後続の台詞行で再生される予定の `@voice-auto` 音声ファイルを先読み用に列挙する（分岐は両方走査するため連番は概算）。 */
  private voicePrefetch(unit: Unit, index: number, limit = 8): { kind: "asset"; folder: string; path: string }[] {
    const auto = this.state.stage.voice?.auto;
    if (!auto || !Object.values(auto).some((a) => !a.off)) return [];
    const next = new Map<string, number>();
    const out: { kind: "asset"; folder: string; path: string }[] = [];
    // 近傍の台詞は線形走査し、地の文などが連続してギャップが開いた場合のみ話者別位置インデックスを使ってジャンプする
    let gap = 0;
    for (let i = index; i < unit.instructions.length && out.length < limit; i++) {
      const ins = unit.instructions[i]!;
      const speaker = ins.op === "say" ? ins.speaker : null;
      const settings = speaker === null ? undefined : auto[speaker];
      if (speaker === null || !settings || settings.off) {
        if (++gap === 32) {
          i = this.nextVoicePosition(unit, i + 1, auto) - 1;
          gap = 0;
        }
        continue;
      }
      gap = 0;
      const n = this.voiceLock ? this.lockedVoice(unit.file, ins.line) : next.get(speaker) ?? settings.next;
      if (n !== null) {
        out.push({ kind: "asset", folder: settings.folder, path: voiceFile(settings.pattern, n) });
        next.set(speaker, n + 1);
      }
    }
    return out;
  }

  private plain(content: Inline[]): string {
    let out = "";
    for (const n of content) {
      if (n.kind === "text") out += n.text;
      else if (n.kind === "ruby") out += n.base;
      else if (n.kind === "value") out += display(this.eval(n.expr));
      else if (n.kind === "style" || n.kind === "color" || n.kind === "speed" || n.kind === "size" || n.kind === "mark" || n.kind === "fx" || n.kind === "emphasis") out += this.plain(n.children);
      else if (n.kind === "variants") out += this.plain(this.scopedVariant(n));
    }
    return out;
  }

  // ---- インライン分岐テキスト（{seq a|b|c} 等） ----

  /** `plain` や `partsOf` でバリアント構文を解決する際のスコープ情報（キー接頭辞・出現順インデックス・カウンタを進めるか）。`advance: false` 時は前回選択値を返す。 */
  private variantScope: { base: string; n: number; advance: boolean } | null = null;

  private withVariants<T>(file: string, source: string, advance: boolean, run: () => T): T {
    const previous = this.variantScope;
    this.variantScope = { base: `${file}#${textHash(source)}`, n: 0, advance };
    try {
      return run();
    } finally {
      this.variantScope = previous;
    }
  }

  /** `withVariants` スコープ内では出現位置キーでバリアントを選択し、スコープ外（`{name ...}` 内など）では先頭要素を返す。 */
  private scopedVariant(node: Extract<Inline, { kind: "variants" }>): Inline[] {
    const scope = this.variantScope;
    if (!scope) return node.items[0] ?? [];
    return this.variantItem(node, `${scope.base}:${scope.n++}`, scope.advance);
  }

  /**
   * バリアント構文（`{seq}` / `{cycle}` / `{once}` / `{shuffle}`）から今回表示する要素を選択する。
   * `advance: true` なら通過回数を進めて選択し（seq は末尾で停止、cycle は先頭へ循環、once は一巡後空、shuffle は直前と重複しない乱択）、
   * `advance: false`（言語切り替えによる再翻訳時など）なら直前に表示した要素をそのまま返す。
   */
  private variantItem(node: Extract<Inline, { kind: "variants" }>, key: string, advance: boolean): Inline[] {
    const n = node.items.length;
    if (n === 0) return [];
    const seen = this.state.variants?.[key];
    const count = seen?.[0] ?? 0;
    const last = seen?.[1] ?? -1;
    if (!advance) return last >= 0 ? (node.items[last] ?? []) : [];
    let i: number;
    switch (node.mode) {
      case "seq":
        i = Math.min(count, n - 1);
        break;
      case "cycle":
        i = count % n;
        break;
      case "once":
        i = count < n ? count : -1;
        break;
      case "shuffle":
        if (n === 1) i = 0;
        else if (last < 0 || last >= n) i = Math.floor(this.env.random() * n);
        else {
          const r = Math.floor(this.env.random() * (n - 1));
          i = r >= last ? r + 1 : r;
        }
        break;
    }
    (this.state.variants ??= {})[key] = [count + 1, i];
    return i < 0 ? [] : (node.items[i] ?? []);
  }

  /**
   * 条件式（`@if`、`@elif`、`@while`、行の `if=`、選択肢の `if=` / `locked=` / `call=`）を評価して真偽値を返す。
   * 未初期化変数の比較などで評価エラーが発生した場合は、診断を報告したうえで false として扱い、誤って真の分岐へ入らないようにする。
   */
  private condition(expr: Expr, unit: Unit, line: number): boolean {
    try {
      return truthy(this.eval(expr));
    } catch (e) {
      if (!(e instanceof EvalError)) throw e;
      this.fail(`条件の式を計算できないため、偽として扱いました（${e.message}）`, unit, line);
      return false;
    }
  }

  /** 選択後の差が chosen() の記録だけになる単純な同一行き先の選択肢か。 */
  sameChoiceDestination(): boolean {
    if (typeof __LIMINALIA_EXPORT__ !== "undefined" && __LIMINALIA_EXPORT__) return false;
    const choice = this.state.choice;
    if (!choice || choice.options.length < 2 || choice.timeout !== null || choice.inline || (this.chatDialogue && chatDialogueActive(this.state.stage))) return false;
    const ins = this.loadedUnit(choice.position.unit)?.instructions[choice.position.index];
    if (ins?.op !== "choice") return false;
    const first = ins.options[0]?.target;
    return !!first && !first.expr && ins.options.every(({ target, args }) => !args.length && !target.expr && target.file === first.file && target.label === first.label);
  }

  private prepareChoice(ins: Extract<Instruction, { op: "choice" }>, unit: Unit, position: Position): PresentedChoice | null {
    const context = unitContextAt(unit, position.index);
    const shown = ins.options.flatMap((option, sourceIndex) => this.optionFlag(option.args, "if", true, unit, option.line) ? [{ option, sourceIndex }] : []);
    if (shown.length === 0) return null;
    const options = shown.map(({ option, sourceIndex }) => {
      const source = printInline(option.content);
      const text = this.withVariants(unit.file, source, true, () =>
        this.plain(this.translator?.option(unit.file, source, context, option.id) ?? option.content));
      const look = option.args.some((arg) => !NOT_LOOK.has(arg.key) || arg.key === "locked") ? this.look(option.args, unit, option.line, context) : null;
      const target = option.target.expr ? null : `${option.target.file ?? unit.file}${option.target.label ? `#${option.target.label}` : ""}`;
      const origin: TextOrigin = { kind: "option", file: unit.file, source, ...(context ? { context } : {}), ...(option.id ? { id: option.id } : {}) };
      return { sourceIndex, text, original: plainText(option.content), look, target, origin };
    });
    const block = ins.args ? this.resolveArgs(CHOICE_BLOCK, ins.args) : {};
    const fallback = typeof block.default === "number" ? options.findIndex((o) => o.sourceIndex === Number(block.default) - 1 && !o.look?.locked) : -1;
    const { next } = this.step(this.state, {
      type: "show-choice",
      choice: {
        position, options, fallback: fallback < 0 ? null : fallback,
        timeout: typeof block.timeout === "number" && block.timeout > 0 ? block.timeout : null,
        inline: this.options.inlineChoices === true && this.state.stage.nvl === true,
      },
    });
    return next.choice;
  }

  /**
   * 選択肢の条件系パラメータ（`if=` 表示可否、`locked=` 選択不可表示、`call=` サブルーチン呼び出し）を評価する。
   * パラメータ未指定時は `absent` を返し、式評価エラー時は false とする。
   */
  private optionFlag(args: Argument[], key: "if" | "locked" | "call", absent: boolean, unit: Unit, line: number): boolean {
    const cond = normalizeBooleanArgs(CHOICE_OPTION, args).find((a) => a.key === key);
    if (!cond) return absent;
    return cond.value.kind === "expr" ? this.condition(cond.value.expr, unit, line) : truthy(literalValue(cond.value, { kind: "bool" }));
  }

  /** 選択肢行の視覚系パラメータを評価して `ChoiceLook` オブジェクトを構築する。 */
  private look(args: Argument[], unit: Unit, line: number, context: string): ChoiceLook {
    const values = this.resolveArgs(CHOICE_OPTION, args.filter((a) => !NOT_LOOK.has(a.key)), { file: unit.file, context });
    const look: ChoiceLook = {};
    if (this.optionFlag(args, "locked", false, unit, line)) look.locked = true;
    for (const key of ["image", "hover", "cursor", "tip"] as const) if (typeof values[key] === "string") look[key] = values[key];
    for (const key of ["x", "y", "width", "height"] as const) if (typeof values[key] === "number") look[key] = values[key];
    return look;
  }

  // ---- コマンド実行 ----

  private async command(name: string, args: Argument[], unit: Unit, line: number, body?: string, content?: string): Promise<void> {
    const define = this.findDefine(name, unit.file);
    if (define) {
      // プロジェクト設定の commandDefaults は `@define` マクロのパラメータ解決にも適用する
      const values = this.resolveArgs(applyCommandDefaults(defineSpec(name, define), this.commandDefaults), args);
      // マクロの戻り値（`@return (expr)`）を受け取る `variable` 型パラメータと、`@with` で渡されたブロック Unit ID をフレームに記録する
      const resultParam = define.params?.find((p) => p.type === "variable")?.name;
      const result = resultParam !== undefined && typeof values[resultParam] === "string" ? (values[resultParam] as string) : undefined;
      this.applyControl({
        type: "call",
        frame: { return: this.state.position, locals: this.state.locals, ...(result ? { result } : {}), ...(content ? { content } : {}) },
        // ハイフンを含むパラメータ名はマクロ内の式からアンダースコア区切りで参照できるよう変換する
        locals: Object.fromEntries(Object.entries(values).map(([k, v]) => [paramLocalName(k), v])),
        position: { unit: define.id, index: 0 },
      });
      return;
    }
    const impl = this.implementations.get(name);
    if (content !== undefined) {
      this.diagnostic("warning", "unsupported-command", `@with で呼べるのは @define のマクロだけです（@${name} はマクロではないため、中身ごとスキップしました）`, unit, line);
      return;
    }
    if (!impl) {
      this.diagnostic("warning", "unsupported-command", `@${name} はこの環境では対応していないため、スキップしました`, unit, line);
      return;
    }
    const context = unitContextAt(unit, this.state.position.index - 1);
    if (impl.interaction) {
      if (this.inPage) throw new EvalError(`@${name} cannot be used inside dialogue`);
      if (!this.state.interaction) {
        const argsValue = this.resolveArgs(impl.spec, args, { file: unit.file, context });
        this.state = this.step(this.state, {
          type: "open-plugin",
          interaction: { pluginId: impl.interaction.id, command: name, position: { unit: unit.id, index: this.state.position.index - 1 }, args: argsValue },
        }).next;
      }
      await this.runInteraction(impl.interaction, unit);
      return;
    }
    const values = impl.nativeInteraction && this.state.interaction?.command === name
      ? this.state.interaction.args : this.resolveArgs(impl.spec, args, { file: unit.file, context });
    const sources = exprSources(impl.spec, args);
    // 終了属性（ends）を持つコマンドの `ending=` を到達済みエンディングとしてシステム領域に記録し、連動実績の進捗を更新する
    const achieved = impl.spec.ends ? this.noteEnding(values, unit.file, context) : [];
    this.unlockCg(impl.spec, values);
    const skip = effectSkip(impl.spec, values);
    const at = { unit: unit.id, index: this.state.position.index - 1 };
    const previous = this.resumeAt;
    const previousState = this.resumeState;
    const ctx: CommandContext = {
      runtime: this,
      state: this.state,
      ...(body !== undefined ? { body } : {}),
      sources,
      signal: this.abort.signal,
      // 演出系コマンドにはクリック早送り可否（skip）を付与して Host へ送出する。
      // 自動実行モード（Host.automated）時は autoplay を持つコマンドの UI 描画を省略し（トレース記録用イベントのみ送出）、autoplay の返値で進行させる
      present: async (presented, wait) => {
        // ページ送り直後の最初のコマンドに `afterPage: true` を付与し、Host 側に前ページの本文を消去させる
        const afterPage = this.pageRead;
        this.pageRead = false;
        const event = { type: "command" as const, name, args: presented, wait, stage: this.state.stage, ...(skip !== undefined ? { skip } : {}), ...(afterPage ? { afterPage } : {}) };
        if (!impl.autoplay) return this.host.present(event, this.abort.signal);
        // 通常モードで autoplay 対応コマンドを実行する場合は `interactive: true` を付与して操作待ち画面であることを Host（`lim shot` 等）へ伝える
        if (this.host.automated !== true) return this.host.present({ ...event, interactive: true }, this.abort.signal);
        await this.host.present({ ...event, autoplay: true }, this.abort.signal);
        return impl.autoplay(presented, ctx);
      },
      interact: async (input) => {
        const provider = impl.nativeInteraction;
        if (!provider || this.inPage) throw new EvalError(`Unsupported interaction @${name}`);
        const contract = await this.loadNativeContract(provider);
        if (this.abort.signal.aborted) return;
        if (!this.state.interaction) {
          this.state = this.step(this.state, { type: "open-plugin", interaction: { pluginId: contract.id, command: name, position: at, args: input } }).next;
        }
        return this.runInteraction(contract, unit, (presentation) => ctx.present(presentation, true));
      },
      applyStage: (input) => { Object.assign(this.state, this.step(this.state, input).next); },
      // インラインコマンド実行中は既にそのページ先頭が再開位置になっているため変更しない。
      // 独立行の UI 待機コマンドでは、待機中に描画側が `stage.extra` へ書き込んだ途中経過もセーブに含められるよう、
      // 事前スナップショット（resumeState）は固定せずセーブ時点のライブ状態を保存させる
      resumeHere: () => {
        if (!previous) this.resumeAt = at;
      },
      choose: (options, targets) => this.host.choose(options, this.abort.signal, undefined, targets),
      unlockCg: (image) => {
        if (typeof image === "string" && image !== "") ((this.system.cg_unlocked ??= {}) as Record<string, Value>)[image] = true;
      },
      pick: async (outcomes, answer) => {
        if (answer !== undefined && answer !== null) return answer;
        if (outcomes.length === 0) return null;
        const picked = await ctx.choose(
          outcomes.map((o) => o.label),
          outcomes.map((o) => o.target),
        );
        return picked === null ? null : (outcomes[picked] ?? outcomes[0]!).value;
      },
      data: (name) => this.loadData(name),
      atSceneBreak: (presented) => {
        const wait = (this.state.stage.sceneWait ??= { commands: [] });
        wait.commands.push({ name, args: structuredClone(presented) });
      },
    };
    // 場面転換の判定（遅延通知 `sceneWait` のフラッシュ契機）: `@scene-change`、`@mask`、別画像への `@bg` は演出途中のセーブにも反映されるよう実行前にマークし、
    // プラグインコマンド等が背景を変更した場合は実行完了後に判定する（スナップショット復元系コマンドは復元状態を維持するため除外）
    const stage = this.state.stage;
    const background = stage.background;
    if (name === "scene-change" || name === "mask" || (name === "bg" && typeof values.image === "string" && values.image !== background)) this.sceneBreak();
    // エンディング到達数で進捗した実績イベントは、終了コマンド本体（タイトル画面復帰など）より先に Host 側へ通知してトーストを出させる
    for (const a of achieved) await this.host.present({ type: "command", name: "achieve-progress", args: a, wait: false, stage: this.state.stage }, this.abort.signal);
    try {
      await impl.run(values, ctx);
    } finally {
      this.resumeAt = previous;
      this.resumeState = previousState;
      if ((impl.nativeInteraction || this.state.stage === stage) && this.state.stage.background !== background) this.sceneBreak();
    }
  }

  private async runInteraction(
    contract: PluginContract,
    unit: Unit,
    present?: (args: Args) => Promise<Value | void>,
  ): Promise<Value | undefined> {
    this.resumeAt = { unit: unit.id, index: this.state.position.index - 1 };
    try {
      while (this.state.interaction && !this.abort.signal.aborted && !this.halt) {
        const context = interactionContext(contract, this.state);
        const view = contract.render(context);
        const events = contract.enumerateEvents(context);
        if (!events.length) throw new EvalError(`Plugin ${contract.id} has no available events`);
        let event = view.automatic;
        if (event === undefined) {
          const reply = present && view.presentation ? await present(view.presentation) : undefined;
          if (this.abort.signal.aborted || this.halt) return;
          const received = typeof reply === "string" ? reply : reply && JSON.stringify(reply);
          if (received && events.includes(received)) event = received;
          else {
            const pick = await this.host.choose(
              view.options.map(({ label }) => label),
              this.abort.signal,
              view.options.map(({ image }) => image ? { image } : null),
              view.options.map(({ target }) => target ?? null),
            );
            if (this.abort.signal.aborted || this.halt) return;
            event = pick === null ? undefined : view.options[pick]?.id;
          }
        }
        if (!event) { this.stop(); return; }
        const { next, effects } = this.step(this.state, { type: "plugin", pluginId: contract.id, event });
        const changed = !equals(this.state.game, next.game);
        this.state = next;
        if (changed) this.variablesChanged("game");
        const result = effects.find((effect) => effect.type === "plugin-result");
        if (result) return result.value;
        if (++this.steps >= this.maxSteps) {
          this.halt = { reason: "max-steps", at: { ...this.state.position } };
          return;
        }
      }
    } finally {
      this.resumeAt = null;
    }
  }

  /** 場面の区切りを通過したことを記録し、そこまでに積まれていた遅延通知コマンドを次の本文・選択肢の直前で送出対象にする。 */
  private sceneBreak(): void {
    const wait = this.state.stage.sceneWait;
    if (wait && wait.commands.length > 0) wait.due = wait.commands.length;
  }

  /** 区切り通過済みの遅延通知コマンドを Host 側へ送出してキューから除去する（直後の本文・選択肢位置でのセーブには残さない）。 */
  private async flushSceneWait(): Promise<void> {
    const wait = this.state.stage.sceneWait;
    if (!wait?.due) return;
    const due = wait.commands.splice(0, wait.due);
    if (wait.commands.length > 0) delete wait.due;
    else delete this.state.stage.sceneWait;
    for (const c of due) await this.host.present({ type: "command", name: c.name, args: c.args, wait: false, stage: this.state.stage }, this.abort.signal);
  }

  /** `cg: true` 属性を持つパラメータで指定された画像がギャラリー対象 CG であれば解放済みに記録する（`folder=` 指定時はそのフォルダ基準で照合）。 */
  private unlockCg(spec: CommandSpec, values: Args): void {
    if (!this.isCg) return;
    for (const [name, p] of Object.entries(spec.params)) {
      if (p.type.kind !== "asset" || !p.type.cg) continue;
      const image = values[name];
      const folder = typeof values.folder === "string" ? values.folder : p.type.folder;
      if (typeof image !== "string" || image === "" || !this.isCg(folder, image)) continue;
      ((this.system.cg_unlocked ??= {}) as Record<string, Value>)[image] = true;
    }
  }

  /**
   * コマンドがプロジェクトデータ経由で表示した画像をギャラリー対象 CG として解放する（extra.cg / extra.cgAuto に該当する場合に true を返す）。
   * データスキーマ定義側で該当フィールドに `d.asset(..., { cg: true })` を付与しておくと、未参照 CG の静的チェックでも集計対象になる。
   */
  unlockCgImage(folder: string, image: string): boolean {
    if (!this.isCg || image === "" || !this.isCg(folder, image)) return false;
    ((this.system.cg_unlocked ??= {}) as Record<string, Value>)[image] = true;
    return true;
  }

  /** fastHeadless 時に say の前後で書き換わりうる stage の 3 項目だけを退避する。 */
  private resumeStagePatch: { window: boolean; noclickPage: StageState["noclickPage"]; windowSuppressed: StageState["windowSuppressed"] } | null = null;

  /** 再開位置とその時点のランタイムスナップショットを保持する（null 指定で解除）。 */
  private holdResume(at: Position | null): void {
    this.resumeAt = at;
    if (this.options.fastHeadless) {
      this.resumeState = null;
      this.resumeStagePatch = at ? { window: this.state.stage.window, noclickPage: this.state.stage.noclickPage, windowSuppressed: this.state.stage.windowSuppressed } : null;
      return;
    }
    this.resumeStagePatch = null;
    this.resumeState = at ? toSaveData(this.state) : null;
  }

  /**
   * コマンドパラメータを仕様の型に沿って評価し、未指定項目に既定値を補完する。
   * `at`（ファイル名と直前ラベル）が渡された場合、`translate: "text"` 指定の文字列パラメータを現在言語の翻訳文字列へ置換する（未翻訳時は原文のまま）。
   */
  private resolveArgs(spec: CommandSpec, args: Argument[], at?: { file: string; context: string }): Args {
    const conflict = booleanShorthandConflicts(spec, args, this.cast)[0];
    if (conflict) throw new EvalError(`${conflict.name} は真偽値と ${conflict.positional} の両方に読めます。真偽値には ${conflict.name}=true と書いてください`);
    const out: Args = {};
    const written = new Set<string>();
    let position = 0;
    for (const a of normalizeBooleanArgs(spec, args)) {
      const name = a.key ?? spec.positional[position++];
      if (name === undefined) continue;
      written.add(name);
      const type = spec.params[name]?.type ?? { kind: "string" };
      out[name] = a.value.kind === "expr" ? this.eval(a.value.expr) : literalValue(a.value, type);
      if (spec.ends && name === "ending") {
        // ending=true と書かれた場合は真偽値ではなくエンディング種別名 `"true"`（トゥルーエンド）として扱う
        if (out[name] === true) out[name] = "true";
        // endingKinds に含まれない旧形式の自由文言（"BAD END" やサブタイトル文字列など）はコマンド文字列と同様に翻訳対象として扱う
        const value = out[name];
        if (at && a.value.kind === "string" && typeof value === "string" && value.trim() !== "" && !this.endingKinds.names.has(value.trim())) {
          noteArgOrigin(out, name, { kind: "arg", file: at.file, source: value, ...(at.context ? { context: at.context } : {}) });
          const translated = this.translator?.arg?.(at.file, value, at.context);
          if (translated) out[name] = translated;
        }
        continue;
      }
      if (at && type.kind === "string" && type.translate === "text" && typeof out[name] === "string" && out[name] !== "") {
        // 文字列リテラルで記述されたパラメータは、言語切り替え時の再翻訳（argOrigin）に使えるよう原文メタデータを記録しておく
        if (a.value.kind === "string") noteArgOrigin(out, name, { kind: "arg", file: at.file, source: out[name] as string, ...(at.context ? { context: at.context } : {}) });
        const translated = this.translator?.arg?.(at.file, out[name] as string, at.context);
        if (translated) out[name] = translated;
      }
    }
    for (const [name, p] of Object.entries(spec.params)) {
      // 旧パラメータ名の commandDefaults 設定よりも、現在のコマンド行に明示記述された新パラメータ名を優先する
      if (spec.name === "scene-change" && name === "hide-at" && args.some((a) => a.key === "hide-chara-at") && !args.some((a) => a.key === "hide-at")) continue;
      if (spec.name === "scene-change" && name === "stop-bgm-at" && args.some((a) => a.key === "bgm-at") && !args.some((a) => a.key === "stop-bgm-at")) continue;
      if (!(name in out) && p.default !== undefined) out[name] = literalValue(parseLiteral(p.default), p.type);
    }
    // 既定値補完と区別できるよう、シナリオ上に明示記述されたパラメータ名集合を記録する（`argWritten` で参照）
    noteWrittenArgs(out, written);
    return out;
  }

  /** 指定ファイルおよびその `@use` 取り込み先ファイルから `@define` マクロ定義を検索する。 */
  private findDefine(name: string, file: string): Unit | undefined {
    const program = this.programs.get(file);
    const own = program?.defines.get(name);
    if (own) return own;
    for (const used of program?.uses ?? []) {
      const d = this.programs.get(used)?.defines.get(name);
      if (d) return d;
    }
    return undefined;
  }

  // ---- ジャンプ・ファイル読み込み ----

  /** `@jump` および選択肢による遷移を実行する。別ファイルへ遷移した場合は場面の区切り（sceneBreak）として扱う（`@call` / `@return` は対象外）。 */
  private async moveTo(target: Target, currentFile: string, line: number): Promise<void> {
    await this.goto(target, currentFile, line);
    if (fileOf(this.state.position.unit) !== currentFile) this.sceneBreak();
  }

  private async goto(target: Target, currentFile: string, line = 0): Promise<boolean> {
    if (target.expr) {
      // ジャンプ先を実行時に決定する動的ターゲット式（評価結果は `#ラベル`、`ファイル`、`ファイル#ラベル` のいずれかの文字列）
      const value = this.eval(target.expr);
      const resolved = typeof value === "string" ? parseTargetText(value.trim()) : null;
      if (!resolved) {
        const unit = await this.unit(this.state.position.unit);
        this.fail(`ジャンプ先の式の値 ${JSON.stringify(value)} は \`#ラベル\`、\`ファイル\`、\`ファイル#ラベル\` のどの形でもありません`, unit, line);
        return false;
      }
      // `to=` で遷移先候補が宣言されている場合、式の評価結果はその候補リスト内でなければならない（静的チェックやフロー図と整合させるため）
      if (target.candidates && !target.candidates.includes(String(value).trim())) {
        const unit = await this.unit(this.state.position.unit);
        this.fail(`ジャンプ先の式の値 ${JSON.stringify(value)} は候補（to=${target.candidates.join(",")}）にありません`, unit, line);
        return false;
      }
      return this.goto(resolved, currentFile, line);
    }
    const file = target.file ?? currentFile;
    const program = await this.program(file);
    const resetLocals = file !== fileOf(this.state.position.unit);
    if (target.label === null) {
      this.applyControl({ type: "position", position: { unit: program.main.id, index: 0 }, resetLocals });
      this.visited(file);
      return true;
    }
    const index = program.main.labels[target.label];
    if (program.main.nestedLabels?.has(target.label)) {
      this.fail(`ラベル #${target.label} は @if の中にあるため、ジャンプできません`, program.main, line);
      return false;
    }
    if (index === undefined) {
      // `@define` や `@with` 内部のローカルラベルは別 Unit に属するため外部からのジャンプ先には指定できない
      const inner = [...program.defines.entries()].find(([, u]) => target.label! in u.labels);
      // エラー位置はジャンプ先ファイルの先頭ではなく、ジャンプを実行した元の行として報告する
      this.fail(
        inner
          ? `ラベル #${target.label} は ${inner[0].startsWith("@with:") ? "@with" : `@define ${inner[0]}`} の中にあるため、ジャンプできません`
          : `ラベル #${target.label} が ${file} にありません`,
        await this.unit(this.state.position.unit),
        line,
      );
      return false;
    }
    this.applyControl({ type: "position", position: { unit: program.main.id, index }, resetLocals });
    return true;
  }

  /**
   * シナリオファイルを読み込んでコンパイル済み Program を返す（読み込み済みならキャッシュを返す）。
   * `quiet: true`（先読み時）の場合は検出した静的診断を即座に通知せず保留しておき、実際にそのファイルへ遷移した時点で通知する（未通過分岐のエラーをプレイ中に出さないため）。
   */
  async program(file: string, quiet = false, ancestors = new Set<string>()): Promise<Program> {
    let program: Program;
    if (this.readyPrograms.has(file)) {
      program = this.programs.get(file)!;
    } else if (ancestors.has(file) && this.programs.has(file)) {
      // 循環 @use のデッドロックを防ぐため、パース済みのプログラムをそのまま返す
      program = this.programs.get(file)!;
    } else {
      // 先読みと本当の読み込みが重なっても、@use の解決完了まで待つ
      let loading = this.loadingPrograms.get(file);
      if (!loading) {
        const nextAncestors = new Set(ancestors);
        nextAncestors.add(file);
        loading = this.readProgram(file, nextAncestors).finally(() => this.loadingPrograms.delete(file));
        this.loadingPrograms.set(file, loading);
      }
      program = await loading;
    }
    if (!quiet && this.pendingDiagnostics.size > 0) this.flushDiagnostics(file);
    return program;
  }

  /** 読み込み中のファイル（先読みと重なったとき、同じ読み込みを待つ）。 */
  private readonly loadingPrograms = new Map<string, Promise<Program>>();
  /** @use の解決まで含めて実行可能になったファイル。 */
  private readonly readyPrograms = new Set<string>();
  /** 先読み時に検出された未通知の診断マップ（ファイル名 → 診断配列。実際にそのファイルを実行する時点で通知する）。 */
  private readonly pendingDiagnostics = new Map<string, Diagnostic[]>();

  private async readProgram(file: string, ancestors: Set<string>): Promise<Program> {
    const source = await this.host.loadSource(file);
    const speakersKey = this.speakers.join("\n");
    const cached = this.options.programCache?.get(file);
    const hit = cached && cached.source === source && cached.speakers === speakersKey ? cached : null;
    const edited = !hit && !(typeof __LIMINALIA_EXPORT__ !== "undefined" && __LIMINALIA_EXPORT__)
      && this.options.programCache?.incrementalText && cached?.speakers === speakersKey
      ? parsePageEdit(cached.script, cached.source, source, this.speakers)
      : null;
    const script = hit?.script ?? edited ?? parse(source, file, { speakers: this.speakers });
    const program = hit?.program ?? (!(typeof __LIMINALIA_EXPORT__ !== "undefined" && __LIMINALIA_EXPORT__)
      && edited && cached ? buildPageEdit(cached.script, edited, cached.program) : null) ?? buildProgram(script);
    const entry = hit ?? { source, speakers: speakersKey, program, script };
    if (!hit) this.options.programCache?.set(file, entry);
    // 句読点スタイルや記述改善の提案（立ち絵のちらつき、既定値と同一のパラメータ指定、旧名 `fade=` 等）は実行挙動に影響しない静的 lint のため
    // （`lim check` や Studio エディタが原文に対して行うもの）、ランタイム実行時には通知しない（@liminalia/lang の `runtimeDiagnostic` / `RUNTIME_QUIET`）。
    // `@use` 先のマクロ・関数に依存する `unknown-command` / `unknown-function` は単一ファイル検査では判定できないため抑止し、実行時の解決に委ねる。
    // 廃止済みの `@script` は実際にその行へ到達した時点でエラー報告する。
    // 製品ビルド（`__LIMINALIA_EXPORT__`）や `onDiagnostic` 未設定のヘッドレス実行ではチェック自体をスキップし、実行した場合はキャッシュする
    if (this.host.onDiagnostic) {
      let found: Diagnostic[];
      if (entry.diagnostics && entry.diagnosticsRegistry === this.registry) {
        found = entry.diagnostics;
      } else if (!(typeof __LIMINALIA_EXPORT__ !== "undefined" && __LIMINALIA_EXPORT__)
        && this.options.programCache?.incrementalText && cached?.diagnostics && (hit || edited)
        && sameDiagnosticRegistry(cached.diagnosticsRegistry, this.registry)
        && (hit || (edited && reusePageDiagnostics(cached.script, edited, cached.diagnostics, this.registry)))) {
        found = cached.diagnostics;
        entry.diagnostics = found;
        entry.diagnosticsRegistry = this.registry;
      } else {
        found = [
          ...script.diagnostics.filter(runtimeDiagnostic),
          ...(typeof __LIMINALIA_EXPORT__ !== "undefined" && __LIMINALIA_EXPORT__ ? [] : check(script, { registry: this.registry, punctuation: false }).filter((d) => !RUN_TIME_KNOWN.has(d.code) && runtimeDiagnostic(d))),
        ];
        entry.diagnostics = found;
        entry.diagnosticsRegistry = this.registry;
      }
      if (found.length > 0) this.pendingDiagnostics.set(file, found);
    }
    this.programs.set(file, program);
    // `@use` で参照されているファイルも先読みコンパイルしておく（相互に `@use` していても ancestors 管理で 1 回のみ読み込む）
    for (const used of program.uses) await this.program(used, true, ancestors);
    this.readyPrograms.add(file);
    return program;
  }

  /** 指定ファイルおよびその `@use` 先ファイルについて、保留されていた未通知の診断を送出する。 */
  private flushDiagnostics(file: string, seen = new Set<string>()): void {
    if (seen.has(file)) return;
    seen.add(file);
    const found = this.pendingDiagnostics.get(file);
    if (found) {
      this.pendingDiagnostics.delete(file);
      for (const d of found) this.host.onDiagnostic?.(d);
    }
    for (const used of this.programs.get(file)?.uses ?? []) this.flushDiagnostics(used, seen);
  }

  /** 先読み完了済みのジャンプ先キー（`ファイル#ラベル`）の集合（同一箇所の重複先読みを防ぐ）。 */
  private readonly prefetched = new Set<string>();

  /**
   * 現在位置から先方 `limit` 件の Instruction 以内にある `@jump`、`@call`、選択肢の静的ジャンプ先を先読みする。
   * 別ファイルであれば事前にコンパイルし、ジャンプ先ラベルの先頭から使用されるアセットを `host.prefetch` へ渡す（同一ファイル内でも現在走査範囲外のラベルなら対象）。
   * 1 ページあたり新規ジャンプ先 `MAX_TARGET_PREFETCH` 件までとし、読み込み失敗はここでは無視して実際にジャンプした時点でエラー報告する。
   */
  private prefetchTargets(unit: Unit, index: number, limit = 40): void {
    if (!this.host.prefetch) return;
    const targets: Target[] = [];
    const end = Math.min(unit.instructions.length, index + limit);
    for (let i = index; i < end; i++) {
      const ins = unit.instructions[i]!;
      if (ins.op === "jump" || ins.op === "call") targets.push(ins.target);
      else if (ins.op === "choice") for (const o of ins.options) targets.push(o.target);
    }
    let started = 0;
    for (const t of targets) {
      if (t.expr || started >= MAX_TARGET_PREFETCH) continue;
      const file = t.file ?? unit.file;
      const key = `${file}#${t.label ?? ""}`;
      if (this.prefetched.has(key)) continue;
      if (file === unit.file) {
        // 同一ファイル内のラベルで、現在ページの `collectPrefetch` 走査範囲内に収まっている箇所は既に収集済みのためスキップする
        const at = t.label === null ? 0 : unit.labels[t.label];
        if (unit.id !== fileOf(unit.id) || at === undefined || (at >= index && at < end)) continue;
      }
      this.prefetched.add(key);
      started++;
      const signal = this.abort.signal;
      void this.program(file, true).then(
        (program) => {
          if (signal.aborted) return;
          const at = t.label === null ? 0 : program.main.labels[t.label];
          if (at !== undefined) this.host.prefetch?.(collectPrefetch(program.main, at, this.registry, TARGET_PREFETCH_LIMIT));
        },
        () => undefined,
      );
    }
  }

  private async unit(id: string): Promise<Unit> {
    const program = await this.program(fileOf(id));
    if (id === program.main.id) return program.main;
    const unit = program.defines.get(id.slice(id.indexOf("::") + 2));
    if (!unit) throw new Error(`シナリオ ${id} がありません`);
    return unit;
  }

  // ---- 変数 ----

  private readonly env: EvalEnv = {
    lookup: (name) => {
      if (name === "game") return this.state.game;
      if (name === "system") return this.system;
      if (name === "temp") return this.state.temp;
      if (Object.hasOwn(this.state.locals, name)) return this.state.locals[name] ?? null;
      // セーブメタデータ参照用の読み取り専用オブジェクト（`save.version` はロード元セーブが作成されたプロジェクトバージョン、新規開始時は現行バージョン、旧セーブは空文字列）
      if (name === "save") return { version: this.state.gameVersion ?? "" };
      return null;
    },
    random: () => {
      const { next, effects } = this.step(this.state, { type: "random" });
      this.state.seed = next.seed;
      const effect = effects[0];
      if (effect?.type !== "random-value") throw new EvalError("Random input did not produce a value");
      return effect.value;
    },
    clock: () => this.state.clock,
    story: (name, args) => this.story(name, args),
    fn: (name, file) => this.findFunction(name, file ?? this.currentUnit?.file ?? fileOf(this.state.position.unit)),
  };

  /** 指定ファイルおよびその `@use` 取り込み先ファイルから `@function` ユーザー定義関数を検索する。 */
  private findFunction(name: string, file: string): UserFunction | undefined {
    const program = this.programs.get(file);
    const own = program?.functions.get(name);
    if (own) return own;
    for (const used of program?.uses ?? []) {
      const f = this.programs.get(used)?.functions.get(name);
      if (f) return f;
    }
    return undefined;
  }

  // ---- 進行履歴と実行環境（式の visits / read / chosen / lang / platform / app / replaying） ----

  /** 式の `lang()` が返す現在の表示言語コード（Host 側が設定し、言語切り替え時に更新する）。 */
  language: string;
  /** 式の `platform()` / `app()` が参照する実行環境情報（Host 側が設定）。 */
  platform: Platform;
  /** 現在再生中の回想シーン ID（`start` の `replay` オプション。通常プレイ時は null）。 */
  replay: string | null = null;
  /** 章の情報（options.chapters）。 */
  readonly chapters: readonly ChapterInfo[];
  /** 進捗カウント型実績の目標値マップ（`options.achievementGoals`）。 */
  readonly achievementGoals: Readonly<Record<string, number>>;

  /**
   * 現在のシナリオファイル（実行開始前は再開予定位置のファイル）が属する章情報（liminalia.json の chapters、該当なしなら null）。
   * `@chapter-card` や `@chapter-end` などの標準コマンドが章番号・タイトルの既定値を取得するために参照する。
   */
  get chapter(): ChapterInfo | null {
    return chapterOf(this.chapters, this.currentUnit?.file ?? fileOf(this.state.position.unit));
  }

  private story(name: string, args: Value[]): Value {
    switch (name) {
      case "visits": {
        const key = this.progressKey(args[0] ?? null);
        this.host.onVisitCountRead?.(key);
        return this.state.visits?.[key] ?? 0;
      }
      case "read":
        return countOf(this.system[READ_KEY], this.progressKey(args[0] ?? null)) > 0;
      case "chosen": {
        const text = String(args[0]);
        this.host.onChosenRead?.(text);
        return (this.state.chosen?.[text] ?? 0) > 0;
      }
      case "lang":
        return this.language;
      case "platform":
        return this.platform.device;
      case "app":
        return this.platform.app;
      case "replaying":
        return this.replay !== null;
      case "chapter":
        return this.chapter?.id ?? "";
      case "endings": {
        const kind = args[0];
        if (kind !== undefined && kind !== null && typeof kind !== "string") throw new EvalError(`endings() にはエンディングの種類（bad など）を渡します（${JSON.stringify(kind)}）`);
        return countEndings(this.system[ENDINGS_KEY], typeof kind === "string" && kind !== "" ? kind : undefined);
      }
      default:
        throw new EvalError(`関数 ${name}() はありません`);
    }
  }

  /** `visits()` / `read()` の照合キー（`ファイル#ラベル` または `ファイル`）に正規化する（`#ラベル` 単体は式が記述されたファイルを補完）。 */
  private progressKey(value: Value): string {
    const target = typeof value === "string" ? parseTargetText(value.trim()) : null;
    if (!target || target.expr) throw new EvalError(`ジャンプ先（#ラベル、ファイル、ファイル#ラベル）を渡します（${JSON.stringify(value)}）`);
    const file = target.file ?? this.currentUnit?.file ?? fileOf(this.state.position.unit);
    return target.label === null ? file : `${file}#${target.label}`;
  }

  /** 到達エンディング数に連動する実績定義マップ（`options.endingAchievements`）。 */
  readonly endingAchievements: Readonly<Record<string, { endings: string; goal: number }>>;
  /** 有効なエンディング種別セット（標準種別および `options.endingKinds`）。 */
  readonly endingKinds: EndingKinds;

  /**
   * 終了コマンドの `ending=` と `title=`（翻訳前の原文）を到達済みエンディングとしてシステム変数 `ENDINGS_KEY` に記録する（回想再生中は記録しない）。
   * あわせてエンディング連動実績の達成数を再計算し、進捗が変化した実績を `@achieve-progress` 互換の引数配列として返す。
   */
  private noteEnding(values: Args, file: string, context: string): Args[] {
    if (this.replay !== null) return [];
    const source = (name: string) => argOrigin(values, name)?.source ?? values[name];
    const ref = endingRef(source("ending"), source("title"), this.endingKinds);
    if (!ref) return [];
    const record = scopeOf(this.system, ENDINGS_KEY);
    const key = endingRecordKey(context ? `${file}#${context}` : file, ref);
    if (record[key] === ref.kind) return [];
    record[key] = ref.kind;
    this.variablesChanged("system");
    const out: Args[] = [];
    const progress = (this.system.achievement_progress ??= {}) as Record<string, number>;
    const unlocked = (this.system.achievements ??= {}) as Record<string, string>;
    for (const [id, a] of Object.entries(this.endingAchievements)) {
      const value = countEndings(record, a.endings);
      const now = typeof progress[id] === "number" ? progress[id] : 0;
      if (value <= now) continue;
      progress[id] = value;
      let reached = false;
      if (value >= a.goal && !unlocked[id]) {
        unlocked[id] = new Date(this.state.clock.ms).toISOString();
        reached = true;
      }
      out.push({ id, value, goal: a.goal, unlocked: reached });
    }
    return out;
  }

  /** ラベル（またはファイル先頭）への到達を現在プレイの訪問回数（visits）と全セーブ共通の既読フラグに記録する。 */
  private visited(key: string): void {
    this.previewProgress = undefined;
    recordVisit(this.state, key);
    this.variablesChanged("visits");
  }

  private applyControl(input: Extract<UserInput, { type: "advance-to" | "position" | "call" | "return" | "leave-scene" }>): void {
    const { next } = this.step(this.state, input);
    Object.assign(this.state, next);
  }

  private updateClock(): void {
    const clock = this.host.clock?.();
    if (clock) this.state.clock = this.step(this.state, { type: "clock", ...clock }).next.clock;
  }

  eval(expr: Expr): Value {
    return evaluate(expr, this.env);
  }

  private assign(target: Expr, operator: "=" | "+=" | "-=" | "*=" | "/=", value: Value): void {
    // 代入先の左辺式を親オブジェクトと末尾キーへ分解し、途中のネストオブジェクトが未作成なら自動生成する
    const path: (string | number)[] = [];
    let e = target;
    while (e.kind === "member" || e.kind === "index") {
      if (e.kind === "member") path.unshift(e.property);
      else {
        const k = this.eval(e.index);
        if (typeof k !== "string" && typeof k !== "number") throw new EvalError("[ ] の中の指定には文字列か数値が必要です");
        path.unshift(k);
      }
      e = e.object;
    }
    if (e.kind !== "name") throw new EvalError("@set の左辺が変数ではありません");
    const scoped = e.name === "game" || e.name === "system" || e.name === "temp";
    if (scoped && !path.length) throw new EvalError(`${e.name} そのものには代入できません（${e.name}.名前 に代入します）`);
    this.applyAssignment({ type: "assign", scope: scoped ? e.name as "game" | "system" | "temp" : "locals", keys: scoped ? path : [e.name, ...path], operator, value });
  }

  private applyAssignment(input: Extract<UserInput, { type: "assign" }>): void {
    const { key, replacement, effect } = planAssignment(this.state, input);
    // @set game.copy = game のような代入では、通知にも書き込み前の値を渡す。
    const value = this.onAssign && effect.value && typeof effect.value === "object" ? clonePlain(effect.value) : effect.value;
    this.state[input.scope][key] = replacement;
    this.assigned(effect.path, value);
  }

  private assigned(path: string, value: Value): void {
    if (this.onAssign && this.currentUnit) this.onAssign(path, value, { file: this.currentUnit.file, line: this.currentLine });
    this.variablesChanged(path);
  }

  private readonly changeListeners = new Set<(path: string) => void>();

  /**
   * 変数の値が変更された際に呼ばれるリスナーを登録し、解除関数を返す（`@set`、`@let`、`setVariable`、アイテム増減、選択履歴・訪問回数の更新、`variablesChanged` 呼び出し時に発火）。
   * `path` には `game.x` / `system.x` / `temp.x`（ネスト時は `game.a.b`）、ローカル変数名、所持アイテム（`game.@items`）、`chosen`、`visits`、
   * または一括クリア時のルート名（`game` / `system` / `temp`）が渡される。
   */
  onVariableChange(listener: (path: string) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** 変数変更リスナーを手動発火させる（`state.game` 等を直接書き換えたプラグインから呼び出す。`setVariable` 経由では自動発火するため不要）。 */
  variablesChanged(...paths: string[]): void {
    for (const path of paths) for (const listener of [...this.changeListeners]) listener(path);
  }

  // ---- 診断 ----

  private fail(message: string, unit: Unit, line: number): void {
    this.diagnostic("error", "runtime", message, unit, line);
    if (this.onError === "stop") this.halt ??= { reason: "error", at: { ...this.state.position }, message };
  }

  private diagnostic(severity: Diagnostic["severity"], code: string, message: string, unit: Unit, line: number): void {
    this.host.onDiagnostic?.({ severity, code, message, file: unit.file, line });
  }
}

/** 1 ページあたりに先読みする新規ジャンプ先の上限数。 */
const MAX_TARGET_PREFETCH = 4;
/** 単一ファイル読み込み時の静的チェック結果のうち、ランタイム先読み時点では抑止し実際の実行時に判定・報告する診断コード集合。 */
const RUN_TIME_KNOWN: ReadonlySet<string> = new Set(["unknown-command", "unknown-function", "script-not-allowed", "script-skipped"]);
/** 先読み対象のジャンプ先ラベル先頭からアセット収集のために走査する Instruction 数。 */
const TARGET_PREFETCH_LIMIT = 24;

/** サブルーチンやマクロの呼び出し元となり得る Instruction（`@call`、コマンド/マクロ呼び出し、`@content`）か判定する。 */
function callSite(ins: Instruction): boolean {
  return ins.op === "call" || ins.op === "command" || ins.op === "content";
}

/** 呼び出し箇所の照合用ハッシュキーを生成する（コマンド名と引数、または `@call` のターゲットから算出し、行番号には依存しない）。 */
function siteKey(ins: Instruction): string | undefined {
  if (ins.op === "call") return translationKey("", "line", `@call ${ins.target.file ?? ""}#${ins.target.label ?? ""}${ins.target.expr ? " (expr)" : ""}`);
  if (ins.op === "command") return translationKey("", "line", `@${ins.name} ${ins.args.map((a) => `${a.key ?? ""}=${printLiteral(a.value)}`).join(" ")}`);
  if (ins.op === "content") return translationKey("", "line", "@content");
  return undefined;
}

/** `ins` が指定した実行単位 `callee` を呼び出し得るか判定する（アンカーなしの旧セーブで戻り先を推定する際に使用し、動的式ターゲットは一致候補とみなす）。 */
function calls(ins: Instruction, file: string, callee: string): boolean {
  const calleeFile = fileOf(callee);
  const define = callee.includes("::") ? callee.slice(callee.indexOf("::") + 2) : null;
  if (ins.op === "call") return !!ins.target.expr || (define === null && (ins.target.file ?? file) === calleeFile);
  if (ins.op === "command") return define !== null && ins.name === define;
  if (ins.op === "choice") return define === null && ins.options.some((o) => (o.target.file ?? file) === calleeFile && o.args.some((a) => a.key === "call"));
  return false;
}

function instructionKey(ins: Instruction): string | undefined {
  if (ins.op === "say") return translationKey("", "line", `${ins.speaker ?? ""}${printInline(ins.content)}`);
  if (ins.op === "choice") return translationKey("", "option", ins.options.map((o) => printInline(o.content)).join("\n"));
  return undefined;
}

/** `@if`、`@for`、`@while` の分岐内部に入っていないトップレベルの Instruction 位置だけ true にするマスク配列を返す。 */
function topLevelMask(instructions: readonly Instruction[]): boolean[] {
  const mask = new Array<boolean>(instructions.length).fill(true);
  let guardedUntil = -1;
  for (let i = 0; i < instructions.length; i++) {
    if (i < guardedUntil) mask[i] = false;
    const ins = instructions[i]!;
    if (ins.op === "branch" && ins.otherwise > i) guardedUntil = Math.max(guardedUntil, ins.otherwise);
    else if (ins.op === "goto" && ins.to > i) guardedUntil = Math.max(guardedUntil, ins.to);
  }
  return mask;
}

/** 行 ID（`#line:ID`）→ 本文または選択肢のハッシュ（`key`）の優先順で一致する Instruction を探す（同一ラベル内を優先）。 */
function matchAnchorInUnit(unit: Unit, anchor: NonNullable<Position["anchor"]>): { ins: Instruction; index: number } | null {
  const all = unit.instructions.map((ins, index) => ({ ins, index }));
  const isMain = unit.id === unit.file;
  const pick = (candidates: { ins: Instruction; index: number }[]): { ins: Instruction; index: number } => {
    let list = candidates;
    if (isMain && anchor.label !== undefined) {
      const inLabel = list.filter(({ index }) => unitContextAt(unit, index) === anchor.label);
      if (inLabel.length > 0) list = inLabel;
    }
    return list.reduce((a, b) => (Math.abs(b.ins.line - anchor.line) < Math.abs(a.ins.line - anchor.line) ? b : a));
  };
  if (anchor.id) {
    const byId = all.filter(({ ins }) => ins.op === "say" && ins.id === anchor.id);
    if (byId.length > 0) return pick(byId);
  }
  if (anchor.key) {
    const byKey = all.filter(({ ins }) => instructionKey(ins) === anchor.key);
    if (byKey.length > 0) return pick(byKey);
  }
  return null;
}

/**
 * アンカーがどの Instruction とも一致しない場合の安全な再開位置を返す。
 * 他のラベルや `@if` 分岐の中へ誤って入らないよう、対象ラベル（または先頭区間）のトップレベル位置またはラベル先頭に限定する。
 */
function safeFallbackInUnit(unit: Unit, anchor: Position["anchor"] | undefined): { index: number; line: number } {
  const len = unit.instructions.length;
  if (len === 0) return { index: 0, line: 1 };
  const mask = topLevelMask(unit.instructions);
  const isMain = unit.id === unit.file;
  const lineRef = anchor?.line ?? 1;
  const topPlayable = unit.instructions
    .map((ins, index) => ({ ins, index }))
    .filter(({ ins, index }) => mask[index] && (ins.op === "say" || ins.op === "choice"));

  if (isMain && anchor?.label && Object.hasOwn(unit.labels, anchor.label) && !unit.nestedLabels?.has(anchor.label)) {
    const labelIdx = unit.labels[anchor.label]!;
    const headIdx = Math.min(labelIdx + 1, len - 1);
    const headLine = unit.instructions[headIdx]?.line ?? unit.instructions[labelIdx]?.line ?? 1;
    if (anchor.migrated) return { index: headIdx, line: headLine };
    const inSection = topPlayable.filter(({ index }) => unitContextAt(unit, index) === anchor.label);
    if (inSection.length > 0) {
      const best = inSection.reduce((a, b) => (Math.abs(b.ins.line - lineRef) < Math.abs(a.ins.line - lineRef) ? b : a));
      return { index: best.index, line: best.ins.line };
    }
    return { index: headIdx, line: headLine };
  }

  if (isMain && anchor?.label !== undefined) {
    if (anchor.label === "") {
      if (anchor.migrated) return { index: 0, line: unit.instructions[0]!.line };
      const inPreamble = topPlayable.filter(({ index }) => unitContextAt(unit, index) === "");
      if (inPreamble.length > 0) {
        const best = inPreamble.reduce((a, b) => (Math.abs(b.ins.line - lineRef) < Math.abs(a.ins.line - lineRef) ? b : a));
        return { index: best.index, line: best.ins.line };
      }
      return { index: 0, line: unit.instructions[0]!.line };
    }
    // 元のラベル自体が消えている場合も、行番号だけで別ラベル（#bad_end 等）へ飛び込まないようファイル先頭に戻す
    return { index: 0, line: unit.instructions[0]!.line };
  }

  if (topPlayable.length > 0) {
    const best = topPlayable.reduce((a, b) => (Math.abs(b.ins.line - lineRef) < Math.abs(a.ins.line - lineRef) ? b : a));
    return { index: best.index, line: best.ins.line };
  }
  return { index: 0, line: unit.instructions[0]!.line };
}

/**
 * コマンド演出がクリックで早送り（スキップ）可能か判定する。
 * `skip` パラメータが明示されていればその真偽値を返し（`@movie` は既定で false）、未指定でも時間パラメータ（duration 型）を持ちかつ完了待機するコマンドは
 * スキップ可能な演出として true を返す。それ以外の非演出コマンド（音声操作や入力待機画面など）は undefined を返す。
 */
function effectSkip(spec: CommandSpec, values: Args): boolean | undefined {
  if (typeof values.skip === "boolean") return values.skip;
  const timed = Object.values(spec.params).some((p) => p.type.kind === "duration");
  return timed && (spec.waits === true || "wait" in spec.params) ? true : undefined;
}

/**
 * インラインコマンドの `after=` パラメータ（ページ開始からの遅延ミリ秒、`300ms` / `1.5s` や式指定に対応）を評価して返す（未指定時は null）。
 * 数値・時間として解釈できない不正値の場合は 0ms として即時実行させる（構文上の型エラーは `lim check` 側で検出）。
 */
function inlineAfter(args: readonly Argument[], evaluateExpr: (expr: Expr) => Value): number | null {
  const a = args.find((x) => x.key === "after");
  if (!a) return null;
  const v = a.value;
  if (v.kind === "duration") return v.ms;
  if (v.kind === "number") return v.value;
  if (v.kind === "expr") {
    const evaluated = evaluateExpr(v.expr);
    if (typeof evaluated === "number" && Number.isFinite(evaluated)) return evaluated;
  }
  return 0;
}

/** 実時間で `ms` ミリ秒待機する（`signal` が abort された場合はタイマーを解除し未解決のまま終了する）。 */
function realCountdown(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  });
}

/** 実行プラットフォーム情報（式の `platform()` / `app()` 用。`device` は `"pc"` または `"mobile"`、`app` はネイティブ/デスクトップアプリ版なら true）。 */
export interface Platform {
  device: "pc" | "mobile";
  app: boolean;
}

/** `root[key]` のプレーンオブジェクトを取得する（未定義またはオブジェクト以外の値であれば空オブジェクトで初期化して返す）。 */
function scopeOf(root: Scope, key: string): Scope {
  const v = root[key];
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Scope;
  return (root[key] = {});
}

/** カウンタマップ `scope[key]` の数値を返す（`true` は 1、未登録または数値以外は 0）。 */
function countOf(scope: Value | undefined, key: string): number {
  if (!scope || typeof scope !== "object" || Array.isArray(scope) || !Object.hasOwn(scope, key)) return 0;
  const v = (scope as Scope)[key];
  return typeof v === "number" ? v : v === true ? 1 : 0;
}

/** 選択肢行のパラメータのうち、視覚属性（ChoiceLook）に含めない制御用パラメータ名の集合。 */
const NOT_LOOK = new Set<string | null>(["if", "call", "locked"]);

function fileOf(unitId: string): string {
  const i = unitId.indexOf("::");
  return i < 0 ? unitId : unitId.slice(0, i);
}

function literalValue(v: Literal, type: ParamType): Value {
  switch (v.kind) {
    case "string":
      return v.value;
    case "number":
      return v.value;
    case "duration":
      return v.ms;
    case "bool":
      return v.value;
    case "color":
      return v.value;
    case "expr":
      throw new Error("式は literalValue に渡さない");
  }
  void type;
}

function defineSpec(name: string, unit: Unit): CommandSpec {
  // パラメータ型は commandDefaults の型整合チェックに利用する（実引数の評価自体は記述されたリテラルまたは式に従う）
  const params: CommandSpec["params"] = Object.fromEntries(
    (unit.params ?? []).map((p) => {
      const type = paramTypeFromName(p.type) ?? { kind: "string" as const };
      return [p.name, p.defaultValue ? { type, default: printDefault(p.defaultValue), doc: "" } : { type, doc: "" }];
    }),
  );
  return { name, summary: "", positional: [], params, example: "" };
}

function printDefault(v: Literal): string {
  switch (v.kind) {
    case "string":
      return JSON.stringify(v.value);
    case "duration":
      return v.source;
    case "expr":
      return v.source;
    default:
      return String(v.value);
  }
}

export type { PresentEvent };
export { CORE_COMMANDS };



/** コマンド呼び出しで式（`(...)`）として渡されたパラメータの元の式文字列をパラメータ名ごとに抽出する。 */
function exprSources(spec: CommandSpec, args: readonly Argument[]): Record<string, string> {
  const out: Record<string, string> = {};
  let position = 0;
  for (const a of normalizeBooleanArgs(spec, args)) {
    const name = a.key ?? spec.positional[position++];
    if (name !== undefined && a.value.kind === "expr") out[name] = a.value.source;
  }
  return out;
}

/**
 * 大きな既読・訪問辞書は一つのシーンでほぼ不変。直接書き換えるコマンドも
 * あるため、同じ参照でも値を照合する。キーの順序も式で観測できる。
 */
function unchanged(value: unknown, previous: unknown): boolean {
  if (Object.is(value, previous)) return true;
  if (!value || !previous || typeof value !== "object" || typeof previous !== "object") return false;
  if (Array.isArray(value)) {
    if (!Array.isArray(previous) || value.length !== previous.length) return false;
    for (let i = 0; i < value.length; i++) if (!unchanged(value[i], previous[i])) return false;
    return true;
  }
  if (Array.isArray(previous)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return false;
  const keys = Object.keys(value);
  const before = Object.keys(previous);
  if (keys.length !== before.length) return false;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (key !== before[i] || !unchanged((value as Scope)[key], (previous as Scope)[key])) return false;
  }
  return true;
}

function copyForHistory(state: RuntimeSnapshot, previous: RuntimeSnapshot, stableProgress = false): RuntimeSnapshot {
  // プラグイン検証やアンカー追加、再開位置の補正を行う部分は毎回独立させる。
  const data = clonePlain({ ...state, game: {}, system: {}, temp: {}, ...(state.visits ? { visits: {} } : {}) });
  for (const key of ["game", "temp"] as const) data[key] = unchanged(state[key], previous[key]) ? previous[key] : clonePlain(state[key]);
  const system = stableProgress && Object.hasOwn(state.system, READ_KEY) ? { ...state.system, [READ_KEY]: previous.system[READ_KEY]! } : state.system;
  data.system = unchanged(system, previous.system) ? previous.system : clonePlain(state.system);
  if (state.visits) data.visits = previous.visits && (stableProgress || unchanged(state.visits, previous.visits)) ? previous.visits : clonePlain(state.visits);
  return data;
}
