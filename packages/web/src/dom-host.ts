import { backgroundGrade } from "./background-grade.ts";
import { chatDialogueActive, chatQuoteStripper, type ChoiceLook, type Host, type NvlPart, type PrefetchItem, type PresentEvent, type RuntimeSnapshot, type StageState, type TextStyle, type Value } from "@liminalia/runtime";
import { backgroundToneName, castSides, type AutoLayoutRules, baseVariant, flipAxisRatio, RENAMED_PARAMS, castForSpeaker, DEFAULT_SCREEN, findTone, isPortrait, resolveAtmosphere, spriteToneName, CAMERA_EASINGS, IDENTITY_MATRIX, mixMatrix, resolveVariant, screenAspect, toneMatrix, uiScale, uiSpace, variantFace, variantPlacements, type Cast, type CastAppearance, type CastEntry, type CastVariant, type Diagnostic, type ResolvedAtmosphere, type UiConfig, uiForLanguage } from "@liminalia/lang";
import { AudioPlayer, playOptions, soundFilter, stageSound } from "./audio.ts";
import type { VoiceCue } from "@liminalia/runtime";
import { cameraTransform, coverCamera } from "./camera.ts";
import { layoutSprites, type Box, type Size, type SpriteLayoutInput } from "./sprite-layout.ts";
import type { NameShown, RenderSystem, StandardScreens, SystemRequest } from "./plugin.ts";
import { renderPlay, restorePlay } from "./play.ts";
import { createFace, hasFace, spriteAssetKind, type SpritePart, type SpritePartFactory, type SpritePartVariant } from "./sprite-face.ts";
import { BUILTIN_SPRITE_PARTS } from "./sprite-sway.ts";
import { ruleFromImage, ruleFromPattern, ruleTransition, transitionKeyframes, type RuleLevels, type RulePattern } from "./transitions.ts";
import { UiPointer } from "./ui-pointer.ts";
import { cssUrl, applyNvlStyle, applySpeakerText, applyUiStyle, uiGlyph } from "./ui-style.ts";
import { playSound, setUiSound, setUiSounds } from "./ui-parts.ts";
import { createHostFonts, type HostFonts } from "./host-fonts.ts";
import { RenderEvents, type RenderEvent, type RenderEventOf, type RenderEventType } from "./render-events.ts";
import { RenderScope, type EffectScope, type EffectScopeOptions } from "./render-scope.ts";
import { Notices, type NoticeOptions, type ToastApi } from "./notices.ts";
import { placeChoices, resetChoicePlace } from "./choice-place.ts";
import { toast } from "./system/ui.ts";
import { joinSpeakerNames } from "./system/backlog.ts";
import { OfferBoard, type InputOffer, type OfferedInput } from "./input-offer.ts";
import { loadScreenTemplates, screenTemplates } from "./system/standard-templates.ts";

declare const __LIMINALIA_EXPORT__: boolean | undefined;

export type { Cast, CastEntry, CastVariant };

export type AssetKind = "backgrounds" | "characters" | "images" | "bgm" | "se" | "voice" | "video" | "others";

/** プロジェクト固有の演出やプラグインに渡される描画コンテキスト。 */
export interface RenderContext {
  host: DomHost;
  /** ステージ全体のルート要素（プロジェクトの screen 解像度）。 */
  stage: HTMLDivElement;
  /** ゲーム画面の論理サイズ（liminalia.json の screen）。ステージ座標系の基準となり、縦長判定は height > width（.lm-portrait クラス）で行う。 */
  screen: { width: number; height: number };
  /** テキストと UI（メッセージウィンドウ、選択肢、システム画面）のスケーリング倍率。基準解像度（横長 1280×720、縦長 720×1280）では 1。 */
  uiScale: number;
  /** カメラ変換が適用される内部コンテナ（背景、立ち絵、前景画像を格納）。 */
  camera: HTMLDivElement;
  layers: {
    background: HTMLDivElement;
    sprites: HTMLDivElement;
    /** 立ち絵より前面かつカメラ内部の前景画像レイヤー（@image layer=1 やカットイン用）。 */
    images: HTMLDivElement;
    /** カメラ外側かつメッセージウィンドウ背面の画面効果レイヤー。 */
    fx: HTMLDivElement;
    /**
     * メッセージウィンドウより前面かつ暗転（@mask / @scene-change）より背面の常駐 HUD・カットインレイヤー。
     * 完全暗転中および全画面演出（coverUi: 章扉や動画再生）の間は非表示・操作無効になる。
     */
    hud: HTMLDivElement;
    /** メッセージウィンドウおよび暗転より前面のオーバーレイレイヤー（通知、章タイトル、ミニゲームなどの UI 用）。 */
    overlay: HTMLDivElement;
  };
  message: { root: HTMLDivElement; name: HTMLDivElement; text: HTMLDivElement };
  asset(kind: AssetKind, path: string): string;
  /** 立ち絵のキャスト定義（cast.json の cast）。 */
  cast: Cast;
  image(url: string): Promise<HTMLImageElement>;
  /** 指定キャラクター（省略時は全員）の立ち絵配置完了を待つ。@chara は完了を待たずに次へ進むため、直後に DOM 要素を操作する場合に使用する。 */
  spriteReady(who?: string): Promise<void>;
  fade(el: HTMLElement, to: number, ms: number): Promise<void>;
  /** スキップ中は 0ms を返す演出時間ヘルパー。 */
  time(ms: number): number;
  /**
   * 演出用の待機（setTimeout の代替）。スキップ中は待機せず即座に解決し、クリックによる演出早送り時にも完了する
   * （コマンドが skip=false の場合は早送りでは完了しない）。
   */
  delay(ms: number): Promise<void>;
  /**
   * クリックによる演出早送り時に呼ばれるコールバックを登録する（requestAnimationFrame 等による自前アニメーションを最終状態へ進める用途）。
   * Element.animate によるアニメーションは未登録でも自動的に最終状態へ進む。戻り値の解除関数は演出終了時に呼ぶこと。
   */
  onFastForward(finish: () => void): () => void;
  readonly skipping: boolean;
  waitClick(signal?: AbortSignal): Promise<void>;
  audio: AudioPlayer;
  /** プロジェクトの data/ 配下の JSON を読み込む（name は data/ からの相対パス。拡張子省略時は .json）。 */
  loadData(name: string): Promise<unknown>;
  /**
   * Studio のプレビュー iframe（行移動のたびにセーブ状態から再構築される環境）で動作中かどうか。
   * ロード演出など、プレビュー再構築のたびに再生されると邪魔になる演出を抑制するために参照する。
   */
  readonly studio: boolean;
  /** 画面揺れの軽減設定が有効か（有効時は揺れ演出を無効化する）。 */
  readonly reduceShake: boolean;
  /** 光の点滅の軽減設定が有効か（有効時はフラッシュ点滅を半透明オーバーレイに置き換える）。 */
  readonly reduceFlash: boolean;
  /** ゲーム UI の外観設定（liminalia.json の ui）。 */
  readonly ui: UiConfig | undefined;
  /**
   * システム画面の操作 API（開閉・状態取得・セーブ／バックログ操作・system 変数アクセス）。
   * システム画面の初期化完了後に設定され、それ以前（setup 中）は null。コマンドの renderer / restorer やカスタム画面から利用する。
   */
  readonly system: RenderSystem | null;
  /**
   * カメラ外側のワールドレイヤー（@quake が揺らす対象。背景、立ち絵、前景画像を含み、メッセージウィンドウは含まない）。
   * 画面全体の傾き・ズーム・色調変化を CSS 個別プロパティ（translate, rotate, scale, filter）で適用すると、@quake や @camera の transform と競合しない。
   */
  readonly world: HTMLDivElement;
  /**
   * 暗転レイヤー（@mask）をトランジションなしで即座に覆う／解除する。DOM 表示のみを変更し StageState（stage.mask）は変更しないため、
   * 暗転を維持したまま次へ進むコマンドではコマンド側で stage.mask も更新すること（未更新だとロード時に解除される）。color 省略時は黒。
   */
  readonly mask: { cover(color?: string): void; uncover(): void };
  /**
   * メッセージウィンドウを job 完了まで（hide の場合は返された解除関数を呼ぶまで）一時的に非表示にする。
   * @window の論理状態は変更せず、解除後は元の表示状態に戻る（ネスト呼び出し可、ロード時にリセットされる）。
   */
  readonly window: { hideWhile<T>(job: () => Promise<T> | T): Promise<T>; hide(): () => void };
  /** システム画面のマウント先レイヤー（標準システム画面ではステージ最前面の .lm-sys、カスタム差し替え時は overlay）。 */
  readonly systemLayer: HTMLElement;
  /**
   * 背景を切り替える（@bg と同等の描画。fade はミリ秒指定でスキップ・早送りに従う）。DOM 表示のみを変更し stage.background は更新しないため、
   * 探索画面の一時的な拡大背景などロード時に元へ戻ってよい用途に使う。切り替え完了時に解決する。
   */
  setBackground(image: string, options?: { fade?: number; method?: string; folder?: "backgrounds" | "images" | "characters" }): Promise<void>;
  /** クライアント座標（PointerEvent の clientX / clientY）をステージ論理座標（screen の px、左上原点）に変換する。 */
  toStage(clientX: number, clientY: number): { x: number; y: number };
  /**
   * 演出リソース（タイマー、requestAnimationFrame、DOM 要素、イベントリスナー）のクリーンアップ用スコープを生成する。
   * ロード（再構築）時およびスキップ開始時に自動破棄される（keepOnSkip 指定時はスキップ開始では破棄しない）。演出完了時は dispose を呼ぶこと。
   */
  scope(options?: EffectScopeOptions): EffectScope;
  /** 描画イベント（ページ開始、話者変更、立ち絵変更、再構築、ロード完了、システム画面クローズ等）を購読する。戻り値の関数で購読解除する。 */
  on<T extends RenderEventType>(type: T, listener: (event: RenderEventOf<T>) => void): () => void;
  /**
   * スタック型の通知を表示する（@notify と同等）。上限超過時は古い通知から閉じ、同一 key の通知は 1 件に集約し、
   * 全画面演出（host.coverUi）中は表示を保留する。外観は CSS（.lm-notice）または WebPlugin.screens.toast でカスタマイズ可能。
   */
  notify(text: string, options?: NoticeOptions): void;
  /** システム画面と共通の短いトースト通知（「セーブしました」等と同じ UI）を表示する。ms は表示時間（既定 1600ms）。 */
  toast(message: string, ms?: number): void;
  /**
   * プレイヤーの入力待ち画面（マップ移動、探索画面、ミニゲーム等）から、選択可能な候補と選択方法をエンジンに公開する（input-offer.ts）。
   * 自動録画（lim shot --video）では画面を表示したまま読了待機後に候補から 1 つ自動選択する。画面クローズ時は戻り値の解除関数を呼ぶこと。
   * 旧バージョンのエンジンとの互換性のため、プラグイン側では `ctx.offer?.(…)` として呼び出す。
   */
  offer?(offer: InputOffer): () => void;
}

/** コマンドの描画関数。戻り値を返すとコマンド実行側に渡される（選択結果など）。 */
export type Renderer = (ctx: RenderContext, args: Record<string, Value>, wait: boolean, stage: StageState) => Promise<Value | void> | Value | void;
/** ロード時に StageState から画面表示を復元する関数。 */
export type Restorer = (ctx: RenderContext, stage: StageState) => Promise<void> | void;

/**
 * 本文とメッセージウィンドウの描画をカスタマイズするフック（フォント、既読表示、クリック待ちグリフ、文字送り演出）。
 * いずれも省略可能で、省略時はエンジン既定の動作となる。
 */
export interface TextTheme {
  /** DomHost 初期化直後に 1 度だけ呼ばれる（フォント登録や初期クラス付与など）。 */
  install?(ctx: RenderContext): void;
  /** ページ開始時（前ページの本文クリア直後）に呼ばれる。at は .lim のファイル名と行番号。 */
  page?(ctx: RenderContext, at: { file: string; line: number }): void;
  /** クリック待ちグリフの DOM 要素を生成して返す。 */
  glyph?(): HTMLElement;
  /** 本文の文字要素を DOM に挿入した直後に呼ばれる。units は 1 文字単位（ルビは 1 グループ）の要素配列、perChar は 1 文字あたりの表示間隔（ms、0 は即時表示）。 */
  reveal?(units: HTMLElement[], perChar: number): void;
  /**
   * 本文の 1 文字（.ch）を DOM に挿入した直後に各文字ごとに呼ばれる（reveal の後）。
   * index は文字インデックス、delay は表示開始遅延（ms、animation-delay と同値）、perChar は 1 文字あたりの間隔（ms、スキップ中や即時表示時は 0）。
   * ここで el.animate(…) により付与した Web Animations は、クリックで全文即時表示した際（.shown 付与時）にエンジンが最終状態まで進める。
   * 既定の CSS アニメーション（--lm-reveal-animation）を上書きせずに文字単位の演出（三点リーダーの順次点灯など）を追加する用途に使う。
   */
  char?(el: HTMLElement, info: { index: number; delay: number; perChar: number }): void;
}

/**
 * 本文を通常メッセージウィンドウの代わりに別ビューへ追記するインターフェース（ui.chat.dialogue のチャット吹き出し等、std の chat.ts で実装）。
 * 通常ウィンドウと同じ文字要素（ルビ、文字アニメーション、文字送り、クリック待ちグリフ）が page() の返す要素に挿入される。
 * @nvl on / @vertical on / @balloon on の間は呼ばれず、通常のメッセージウィンドウにフォールバックする。
 */
export interface DialogueView {
  /**
   * ページ開始時に呼ばれ、本文の挿入先要素を返す。「入力中…」表示などの待機を入れる場合は host.pause で待ってから返す（クリックでスキップ可能）。
   * read は既読ページかどうか、instant は全文即時表示かどうか（バックステップで戻ったページなど）。
   */
  page(ctx: RenderContext, page: { speaker: string | null; label?: string; read: boolean; instant: boolean }, stage: StageState): Promise<HTMLElement>;
  /** 表示中のテキストが見える位置までスクロールを追従させる（本文追加時やクリック待ちグリフ表示時に呼ばれる）。 */
  follow(ctx: RenderContext): void;
  /** 選択肢の表示開始／終了時に呼ばれる。layer は選択肢レイヤー要素。 */
  choosing(ctx: RenderContext, on: boolean, layer: HTMLElement): void;
  /** 蓄積した表示履歴をクリアする（@clear 実行時）。 */
  clear(ctx: RenderContext): void;
}

/** 立ち絵トランジションの挙動をプロジェクトごとに調整する設定。省略時は TyranoScript（tatie）互換の既定値となる。 */
export interface SpriteTheme {
  /**
   * 同一フレームで画像のみ切り替わる（表情差分変更）クロスフェード時間の倍率。
   * 不透明合成（plus-lighter）では同じ時間でも変化が強く見えるため、短縮したい場合に使用する（既定値 1）。
   */
  expressionDissolveScale?: number;
}

export interface Extensions {
  renderers: Record<string, Renderer>;
  restorers?: Restorer[];
  /**
   * プレイ中の言語切り替え時に、画面上に残っているテキスト要素（@layer-text やチャット吹き出し等）を現在の言語で再描画するフック。
   * StageState は Runtime.retranslate により翻訳済みの状態で渡されるため、ステージ全体を再構築せず表示中のテキストのみ更新する。
   */
  relocalizers?: Restorer[];
  text?: TextTheme;
  /** 本文をメッセージウィンドウの代わりに別ビューへ蓄積するカスタムビュー（ui.chat.dialogue 有効時）。 */
  dialogue?: DialogueView;
  sprites?: SpriteTheme;
  /** 静止画の代わりに描画する動的立ち絵ファクトリ（Live2D、Spine など）。キーは cast.json の model.type。 */
  spriteParts?: Record<string, SpritePartFactory>;
}

export interface DomHostOptions {
  root: HTMLElement;
  /**
   * 実行中シナリオのソース位置取得関数（開発サーバー時のみ指定し、製品ビルドには含めない）。
   * 指定すると描画要素（メッセージ枠、背景、立ち絵、選択肢）に data-lim-source="ファイル:行" を付与し、Studio 等からの要素インスペクトを可能にする。
   */
  sourceAt?(): { file: string; line: number } | null;
  loadSource(file: string): Promise<string>;
  asset(kind: AssetKind, path: string): string;
  /**
   * 音声のループ区間（秒）。ビルド時に元音源から抽出したメタデータ（モバイル向け再圧縮音源用の project/audio-loops.json）を返し、
   * 音声ファイル内の LOOPSTART / LOOPLENGTH タグより優先して適用する。指定がなければ undefined。
   */
  audioLoop?(kind: AssetKind, path: string): { start?: number; end?: number } | undefined;
  cast: Cast;
  /** 立ち絵の登場順に応じた自動配置ルール（liminalia.json の autoLayout を autoLayoutRules で解決した値）。省略時は従来の均等配置。 */
  autoLayout?: AutoLayoutRules;
  /** 1 文字あたりの既定の表示間隔（ミリ秒）。 */
  defaultPerChar?: number;
  onDiagnostic?(d: Diagnostic): void;
  /** ページ表示時のコールバック。key は安定したページ識別キー（@liminalia/lang の pageKeys。行追加後も同一ページを追跡するフィードバック機能等で使用）。 */
  onPage?(at: { file: string; line: number }, key?: string): void;
  extensions?: Extensions;
  /** プロジェクトの data/ 配下の JSON を読み込む（name は data/ からの相対パス。拡張子省略時は .json）。プラグインのデータ参照用。 */
  loadData?(name: string): Promise<unknown>;
  /** Studio のプレビュー内で動作しているか（RenderContext.studio）。 */
  studio?: boolean;
  /** ゲーム画面の論理サイズ（liminalia.json の screen、既定 1280×720）。ステージはこの解像度で描画する。 */
  screen?: { width: number; height: number };
}

/** アセット読み込み待機時にローディングインジケータを表示するまでの閾値（ミリ秒）。 */
const BUSY_AFTER = 500;

/** @camera 等のイージング名と CSS イージング関数の対応表（名前は @liminalia/lang の CAMERA_EASINGS および Studio の補完候補と共通）。 */
const EASINGS: Record<string, string> = ({
  ease: "ease",
  linear: "linear",
  easeInSine: "cubic-bezier(0.12, 0, 0.39, 0)",
  easeOutSine: "cubic-bezier(0.61, 1, 0.88, 1)",
  easeInOutSine: "cubic-bezier(0.37, 0, 0.63, 1)",
  easeInQuad: "cubic-bezier(0.11, 0, 0.5, 0)",
  easeOutQuad: "cubic-bezier(0.5, 1, 0.89, 1)",
  easeInOutQuad: "cubic-bezier(0.45, 0, 0.55, 1)",
  easeInCubic: "cubic-bezier(0.32, 0, 0.67, 0)",
  easeOutCubic: "cubic-bezier(0.33, 1, 0.68, 1)",
  easeInOutCubic: "cubic-bezier(0.65, 0, 0.35, 1)",
} satisfies Record<(typeof CAMERA_EASINGS)[number], string>);

const num = (v: Value | undefined, d = 0) => (typeof v === "number" ? v : d);
const str = (v: Value | undefined, d = "") => (typeof v === "string" ? v : d);

/** ルールトランジションの指定パラメータ（rule / pattern / vague）。いずれも未指定なら null。 */
interface RuleArgs {
  image?: string;
  pattern?: RulePattern;
  vague: number;
}

const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/** 文字送りと縦中横の境界を揃え、結合文字や絵文字の途中で分割しない。 */
function textUnits(text: string, vertical: boolean): { text: string; style: string }[] {
  const chars = graphemes ? Array.from(graphemes.segment(text), (part) => part.segment) : Array.from(text);
  const units = [];
  for (let i = 0; i < chars.length;) {
    const ch = chars[i++]!;
    if (vertical && /^\d$/.test(ch)) {
      const start = i - 1;
      while (i < chars.length && /^\d$/.test(chars[i]!)) i++;
      if (i - start <= 2) units.push({ text: chars.slice(start, i).join(""), style: " tcy" });
      else for (let j = start; j < i; j++) units.push({ text: chars[j]!, style: " upright" });
    } else if (vertical && /^[!?]$/.test(ch) && /^[!?]$/.test(chars[i] ?? "")) {
      units.push({ text: ch + chars[i++]!, style: " tcy" });
    } else units.push({ text: ch, style: "" });
  }
  return units;
}

function ruleOf(a: Record<string, Value>): RuleArgs | null {
  const image = typeof a.rule === "string" && a.rule !== "" ? a.rule : undefined;
  const pattern = typeof a.pattern === "string" && a.pattern !== "" ? (a.pattern as RulePattern) : undefined;
  if (!image && !pattern) return null;
  return { ...(image ? { image } : {}), ...(pattern ? { pattern } : {}), vague: typeof a.vague === "number" ? a.vague : 64 };
}

export class DomHost implements Host {
  readonly audio: AudioPlayer;
  readonly stage: HTMLDivElement;
  /** ゲーム画面の論理サイズ（liminalia.json の screen）。 */
  readonly screen: Size;
  private readonly quake: HTMLDivElement;
  private readonly camera: HTMLDivElement;
  private readonly background: HTMLDivElement;
  private readonly sprites: HTMLDivElement;
  private readonly images: HTMLDivElement;
  private readonly atmosphere: HTMLDivElement;
  private readonly fx: HTMLDivElement;
  private readonly hud: HTMLDivElement;
  private readonly overlay: HTMLDivElement;
  private readonly mask: HTMLDivElement;
  private readonly message: HTMLDivElement;
  private readonly nameEl: HTMLDivElement;
  /** 顔グラフィック表示要素（ui.face）。 */
  private readonly faceEl: HTMLImageElement;
  private readonly textEl: HTMLDivElement;
  private readonly choices: HTMLDivElement;
  private readonly spriteEls = new Map<string, SpriteElement>();
  /** プリフェッチ済み画像キャッシュ（URL → 読み込み・デコード完了 Promise）。 */
  private readonly warm = new Map<string, Promise<HTMLImageElement>>();
  /** キャラクターごとの立ち絵切り替え世代トークン。新しい切り替えが始まったら古い非同期処理の後続ステップを破棄する。 */
  private readonly spriteTokens = new Map<string, number>();
  /** 立ち絵画像の元サイズキャッシュ（URL → Size）。自動配置のレイアウト計算に使用する。 */
  private readonly naturalSizes = new Map<string, Size>();

  /** Studio プレビューで直前に復元したステージ状態のシリアライズキーとページイベント。本文中でコマンドが実行された場合はステージ全体を再復元する。 */
  private previewStageKey: string | null = null;
  private previewPage: Extract<PresentEvent, { type: "page" }> | null = null;
  private reusingPage = false;
  private previousParts: ChildNode[] | null = null;
  private previewGlyph: HTMLElement | null = null;

  reusePreviewPage(stage: StageState, file: string, line: number): boolean {
    if (!this.previewPage || !this.textTarget.isConnected || this.choosing) return false;
    const sameLine = this.previewPage.at.file === file && this.previewPage.at.line === line;
    // NVL・チャット表示では行が変わると履歴の積み方も変わるため、同一行のテキスト編集時のみ差分更新を引き継ぐ。
    if (!sameLine && (stage.nvl || stage.noclickPage || this.inDialogue || this.message.classList.contains("nvl"))) return false;
    if (this.previewStageKey !== JSON.stringify(stage)) return false;
    this.stageNow = stage;
    this.reusingPage = true;
    return true;
  }

  private insertPreviewPart(node: HTMLElement): void {
    this.textTarget.insertBefore(node, this.previewGlyph?.parentNode === this.textTarget ? this.previewGlyph : null);
  }

  private finishPreviewText(): void {
    if (!this.previousParts) return;
    for (const node of this.previousParts) node.remove();
    this.previousParts = null;
  }

  private textSpeed: number | null = null;
  /** 文字送り中のテキストを即座に全文表示させる完了コールバック集合。 */
  private readonly revealing = new Set<() => void>();
  /** 文字送り中にクリックされた状態フラグ。次のクリック待ちまでの残りテキストを待機なしで即座に表示する（ルビや装飾の境界で止まらないようにする）。 */
  private hurry = false;
  /** ページ先頭の字下げ直後に来る最初の可視文字を待っている状態かどうか。 */
  private atTextStart = true;
  /** 次のページのテキストをアニメーションなしで一括表示するフラグ（バックステップで戻ったページ用。1 ページ表示後にリセット）。 */
  instantPage = false;
  /** アセットパスの差し替えマップ（"種別/元パス" → 差し替え後パス）。 */
  private assetRemap: Map<string, string> | null = null;

  /** アセットの差し替えマップを設定する（例: "backgrounds/a.png" → "a_safe.png" のように種別フォルダ内のパスへ置換）。null で解除し、次回読み込みから適用される。 */
  setAssetRemap(map: Readonly<Record<string, string>> | null): void {
    this.assetRemap = map && Object.keys(map).length > 0 ? new Map(Object.entries(map)) : null;
  }
  /** 用語集のハイライト・出現通知・クリック処理の状態。 */
  private glossary: { pattern: RegExp; ids: Map<string, string>; link: Set<string>; shown(id: string): void; open(id: string, el: HTMLElement): void } | null = null;

  /** 効果音・BGM の字幕を表示するか（コンフィグの「効果音の字幕」設定からシステム画面が更新）。 */
  captions = false;
  /** 字幕テキスト解決関数（システム画面が ui.captions とサウンドルームの曲名から解決）。未設定時は @se 等の caption= パラメータのみ表示する。 */
  captionText?: (kind: "se" | "bgm" | "voice", file: string, caption: string | undefined) => string | null;
  private captionArea: HTMLDivElement | null = null;

  /** 音声字幕を画面右上へ一定時間表示する（スキップ中は表示しない）。 */
  private caption(kind: "se" | "bgm" | "voice", file: string, caption: string | undefined): void {
    if (!this.captions || this.skipping) return;
    const text = this.captionText ? this.captionText(kind, file, caption) : (caption ?? null);
    if (!text) return;
    if (!this.captionArea?.isConnected) {
      this.captionArea = document.createElement("div");
      this.captionArea.className = "lm-captions";
      this.captionArea.setAttribute("aria-live", "polite");
      this.message.after(this.captionArea);
    }
    const line = Object.assign(document.createElement("div"), { className: "lm-caption", textContent: text });
    this.captionArea.append(line);
    while (this.captionArea.children.length > 3) this.captionArea.firstElementChild?.remove();
    setTimeout(() => line.remove(), CAPTION_MS);
  }

  /** 描画コンテキストからシステム画面への操作インターフェース（RenderContext.system。システム画面の初期化後に設定される）。 */
  system: RenderSystem | null = null;
  /** アイテム選択 UI を開くコールバック（@item-select 用。システム画面が設定）。選択されたアイテムキー（キャンセル時は null）を返す。 */
  pickItem?: (title?: string) => Promise<string | null>;
  /** アイテム取得通知コールバック（@item-add の notify 用。システム画面側で通知を表示する）。 */
  onItemAdded?: (key: string) => void;

  setGlossary(g: { words: { word: string; id: string; link: boolean }[]; shown(id: string): void; open(id: string, el: HTMLElement): void } | null): void {
    const words = (g?.words ?? []).filter((w) => w.word !== "").sort((a, b) => b.word.length - a.word.length);
    if (!g || words.length === 0) {
      this.glossary = null;
      return;
    }
    const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    this.glossary = {
      pattern: new RegExp(words.map((w) => escape(w.word)).join("|"), "gu"),
      ids: new Map(words.map((w) => [w.word, w.id])),
      link: new Set(words.filter((w) => w.link).map((w) => w.word)),
      shown: g.shown,
      open: g.open,
    };
  }
  /**
   * 画面揺れの軽減モード（設定画面の「画面の揺れ」）。有効時は @quake、@chara-shake、および文字揺れ（{fx shake}）を無効化する。
   * ステージへの .lm-reduce-shake クラス付与により、表示済みの揺れ文字アニメーションも停止させる（style.css）。
   */
  private shakeReducedNow = false;
  get shakeReduced(): boolean {
    return this.shakeReducedNow;
  }
  set shakeReduced(on: boolean) {
    this.shakeReducedNow = on;
    this.stage.classList.toggle("lm-reduce-shake", on);
  }
  get reduceShake(): boolean {
    return this.shakeReducedNow;
  }
  /** 光の点滅の軽減モード（設定画面の「光の点滅」）。 */
  flashReduced = false;
  get reduceFlash(): boolean {
    return this.flashReduced;
  }
  /** スキップ中に 1 ページあたり待機する時間（ミリ秒。設定画面の「スキップの速さ」）。 */
  skipPageMs = 16;
  private clickResolver: (() => void) | null = null;
  private skippingNow = false;
  /** true の間は演出と文字送りを省略し、クリック待ちも即座に進める。スキップ開始時に keepOnSkip 以外の演出スコープを破棄する。 */
  get skipping(): boolean {
    return this.skippingNow;
  }
  set skipping(on: boolean) {
    const starting = on && !this.skippingNow;
    this.skippingNow = on;
    if (starting) this.disposeScopes(true);
    // クリック等でスキップ可能な待機（スキップ可能な @movie など）もスキップ開始時に終了させる
    if (starting) for (const end of [...this.skipRequests].reverse()) end();
  }

  /**
   * 開発用の高速スキップ中（?start=…&skip=N で指定ページまでジャンプ中）かどうか。システム画面が設定する。
   * 通常スキップでは省略しない演出（skip=false の @movie など）もこの間はスキップする。
   */
  devSkipping = false;

  /**
   * 自動テスト・撮影モード（lim playtest / lim shot 等で ?autoplay=1 またはランナーから有効化）で動作中かどうか。
   * true の場合、autoplay ハンドラを持つコマンド（入力待ち画面や動画）は UI を描画せず autoplay の戻り値で即座に進行する（Host.automated）。
   * 直接値を代入すると automateWhile で設定した条件関数は解除される。
   */
  get automated(): boolean {
    return this.automatedWhen ? this.automatedWhen() : this.automatedFlag;
  }
  set automated(on: boolean) {
    this.automatedFlag = on;
    this.automatedWhen = null;
  }
  private automatedFlag = false;
  private automatedWhen: (() => boolean) | null = null;

  /** when() が true を返す間だけ自動進行モードにする（lim shot で撮影対象箇所に到達するまで autoplay で進め、到達後に実画面を描画する用途）。 */
  automateWhile(when: () => boolean): void {
    this.automatedWhen = when;
  }

  /** 操作待ち画面（autoplay を持つコマンド、PresentEvent.interactive）の描画開始時刻（performance.now()）。非表示中は null。 */
  private interactiveSince: number | null = null;

  /** 操作待ち画面の連続表示時間（ミリ秒。lim shot が撮影タイミングの判定に使用）。非表示中は null。 */
  interactiveFor(): number | null {
    return this.interactiveSince === null ? null : performance.now() - this.interactiveSince;
  }

  /** 入力待ち画面から登録された選択候補スタック（RenderContext.offer、自動録画が参照）。 */
  private readonly offers = new OfferBoard();

  /** 入力待ち画面の選択候補を登録する（RenderContext.offer と同一）。戻り値の関数で登録解除する。 */
  offer(offer: InputOffer): () => void {
    return this.offers.add(offer);
  }

  /** 現在アクティブな選択候補を返す（lim shot --video の自動録画が参照。無ければ null）。 */
  offered(): OfferedInput | null {
    return this.offers.current();
  }

  /** 現在アクティブな選択候補（ID 一致時）の index 番目を選択する（自動録画から呼ばれる）。選択できなければ false。 */
  chooseOffered(id: number, index: number): boolean {
    return this.offers.choose(id, index);
  }

  /** 進行入力（クリック、決定キー、タップ、advance()）またはスキップ開始で終了させる待機コールバック群（LIFO 順）。 */
  private readonly skipRequests: (() => void)[] = [];

  /**
   * 進行入力（クリック、決定キー、タップ、advance()）またはスキップ開始時に呼ぶコールバックを登録する（スキップ可能な @movie 等の待機解除用）。
   * 文字送り中およびクリック待ち中は呼ばれない。待機完了時は戻り値の関数で登録解除すること。
   * 複数重なって登録された場合、単発の進行入力では最前面（最新）の 1 件のみ呼び出す。
   */
  onSkipRequest(end: () => void): () => void {
    this.skipRequests.push(end);
    return () => {
      const i = this.skipRequests.indexOf(end);
      if (i >= 0) this.skipRequests.splice(i, 1);
    };
  }

  // ---- カスタム演出用 API（RenderContext の scope / on / window / mask） ----

  /** フォント読み込み待機ヘルパー。 */
  readonly fonts: HostFonts = createHostFonts();
  /** システム画面のルートレイヤー（標準システム画面が設定）。未設定時は RenderContext.systemLayer が overlay にフォールバックする。 */
  systemLayer: HTMLElement | null = null;
  private readonly events = new RenderEvents();
  private readonly scopes = new Set<RenderScope>();
  /** 直前ページの話者（speaker イベントを変化時のみ発火するため保持。未表示の初期状態は undefined）。 */
  private lastSpeaker: string | null | undefined = undefined;
  /** 直前に通知した立ち絵状態のシリアライズ文字列（sprites イベントを変化時のみ発火するため保持）。 */
  private lastSprites = "{}";
  /** メッセージウィンドウの一時非表示リクエスト（RenderContext.window）の保持カウント。 */
  private windowHolds = 0;
  /**
   * メッセージウィンドウ内の既存テキストが破棄待ちかどうか（hide-window でウィンドウを隠した状態。ランタイム側でも NVL 段落がクリア済み）。
   * 次の本文表示または @window show でウィンドウを再表示する直前に DOM から消去する。
   */
  private staleText = false;

  /** 通知 UI のカスタムレンダラ（WebPlugin.screens.toast から設定）。 */
  noticeLook: ((api: ToastApi) => HTMLElement) | undefined = undefined;
  /**
   * ゲーム本編 UI コンポーネントのカスタムレンダラ（WebPlugin.screens の choice / name / dialog。重複時は後勝ち）。
   * 名前欄（name）は初回表示時に 1 度だけ生成されるため、本文表示開始前に設定する。
   */
  screens: Readonly<Pick<StandardScreens, "choice" | "name" | "dialog">> = {};
  /** スタック型の通知マネージャ（RenderContext.notify / @notify）。 */
  readonly notices = new Notices({
    layer: () => this.overlay,
    skipping: () => this.skipping,
    covered: () => this.uiCovered,
    onCoverChange: (l) => this.onUiCoverChange(l),
    playSe: (file) => void this.audio.playSe("lm-notice", file, 100, false, 0),
    look: () => this.noticeLook,
  });

  /** 描画イベントを発火する（システム画面からロード完了や画面クローズを通知する際にも使用）。 */
  emitRender(event: RenderEvent): void {
    this.events.emit(event);
  }

  /** 演出クリーンアップ用の EffectScope を生成する。 */
  private createScope(options: EffectScopeOptions = {}): EffectScope {
    const scope = new RenderScope(
      {
        effectTime: (ms) => this.effectTime(ms),
        onFastForward: (f) => this.onFastForward(f),
      },
      options,
      (s) => this.scopes.delete(s),
    );
    this.scopes.add(scope);
    return scope;
  }

  /** 登録済みの演出スコープを破棄する（skip=true のスキップ開始時は keepOnSkip 指定スコープを残す）。 */
  private disposeScopes(skip: boolean): void {
    for (const scope of [...this.scopes]) if (!skip || !scope.options.keepOnSkip) scope.dispose();
  }

  /** 立ち絵の状態が変化していれば sprites イベントを発火する。 */
  private noticeSprites(stage: StageState): void {
    const key = JSON.stringify(stage.sprites ?? {});
    if (key === this.lastSprites) return;
    this.lastSprites = key;
    this.events.emit({ type: "sprites", sprites: stage.sprites, stage });
  }

  /** メッセージウィンドウの一時非表示カウントを 1 増やす。戻り値の解除関数は複数回呼んでも安全（べき等）。 */
  private holdWindow(): () => void {
    this.windowHolds++;
    this.message.classList.add("lm-window-held");
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.windowHolds = Math.max(0, this.windowHolds - 1);
      if (this.windowHolds === 0) this.message.classList.remove("lm-window-held");
    };
  }

  /** ビューポート上のクライアント座標をステージ論理座標に変換する。 */
  toStage(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.stage.getBoundingClientRect();
    const sx = r.width > 0 ? this.screen.width / r.width : 1;
    const sy = r.height > 0 ? this.screen.height / r.height : 1;
    return { x: (clientX - r.left) * sx, y: (clientY - r.top) * sy };
  }
  /** クリック待ち状態かどうか（スクリーンショット撮影や自動テストが画面の静止判定に利用）。 */
  waiting = false;
  /**
   * キーボード操作（Enter / Space で進行、Ctrl 押下中スキップ）を DomHost 自身が処理するか。
   * システム画面側でキーバインドを一元管理する（advance() と skipping を制御する）場合は false にする。
   */
  keyboard = true;
  /** オートモード有効時、クリック待ちを autoWait ミリ秒後に自動進行させる（システム画面を使わない単体ホスト動作時の既定処理）。 */
  auto = false;
  autoWait = 1500;
  /** false の間はキーボード・マウスのショートカット（Ctrl スキップやセーブ／ロードキー等）を無効化する（@shortcuts off）。 */
  shortcuts = true;
  /** シナリオからシステム画面への要求ハンドラ（システム画面の request を接続）。処理した場合は true を返す。 */
  systemRequest: ((req: SystemRequest) => boolean | Promise<boolean>) | null = null;
  /** 次のページへ進んだ際に再生中のボイスを停止するか（設定画面から変更可能。false なら次のボイス再生まで継続）。 */
  voiceStopOnPage = true;
  /** 現在ページの話者名（地の文は null）。インライン @voice の話者別音量計算などに使用する。 */
  private speaker: string | null = null;
  /** 本文テキストの挿入先要素。通常はメッセージウィンドウのテキスト領域、NVL 時は現在ページの段落要素、チャット時は吹き出し要素。 */
  private textTarget: HTMLElement;

  constructor(private readonly options: DomHostOptions) {
    // アセット差し替え設定（表現フィルタ等の setAssetRemap）を全アセット URL 解決に適用する
    const asset = options.asset;
    options.asset = (kind, path) => asset(kind, this.assetRemap?.get(`${kind}/${path}`) ?? path);
    const audioLoop = options.audioLoop;
    this.audio = new AudioPlayer((kind, file) => options.asset(kind, file), audioLoop ? (kind, file) => audioLoop(kind, this.assetRemap?.get(`${kind}/${file}`) ?? file) : undefined);
    // ヘッドレス UI コンポーネント（ui-parts.ts）の操作効果音を接続する
    setUiSound((file) => void this.audio.playSe("lm-ui", file, 100, false, 0));
    const div = (cls: string, parent: HTMLElement) => {
      const el = document.createElement("div");
      el.className = cls;
      parent.append(el);
      return el;
    };
    this.stage = div("stage", options.root);
    this.screen = options.screen ?? DEFAULT_SCREEN;
    this.applyScreen();
    this.quake = div("layer lm-scene-frame", this.stage);
    this.camera = div("camera", this.quake);
    this.background = div("layer background", this.camera);
    this.sprites = div("layer sprites", this.camera);
    this.images = div("layer images", this.camera);
    this.atmosphere = div("layer lm-atmosphere", this.quake);
    this.atmosphere.setAttribute("aria-hidden", "true");
    this.fx = div("layer fx", this.stage);
    this.message = div("message", this.stage);
    div("message-frame", this.message);
    this.faceEl = Object.assign(document.createElement("img"), { className: "face", alt: "", draggable: false });
    this.message.append(this.faceEl);
    this.nameEl = div("name", this.message);
    this.textEl = div("text", this.message);
    // 常駐 HUD と維持カットインはメッセージウィンドウより前面、暗転マスクより背面に配置する
    this.hud = div("layer hud", this.stage);
    // 暗転マスク（@mask）はメッセージウィンドウも覆う（TyranoScript の [mask] と同様）。選択肢とオーバーレイはその前面に配置する
    this.mask = div("layer mask", this.stage);
    this.choices = div("layer choices", this.stage);
    this.overlay = div("layer overlay", this.stage);
    this.textTarget = this.textEl;
    this.pointer = new UiPointer({ stage: this.stage, asset: (kind, path) => this.options.asset(kind, path), playSe: (file) => this.audio.playBlip(file, 100) });

    this.textEl.addEventListener("click", this.termClick);
    this.options.extensions?.text?.install?.(this.context);
    this.fit();
    window.addEventListener("resize", () => this.fit());
    // 画面回転時は safe-area-inset の確定が resize イベントより遅れる場合があるため遅延再計算を行う
    window.addEventListener("orientationchange", () => setTimeout(() => this.fit(), 250));
    this.stage.addEventListener("click", () => this.input());
    window.addEventListener("keydown", (e) => {
      if (!this.keyboard) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this.input();
      }
      if (e.key === "Control" && this.shortcuts) {
        this.skipping = true;
        this.input();
      }
    });
    window.addEventListener("keyup", (e) => {
      if (this.keyboard && e.key === "Control") this.skipping = false;
    });
  }

  /** 本文中の用語リンク（用語集）クリック時はページ送りせず用語解説を開く。 */
  private readonly termClick = (e: Event): void => {
    const term = (e.target as Element | null)?.closest?.<HTMLElement>(".lm-term");
    if (!term?.dataset.term || !this.glossary) return;
    e.stopPropagation();
    this.glossary.open(term.dataset.term, term);
  };

  /**
   * ステージ要素にプロジェクトの画面解像度を適用する。既定解像度（1280×720）ではインライン指定を省略し style.css の既定値を使う。
   * 縦長画面では .lm-portrait クラスで system/portrait.css のレイアウトを適用し、基準解像度と異なる場合は --lm-ui-scale で文字と UI 枠をスケーリングする。
   */
  private applyScreen(size: Size = this.screen): void {
    const { width, height } = size;
    const style = this.stage.style;
    this.stage.classList.toggle("lm-portrait", isPortrait(size));
    this.stage.classList.toggle("lm-ui-scaled", uiScale(size) !== 1);
    if (width === DEFAULT_SCREEN.width && height === DEFAULT_SCREEN.height) {
      for (const key of ["--stage-w", "--stage-h", "--lm-stage-aspect", "--lm-ui-scale"]) style.removeProperty(key);
      return;
    }
    style.setProperty("--stage-w", `${width}px`);
    style.setProperty("--stage-h", `${height}px`);
    style.setProperty("--lm-stage-aspect", screenAspect(size));
    style.setProperty("--lm-ui-scale", String(uiScale(size)));
  }

  /**
   * ステージをビューポート内に収めるスケールと配置を計算する。モバイル端末ではセーフエリア（ノッチ・ホームインジケータ内側）に収め、
   * OS の画面端スワイプ操作とゲーム内ボタンが干渉しないようにする。
   */
  private fit(): void {
    const safe = safeArea();
    const width = window.innerWidth - safe.left - safe.right;
    const height = window.innerHeight - safe.top - safe.bottom;
    const reader = this.ui?.screen?.portraitReader === true && !isPortrait(this.screen) && height > width;
    const size = reader ? { width: this.screen.width, height: Math.round(this.screen.width * 16 / 9) } : this.screen;
    const changed = this.stage.classList.contains("lm-portrait-reader") !== reader;
    if (changed) {
      this.stage.classList.toggle("lm-portrait-reader", reader);
      this.stage.style.setProperty("--lm-scene-height", `${this.screen.height}px`);
      this.applyScreen(size);
    }
    const scale = Math.min(width / size.width, height / size.height);
    // ステージ左上座標をデバイスの物理ピクセル境界にスナップする（サブピクセル配置による高 DPI 環境での文字・画像の滲みを防ぐ）
    const dpr = window.devicePixelRatio || 1;
    const snap = (v: number) => Math.round(v * dpr) / dpr;
    const left = snap(safe.left + (width - size.width * scale) / 2);
    const top = snap(safe.top + (height - size.height * scale) / 2);
    // .stage は left: 50%; top: 50% の中央基準でスケールされるため（style.css）、スケール後の左上が (left, top) に一致するよう translate を逆算する
    const tx = left - window.innerWidth / 2 - (size.width * (1 - scale)) / 2;
    const ty = top - window.innerHeight / 2 - (size.height * (1 - scale)) / 2;
    this.stage.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    // UI 基準座標系の 1px が実画面上で何 CSS px になるかを記録する（タッチ端末での最小タップサイズ・文字サイズ補正 --lm-touch 用）
    this.stage.style.setProperty("--lm-ui-fit", String(scale * uiScale(size)));
    // タッチ主体端末（または Studio のモバイルエミュレーション中）および縦長プロジェクトでは UI テキストとタップ領域を拡大する
    const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    this.stage.classList.toggle("lm-touch", coarse || document.documentElement.classList.contains("lm-emulate-touch") || isPortrait(size));
    if (changed) this.placeBalloon();
    this.watchPixelRatio(dpr);
  }

  /** devicePixelRatio の変化を監視して再フィットする（外部ディスプレイ間でのウィンドウ移動時は resize が発火しない場合があるため）。 */
  private watchPixelRatio(dpr: number): void {
    if (this.pixelRatioWatched === dpr || typeof matchMedia === "undefined") return;
    this.pixelRatioWatched = dpr;
    matchMedia(`(resolution: ${dpr}dppx)`).addEventListener("change", () => this.fit(), { once: true });
  }

  private pixelRatioWatched = 0;

  /**
   * 進行入力（クリック / Enter / Space）。文字送り中なら次のクリック待ちまで即時表示し、クリック待ち中なら次へ進める。
   * いずれでもなければスキップ可能な待機（onSkipRequest: スキップ可の @movie 等）を終了し、それも無ければ実行中の演出を早送り（fastForward）する。
   */
  private input(): void {
    if (this.revealing.size > 0) {
      this.hurry = true;
      for (const finish of [...this.revealing]) finish();
      return;
    }
    const resolve = this.clickResolver;
    this.clickResolver = null;
    if (resolve) return resolve();
    const skip = this.skipRequests.at(-1);
    if (skip) skip();
    else this.fastForward();
  }

  // ---- 演出の早送り（fast-forward） ----

  /**
   * 現在描画中のコマンド集合。skip は早送り可能な演出コマンドなら true、skip=false 指定コマンドなら false、
   * 非演出コマンド（入力待ち画面など）は undefined（ランタイムがコマンド仕様に基づき PresentEvent.skip で渡す）。
   */
  private readonly inFlight = new Set<{ skip: boolean | undefined }>();
  /** 早送り適用済みのコマンド集合。そのコマンドの描画が完了するまで、後続ステップ（2 段階トランジションの後半など）も即座に最終状態へ進める。 */
  private readonly rushing = new Set<{ skip: boolean | undefined }>();
  private rushFrame = 0;
  /** skip=false のコマンドが開始したアニメーション集合（後続の早送り操作でも強制完了させない）。 */
  private readonly heldAnimations = new WeakSet<Animation>();
  /** 早送り時に完了させるカスタムハンドラ集合（@wait やルール／色調遷移など Element.animate 以外の演出用。held=true は skip=false コマンド由来）。 */
  private readonly fastForwards = new Set<{ finish(): void; held: boolean }>();

  /** クリックによる演出早送りが有効か（ui.input.skipEffects、既定は true）。 */
  private get effectsSkippable(): boolean {
    return this.ui?.input?.skipEffects !== false;
  }

  /** skip=false のコマンドを描画中か（描画中はクリックによる早送りを抑止する）。 */
  private get effectsHeld(): boolean {
    return [...this.inFlight].some((f) => f.skip === false);
  }

  /** 早送り対象レイヤー内で実行中の Web Animations を列挙する（選択肢の制限時間バーを進めないよう、システム画面と選択肢レイヤーは除外）。 */
  private runningAnimations(): Animation[] {
    return [this.quake, this.fx, this.message, this.hud, this.mask, this.overlay].flatMap((el) => (typeof el.getAnimations === "function" ? el.getAnimations({ subtree: true }) : []));
  }

  /**
   * 現在実行中の時間経過を伴う演出（背景・立ち絵トランジション、カメラ、画面揺れ、暗転、@wait、カスタム演出など）を最終状態まで早送りする。
   * 時間パラメータを持つ待機中の演出コマンド描画中のみ機能し、そのコマンドが完了するまで後続のアニメーションも即座に完了させる。
   * 無限ループアニメーション、skip=false のコマンド、選択肢表示中は早送りせず、音声も停止しない。早送りした場合は true を返す。
   */
  fastForward(): boolean {
    if (!this.effectsSkippable || this.effectsHeld || this.choosing) return false;
    const effects = [...this.inFlight].filter((f) => f.skip === true);
    if (effects.length === 0) return false;
    for (const f of effects) this.rushing.add(f);
    this.finishRunning();
    if (this.rushFrame === 0) {
      const step = () => {
        this.rushFrame = 0;
        if (this.rushing.size === 0) return;
        this.finishRunning();
        this.rushFrame = requestAnimationFrame(step);
      };
      this.rushFrame = requestAnimationFrame(step);
    }
    return true;
  }

  /** 実行中の有限アニメーション（skip=false 由来を除く）を最終状態にし、登録済みの早送りコールバックを実行する。 */
  private finishRunning(): void {
    for (const animation of this.runningAnimations()) {
      if (this.heldAnimations.has(animation) || animation.playState !== "running") continue;
      const end = animation.effect?.getComputedTiming().endTime;
      if (typeof end !== "number" || !Number.isFinite(end)) continue;
      try {
        animation.finish();
      } catch {
        // 無限反復アニメーション等で finish() が例外を投げた場合は無視する
      }
    }
    for (const entry of [...this.fastForwards]) {
      if (entry.held) continue;
      this.fastForwards.delete(entry);
      entry.finish();
    }
  }

  /** 早送り時に実行するコールバックを登録する（RenderContext.onFastForward）。skip=false コマンドの描画中に登録されたものは早送り対象外とする。 */
  onFastForward(finish: () => void): () => void {
    return this.fastForwardHook()(finish);
  }

  /**
   * 早送りコールバックの登録関数を生成する。skip=false 判定を生成時点で固定することで、
   * アセット読み込み完了後に非同期でアニメーションを開始する演出でも元のコマンドの skip 属性を正しく引き継ぐ。
   */
  private fastForwardHook(): (finish: () => void) => () => void {
    const held = this.effectsHeld;
    return (finish) => {
      const entry = { finish, held };
      this.fastForwards.add(entry);
      return () => void this.fastForwards.delete(entry);
    };
  }

  /** 実行する演出時間を算出する（RenderContext.time）。スキップ中および早送り適用中のコマンド描画時は 0 を返す。 */
  private effectTime(ms: number): number {
    return this.skipping || this.rushing.size > 0 ? 0 : ms;
  }

  /** 演出用の待機 Promise を返す（RenderContext.delay）。スキップ中は即座に解決し、早送り操作でも完了する。 */
  delay(ms: number): Promise<void> {
    if (this.effectTime(ms) <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        off();
        resolve();
      };
      const timer = setTimeout(done, ms);
      const off = this.onFastForward(done);
    });
  }

  /** コマンドイベントを描画する。skip=false の場合は描画中の早送りを抑止し、開始されたアニメーションを後続の早送り対象から保護する。 */
  private async presentCommand(event: Extract<PresentEvent, { type: "command" }>): Promise<Value | void> {
    const flight = { skip: event.skip };
    const before = event.skip === false ? new Set(this.runningAnimations()) : null;
    this.inFlight.add(flight);
    const interactive = event.interactive === true;
    if (interactive) this.interactiveSince = performance.now();
    try {
      return await this.command(event.name, event.args, event.wait, event.stage);
    } finally {
      if (interactive) this.interactiveSince = null;
      this.inFlight.delete(flight);
      this.rushing.delete(flight);
      if (before) for (const animation of this.runningAnimations()) if (!before.has(animation)) this.heldAnimations.add(animation);
    }
  }

  // ---- スクリーンショット撮影の待機制御 ----

  private shotHolds = 0;

  /**
   * 自動スクリーンショット撮影（ビルド検証や lim shot）を、返された解除関数が呼ばれるまで待機させる。
   * タイトル画面の長いフェードインなど、撮影可能タイミングをプロジェクト側で明示したい場合に使用する。
   */
  holdShot(): () => void {
    this.shotHolds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.shotHolds--;
    };
  }

  /** スクリーンショット撮影が可能か（holdShot による待機保持がない状態）。 */
  get shotReady(): boolean {
    return this.shotHolds === 0;
  }

  /** 外部から進行入力を 1 回トリガーする（オート進行やマウスホイール送りなど、ステージクリック以外の進行用）。 */
  advance(): void {
    this.input();
  }

  /** 本文テキストを消去する（NVL 時は蓄積した全段落も消去）。 */
  private clearText(): void {
    this.textEl.replaceChildren();
    // 通常のメッセージ枠はスクロールしないため、毎ページの scrollTop 代入による同期レイアウト強制を避ける。
    // カスタム CSS でスクロール可能にしている場合のみ先頭へ戻す。
    const overflow = getComputedStyle(this.textEl).overflowY;
    if (overflow !== "visible" && overflow !== "clip") this.textEl.scrollTop = 0;
    this.textTarget = this.textEl;
  }

  /** 次の本文表示までメッセージウィンドウを非表示にし、現在の本文を破棄予約する（hide-window 用。非表示中に消去するため消える瞬間が見えない）。 */
  private hideUntilText(): void {
    this.setMessageSuppressed(true);
    this.staleText = true;
  }

  private readonly messageVisibilityListeners = new Set<() => void>();

  /** 暗転や背景切り替えに伴い、次の本文表示までメッセージウィンドウを一時非表示にしているか。 */
  get messageSuppressed(): boolean {
    return this.message.classList.contains("bg-hidden");
  }

  onMessageVisibilityChange(listener: () => void): () => void {
    this.messageVisibilityListeners.add(listener);
    return () => this.messageVisibilityListeners.delete(listener);
  }

  private setMessageSuppressed(hidden: boolean): void {
    if (this.messageSuppressed === hidden) return;
    this.message.classList.toggle("bg-hidden", hidden);
    for (const listener of this.messageVisibilityListeners) listener();
  }

  /** メッセージウィンドウの表示状態（@window）を反映し、変化時にリスナーへ通知する（ui.menuBar.hideWithWindow によるメニューバー連動用）。 */
  private setMessageVisible(shown: boolean): void {
    if (this.message.classList.contains("visible") === shown) return;
    this.message.classList.toggle("visible", shown);
    for (const listener of this.messageVisibilityListeners) listener();
  }

  /** 破棄予約された古い本文（hide-window 時の残存テキスト）をウィンドウ再表示前に消去する。 */
  private dropStaleText(): void {
    if (!this.staleText) return;
    this.staleText = false;
    this.setName("");
    this.clearText();
  }

  /**
   * 枠内スクロール有効時（ui.message.scroll）および縦書き NVL 時に、文字送りに合わせてスクロール位置を追従させる（全文表示・スキップ時は末尾までスクロール）。
   */
  private follow(units: HTMLElement[], perChar: number): void {
    const list = this.message.classList;
    // スクロール追従の対象は枠内スクロール設定時と縦書き NVL（右から左へ進むため左端はみ出し時に左へスクロール）のみ
    if (!(list.contains("scroll") || (list.contains("nvl") && list.contains("vertical"))) || units.length === 0) return;
    const text = this.textEl;
    const start = performance.now();
    const last = units.at(-1)!;
    const step = () => {
      const done = perChar <= 0 || last.classList.contains("shown");
      const u = done ? last : units[Math.min(units.length - 1, Math.floor((performance.now() - start) / perChar))]!;
      if (this.message.classList.contains("vertical")) {
        // 縦書きは行が左方向へ進むため、表示文字が枠の左端を超えたら左へスクロールする（ステージの CSS スケール分を補正して計算）
        const box = text.getBoundingClientRect();
        const over = box.left - u.getBoundingClientRect().left;
        if (over > 0) text.scrollLeft -= over / (box.width / (text.offsetWidth || 1));
      } else {
        const bottom = u.offsetTop + u.offsetHeight;
        if (bottom > text.scrollTop + text.clientHeight) text.scrollTop = bottom - text.clientHeight;
      }
      if (!done && last.isConnected) requestAnimationFrame(step);
    };
    step();
  }

  /**
   * NVL モード（画面全体への段落追記）と通常メッセージウィンドウを切り替える。切り替え時に表示中の本文はクリアされる。
   * style に ui.nvlStyles のキーが指定されていれば対応する CSS 変数を適用する（指定項目のみ ui.nvl を上書き）。
   */
  private setNvl(on: boolean, style?: string): void {
    this.message.classList.toggle("nvl", on);
    this.stage.classList.toggle("nvl-mode", on);
    this.applyNvlLook(on ? style : undefined);
    this.setName("");
    this.clearText();
  }

  /** 名前付き NVL スタイル（ui.nvlStyles）をメッセージ枠に適用する（未指定または未定義キーの場合は ui.nvl の既定スタイルに戻す）。 */
  private applyNvlLook(style: string | undefined): void {
    const look = style ? this.ui?.nvlStyles?.[style] : undefined;
    applyNvlStyle(this.message, look, (path) => this.options.asset("images", path));
    if (look && style) this.message.dataset.nvlStyle = style;
    else delete this.message.dataset.nvlStyle;
  }

  /** 縦書き・横書きを切り替える（@vertical 未指定時は ui.message.vertical に従う）。変化時のみ本文をクリアする。 */
  private setVertical(stage: StageState | null): void {
    const on = stage?.vertical ?? this.ui?.message?.vertical === true;
    if (this.message.classList.contains("vertical") === on) return;
    this.message.classList.toggle("vertical", on);
    this.clearText();
  }

  /**
   * 現在ページの話者ボイスを再生する（スキップ中は再生せず既存ボイスを停止）。caption は字幕テキスト（@voice の caption）。
   * o.who は話者名（省略時は現在ページの話者）、o.channel は同時再生用チャンネル番号、o.filter は音声フィルタ。
   */
  playVoice(folder: string, file: string, volume: number, caption?: string, o: { channel?: number; who?: string; filter?: unknown } = {}): void {
    if (this.skipping) {
      this.audio.stopVoice(0);
      return;
    }
    const filter = soundFilter(o.filter);
    void this.audio.playVoice(folder === "se" ? "se" : "voice", file, volume, o.who ?? this.speaker, { ...(o.channel !== undefined ? { channel: o.channel } : {}), ...(filter ? { filter } : {}) });
    if (caption) this.caption("voice", file, caption);
  }

  /** ページに紐づくボイス（同時再生の also を含む）を再生する。speaker はそのページの話者（バックログからの再再生時にも使用）。 */
  playVoiceCue(cue: VoiceCue, speaker: string | null): void {
    const play = (c: VoiceCue, who: string | null) => {
      const filter = soundFilter(c.filter);
      void this.audio.playVoice(c.folder === "se" ? "se" : "voice", c.file, c.volume, c.who ?? who, { ...(c.channel !== undefined ? { channel: c.channel } : {}), ...(filter ? { filter } : {}) });
    };
    this.audio.stopVoice(0);
    play(cue, speaker);
    for (const c of cue.also ?? []) play(c, null);
  }

  /** 同一ページで同時発話している副話者リスト（VoiceCue.also の who）。リップシンク（口パク）と立ち絵フォーカス強調に使用する。 */
  private coSpeakers: string[] = [];

  /** 1 文字あたりの既定の表示間隔（ミリ秒、設定画面の文字速度）を更新する。 */
  setDefaultTextSpeed(ms: number): void {
    this.options.defaultPerChar = ms;
  }

  // ---- Host インターフェース実装 ----

  loadSource(file: string): Promise<string> {
    return this.options.loadSource(file);
  }

  loadData(name: string): Promise<unknown> {
    return this.options.loadData ? this.options.loadData(name) : Promise.resolve(undefined);
  }

  onDiagnostic(d: Diagnostic): void {
    this.options.onDiagnostic?.(d);
  }

  /** 実効 UI 設定（liminalia.json の ui に現在の表示言語の ui.languages オーバーライドをマージしたもの）。setUi / setUiLanguage で更新される。 */
  private ui: UiConfig | undefined;
  /** 言語別オーバーライド適用前のベース UI 設定（liminalia.json の ui）。 */
  private baseUi: UiConfig | undefined;
  /** 現在適用中の UI オーバーライド言語コード（ui.languages のキー）。 */
  private uiLanguage = "";
  /** アニメーションカーソルおよびタップエフェクト管理（ui.cursor.animated / ui.tap）。 */
  private readonly pointer: UiPointer;

  /** ゲーム UI 設定を適用する（開発中の liminalia.json ホットリロード時にも呼ばれる）。現在言語の ui.languages をマージして反映する。 */
  private audioMix: string | undefined;

  setUi(base: UiConfig | undefined): void {
    this.baseUi = base;
    const ui = uiForLanguage(base, this.uiLanguage);
    this.ui = ui;
    this.fit();
    this.setVertical(this.stageNow);
    this.syncDialogue();
    this.message.classList.toggle("has-frame-image", !!(this.stageNow?.windowImage || ui?.message?.image));
    applyUiStyle({ stage: this.stage, lazyFonts: this.options.studio === true && new URLSearchParams(location.search).get("lan") === "1", screen: this.screen, message: this.message, name: this.nameEl, asset: (kind, path) => this.options.asset(kind, path) }, ui);
    // NVL 表示中は名前付き NVL スタイルも新しい設定で再適用する（開発中の ui.nvlStyles 編集への追従）
    if (this.stageNow?.nvl) this.applyNvlLook(this.stageNow.nvlStyle);
    this.pointer.set(ui);
    // 動画音声の出力先バスを設定（ui.sound.movie、既定は BGM バス）
    const movie = ui?.sound?.movie;
    this.audio.setMediaBus(movie === "se" ? "sound" : movie === "voice" ? "voice" : movie === "none" ? "none" : "bgm");
    // 長尺 BGM のストリーミング再生設定（ui.sound.streamBgm、既定は有効）
    this.audio.setStreaming(ui?.sound?.streamBgm !== false);
    if (this.audioMix) this.audio.setMix(ui?.sound?.mixes?.[this.audioMix]);
    // システム画面の操作効果音設定（ui.sound.ui）
    setUiSounds(ui?.sound?.ui);
    for (const img of this.background.querySelectorAll<HTMLElement>("img[data-bg]")) {
      this.focusBackground(img);
      img.style.filter = backgroundGrade(this.effectiveBackgroundGrade(img.dataset.grade, this.stageNow), ui);
    }
    // 空気感プリセット（ui.atmosphere）および色調設定（ui.tones / ui.backgroundTones）の変更を即時反映する
    void this.applyAtmosphere(this.stageNow, 0, false);
    if (this.stageNow) void this.applyTones(this.stageNow, 0);
    void this.updateFace();
    // 話者フォーカス強調（ui.chara）を再適用
    this.applyFocus(false);
  }

  /** 台詞外側の括弧・引用符を除去するか（現在言語の ui.languages マージ後の ui.text.quotes === "strip"）。 */
  get stripsQuotes(): boolean {
    return this.ui?.text?.quotes === "strip";
  }

  /** 表示言語を切り替える（ui.languages の該当言語のフォントや文字サイズ設定を再マージ）。同一言語なら何もしない。 */
  setUiLanguage(language: string): void {
    if (language === this.uiLanguage) return;
    this.uiLanguage = language;
    if (this.baseUi?.languages) this.setUi(this.baseUi);
  }

  /** カスタム対話ビュー（DialogueView）を返す。ui.chat.dialogue が有効かつ一時無効化状態（@nvl on 等）でない場合のみ返す。 */
  private get dialogue(): DialogueView | null {
    const view = this.options.extensions?.dialogue;
    return view && this.ui?.chat?.dialogue === true && this.stageNow && chatDialogueActive(this.stageNow) ? view : null;
  }

  /** ステージの対話モードクラスを更新する（CSS 側で通常メッセージ枠とチャット画面の表示切り替えに使用）。 */
  private syncDialogue(): void {
    this.stage.classList.toggle("lm-chat-dialogue", this.dialogue !== null);
  }

  /** DialogueView.page() の非同期完了待ち中に restore() が走った際、古いページの処理を破棄するための世代トークン。 */
  private dialogueToken = 0;
  /** ステージ復元の世代番号。restore() のたびにインクリメントし、復元前に開始された非同期演出の後続処理を無効化する。 */
  private stageEpoch = 0;
  /** 背景切り替えの世代トークン。新規の背景切り替えや restore() が始まったら古い画像読み込み完了後の処理を破棄する。 */
  private bgToken = 0;
  /** 暗転マスクの世代トークン。新規のマスク操作や restore() が始まったら古いマスク演出の完了後処理を破棄する。 */
  private maskToken = 0;
  /** 現在ページの本文を DialogueView 側へ出力中かどうか。 */
  private inDialogue = false;
  /** チャット吹き出しに出力する台詞から外側の鉤括弧を除去する関数（吹き出し台詞ページの間のみ保持）。 */
  private unquote: ((text: string) => string) | null = null;

  /** 本文表示前の待機（クリックでスキップ可能、スキップモード中は即時解決）。 */
  pause(ms: number): Promise<void> {
    if (this.skipping || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.revealing.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.revealing.add(finish);
    });
  }

  /** 既読本文パーツ配列（NVL 段落と同形式）をアニメーションなしで要素へ書き出す（ロード時の吹き出し復元等）。quoted=true なら外側の鉤括弧を除去する。 */
  writeParts(el: HTMLElement, parts: readonly NvlPart[], quoted = false): void {
    const target = this.textTarget;
    const hurry = this.hurry;
    const unquote = this.unquote;
    this.textTarget = el;
    this.hurry = true;
    this.unquote = quoted ? chatQuoteStripper() : null;
    for (const part of parts) {
      if ("br" in part) el.append(document.createElement("br"));
      else void this.appendText(part.text, part.ruby, part.style);
    }
    this.hurry = hurry;
    this.unquote = unquote;
    this.textTarget = target;
    el.addEventListener("click", this.termClick);
  }

  /**
   * 各ページの本文がメッセージウィンドウ内に収まるかを計測する（Studio の「あふれるページ」チェック用。開発サーバーの ?studio=1 時のみ呼ばれる）。
   * 現在のメッセージウィンドウを非表示クローンして同位置に配置し、文字送りなしで各ページを描画してテキスト領域の溢れ
   * （固定高でのスクロール発生、または可変高での空状態からの枠伸長）を判定する。lines は概算行数、fits は空枠に収まる概算行数。
   */
  measurePages(pages: readonly { speaker: string | null; label?: string; parts: readonly NvlPart[] }[]): { overflow: boolean; lines: number; fits: number }[] {
    const probe = this.message.cloneNode(true) as HTMLElement;
    probe.classList.add("visible");
    probe.classList.remove("bg-hidden", "nvl");
    probe.setAttribute("aria-hidden", "true");
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    probe.style.transition = "none";
    this.message.after(probe);
    const text = probe.querySelector<HTMLElement>(".text")!;
    const name = probe.querySelector<HTMLElement>(".name");
    text.replaceChildren();
    if (name) name.textContent = "";
    const empty = probe.offsetHeight;
    const lineHeight = parseFloat(getComputedStyle(text).lineHeight) || parseFloat(getComputedStyle(text).fontSize) * 1.75 || 1;
    // 空ウィンドウにおけるテキスト領域上端からウィンドウ内寸下端（下パディング除く）までの有効高。ステージ縮小の影響を受けない変換前サイズで計測する
    const room = probe.clientHeight - parseFloat(getComputedStyle(probe).paddingBottom) - (text.offsetParent === probe ? text.offsetTop : 0);
    const out = pages.map((page) => {
      text.replaceChildren();
      if (name) name.textContent = page.label ?? page.speaker ?? "";
      this.writeParts(text, page.parts.filter((p) => !("text" in p) || !p.style.image));
      // テキスト領域内のスクロール発生、可変枠の伸長、または有効高超過のいずれかで溢れと判定する
      const overflow = text.scrollHeight > text.clientHeight + 2 || probe.offsetHeight > empty + 2 || text.scrollHeight > room + 2;
      return { overflow, lines: Math.max(1, Math.round(text.scrollHeight / lineHeight)), fits: Math.max(1, Math.floor(room / lineHeight)) };
    });
    probe.remove();
    return out;
  }

  /** 本文およびクリック待ちグリフの挿入先要素を一時的に切り替える（@chat の吹き出し用。クリアや復元時に通常枠へ戻る）。 */
  setTextTarget(el: HTMLElement): void {
    this.textTarget = el;
  }

  /** 現在ページを既読文字色（ui.text.readColor）で表示するかを設定する（システム画面がページごとに更新）。 */
  setPageRead(read: boolean): void {
    this.message.classList.toggle("is-read", read);
  }

  async waitClick(signal: AbortSignal): Promise<void> {
    this.finishPreviewText();
    this.hurry = false;
    if (this.skipping) return new Promise((r) => setTimeout(r, this.devSkipping ? 16 : this.skipPageMs));
    const kept = this.previewGlyph?.parentNode === this.textTarget ? this.previewGlyph : null;
    this.previewGlyph = null;
    const glyph = kept ?? this.options.extensions?.text?.glyph?.() ?? uiGlyph(this.ui, (kind, path) => this.options.asset(kind, path)) ?? document.createElement("span");
    if (!glyph.className) {
      glyph.className = "glyph";
      glyph.textContent = "▼";
      glyph.dataset.defaultGlyph = "";
      if (!(typeof __LIMINALIA_EXPORT__ !== "undefined" && __LIMINALIA_EXPORT__)
        && this.options.studio && window.parent !== window && !this.options.extensions?.text?.glyph) glyph.dataset.studioDefault = "";
    }
    if (!kept) this.textTarget.append(glyph);
    if (this.message.classList.contains("scroll")) glyph.scrollIntoView({ block: "nearest" });
    if (this.inDialogue) this.options.extensions?.dialogue?.follow(this.context);
    this.waiting = true;
    // ランタイムの AbortSignal は 1 セッション中使い回されるため、待機完了時にリスナーを必ず解除してリークを防ぐ
    let onAbort = (): void => undefined;
    let currentResolve: (() => void) | null = null;
    await new Promise<void>((resolve) => {
      currentResolve = resolve;
      onAbort = () => resolve();
      this.clickResolver = resolve;
      signal.addEventListener("abort", onAbort, { once: true });
      if (this.skipping) resolve();
      if (this.auto) setTimeout(() => this.clickResolver === resolve && this.input(), this.autoWait);
    });
    if (this.clickResolver === currentResolve) this.clickResolver = null;
    signal.removeEventListener("abort", onAbort);
    this.waiting = false;
    if (signal.aborted && this.options.studio && this.instantPage) this.previewGlyph = glyph;
    else glyph.remove();
    // クリック待ちの間に表示されていた立ち絵（本文後に登場したものを含む）を既表示として記録し、次回の自動再配置時にスライド移動させる
    this.markSeenSprites();
  }

  private uiCovers = 0;
  private readonly uiCoverListeners = new Set<() => void>();

  /** 全画面動画などがゲーム中の操作 UI（クイックメニューやメニューボタン）を覆い隠しているか。 */
  get uiCovered(): boolean {
    return this.uiCovers > 0;
  }

  /**
   * ゲーム中の操作 UI を一時的に非表示にする（全画面動画や章扉の表示中など）。この間システム画面はクイックメニューを表示しない
   * （カスタム UI でも status.menuBar が false になる）。戻り値の解除関数は複数回呼んでも安全（べき等）。
   */
  coverUi(): () => void {
    this.uiCovers++;
    this.stage.classList.add("lm-ui-covered");
    for (const l of this.uiCoverListeners) l();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.uiCovers--;
      this.stage.classList.toggle("lm-ui-covered", this.uiCovers > 0);
      for (const l of this.uiCoverListeners) l();
    };
  }

  /** UI カバー状態の変化リスナーを登録する。戻り値の関数で解除する。 */
  onUiCoverChange(listener: () => void): () => void {
    this.uiCoverListeners.add(listener);
    return () => this.uiCoverListeners.delete(listener);
  }

  /** 本文末尾にインライン挿入された選択肢コンテナ（ui.choice.position: "inline" 時）。 */
  private inlineChoice: HTMLElement | null = null;

  /** 選択肢を表示してプレイヤーの選択を待っている状態か。 */
  get choosing(): boolean {
    return this.choices.childElementCount > 0 || this.inlineChoice !== null;
  }

  /** 次回表示する選択肢の制限時間（ミリ秒。choice-timer コマンドで設定され、選択肢表示時に消費される）。 */
  private choiceTimer = 0;

  /** 制限時間タイマーが一時停止中か（システム画面を開いている間は true）。 */
  private timersPaused = false;
  /** 稼働中の制限時間カウントダウン集合（一時停止・再開・残り時間取得用）。 */
  private readonly countdowns = new Set<{ pause(): void; resume(): void; remaining(): number }>();

  choiceRemaining(): number | undefined {
    return this.countdowns.values().next().value?.remaining();
  }

  /**
   * 選択肢の制限時間を計測する（ランタイムの countdown から呼ばれる）。pauseTimers による一時停止中は残り時間を減らさず、再開時に残り時間から計測を続ける。
   * 選択肢の残り時間ゲージアニメーションも連動して一時停止する。
   */
  countdown(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let left = ms;
      let since = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const entry = {
        remaining: () => Math.max(0, Math.ceil(timer === undefined ? left : left - (performance.now() - since))),
        pause: () => {
          if (timer === undefined) return;
          clearTimeout(timer);
          timer = undefined;
          left = Math.max(0, left - (performance.now() - since));
        },
        resume: () => {
          if (timer !== undefined) return;
          since = performance.now();
          timer = setTimeout(() => {
            this.countdowns.delete(entry);
            resolve();
          }, left);
        },
      };
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          this.countdowns.delete(entry);
        },
        { once: true },
      );
      if (signal.aborted) return;
      this.countdowns.add(entry);
      if (!this.timersPaused) entry.resume();
    });
  }

  /** 選択肢の制限時間タイマーとゲージアニメーションを一時停止／再開する（メニューやセーブ画面を開いている間用）。 */
  pauseTimers(paused: boolean): void {
    if (this.timersPaused === paused) return;
    this.timersPaused = paused;
    this.stage.classList.toggle("lm-timers-paused", paused);
    for (const c of this.countdowns) {
      if (paused) c.pause();
      else c.resume();
    }
  }

  /** カスタム画面テンプレート取得関数（liminalia.json の ui.templates。選択肢テンプレートの上書きに使用、main.ts が設定）。 */
  templateSource: () => Readonly<Record<string, string>> | undefined = () => undefined;

  /** 画面テンプレートから選択肢ビューを遅延ロードする（初回選択肢表示時に読み込み、失敗時は 1 秒間隔でリトライ、abort 時は null）。 */
  private async choiceViews(signal: AbortSignal): Promise<Awaited<ReturnType<typeof loadScreenTemplates>> | null> {
    for (;;) {
      try {
        return await loadScreenTemplates();
      } catch (e) {
        console.warn(e);
        await new Promise((r) => setTimeout(r, 1000));
        if (signal.aborted) return null;
      }
    }
  }

  async choose(options: string[], signal: AbortSignal, looks?: (ChoiceLook | null)[], targets?: (string | null)[], fixed: number | null = null, read: readonly boolean[] = []): Promise<number | null> {
    this.markSource(this.choices);
    try {
      return await this.showChoices(options, signal, looks, targets, fixed, read);
    } finally {
      // 選択肢表示中に見えていた立ち絵を既表示として記録し、選択後の再配置でスライド移動させる
      this.markSeenSprites();
    }
  }

  private async showChoices(options: string[], signal: AbortSignal, looks: (ChoiceLook | null)[] | undefined, targets: (string | null)[] | undefined, fixed: number | null, read: readonly boolean[]): Promise<number | null> {
    this.choices.replaceChildren();
    const time = this.choiceTimer;
    this.choiceTimer = 0;
    const view = this.dialogue;
    const custom = this.screens.choice;
    // 標準の選択肢 UI はテンプレートから生成する（プロジェクトの ui.templates.choice があれば上書き適用）
    const views = custom ? null : await this.choiceViews(signal);
    if (!custom && (!views || signal.aborted)) return null;
    // インライン選択肢（ui.choice.position: "inline"）: 本文の末尾に直接挿入し、選択後も履歴テキストの一部として残す。
    // カスタム選択肢（screens.choice）およびチャット対話モード（ui.chat.dialogue）では通常の選択肢レイヤーを使用する
    const inline = !custom && !view && this.ui?.choice?.position === "inline";
    let withdraw = () => {
      // 選択肢要素を登録する前に中断された場合は解除対象なし
    };
    let shown = null as { remove(): void } | null;
    let choiceRoot = this.choices;
    let choiceButtons: HTMLElement[] = [];
    let onAbort = (): void => undefined;
    const selected = await new Promise<number | null>((resolve) => {
      onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
      // 選択不可の項目判定（locked=true 指定、またはバックステップ後の再訪時に前回選んだ選択肢以外を固定する場合）
      const locked = (i: number) => (fixed !== null && i !== fixed) || !!looks?.[i]?.locked;
      if (custom) {
        // プラグインによるカスタム選択肢（WebPlugin.screens.choice）。配置はプロジェクト側の CSS に委ねる
        let chosen = false;
        const choose = (i: number) => {
          if (chosen || !Number.isInteger(i) || i < 0 || i >= options.length || locked(i)) return;
          chosen = true;
          playSound("choice");
          resolve(i);
        };
        const el = custom({
          options: options.map((text, i) => ({ index: i, text, locked: locked(i), read: !!read[i], look: looks?.[i] ?? null })),
          time,
          choose,
          asset: (kind, path) => this.options.asset(kind, path),
        });
        el.addEventListener("click", (e) => e.stopPropagation());
        this.choices.classList.add("lm-choices-custom");
        this.choices.append(el);
        withdraw = this.offers.add({ options: options.map((text, i) => (locked(i) ? null : text)), choose, ...(targets ? { targets } : {}) });
      } else {
        screenTemplates.setAuthor(this.templateSource());
        let chosen = false;
        const layer = inline ? this.openInlineChoice() : this.choices;
        choiceRoot = layer;
        const made = views!.showChoices(screenTemplates, layer, {
          options,
          looks,
          read,
          locked,
          time,
          asset: (kind, path) => this.options.asset(kind, path),
          choose: (i) => {
            if (chosen) return;
            chosen = true;
            resolve(i);
          },
        });
        shown = made;
        choiceButtons = made.buttons;
        // 自動録画（lim shot --video）が自動選択できるよう候補を公開する（targets のジャンプ先は回避エンディング判定に使用）
        withdraw = this.offers.add({ buttons: made.buttons, ...(targets ? { targets } : {}) });
      }
      // 制限時間プログレスバー（視覚効果軽減モードでも残り時間が分かるようアニメーションさせる。標準選択肢はテンプレート側に含まれる）
      if (time > 0 && custom) {
        const bar = document.createElement("div");
        bar.className = "choice-timer";
        bar.style.setProperty("--choice-time", `${time}ms`);
        bar.setAttribute("role", "progressbar");
        this.choices.prepend(bar);
      }
      // ui.choice.position に基づく配置調整（チャット画面内およびカスタム選択肢では独自のレイアウトを維持する）
      if (!view && !custom && !inline) this.placeChoices();
      choiceRoot.querySelector<HTMLElement>("button:not(:disabled), [role=button]:not([aria-disabled=true])")?.focus();
      view?.choosing(this.context, true, this.choices);
    });
    signal.removeEventListener("abort", onAbort);

    withdraw();
    const inlineEl = this.inlineChoice;
    this.inlineChoice = null;
    if (inlineEl) {
      // 本文の一部として確定表示に残す: ボタンを非対話のテキスト行に置き換え、選択した項目にスタイルを付与する
      this.sealInlineChoice(inlineEl, choiceButtons, selected);
      shown?.remove();
    } else {
      this.choices.replaceChildren();
      shown?.remove();
    }
    this.choices.classList.remove("lm-choices-custom");
    resetChoicePlace(this.choices);
    view?.choosing(this.context, false, this.choices);
    return selected;
  }

  /** 本文末尾にインライン選択肢コンテナを生成して挿入する（ui.choice.position: "inline" 用）。 */
  private openInlineChoice(): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "choice-inline";
    this.textEl.append(el);
    this.inlineChoice = el;
    // 枠内スクロール有効時および縦書き NVL 時は、挿入されたインライン選択肢が見える位置までスクロールする
    const list = this.message.classList;
    if (list.contains("scroll") || (list.contains("nvl") && list.contains("vertical"))) queueMicrotask(() => el.isConnected && el.scrollIntoView({ block: "nearest", inline: "nearest" }));
    return el;
  }

  /** 選択完了後のインライン選択肢ボタンを静的なテキスト行に変換して本文内に残す（picked は選択されたインデックス）。 */
  private sealInlineChoice(el: HTMLElement, buttons: HTMLElement[], picked: number | null): void {
    el.classList.add("is-done");
    el.style.removeProperty("--choice-time");
    for (const [i, b] of buttons.entries()) {
      const line = document.createElement("span");
      if (i === picked) line.className = "is-picked";
      line.append(...b.childNodes);
      b.replaceWith(line);
    }
    // 制限時間バーなど選択肢項目以外の補助要素は確定後に除去する
    el.querySelectorAll(".choice-timer").forEach((t) => t.remove());
  }

  /**
   * 選択肢レイヤーを ui.choice.position に従って配置する。y が明示されていれば上下配置より優先する。
   * いずれも未指定なら avoid-faces（垂直中央を基準とし、立ち絵の顔領域と重なる場合のみ退避）。y のみ指定された場合は従来互換の center 基準となる。
   */
  private placeChoices(): void {
    const c = this.ui?.choice;
    const position = c?.position ?? (c?.y !== undefined ? "center" : "avoid-faces");
    if (position === "center" || position === "inline" || (c?.y !== undefined && position !== "avoid-faces")) return;
    const place = () => placeChoices({ position, stage: this.stage, choices: this.choices, message: this.message, sprites: [...this.spriteEls].map(([who, e]) => ({ who, el: e.el })), cast: this.options.cast, state: this.stageNow });
    place();
    // 画像ボタンを含む選択肢は、画像の読み込み完了で寸法が確定した後に再配置する
    const loading = [...this.choices.querySelectorAll("img")].filter((img) => !img.complete);
    if (loading.length === 0) return;
    const buttons = this.choices.firstElementChild;
    // 読み込みエラーの画像があっても全画像の待機完了後に再配置を実行する
    void Promise.all(loading.map((img) => img.decode().catch(() => undefined))).then(() => {
      if (this.choices.firstElementChild === buttons && buttons) place();
    });
  }

  /** カスタム演出・プラグインに渡す RenderContext を生成する。 */
  get context(): RenderContext {
    const host = this;
    return {
      host,
      stage: this.stage,
      screen: this.screen,
      uiScale: uiScale(this.screen),
      camera: this.camera,
      layers: { background: this.background, sprites: this.sprites, images: this.images, fx: this.fx, hud: this.hud, overlay: this.overlay },
      message: { root: this.message, name: this.nameEl, text: this.textEl },
      asset: (kind, path) => this.options.asset(kind, path),
      cast: this.options.cast,
      image: (url) => this.image(url),
      spriteReady: (who) => (who === undefined ? Promise.all(this.spritesPlacing.values()).then(() => undefined) : (this.spritesPlacing.get(who) ?? Promise.resolve())),
      fade: (el, to, ms) => this.fade(el, to, ms),
      time: (ms) => this.effectTime(ms),
      delay: (ms) => this.delay(ms),
      onFastForward: (finish) => this.onFastForward(finish),
      get skipping() {
        return host.skipping;
      },
      waitClick: (signal) => this.waitClick(signal ?? new AbortController().signal),
      audio: this.audio,
      loadData: (name) => (this.options.loadData ? this.options.loadData(name) : Promise.reject(new Error(`データを読み込めません: ${name}`))),
      studio: this.options.studio === true,
      get reduceShake() {
        return host.reduceShake;
      },
      get reduceFlash() {
        return host.reduceFlash;
      },
      get ui() {
        return host.ui;
      },
      get system() {
        return host.system;
      },
      world: this.quake,
      mask: {
        cover: (color = "#000") => {
          for (const a of this.mask.getAnimations()) a.cancel();
          this.mask.style.background = color;
          this.mask.style.opacity = "1";
          this.setMasked(true);
        },
        uncover: () => {
          for (const a of this.mask.getAnimations()) a.cancel();
          this.mask.style.opacity = "0";
          this.setMasked(false);
        },
      },
      window: {
        hide: () => this.holdWindow(),
        hideWhile: async (job) => {
          const release = this.holdWindow();
          try {
            return await job();
          } finally {
            release();
          }
        },
      },
      get systemLayer() {
        return host.systemLayer ?? host.overlay;
      },
      setBackground: (image, o = {}) => this.changeBackground(image, this.effectTime(o.fade ?? 0), true, o.method ?? "crossfade", false, false, null, o.folder ?? "backgrounds"),
      toStage: (x, y) => this.toStage(x, y),
      scope: (options) => this.createScope(options),
      on: (type, listener) => this.events.on(type, listener),
      notify: (text, options) => this.notices.show(text, options),
      toast: (message, ms) => toast(this.systemLayer ?? this.overlay, message, ms),
      offer: (offer) => this.offers.add(offer),
    };
  }

  /** 要素にシナリオのソース位置属性（data-lim-source）を付与する（sourceAt が指定されている開発時のみ）。 */
  private markSource(el: HTMLElement, at?: { file: string; line: number } | null): void {
    if (!this.options.sourceAt) return;
    const a = at ?? this.options.sourceAt();
    if (a) el.dataset.limSource = `${a.file}:${a.line}`;
  }

  async present(event: PresentEvent): Promise<Value | void> {
    if (event.type !== "command" || event.name !== "restore") {
      await this.queuedReconcile;
      this.reconciledStage = null;
      this.reconciledBase = null;
    }
    return this.applyPresentation(event);
  }

  private async applyPresentation(event: PresentEvent): Promise<Value | void> {
    if (event.type === "page") this.markSource(this.message, event.at);
    switch (event.type) {
      case "page": {
        this.atTextStart = true;
        this.finishPreviewText();
        const previous = this.previewPage;
        if (this.reusingPage && previous) {
          this.reusingPage = false;
          const sameLine = previous.at.file === event.at.file && previous.at.line === event.at.line;
          if (sameLine && previous.speaker === event.speaker && previous.label === event.label &&
              JSON.stringify(previous.with) === JSON.stringify(event.with) && JSON.stringify(previous.voice) === JSON.stringify(event.voice)) {
            this.previewPage = event;
            this.hurry = true;
            this.instantPage = false;
            this.unquote = this.inDialogue && event.speaker !== null ? chatQuoteStripper() : null;
            // NVL の話者名とチャットの吹き出し枠は維持し、現在ページの本文ノードのみ差分更新する。
            this.previousParts = Array.from(this.textTarget.childNodes).filter(n => n !== this.previewGlyph && !(n instanceof Element && n.classList.contains("nvl-name")));
            this.options.onPage?.(event.at, event.key);
            return;
          }
          if (!this.dialogue && !this.inDialogue && !this.message.classList.contains("nvl")) {
            // ステージ状態（背景、立ち絵、音声など）は変化していないため、既存の文字送りとグリフのみ整理して本文と名前欄を再描画する。
            for (const finish of [...this.revealing]) finish();
            this.previewGlyph?.remove();
            this.previewGlyph = null;
          } else {
            // NVL・チャット表示で話者やボイスまで変わった場合は新規ページとして再構築する。
            await this.reconcile({ stage: this.stageNow! });
          }
        } else if (previous) this.previewStageKey = null;
        // ページ開始時点で表示されている立ち絵を既表示として記録し、次回の自動再配置時にスライド移動の対象とする
        this.markSeenSprites();
        this.speaker = event.speaker;
        this.hurry = this.instantPage || event.revealed === true;
        this.instantPage = false;
        // 一時非表示（hide-window）を解除し、残存していた古い本文を消去する（NVL でも新ページから積み直す）
        this.dropStaleText();
        this.setMessageSuppressed(false);
        // カスタム対話ビュー（DialogueView）が有効な場合は先に挿入先要素を準備する（「入力中…」待機がある場合はその後にボイスを再生する）
        const view = this.dialogue;
        this.inDialogue = view !== null;
        this.unquote = view && event.speaker !== null ? chatQuoteStripper() : null;
        this.syncDialogue();
        if (view) {
          const token = ++this.dialogueToken;
          const target = await view.page(this.context, { speaker: event.speaker, ...(event.label ? { label: event.label } : {}), read: this.message.classList.contains("is-read"), instant: this.hurry }, this.stageNow!);
          if (token !== this.dialogueToken) return;
          target.addEventListener("click", this.termClick);
          this.textTarget = target;
        }
        // 同時発話する副話者リストを解決（ランタイムが event.with で渡す。再描画等で未指定の場合は VoiceCue.also から抽出し @name の表示名を補う）
        const together = event.with ?? [...new Set((event.voice?.also ?? []).flatMap((c) => (c.who && c.who !== event.speaker ? [c.who] : [])))].map((w) => ({ speaker: w, label: this.stageNow?.names?.[w] }));
        this.coSpeakers = together.map((w) => w.speaker);
        if (event.voice) {
          if (this.skipping) this.audio.stopVoice(0);
          else {
            this.playVoiceCue(event.voice, event.speaker);
            if (event.voice.caption) this.caption("voice", event.voice.file, event.voice.caption);
          }
        } else if (this.voiceStopOnPage) this.audio.stopVoice(0);
        if (view) {
          // 通常メッセージ枠の名前欄と本文は使用しない（後で @nvl on 等により通常枠へ戻った際に古い文字が残らないようクリアしておく）
          this.setName("");
          this.textEl.replaceChildren();
        } else if (this.message.classList.contains("nvl")) {
          // NVL モード: ページごとに新しい段落要素を追加する（話者名は段落先頭に挿入）
          this.textTarget = this.nvlParagraph(event.speaker, event.label);
        } else {
          // 複数話者の同時発話ページでは名前欄に全員の表示名を連結して表示する
          this.setName(joinSpeakerNames([event.label ?? event.speaker ?? "", ...together.map((w) => w.label ?? w.speaker)]), event.speaker);
          this.clearText();
        }
        // 話者別のスタイル設定（cast.json の text / nameImage / windowImage）を適用
        this.applySpeakerLook(event.speaker);
        void this.updateFace();
        this.applyFocus(true);
        this.placeBalloon();
        if (this.options.studio) this.previewPage = event;
        this.options.extensions?.text?.page?.(this.context, event.at);
        this.options.onPage?.(event.at, event.key);
        this.events.emit({ type: "page", at: event.at, speaker: event.speaker, label: event.label ?? event.speaker ?? null });
        if (this.lastSpeaker !== event.speaker) {
          const previous = this.lastSpeaker ?? null;
          this.lastSpeaker = event.speaker;
          this.events.emit({ type: "speaker", speaker: event.speaker, previous });
        }
        return;
      }
      case "text":
        return this.appendText(event.text, event.ruby, event.style, true);
      case "br": {
        const old = this.previousParts?.shift();
        if (old?.nodeName !== "BR") {
          const br = document.createElement("br");
          if (old?.parentNode === this.textTarget) old.replaceWith(br);
          else this.insertPreviewPart(br);
        }
        return;
      }
      case "command": {
        this.finishPreviewText();
        if (this.previewPage && !this.reusingPage) this.previewStageKey = null;
        // 自動テストモードでコマンドの autoplay が処理済みの場合は描画をスキップする
        if (event.autoplay) return;
        // 立ち絵の登場・退場・差分変更を通知する（カスタムコマンドが stage.sprites を変更した場合も含む。restore は完了後に別途通知）
        if (event.name !== "restore") this.noticeSprites(event.stage);
        if (event.afterPage) this.clearAfterPage(event.name, event.args);
        const done = this.presentCommand(event);
        // 顔ウィンドウの表情や表示有無に影響するコマンドの場合はマイクロタスクで再評価する
        if (FACE_COMMANDS.has(event.name)) queueMicrotask(() => void this.updateFace());
        if (!event.wait || event.name === "restore") return done;
        // 完了を待機したコマンド（背景遷移、揺れ、wait 付き @chara など）の実行中に表示されていた立ち絵を既表示として記録する。
        // 瞬時に完了したコマンドは視認時間がないため既表示扱いにはしない
        const started = performance.now();
        return done.then((value) => {
          if (performance.now() - started >= SEEN_WAIT_MS) this.markSeenSprites();
          return value;
        });
      }
    }
  }

  private faceToken = 0;

  /** 顔ウィンドウ（ui.face）を現在の話者とステージ状態に合わせて更新する。表示対象がなければ非表示にする。 */
  private async updateFace(): Promise<void> {
    const token = ++this.faceToken;
    // 顔グラフィックが解決できない場合は非表示にする（欠損アセットの警告は lim check 側で検出する）
    const url = await this.faceUrl().catch(() => null);
    if (token !== this.faceToken) return;
    const placed = this.ui?.face?.x !== undefined || this.ui?.face?.y !== undefined;
    this.message.classList.toggle("face-placed", placed);
    this.message.classList.toggle("face-right", !placed && this.ui?.face?.side === "right");
    if (!url) {
      this.message.classList.remove("has-face");
      this.faceEl.removeAttribute("src");
      return;
    }
    if (this.faceEl.getAttribute("src") !== url) this.faceEl.src = url;
    this.message.classList.add("has-face");
  }

  /** 現在話者の顔グラフィック URL を解決する（差分固有の face 画像、または立ち絵から顔領域を切り出した Blob URL）。 */
  private async faceUrl(): Promise<string | null> {
    const face = this.ui?.face;
    const stage = this.stageNow;
    if (!face || !stage) return null;
    const explicit = face.show === "explicit";
    if (!explicit && (!this.speaker || this.nameShown.label === "")) return null;
    if (["nvl", "balloon", "vertical"].some((c) => this.message.classList.contains(c))) return null;
    if (explicit && !stage.faceShown) return null;
    const who = explicit ? stage.faceShown!.who : castForSpeaker(this.options.cast, this.speaker!);
    if (!who || !this.options.cast[who]) return null;
    const sprite = explicit ? undefined : stage.sprites[who];
    if (sprite && face.show === "offstage") return null;
    return this.castFace(who, explicit ? stage.faceShown! : (sprite ?? stage.faces?.[who] ?? { appearance: "", variant: "" }));
  }

  /** 指定キャスト・姿勢の顔グラフィック URL を返す（顔ウィンドウおよびチャット吹き出しのアイコン用。未定義なら null）。 */
  async castFace(who: string, pose: { appearance: string; variant: string }): Promise<string | null> {
    const entry = this.options.cast[who];
    if (!entry) return null;
    const { appearance, variant } = resolveVariant(entry, pose.appearance, pose.variant);
    const set = entry.appearances[appearance];
    const source = variant ? variantFace(set, variant) : null;
    if (!variant || !source) return null;
    if ("image" in source) {
      const url = withCacheKey(this.options.asset("characters", source.image), variant.cacheKey);
      await this.image(url);
      return url;
    }
    const whole = await this.spriteUrl(set, variant);
    const { x, y, width, height } = source.crop;
    const key = `crop ${x},${y},${width},${height}\n${whole}`;
    return this.cached(key, async () => {
      const img = await this.image(whole);
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      canvas.getContext("2d")?.drawImage(img, x, y, width, height, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      return blob ? URL.createObjectURL(blob) : whole;
    });
  }

  // ---- 本文テキスト描画 ----

  private appendText(text: string, ruby: string | null, style: TextStyle, live = false): Promise<void> {
    if (this.unquote && ruby === null && !style.image) text = this.unquote(text);
    const interval = style.perChar ?? this.textSpeed ?? this.options.defaultPerChar ?? 30;
    const perChar = this.skipping || this.hurry ? 0 : interval;
    const wrap = document.createElement("span");
    const look = this.ui?.text;
    // 標準の文字送りアニメーションでは、次の文字が出現するまでに現在の文字が十分な不透明度に達するよう時間を調整する。
    if (!look?.reveal && look?.revealTime === undefined && interval > 0 && interval < 120) wrap.style.setProperty("--lm-default-reveal-time", `${interval}ms`);
    if (style.bold) wrap.style.fontWeight = "bold";
    if (style.italic) wrap.style.fontStyle = "italic";
    if (style.color) wrap.style.color = style.color;
    if (style.size) wrap.style.fontSize = `${style.size}px`;
    if (style.mark) wrap.style.backgroundColor = style.mark;
    if (style.emphasis) wrap.classList.add("lm-emphasis");

    const units: HTMLElement[] = [];
    const shown = perChar === 0 ? " shown" : "";
    if (style.image) {
      // インライン画像（{img …}）を 1 文字単位の要素として生成する
      const unit = document.createElement("span");
      unit.className = `ch lm-inline-image-unit${shown}`;
      const img = document.createElement("img");
      img.className = "lm-inline-image";
      img.src = this.options.asset("images", style.image);
      img.alt = "";
      if (style.imageHeight) img.style.height = `${style.imageHeight}px`;
      unit.append(img);
      units.push(unit);
    } else if (ruby !== null) {
      // ルビは <ruby><rt> ではなく span 構造で組む。iOS / Safari（WebKit）では rt への position: absolute が効かず、
      // ルビの位置ずれや行高の増加を引き起こすため（style.css の .ruby / .rt で配置）
      const r = document.createElement("span");
      r.className = `ch ruby${shown}`;
      const rt = document.createElement("span");
      rt.className = "rt";
      rt.textContent = ruby;
      r.append(text, rt);
      units.push(r);
    } else {
      const vertical = this.message.classList.contains("vertical") && !this.message.classList.contains("balloon");
      for (const unit of textUnits(text, vertical)) {
        units.push(Object.assign(document.createElement("span"), { className: `ch${unit.style}${shown}`, textContent: unit.text }));
      }
    }
    let lead: HTMLElement | undefined;
    if (live && this.atTextStart) {
      const first = units.find((u) => style.image || u.textContent?.trim());
      if (first) {
        this.atTextStart = false;
        // 文字エフェクト未指定の通常文字送りでは、1 文字目を最初のフレームから視認できるよう開始クラスを付与する。
        if (perChar > 0 && !style.fx && (!look?.reveal || look.reveal === "none") && look?.revealTime === undefined) {
          lead = first;
          lead.classList.add("lm-text-start");
        }
      }
    }
    if (perChar !== 0) units.forEach((u, i) => { u.style.animationDelay = `${i * perChar}ms`; });
    // 正規表現の UTF-16 オフセットに表示単位を対応させる。ルビの読みは検索対象に含めない。
    if (this.glossary && !style.image) {
      let offset = 0;
      let index = 0;
      for (const m of text.matchAll(this.glossary.pattern)) {
        const id = this.glossary.ids.get(m[0]);
        if (!id) continue;
        this.glossary.shown(id);
        if (!this.glossary.link.has(m[0])) continue;
        const end = m.index + m[0].length;
        let first = true;
        while (index < units.length && offset < end) {
          const unit = units[index++]!;
          offset += ruby === null ? unit.textContent!.length : text.length;
          if (offset <= m.index) continue;
          unit.classList.add("lm-term");
          unit.dataset.term = id;
          if (first) {
            first = false;
            wrap.dataset.lmPlayNav = "";
            unit.tabIndex = 0;
            unit.setAttribute("role", "button");
            unit.setAttribute("aria-label", m[0]);
          }
        }
      }
    }
    // 本文はライブリージョンでまとめて通知し、用語だけを操作可能にする。
    if (wrap.hasAttribute("data-lm-play-nav")) {
      for (const unit of units) if (!unit.hasAttribute("role")) unit.setAttribute("aria-hidden", "true");
    } else wrap.setAttribute("aria-hidden", "true");
    // 文字エフェクト（{fx …}）は内側要素に付与する（外側要素は文字送りアニメーションで使用）。出現系エフェクト（pop / fade）は一括表示時には付与しない。
    // 画面揺れ軽減モード時は揺れ文字（shake）のみ無効化する（ネイティブ版の calmText と同様。wave 等は維持）
    const fx = textFx(style.fx, this.reduceShake);
    if (fx && !(perChar === 0 && (fx === "pop" || fx === "fade"))) {
      units.forEach((u, i) => {
        const inner = document.createElement("span");
        inner.className = `tfx tfx-${fx}`;
        inner.style.setProperty("--i", String(i));
        // 文字エフェクトの強度と速度（{fx … strength= speed=}）を CSS 変数に反映
        if (style.fxStrength !== undefined) inner.style.setProperty("--fx-strength", String(style.fxStrength));
        if (style.fxSpeed !== undefined) inner.style.setProperty("--fx-speed", String(style.fxSpeed));
        if (perChar > 0) inner.style.setProperty("--reveal", `${i * perChar}ms`);
        inner.append(...u.childNodes);
        u.append(inner);
      });
    }
    const old = this.previousParts?.shift();
    if (old instanceof HTMLSpanElement && old.parentNode === this.textTarget && old.cloneNode().isEqualNode(wrap)) {
      // 同一スタイル区間では変更された文字ノードのみ差し替え、表示済み文字やインライン画像のアニメーション再実行を防ぐ。
      for (let i = 0; i < units.length; i++) {
        const child = old.children[i];
        if (child instanceof HTMLElement && child.isEqualNode(units[i]!)) units[i] = child;
        else if (child) child.replaceWith(units[i]!);
        else old.append(units[i]!);
      }
      while (old.childElementCount > units.length) old.lastElementChild!.remove();
    } else {
      wrap.append(...units);
      if (old?.parentNode === this.textTarget) old.replaceWith(wrap);
      else this.insertPreviewPart(wrap);
    }
    this.follow(units, perChar);
    if (this.inDialogue) this.options.extensions?.dialogue?.follow(this.context);
    this.options.extensions?.text?.reveal?.(units, perChar);
    const charHook = this.options.extensions?.text?.char;
    if (charHook) units.forEach((u, i) => charHook(u, { index: i, delay: perChar === 0 ? 0 : i * perChar, perChar }));
    if (perChar === 0 || units.length === 0) return Promise.resolve();
    const stopSound = this.textSound(units.length, perChar);

    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        stopSound();
        lead?.classList.remove("lm-text-start");
        this.revealing.delete(finish);
        for (const u of units) {
          u.classList.add("shown");
          // TextTheme.char フックが付与したスクリプトアニメーションも最終状態へ進める（CSS アニメーションは .shown クラスで解除される）
          if (charHook) finishScriptedAnimations(u);
        }
        resolve();
      };
      const timer = setTimeout(finish, units.length * perChar);
      this.revealing.add(finish);
    });
  }

  // ---- コマンド描画 ----

  private async command(name: string, a: Record<string, Value>, wait: boolean, stage: StageState): Promise<Value | void> {
    this.stageNow = stage;
    const t = (ms: number) => (this.skipping ? 0 : ms);
    const renderer = this.options.extensions?.renderers[name];
    // 背景変更を伴う他コマンド（@bg-place やカスタムコマンド等）で背景色調が変わった場合、立ち絵の色調も追従させる（@bg / @scene-change / restore は背景描画側で同期）。
    // 遷移時間は time パラメータ（フォーマット v4 で fade から改名されたコマンド）またはプラグインコマンドの fade パラメータを参照する
    if (renderer || !OWN_BACKGROUND_TONE.has(name)) this.followBackgroundTone(stage, t(num(RENAMED_PARAMS[name] ? a.time : a.fade)));
    if (renderer) return renderer(this.context, a, wait, stage);
    switch (name) {
      case "restore":
        return this.reconcile({ stage });
      case "plane":
      case "plane-hide": {
        const done = this.syncPlanes(stage, t(num(a.time)));
        if (wait) await done;
        return;
      }
      case "bg":
        // 旧背景の前景プレーン要素を更新・整理する（背景側プレーンは背景要素と一緒に破棄される）
        void this.syncPlanes(stage, t(num(a.time)));
        return this.reconcileBackground(stage, t(num(a.time)), wait, str(a.method, "crossfade"), a.cross === true, a["hide-window"] === true, ruleOf(a));
      case "chara": {
        this.spriteLayoutRevision++;
        const epoch = this.stageEpoch;
        const who = str(a.who);
        if (typeof a["replace-who"] === "string") {
          const target = a["replace-who"];
          const fade = t(num(a.time));
          const done = (async () => {
            if (this.autoReflowJob) await this.autoReflowJob;
            if (epoch !== this.stageEpoch) return;
            await this.hideSprite(target, fade);
            if (epoch !== this.stageEpoch || !this.stageNow?.sprites[who]) return;
            const motion: SpriteMotion = { kind: spriteMotion(a.enter), distance: num(a.distance, 160) };
            await this.trackSprite(who, this.showSprite(who, this.stageNow, fade, wait, a.cross !== false, motion, false, true));
          })();
          if (wait) await done;
          else void done.catch((error) => console.warn("立ち絵の入れ替えに失敗しました", error));
          return;
        }
        if (a.clear !== undefined) this.cancelAutoReflow();
        const managed = Object.values(stage.sprites).some((sprite) => sprite.autoLayout === true);
        const changed = !this.spriteEls.has(who) || [...this.spriteEls.keys()].some((name) => !(name in stage.sprites));
        // 自動再配置（autoReflow）が再表示フェーズに入った後に顔ぶれが変わらない表情変更が来た場合、全員の再消去による点滅を防ぐため再配置をやり直さず、
        // 再表示の完了を待ってから通常の差分切り替えとして最新の状態を適用する。
        const reflow = this.autoReflowJob;
        if (reflow && this.autoReflowShowing && a.clear === undefined && !changed && Object.keys(stage.sprites).every((name) => this.spriteEls.has(name))) {
          // 待機中にロード・バックステップ・全消去等で再配置がキャンセルされた場合（epoch 変化）は、再構築後のステージへ適用しない
          // （再構築後に後続コマンドが開始した立ち絵アニメーションを途中で打ち切ってしまうのを防ぐ）
          const reflowEpoch = this.autoReflowEpoch;
          const done = reflow.then(() => {
            const now = this.stageNow;
            if (epoch !== this.stageEpoch || this.autoReflowEpoch !== reflowEpoch || !now?.sprites[who] || !this.spriteEls.has(who)) return;
            return this.command(name, a, wait, now);
          });
          if (wait) await done;
          else void done.catch((error) => console.warn("立ち絵の差し替えに失敗しました", error));
          return;
        }
        let otherMoved = false;
        // 退場位置維持モード（autoLayout.exit === "keep"）で空き枠に新規キャラクターが入るだけなら、既存キャラクターは移動しないため全体再配置を行わない
        const keepGap = managed && changed && !this.autoReflowJob && this.options.autoLayout?.exit === "keep" && !this.spriteEls.has(who)
          && [...this.spriteEls.keys()].every((name) => name in stage.sprites) && !(await this.keptLayoutMoves(stage, who));
        if (epoch !== this.stageEpoch) return;
        if (managed && !changed && !this.autoReflowJob && (a.at !== undefined || a.x !== undefined || a.y !== undefined)) {
          const boxes = await this.layoutSprites(stage);
          if (epoch !== this.stageEpoch) return;
          otherMoved = [...this.spriteEls].some(([name, entry]) => name !== who && boxes.has(name) && !sameBox(entry.box, boxes.get(name)!));
        }
        if (a.clear === undefined && !keepGap && (this.autoReflowJob || (managed && (changed || otherMoved) && this.spriteEls.size > 0))) {
          const motion = !this.spriteEls.has(who) ? { who, motion: { kind: spriteMotion(a.enter), distance: num(a.distance, 160) } } : undefined;
          const job = this.scheduleAutoReflow(t(num(a["auto-fade"], 300)), t(num(a.time)), motion);
          if (wait) await job;
          return;
        }
        // clear 指定時は既存の全立ち絵を消去しつつ新しい立ち絵を表示する（同一キャラも一旦消去するため差分差し替えや移動にはならない）。
        const cleared = a.clear !== undefined ? Promise.all(this.spritesOnStage().map((other) => this.hideSprite(other, t(num(a.clear))))) : Promise.resolve([]);
        // 未登場キャラクターのフェードイン完了を待機（wait=true）する間、前ページの話者名と本文が新しい人物とずれて見えないよう先に消去する
        if (wait && !this.spriteEls.has(who) && t(num(a.time)) > 0) this.clearForEntrance(who);
        // solo=true: StageState から外れた他キャラクターを同じ遷移時間で同時に退場させる
        const others = a.solo === true ? [...this.spriteEls.keys()].filter((other) => other !== who && !(other in stage.sprites)) : [];
        const hidden = Promise.all(others.map((other) => this.hideSprite(other, t(num(a.time)))));
        const motion: SpriteMotion = { kind: spriteMotion(a.enter), distance: num(a.distance, 160) };
        const shown = this.trackSprite(who, this.showSprite(who, stage, t(num(a.time)), wait, a.cross !== false, motion, a.slide === true, a.swap !== "cross"));
        if (wait) await Promise.all([hidden, shown]);
        void cleared;
        return shown;
      }
      case "chara-hide": {
        const revision = ++this.spriteLayoutRevision;
        const epoch = this.stageEpoch;
        const keepLeave = !this.autoReflowJob && this.options.autoLayout?.exit === "keep" && !(await this.keptLayoutMoves(stage, str(a.who)));
        if (epoch !== this.stageEpoch) return;
        if (!keepLeave && (this.autoReflowJob || (Object.values(stage.sprites).some((sprite) => sprite.autoLayout === true) && this.spriteEls.has(str(a.who))))) {
          const job = this.scheduleAutoReflow(t(num(a.time)), t(num(a.time)), undefined, { who: str(a.who), motion: { kind: spriteMotion(a.exit), distance: num(a.distance, 160) } });
          if (wait) await job;
          return;
        }
        // 自動配置により残りの立ち絵の座標が変わる場合は、退場完了後にスライド移動させる。
        const motion: SpriteMotion = { kind: spriteMotion(a.exit), distance: num(a.distance, 160) };
        const done = this.hideSprite(str(a.who), t(num(a.time)), motion).then(async () => {
          // 退場アニメーション中に次の配置変更が始まっていた場合は古い配置座標を適用しない。
          if (epoch !== this.stageEpoch || revision !== this.spriteLayoutRevision) return;
          const boxes = await this.layoutSprites(stage);
          if (epoch !== this.stageEpoch || revision !== this.spriteLayoutRevision) return;
          return Promise.all(this.placeSprites(boxes, t(stage.spriteConfig?.moveTime ?? num(a.time)), undefined, stage.spriteConfig?.easing));
        });
        if (wait) await done;
        return;
      }
      case "chara-hide-all": {
        this.spriteLayoutRevision++;
        this.cancelAutoReflow();
        const motion: SpriteMotion = { kind: spriteMotion(a.exit), distance: num(a.distance, 160) };
        const done = Promise.all(this.spritesOnStage().map((who) => this.hideSprite(who, t(num(a.time)), motion)));
        if (wait) await done;
        return;
      }
      case "mask": {
        const epoch = this.stageEpoch;
        this.mask.style.background = str(a.color, "#000");
        await this.moveMask("show", str(a.method, "crossfade"), t(num(a.time)), ruleOf(a));
        if (epoch !== this.stageEpoch) return;
        // 明転時に前ページの本文が残らないよう非表示予約する（次の本文表示で復帰。@scene-change の hide-window と同様）
        if (a["hide-window"] !== false) this.hideUntilText();
        return;
      }
      case "mask-off":
        await this.moveMask("hide", str(a.method, "crossfade"), t(num(a.time)), ruleOf(a));
        return;
      case "scene-change": {
        const epoch = this.stageEpoch;
        if (a["hide-chara"] !== false && a["hide-who"] === undefined) this.cancelAutoReflow();
        // 場面転換（@scene-change）: 暗転 → 暗転中に立ち絵消去と背景切り替えを実行 → 待機 → 明転。
        // すでに完全暗転している場合（前シナリオ末尾の @mask からジャンプした直後など）は暗転アニメーションを省略する
        this.mask.style.background = str(a.color, "#000");
        const keepLeave = typeof a["hide-who"] === "string" && !this.autoReflowJob && this.options.autoLayout?.exit === "keep" && !(await this.keptLayoutMoves(stage, a["hide-who"]));
        if (epoch !== this.stageEpoch) return;
        const hideSprites = () => {
          const who = typeof a["hide-who"] === "string" ? a["hide-who"] : null;
          const fade = t(num(a["hide-fade"]));
          if (who !== null && !keepLeave && (this.autoReflowJob || (Object.values(stage.sprites).some((sprite) => sprite.autoLayout === true) && this.spriteEls.has(who)))) {
            return this.scheduleAutoReflow(fade, fade);
          }
          const hidden = who === null ? Promise.all(this.spritesOnStage().map((name) => this.hideSprite(name, fade))) : this.hideSprite(who, fade);
          // 特定キャラクター 1 人のみ退場させた場合は @chara-hide と同様に退場完了後に残りの自動配置を更新する。
          if (who !== null) {
            return hidden.then(async () => {
              if (epoch !== this.stageEpoch) return;
              const boxes = await this.layoutSprites(stage);
              if (epoch !== this.stageEpoch) return;
              return Promise.all(this.placeSprites(boxes, t(stage.spriteConfig?.moveTime ?? fade), undefined, stage.spriteConfig?.easing));
            });
          }
          return hidden;
        };
        type SceneChangeAt = "start" | "covered" | "fade-in" | "end";
        const charaAt = (a["hide-chara-at"] as SceneChangeAt) ?? "covered";
        const windowAt = (a["hide-window-at"] as SceneChangeAt) ?? "start";
        const bgAt = (a["bg-at"] as SceneChangeAt) ?? "covered";
        const bgmAt = (a["bgm-at"] as SceneChangeAt) ?? "covered";
        const runPhase = async (phase: SceneChangeAt): Promise<void> => {
          // 明転時に前ページの本文が残らないよう非表示予約する（次の本文表示で復帰。@bg の hide-window と同様）
          if (a["hide-window"] !== false && windowAt === phase) this.hideUntilText();
          if (a["hide-chara"] !== false && charaAt === phase) {
            const hidden = hideSprites();
            // 暗転中に全員を即時消去（hide-fade=0）する場合は、DOM 要素の削除完了を待ってから明転へ進む。
            if (phase === "covered" && typeof a["hide-who"] !== "string" && t(num(a["hide-fade"])) === 0) {
              await hidden;
              if (epoch !== this.stageEpoch) return;
            } else void hidden;
          }
          // BGM の切り替え・停止（フェード時間は bgm-fade、音量は bgm-volume）
          if ((typeof a.bgm === "string" || a["stop-bgm"] === true) && bgmAt === phase) {
            this.reconcileBgm(stage, t(num(a["bgm-fade"])));
            if (stage.bgm) this.caption("bgm", stage.bgm.file, undefined);
          }
          if ((typeof a.image === "string" || typeof a["bg-color"] === "string") && bgAt === phase) {
            void this.syncPlanes(stage, 0);
            await this.reconcileBackground(stage, 0, true);
            if (epoch !== this.stageEpoch) return;
          }
        };
        await runPhase("start");
        if (epoch !== this.stageEpoch) return;
        if (!this.maskCovering()) {
          await this.moveMask("show", "crossfade", t(num(a["fade-out"])));
          if (epoch !== this.stageEpoch) return;
        }
        await runPhase("covered");
        if (epoch !== this.stageEpoch) return;
        const hold = t(num(a.hold));
        if (hold > 0) {
          await this.delay(hold);
          if (epoch !== this.stageEpoch) return;
        }
        await runPhase("fade-in");
        if (epoch !== this.stageEpoch) return;
        if (a["keep-mask"] !== true) {
          await this.moveMask("hide", "crossfade", t(num(a["fade-in"])));
          if (epoch !== this.stageEpoch) return;
        }
        await runPhase("end");
        return;
      }
      case "window-image":
        this.applyWindowImage(stage);
        return;
      case "window":
        // hide-window で隠していた間の古い本文は、ウィンドウ再表示前に消去する
        this.dropStaleText();
        this.setMessageSuppressed(false);
        this.setMessageVisible(stage.window);
        if (!stage.window) this.clearText();
        this.syncDialogue();
        return;
      case "chara-config":
        this.applyFocus(false);
        return;
      case "atmosphere": {
        const done = this.applyAtmosphere(stage, t(num(a.time)), true);
        if (wait) await done;
        return;
      }
      case "dof": {
        const done = this.applyDof(stage, t(num(a.time)));
        if (wait) await done;
        return;
      }
      case "tone": {
        const done = this.applyTones(stage, t(num(a.time)));
        if (wait) await done;
        return;
      }
      case "balloon":
        this.syncDialogue();
        this.placeBalloon();
        return;
      case "text-sound":
      case "text-sound-off":
        // 実際の効果音再生は文字送り時に StageState を参照して行う
        return;
      case "clear":
        this.setName("");
        this.clearText();
        this.dialogue?.clear(this.context);
        return;
      case "nvl":
        this.setNvl(stage.nvl === true, stage.nvlStyle);
        this.syncDialogue();
        return;
      case "vertical":
        this.setVertical(stage);
        this.syncDialogue();
        return;
      case "wait": {
        const epoch = this.stageEpoch;
        // クリックで早送り可能な待機（skip=false 指定時または ui.input.skipEffects: false 時は最後まで待機する）
        await this.delay(t(num(a.time)));
        if (epoch !== this.stageEpoch) return;
        // 待機中に表示されていた立ち絵を既表示として記録し、次回の自動再配置時にスライド移動させる
        this.markSeenSprites();
        return;
      }
      case "quake": {
        const done = this.shake(t(num(a.time, 300)), num(a.count, 5), num(a.horizontal), num(a.vertical, 10), a.target === "background" ? this.background : a.target === "window" ? this.message : this.quake);
        if (wait) await done;
        return;
      }
      case "camera":
      case "reset-camera": {
        const epoch = this.stageEpoch;
        const time = t(num(a.time, 1000));
        const ease = str(a.ease, "ease");
        // 往復（yoyo）指定時: 半分の時間で指定パラメータへ遷移し、残り半分で元のカメラ状態（StageState 上は不変）へ戻す
        const c = stage.camera;
        const done =
          name === "camera" && a.yoyo === true
            ? this.moveCamera({ zoom: num(a.zoom, c.zoom), x: num(a.x, c.x), y: num(a.y, c.y), rotate: num(a.rotate, c.rotate) }, a, time / 2, ease).then(() => (epoch === this.stageEpoch ? this.moveCamera(c, {}, time / 2, ease) : undefined))
            : this.moveCamera(c, a, time, ease);
        if (wait) await done;
        return;
      }
      case "bgm":
      case "stop-bgm":
        this.reconcileBgm(stage, t(num(a.time)), t(num(a.crossfade)), t(num(a["filter-fade"])));
        if (name === "bgm" && stage.bgm) this.caption("bgm", stage.bgm.file, undefined);
        return;
      case "audio-mix":
        this.audioMix = stage.audioMix;
        this.audio.setMix(this.audioMix ? this.ui?.sound?.mixes?.[this.audioMix] : undefined, t(num(a.time)));
        return;
      case "se": {
        const channel = String(a.channel ?? 0);
        const fadeMs = t(num(a.time));
        if (a.loop === true) this.reconcileLoopingSe(stage, channel, fadeMs);
        else void this.audio.playSe(channel, str(a.file), num(a.volume, 100), false, fadeMs, playOptions(a));
        this.caption("se", str(a.file), typeof a.caption === "string" ? a.caption : undefined);
        return;
      }
      case "stop-se":
        this.reconcileLoopingSe(stage, String(a.channel ?? 0), t(num(a.time)));
        return;
      case "text-speed":
      case "text-speed-reset":
        this.textSpeed = stage.textSpeed;
        return;
      case "choice-timer":
        // 次回表示する選択肢の制限時間（ms）を記録する（ランタイムが @choice timeout= 実行前に発行）
        this.choiceTimer = num(a.time);
        return;
      default:
        return renderPlay(this, this.context, name, a, wait, stage);
    }
  }

  private async reconcileBackground(stage: StageState, time: number, wait: boolean, method = "crossfade", cross = false, hideWindow = false, rule?: ReturnType<typeof ruleOf>, mark = true): Promise<void> {
    const background = stage.background ?? (stage.backgroundColor ? { color: stage.backgroundColor } : null);
    if (background !== null) await this.changeBackground(background, time, wait, method, cross, hideWindow, rule, "backgrounds", stage.backgroundGrade, mark);
  }

  private reconcileBgm(stage: StageState, fadeMs: number, crossfadeMs = 0, filterFadeMs = 0): void {
    const track = stage.bgm;
    if (!track) this.audio.stopBgm(fadeMs);
    else if (track.paused) this.audio.pauseBgm();
    else {
      const offset = track.position ?? track.pausedAt;
      void this.audio.playBgm(track.file, track.volume, track.loop, fadeMs, {
        ...stageSound(track), crossfadeMs, filterFadeMs, ...(offset === undefined ? {} : { offset }),
      });
    }
  }

  private reconcileLoopingSe(stage: StageState, channel: string, fadeMs: number): void {
    const track = stage.loopingSe[channel];
    if (!track) this.audio.stopSe(channel, fadeMs);
    else if (track.paused) this.audio.pauseSe(channel);
    else void this.audio.playSe(channel, track.file, track.volume, true, fadeMs, stageSound(track));
  }

  /** 背景トリミング時の焦点位置（ui.backgroundFocus）を object-position に反映する。未指定時は中央（style.css の既定値）。 */
  private focusBackground(img: HTMLElement): void {
    const focus = this.ui?.backgroundFocus;
    const at = focus?.[img.dataset.bg ?? ""] ?? focus?.["*"];
    if (at) img.style.objectPosition = at;
    else img.style.removeProperty("object-position");
  }

  /**
   * 背景を切り替える。新規背景を method のアニメーションで表示し、完了後に旧背景を除去する（cross=true なら旧背景も対になるアニメーションで同時に退場させる）。
   * hideWindow=true の場合は遷移中にメッセージウィンドウを一時非表示にし、次の本文表示（または @window show / ロード）時に再表示する（@window の論理状態は変更しない）。
   */
  private async changeBackground(image: string | { color: string }, fade: number, wait: boolean, method = "crossfade", cross = false, hideWindow = false, rule: RuleArgs | null = null, folder: AssetKind = "backgrounds", grade?: string, mark = true): Promise<void> {
    const token = ++this.bgToken;
    // ウィンドウを隠すのは遷移時間があるときのみ（スキップ中などの即時切り替えでは隠さない）。古い本文は次回表示時に破棄されるよう予約する
    if (hideWindow) {
      if (fade > 0) this.setMessageSuppressed(true);
      this.staleText = true;
    }
    let img: HTMLElement;
    if (typeof image === "string") {
      img = await this.image(this.options.asset(folder, image));
      if (token !== this.bgToken) return;
      img.dataset.bg = image;
      if (grade) img.dataset.grade = grade;
      img.style.filter = backgroundGrade(this.effectiveBackgroundGrade(grade, this.stageNow), this.ui);
      this.focusBackground(img);
    } else {
      // 単色背景（@bg color=）: 画像背景と同様にトランジション可能な塗りの要素を生成する
      img = document.createElement("div");
      img.className = "fill lm-bg-color";
      img.dataset.bgColor = image.color;
      img.style.background = image.color;
    }
    const previous = [...this.background.children] as HTMLElement[];
    // ルールトランジション使用時はマスク画像の準備が整うまで透明にしておく
    if (rule && fade > 0) img.style.opacity = "0";
    if (mark) this.markSource(img);
    this.background.append(img);
    // 背景色調（@bg の tone= や ui.backgroundTones）が変化した場合、立ち絵の色調も同じ遷移時間で追従させる
    if (this.stageNow) this.followBackgroundTone(this.stageNow, fade);
    const jobs: Promise<unknown>[] = [];
    if (fade === 0) {
      previous.forEach((p) => p.remove());
    } else if (rule) {
      const fastForward = this.fastForwardHook();
      jobs.push(
        this.ruleLevels(img, rule).then((levels) => {
          if (token !== this.bgToken) return;
          return ruleTransition(img, levels, fade, "show", rule.vague, fastForward);
        }),
      );
    } else {
      jobs.push(img.animate(transitionKeyframes(method, "show"), { duration: fade, easing: "ease" }).finished.then(() => undefined, () => undefined));
      if (cross) for (const p of previous) jobs.push(p.animate(transitionKeyframes(method, "hide"), { duration: fade, easing: "ease", fill: "forwards" }).finished.then(() => undefined, () => undefined));
    }
    const done = Promise.all(jobs).then(() => {
      if (token !== this.bgToken) return;
      previous.forEach((p) => p.remove());
    });
    if (wait) await done;
  }

  private async resolveSprite(who: string, stage: StageState): Promise<{ variant: CastVariant; url: string; at: SpritePartVariant } | null> {
    const s = stage.sprites[who];
    const entry = this.options.cast[who];
    if (!s || !entry) {
      console.warn(`立ち絵の定義がありません: ${who}`);
      return null;
    }
    const { appearance, variant } = resolveVariant(entry, s.appearance, s.variant);
    if (!variant) {
      console.warn(`立ち絵の差分がありません: ${who} / ${appearance} / ${s.variant}`);
      return null;
    }
    // 動的立ち絵パーツ（Live2D / Spine 等）に渡すベース差分名を抽出（「smile+blush」なら smile、未指定ならデフォルト差分）
    const name = s.variant.split("+")[0] || baseVariant(entry.appearances[appearance]) || "";
    return { variant, url: await this.spriteUrl(entry.appearances[appearance], variant), at: { name, appearance } };
  }

  /** 指定キャスト・差分の立ち絵画像 URL を返す（鑑賞画面等でも使用。パーツ合成立ち絵なら合成済み画像の Blob URL、未定義なら空文字）。 */
  async spriteImage(who: string, appearance: string, variant: string): Promise<string> {
    const entry = this.options.cast[who];
    if (!entry) return "";
    const r = resolveVariant(entry, appearance, variant);
    return r.variant ? this.spriteUrl(entry.appearances[r.appearance], r.variant) : "";
  }

  /** パーツ合成立ち絵および顔切り出し画像のキャッシュ（合成キー → Blob URL の Promise）。 */
  private readonly composites = new Map<string, Promise<string>>();

  /** 立ち絵差分の画像 URL を解決する。パーツ合成の場合はレイヤーを下から順に描画した 1 枚の画像を生成しキャッシュする。 */
  private spriteUrl(appearance: CastAppearance | undefined, variant: CastVariant): Promise<string> {
    const placements = variantPlacements(appearance, variant);
    if (!placements) return Promise.resolve(withCacheKey(this.options.asset("characters", variant.image), variant.cacheKey));
    const urls = placements.map((p) => withCacheKey(this.options.asset("characters", p.path), variant.cacheKey));
    // 各レイヤーの配置オフセット（x, y）もキャッシュキーに含める（同一画像を異なる座標で合成する差分を区別するため）
    const key = urls.map((u, i) => `${placements[i]!.x},${placements[i]!.y}:${u}`).join("\n");
    return this.cached(key, () => this.compose(urls, placements));
  }

  /** 合成・切り出し画像の Blob URL を LRU キャッシュする。上限超過時は古いエントリから revoke して解放する。 */
  private cached(key: string, make: () => Promise<string>): Promise<string> {
    let made = this.composites.get(key);
    if (!made) {
      made = make();
      this.composites.set(key, made);
      while (this.composites.size > COMPOSITE_LIMIT) {
        const [oldKey, old] = this.composites.entries().next().value!;
        this.composites.delete(oldKey);
        void old.then((u) => u.startsWith("blob:") && URL.revokeObjectURL(u));
      }
    }
    return made;
  }

  private async compose(urls: string[], placements?: readonly { x: number; y: number }[]): Promise<string> {
    if (urls.length === 1 && !placements?.some((p) => p.x !== 0 || p.y !== 0)) return urls[0]!;
    const images = await Promise.all(urls.map((u) => this.image(u)));
    const at = (i: number) => placements?.[i] ?? { x: 0, y: 0 };
    const width = Math.max(1, ...images.map((img, i) => at(i).x + img.naturalWidth));
    const height = Math.max(1, ...images.map((img, i) => at(i).y + img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext("2d");
    if (!g) return urls[0] ?? "";
    for (const [i, img] of images.entries()) if (img.naturalWidth > 0) g.drawImage(img, at(i).x, at(i).y);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    return blob ? URL.createObjectURL(blob) : (urls[0] ?? "");
  }

  /**
   * 表示中すべての立ち絵の配置矩形を計算する（sprite-layout.ts）。配置は StageState のみから決定論的に算出する。
   * 画像を解決できないキャラクター（未定義キャストや差分欠損）も人数と自動配置枠にカウントし、Studio のシーン情報やセーブ復元時と配置を一致させる。
   */
  private async layoutSprites(stage: StageState): Promise<Map<string, Box>> {
    const inputs: [string, SpriteLayoutInput][] = [];
    for (const [who, sprite] of Object.entries(stage.sprites)) {
      const r = await this.resolveSprite(who, stage);
      if (!r) {
        inputs.push([who, { sprite, variant: { image: "" }, natural: { width: 0, height: 0 } }]);
        continue;
      }
      let natural = this.naturalSizes.get(r.url);
      if (!natural && !r.variant.frame) {
        const img = await this.image(r.url);
        natural = { width: img.naturalWidth, height: img.naturalHeight };
      }
      inputs.push([who, { sprite, variant: r.variant, natural: natural ?? { width: 0, height: 0 } }]);
    }
    return layoutSprites(inputs, this.screen, { rules: this.options.autoLayout, side: castSides(this.options.cast) });
  }

  /**
   * 退場位置維持モード（autoLayout.exit === "keep"）において、指定の StageState で except 以外の既存立ち絵の配置が変化するかを判定する。
   * 変化しない場合は全員の一旦消去（autoReflow）を行わず、対象キャラクターの入退場のみ実行する。
   */
  private async keptLayoutMoves(stage: StageState, except: string): Promise<boolean> {
    const boxes = await this.layoutSprites(stage);
    return [...this.spriteEls].some(([name, entry]) => name !== except && boxes.has(name) && !sameBox(entry.box, boxes.get(name)!));
  }

  /**
   * 既存の立ち絵のうち自動配置の座標が変わったものだけを新しい位置へスライド移動させる。
   * 前回の論理配置矩形と比較するため、カスタム演出等で直接移動された立ち絵は自動配置が変わらない限り維持される。
   * プレイヤーが視認する間もなく連続登場した立ち絵（seenSprites 未登録）はスライドさせず即座に新座標へ配置する。
   */
  private placeSprites(boxes: Map<string, Box>, ms: number, except?: string, easing = "ease"): Promise<unknown>[] {
    const jobs: Promise<unknown>[] = [];
    for (const [who, entry] of this.spriteEls) {
      const box = boxes.get(who);
      if (who === except || !box || (entry.box && sameBox(entry.box, box))) continue;
      const { el } = entry;
      const from = { left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height };
      const to = geometry(box);
      entry.box = box;
      Object.assign(el.style, to);
      // まだ視認時間が経過していない立ち絵（文章や待機を挟まず同時登場したキャラクター）はアニメーションさせず即座に新座標へ置く。
      // 3 人目の同時登場で全員の配置枠が変わった際などに、最初からその位置に登場したように見せるため
      if (ms > 0 && this.seenSprites.has(el)) jobs.push(el.animate([from, to], { duration: ms, easing }).finished.then(() => undefined, () => undefined));
    }
    return jobs;
  }

  /**
   * プレイヤーが視認可能なタイミング（本文表示開始、クリック待ち完了、選択肢決定、@wait や待機付きコマンド完了）の時点で
   * すでにステージ上に表示されていた立ち絵要素の集合（placeSprites でスライド移動させる対象）。
   */
  private seenSprites = new WeakSet<HTMLElement>();
  private spriteLayoutRevision = 0;

  private markSeenSprites(): void {
    this.seenSprites = new WeakSet([...this.spriteEls.values()].map((entry) => entry.el));
  }

  /** 非同期配置処理中の立ち絵マップ（@chara は画像読み込み完了まで DOM 要素が生成されないため、後続コマンドからの待機に使用）。 */
  private readonly spritesPlacing = new Map<string, Promise<void>>();

  /** 連続する登場人数の変更をバッチ化し、全員を一旦フェードアウトしてから最新状態で一斉に再表示するジョブ。 */
  private autoReflowJob: Promise<void> | null = null;
  private autoReflowEpoch = 0;
  private autoReflowDirty = false;
  /** 自動再配置が最新状態の確定を終えて再表示フェーズに入ったかどうか（これ以降の変更は再消去を避けるため別処理に回す）。 */
  private autoReflowShowing = false;
  private autoReflowOut = 300;
  private autoReflowIn = 0;
  private readonly autoReflowEntrances = new Map<string, SpriteMotion>();
  private readonly autoReflowExits = new Map<string, SpriteMotion>();

  private cancelAutoReflow(): void {
    if (!this.autoReflowJob) return;
    this.autoReflowEpoch++;
    this.autoReflowDirty = false;
    this.autoReflowJob = null;
    this.autoReflowEntrances.clear();
    this.autoReflowExits.clear();
    for (const who of this.spriteTokens.keys()) this.nextSpriteToken(who);
  }

  private scheduleAutoReflow(fadeOut: number, fadeIn: number, entrance?: { who: string; motion: SpriteMotion }, exit?: { who: string; motion: SpriteMotion }): Promise<void> {
    this.autoReflowDirty = true;
    this.autoReflowOut = fadeOut;
    this.autoReflowIn = fadeIn;
    if (entrance) this.autoReflowEntrances.set(entrance.who, entrance.motion);
    if (exit) this.autoReflowExits.set(exit.who, exit.motion);
    if (this.autoReflowJob) return this.autoReflowJob;
    const epoch = ++this.autoReflowEpoch;
    const work = async () => {
      while (this.autoReflowDirty && this.autoReflowEpoch === epoch) {
        this.autoReflowDirty = false;
        this.autoReflowShowing = false;
        // 連続記述された複数の @chara（3 人同時登場など）がすべて stageNow に反映されるのをマイクロタスク後のマクロタスクで待ってから再配置する。
        // 1 人目のフェードイン開始直後（opacity ≈ 0）に 2 人目が呼ばれた際、消去時間が 0ms となって
        // 3 人目のコマンド実行前に 2 人だけで再表示が始まってしまうのを防ぐ。
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (this.autoReflowEpoch !== epoch) return;
        await Promise.all([...this.spritesPlacing.values()]);
        if (this.autoReflowEpoch !== epoch) return;
        // DOM 要素自体は破棄せず非表示にする（立ち絵に付与された漫符やプラグインの子要素を失わないため）。
        // フェードイン途中の立ち絵はアニメーションをキャンセルし、現在の不透明度からフェードアウトさせる（完了後にフェードインの残りが再生されるのを防ぐ）。
        // フェードアウト時間は現在の不透明度に比例させ、ほぼ透明な立ち絵で不要な待機が発生しないようにする。
        await Promise.all(
          [...this.spriteEls].map(([name, entry]) => {
            const opacity = Number(getComputedStyle(entry.el).opacity);
            for (const animation of entry.el.getAnimations()) animation.cancel();
            entry.el.style.opacity = String(opacity);
            // 個別の退場アニメーションが途中でキャンセルされても全体の再配置処理は継続する
            return this.moveSprite(entry.el, "out", this.autoReflowExits.get(name), Math.round(this.autoReflowOut * opacity)).catch(() => undefined);
          }),
        );
        if (this.autoReflowEpoch !== epoch || !this.stageNow) return;
        // フェードアウト中に行われた追加・削除・表情変更を最新の StageState からまとめて取り込む。
        const stage = structuredClone(this.stageNow);
        this.autoReflowShowing = true;
        const fade = this.autoReflowIn;
        const entrances = new Map(this.autoReflowEntrances);
        this.autoReflowEntrances.clear();
        this.autoReflowExits.clear();
        this.autoReflowDirty = false;
        await Promise.all([...this.spriteEls.keys()].filter((name) => !(name in stage.sprites)).map((name) => this.hideSprite(name, 0)));
        if (this.autoReflowEpoch !== epoch) return;
        await Promise.all(Object.keys(stage.sprites).map((name) => this.showSprite(name, stage, 0, true, true, undefined, false, false, true)));
        if (this.autoReflowEpoch !== epoch) return;
        // 個別の登場アニメーションが途中でキャンセルされても残りの立ち絵の表示を完了させる
        await Promise.all([...this.spriteEls].map(([name, entry]) => this.moveSprite(entry.el, "in", entrances.get(name), fade).catch(() => undefined)));
      }
    };
    const job = work().finally(() => {
      if (this.autoReflowJob === job) this.autoReflowJob = null;
    });
    this.autoReflowJob = job;
    void job.catch((error) => console.warn("自動配置の更新に失敗しました", error));
    return job;
  }

  private trackSprite(who: string, job: Promise<void>): Promise<void> {
    const settled = job.then(
      () => undefined,
      () => undefined,
    );
    this.spritesPlacing.set(who, settled);
    void settled.then(() => {
      if (this.spritesPlacing.get(who) === settled) this.spritesPlacing.delete(who);
    });
    return job;
  }

  /**
   * 立ち絵を表示または差し替える。新規表示はフェードインし、表示中の差し替えは TyranoScript（tatie）互換の 4 パターンで遷移する:
   * - 画像・配置枠ともに同一: 即座に完了
   * - 画像のみ同一で配置枠が変化: 半分の時間でフェードアウトし、枠を更新して残り半分でフェードイン（slide=true なら消さずにスライド）
   * - 配置枠のみ同一で画像が変化: 画像を重ねてクロスフェード（cross=false なら新画像の完全表示後に旧画像を除去）
   * - 画像・配置枠ともに変化: 旧立ち絵のスナップショットを残してクロスフェード
   * after=true（@chara swap=after）の場合、移動先に退場中の他キャラがいれば退場完了を待ってから出現させ、半透明同士の重なりを防ぐ。
   */
  private async showSprite(who: string, stage: StageState, fade: number, wait: boolean, cross: boolean, enter?: SpriteMotion, slide = false, after = true, setupHidden = false): Promise<void> {
    const token = this.nextSpriteToken(who);
    const live = () => this.spriteTokens.get(who) === token;
    const r = await this.resolveSprite(who, stage);
    if (!r) return;
    const img = await this.image(r.url);
    const boxes = await this.layoutSprites(stage);
    const box = boxes.get(who);
    if (!box || !live()) return;
    let vacated: Promise<unknown> | undefined;
    const standing = this.spriteEls.get(who);
    if (after && (!standing || !samePlace(standing.box, box))) {
      const leaving = [...this.leavingSprites.values()].filter((l) => l.who !== who && samePlace(l.box, box));
      if (leaving.length > 0) vacated = Promise.all(leaving.map((l) => l.done));
    }
    if (vacated && !standing) {
      await vacated;
      if (!live()) return;
    }
    const flip = stage.sprites[who]?.flip === true;
    // 左右反転時の回転軸（配置枠幅に対する比率。cast.json の frame.flipAxis、未指定時は中央 0.5）
    const axis = flipAxisRatio(r.variant.frame, img.naturalWidth);
    // 自動配置が有効な場合は他の立ち絵も新しい配置へ移動させる。
    const moveMs = this.skipping ? 0 : (stage.spriteConfig?.moveTime ?? fade);
    const jobs: Promise<unknown>[] = setupHidden ? [] : this.placeSprites(boxes, moveMs, who, stage.spriteConfig?.easing);

    const existing = this.spriteEls.get(who);
    if (!existing) {
      const el = document.createElement("div");
      el.className = "sprite";
      // カスタム演出（立ち絵の移動や揺れ）から対象キャラクターの DOM 要素を特定するための属性。
      el.dataset.who = who;
      this.markSource(el);
      el.style.opacity = "0";
      el.append(img);
      const entry: SpriteElement = { el, image: r.url, box };
      watchPartCanvases(entry);
      this.attachPart(who, entry, r.variant, r.at);
      applyFrame(entry, box, flip, axis);
      applyZ(el, stage.sprites[who]?.z);
      this.sprites.append(el);
      this.spriteEls.set(who, entry);
      this.applyFocus(false);
      void this.applyTones(stage, 0, who);
      this.applyDofSprite(who, el, stage);
      if (!setupHidden) jobs.push(this.moveSprite(el, "in", enter, fade));
    } else {
      this.markSource(existing.el);
      applyZ(existing.el, stage.sprites[who]?.z);
      if (setupHidden) {
        // 非表示状態で配置枠と差分画像のみ更新する（直下の img 以外の漫符・パーツ要素は維持する）。
        this.sprites.querySelectorAll(`[data-snapshot="${CSS.escape(who)}"]`).forEach((n) => n.remove());
        endDissolve(existing.el);
        const images = [...existing.el.querySelectorAll<HTMLImageElement>(":scope > img")];
        images.slice(0, -1).forEach((image) => image.remove());
        const base = images.at(-1);
        if (base) {
          finishFiniteAnimations(base);
          base.style.opacity = "1";
          base.src = r.url;
        }
        existing.image = r.url;
        applyFrame(existing, box, flip, axis);
        existing.el.style.opacity = "0";
      } else jobs.push(this.changeSprite(who, existing, r.url, box, flip, axis, fade, cross, live, slide, vacated));
      this.attachPart(who, existing, r.variant, r.at);
    }
    if (wait || setupHidden) await Promise.all(jobs);
  }

  /** 既存立ち絵の差分・配置枠を切り替える。vacated が渡された場合は移動先の退場完了を待ってから出現させる（showSprite の after 用）。 */
  private async changeSprite(who: string, entry: SpriteElement, url: string, box: Box, flip: boolean, axis: number, ms: number, cross: boolean, live: () => boolean, slide = false, vacated?: Promise<unknown>): Promise<void> {
    const { el } = entry;
    // 立ち絵ルート要素と直下の img の有限アニメーションのみ完了させ、漫符など子要素のアニメーションは維持する。
    const images = [...el.querySelectorAll<HTMLImageElement>(":scope > img")];
    finishFiniteAnimations(el, ...images);
    this.sprites.querySelectorAll(`[data-snapshot="${CSS.escape(who)}"]`).forEach((n) => n.remove());
    endDissolve(el);
    images.slice(0, -1).forEach((i) => i.remove());
    el.style.opacity = "1";
    const base = images.at(-1)!;
    base.style.opacity = "1";

    const sameImage = entry.image === url;
    const current = { x: parseFloat(el.style.left), y: parseFloat(el.style.top), width: parseFloat(el.style.width), height: parseFloat(el.style.height) };
    const sameFrame = sameBox(current, box);
    // トランジション完了前に別キャラクターが登場しても、移動先座標を古い配置と誤認して二重にスライドさせないよう先に box を更新する。
    entry.box = box;
    const swap = () => {
      base.src = url;
      entry.image = url;
    };

    /** 移動先の退場完了を待機する。待機中に次の立ち絵切り替えが始まった場合は false を返す。 */
    const vacant = async () => {
      if (!vacated) return true;
      await vacated;
      return live();
    };
    if (ms === 0 || (sameImage && sameFrame)) {
      if (!sameFrame && !(await vacant())) return;
      applyFrame(entry, box, flip, axis);
      swap();
      return;
    }
    if (slide && !sameFrame) {
      // slide=true で配置枠が変わる場合はフェードアウトせず新座標へスライドさせる（画像も変わる場合はスライドしながらクロスフェード）
      if (!(await vacant())) return;
      const from = geometry(current);
      applyFrame(entry, box, flip, axis);
      const moving = el.animate([from, geometry(box)], { duration: ms, easing: "ease" }).finished.then(() => undefined, () => undefined);
      if (sameImage) return moving;
      const next = base.cloneNode() as HTMLImageElement;
      next.src = url;
      next.style.opacity = "0";
      base.after(next);
      entry.image = url;
      await Promise.all([moving, this.fade(base, 0, ms), this.fade(next, 1, ms)]);
      if (live()) base.remove();
      return;
    }
    if (sameImage) {
      const first = Math.floor(ms / 2);
      await this.fade(el, 0, first);
      if (!live() || !(await vacant())) return;
      applyFrame(entry, box, flip, axis);
      swap();
      await this.fade(el, 1, ms - first);
      return;
    }
    if (sameFrame) {
      applyFrame(entry, box, flip, axis);
      const next = base.cloneNode() as HTMLImageElement;
      next.src = url;
      next.style.opacity = "0";
      base.after(next);
      entry.image = url;
      if (cross) {
        // 半透明画像同士の単純重畳による背景の透けを防ぐため、plus-lighter 加算合成で不透明度を維持する。
        if (PLUS_LIGHTER) {
          el.style.isolation = "isolate";
          base.style.mixBlendMode = next.style.mixBlendMode = "plus-lighter";
        }
        const dissolve = Math.max(1, Math.round(ms * (this.options.extensions?.sprites?.expressionDissolveScale ?? 1)));
        await Promise.all([this.fade(base, 0, dissolve), this.fade(next, 1, dissolve)]);
        next.style.mixBlendMode = "";
        if (live()) el.style.isolation = "";
      } else {
        await this.fade(next, 1, ms);
        if (!live()) return;
        await this.fade(base, 0, ms);
      }
      if (live()) base.remove();
      return;
    }
    const snapshot = el.cloneNode(true) as HTMLElement;
    delete snapshot.dataset.who;
    snapshot.dataset.snapshot = who;
    snapshot.style.pointerEvents = "none";
    el.after(snapshot);
    if (PLUS_LIGHTER) {
      // 配置枠が異なる新旧 2 つの要素を独立したスタッキングコンテキスト（isolation: isolate）内で plus-lighter 合成する。
      const group = document.createElement("div");
      group.dataset.dissolve = who;
      Object.assign(group.style, { position: "absolute", inset: "0", isolation: "isolate", zIndex: el.style.zIndex, pointerEvents: "none" });
      el.before(group);
      group.append(snapshot, el);
      snapshot.style.mixBlendMode = el.style.mixBlendMode = "plus-lighter";
    }
    applyFrame(entry, box, flip, axis);
    swap();
    el.style.opacity = "0";
    void this.fade(snapshot, 0, ms).then(() => snapshot.remove());
    if (!(await vacant())) return;
    await this.fade(el, 1, ms);
    if (live()) endDissolve(el);
  }

  /** 現在のキャスト定義（開発中のホットリロード時は replaceCast で更新される）。 */
  get cast(): Cast {
    return this.options.cast;
  }

  /** 自動配置ルールを差し替え（開発中の liminalia.json の autoLayout 変更時）、表示中の立ち絵を新しい配置座標へ即時更新する。 */
  async replaceAutoLayout(rules: AutoLayoutRules | undefined, stage: StageState | null): Promise<void> {
    if (JSON.stringify(rules ?? null) === JSON.stringify(this.options.autoLayout ?? null)) return;
    if (rules) this.options.autoLayout = rules;
    else delete this.options.autoLayout;
    if (!stage) return;
    await this.redrawSprites(stage);
  }

  /** 表示中の立ち絵を描き直す。途中で別の場面が復元されたら、古い場面の残りの立ち絵は描かない。 */
  private async redrawSprites(stage: StageState): Promise<void> {
    const epoch = this.stageEpoch;
    for (const who of Object.keys(stage.sprites)) {
      if (epoch !== this.stageEpoch || !this.stageNow?.sprites[who]) continue;
      await this.showSprite(who, stage, 0, true, false);
    }
  }

  private previewImageUrl?: (src: string) => string;

  /** 表示中の画像 URL をキャッシュバスター付き URL 等に差し替える（再生位置、選択肢、実行中の演出は維持する）。 */
  refreshPreviewImages(revise: (src: string) => string, sprites: boolean): void {
    this.previewImageUrl = revise;
    for (const img of this.stage.querySelectorAll<HTMLImageElement>("img[src]")) {
      const src = img.getAttribute("src")!;
      const next = revise(src);
      if (src !== next) img.src = next;
    }
    // パーツ合成立ち絵や顔切り出し画像は Blob URL 化されているため、更新された元画像から再合成する。
    const stage = this.stageNow;
    if (sprites && stage) {
      for (const who of Object.keys(stage.sprites)) void this.trackSprite(who, this.showSprite(who, stage, 0, true, false));
      void this.updateFace();
    }
  }

  async replaceCast(cast: Cast, stage: StageState | null): Promise<void> {
    this.options.cast = cast;
    if (!stage) return;
    await this.redrawSprites(stage);
  }

  private nextSpriteToken(who: string): number {
    const token = (this.spriteTokens.get(who) ?? 0) + 1;
    this.spriteTokens.set(who, token);
    return token;
  }

  /** 退場アニメーション中の立ち絵マップ（要素 → キャラクター名、退場開始時の矩形、完了 Promise）。同一位置への登場待機（swap=after）に使用する。 */
  private readonly leavingSprites = new Map<HTMLElement, { who: string; box: Box; done: Promise<void> }>();

  /** 全員退場の対象。画像の読み込み待ちでまだ要素のない立ち絵も含める（含めないと、退場後に読み込みが終わって現れ、残り続ける）。 */
  private spritesOnStage(): string[] {
    return [...new Set([...this.spriteEls.keys(), ...this.spritesPlacing.keys()])];
  }

  private async hideSprite(who: string, fade: number, exit?: SpriteMotion): Promise<void> {
    this.nextSpriteToken(who);
    this.sprites.querySelectorAll(`[data-snapshot="${CSS.escape(who)}"]`).forEach((n) => n.remove());
    const s = this.spriteEls.get(who);
    if (!s) return;
    this.spriteEls.delete(who);
    // 退場中に applyTones が実行されても SVG <filter> が先に削除されないよう、this.tones から切り離して要素削除後に破棄する
    const leavingTone = this.tones.get(who);
    if (leavingTone) this.tones.delete(who);
    // 退場開始時点でリップシンク（口パク）・まばたき等の動的パーツは停止する（DOM 要素は立ち絵本体と一緒に消去される）
    const part = s.part?.part;
    delete s.part;
    endDissolve(s.el);
    const moving = this.moveSprite(s.el, "out", exit, fade);
    if (fade > 0) {
      const done = moving.then(
        () => undefined,
        () => undefined,
      );
      this.leavingSprites.set(s.el, { who, box: s.box, done });
      void done.then(() => this.leavingSprites.delete(s.el));
    }
    await moving;
    s.el.remove();
    if (leavingTone) {
      cancelAnimationFrame(leavingTone.frame);
      leavingTone.node.parentElement?.remove();
    }
    s.watch?.disconnect();
    part?.dispose();
  }

  /**
   * 立ち絵の登場（in）・退場（out）アニメーションを実行する。不透明度を変化させながら指定方向へのスライド（left / right / top / bottom）または拡縮（zoom）を行う。
   */
  private moveSprite(el: HTMLElement, way: "in" | "out", motion: SpriteMotion | undefined, ms: number): Promise<void> {
    const kind = motion?.kind ?? "fade";
    if (kind === "fade" || ms === 0) return this.fade(el, way === "in" ? 1 : 0, ms);
    const d = motion?.distance ?? 160;
    const away = kind === "zoom" ? { scale: "0.8" } : { translate: kind === "left" ? `${-d}px 0` : kind === "right" ? `${d}px 0` : kind === "top" ? `0 ${-d}px` : `0 ${d}px` };
    const still = kind === "zoom" ? { scale: "1" } : { translate: "0 0" };
    const from = getComputedStyle(el).opacity;
    el.style.opacity = way === "in" ? "1" : "0";
    const frames = way === "in" ? [{ opacity: from, ...away }, { opacity: "1", ...still }] : [{ opacity: from, ...still }, { opacity: "0", ...away }];
    return el.animate(frames, { duration: ms, easing: way === "in" ? "ease-out" : "ease-in" }).finished.then(() => undefined, () => undefined);
  }

  // ---- 立ち絵オーバーレイパーツ（口パク、まばたき、Live2D / Spine 等の動的モデル） ----

  /** 差分定義に対応する動的パーツ（SpritePart）をアタッチまたは差し替える。同種パーツであれば update で差分のみ更新する。 */
  private attachPart(who: string, entry: SpriteElement, own: CastVariant, at: SpritePartVariant): void {
    // キャスト共通の model 設定（cast.json のキャラクター直下）は model 未指定の全差分に継承される。差分側の model が同じ type なら
    // 共通設定に差分のプロパティをマージする（Live2D モデル本体はキャラクター直下に定義し、各差分では表情のみ指定する運用に対応）
    const shared = this.options.cast[who]?.model;
    const model = own.model && shared && own.model.type === shared.type ? { ...shared, ...own.model } : (own.model ?? shared);
    const variant = model && model !== own.model ? { ...own, model } : own;
    const key = model ? `model:${model.type}` : hasFace(variant) ? "face" : "";
    if (entry.part && entry.part.key === key) {
      entry.part.part.update(variant, at);
      return;
    }
    entry.part?.part.dispose();
    delete entry.part;
    entry.el.classList.remove("sprite-covered");
    if (key === "") return;
    let factory: SpritePartFactory | undefined = model
      ? (this.options.extensions?.spriteParts?.[model.type] ?? BUILTIN_SPRITE_PARTS[model.type as keyof typeof BUILTIN_SPRITE_PARTS])
      : createFace;
    if (!factory) {
      console.warn(`立ち絵のモデル ${model!.type} が登録されていません（プラグインの extensions.spriteParts）。画像で表示します: ${who}`);
      if (!hasFace(variant)) return;
      factory = createFace;
    }
    const part = factory({
      who,
      variant,
      ...at,
      el: entry.el,
      asset: (kind, path) => this.options.asset(spriteAssetKind(kind), path),
      skipping: () => this.skipping,
      holdShot: () => this.holdShot(),
    });
    entry.part = { part, key };
    entry.el.classList.toggle("sprite-covered", part.coversImage === true);
    // 配置枠と左右反転の適用後にパーツが生成された場合（同一枠での差分パーツ切り替え時など）も、パーツ側キャンバスに現在の反転状態を同期する
    flipPartCanvases(entry);
    this.startPartLoop();
  }

  private partFrame = 0;

  /** 動的パーツを持つ立ち絵が存在する間、毎フレーム音声レベルに応じた口パク開度を渡すループを開始する。 */
  private startPartLoop(): void {
    if (this.partFrame) return;
    const loop = (now: number) => {
      const level = this.audio.voiceLevel();
      let any = false;
      for (const [who, entry] of this.spriteEls) {
        const part = entry.part?.part;
        if (!part) continue;
        any = true;
        part.tick?.(now, this.mouth(who, now, level));
      }
      this.partFrame = any ? requestAnimationFrame(loop) : 0;
    };
    this.partFrame = requestAnimationFrame(loop);
  }

  /** 現在のステージ状態（コマンド実行およびロードのたびに更新）。話者フォーカス、吹き出し配置、文字送り効果音などの参照用。 */
  private stageNow: StageState | null = null;
  /** 直前ページでフォーカスされていた話者（発話開始ページでのみジャンプ演出を入れるための比較用）。 */
  private focusedSpeaker: string | null = null;

  /** 指定した話者名に対応するキャスト ID 集合を返す（キャスト ID 一致または cast.speaker 一致）。 */
  private speakingCast(speaker: string | null): Set<string> {
    const out = new Set<string>();
    if (!speaker) return out;
    for (const who of this.spriteEls.keys()) if ((this.options.cast[who]?.speaker ?? who) === speaker) out.add(who);
    return out;
  }

  /** パララックス奥行きプレーン要素（@plane）のマップ（プレーン名 → 画像要素・奥行き・前後フラグ）。 */
  private readonly planeEls = new Map<string, { el: HTMLImageElement; image: string; depth: number; front: boolean }>();

  /** 奥行きプレーン要素を StageState に同期する（削除されたものを消去、新規分を追加し、depth 順に重ね順を整える）。 */
  private async syncPlanes(stage: StageState, ms: number): Promise<void> {
    const epoch = this.stageEpoch;
    const want = stage.planes ?? {};
    const jobs: Promise<unknown>[] = [];
    for (const [name, p] of [...this.planeEls]) {
      const w = want[name];
      if (w && w.image === p.image && (w.front === true) === p.front) {
        p.depth = w.depth;
        continue;
      }
      this.planeEls.delete(name);
      jobs.push(this.fade(p.el, 0, ms).then(() => p.el.remove()));
    }
    for (const [name, w] of Object.entries(want)) {
      if (this.planeEls.has(name)) continue;
      const el = await this.image(this.options.asset("backgrounds", w.image));
      if (epoch !== this.stageEpoch) return;
      el.className = "plane";
      el.dataset.plane = name;
      el.style.opacity = "0";
      this.planeEls.set(name, { el, image: w.image, depth: w.depth, front: w.front === true });
      jobs.push(this.fade(el, 1, ms));
    }
    // depth が大きい（奥にある）要素ほど背面に配置する。背景側プレーンは背景画像の前面、前景側プレーンは前景画像レイヤーの最背面から順に並べる
    for (const front of [false, true]) {
      const list = [...this.planeEls.values()].filter((p) => p.front === front).sort((a, b) => b.depth - a.depth);
      const parent = front ? this.images : this.background;
      if (front) parent.prepend(...list.map((p) => p.el));
      else parent.append(...list.map((p) => p.el));
    }
    finishFiniteAnimations(this.camera);
    this.placePlanes(stage.camera);
    await Promise.all(jobs);
  }

  /** 現在のカメラパラメータに応じたパララックス変換行列を全プレーン要素に適用する。 */
  private placePlanes(camera: CameraParams): void {
    for (const p of this.planeEls.values()) p.el.style.transform = planeTransform(camera, p.depth);
  }

  /**
   * 被写界深度（@dof）を適用し、ピント対象外のレイヤー（および特定キャラ合焦時の他キャラ立ち絵）にブラーをかける。
   * レイヤーは --dof-layer、立ち絵は --dof-sprite CSS 変数で制御し、CSS filter transition で ms かけて遷移させる。
   * WebKit では通常の transition 時間（200ms）のまま filter: none へ戻すと遷移が途中で止まり数 px のブラーが残ることがあるため、
   * 完了後に transition 時間を一旦 0ms にして強制リフローで値を確定させてから元の時間に戻す。
   */
  private async applyDof(stage: StageState, ms: number): Promise<void> {
    const dof = stage.dof;
    const blur = (px: number) => (dof && px > 0 ? `blur(${px}px)` : "");
    const layers: [HTMLElement, number][] = [
      [this.background, dof && dof.on !== "background" ? dof.blur : 0],
      [this.sprites, dof?.on === "background" ? dof.blur : 0],
      [this.images, dof ? dof.blur : 0],
    ];
    this.camera.style.setProperty("--dof-time", `${ms}ms`);
    this.sprites.style.setProperty("--sprite-filter-time", `${ms}ms`);
    for (const [el, px] of layers) el.style.setProperty("--dof-layer", blur(px));
    for (const [who, entry] of this.spriteEls) this.applyDofSprite(who, entry.el, stage);
    // ブラー遷移は CSS transition で実行され（早送り時は最終状態へ進む）、完了待機も delay() で早送りに連動する
    if (ms > 0) await this.delay(ms);
    this.camera.style.setProperty("--dof-time", "0ms");
    this.sprites.style.setProperty("--sprite-filter-time", "0ms");
    void this.sprites.offsetWidth;
    this.camera.style.removeProperty("--dof-time");
    this.sprites.style.removeProperty("--sprite-filter-time");
  }

  /** キャラクター合焦の被写界深度（on="chara"）において、合焦対象以外の立ち絵に半分の強度のブラーを適用する。 */
  private applyDofSprite(who: string, el: HTMLElement, stage: StageState): void {
    const dof = stage.dof;
    if (dof?.on === "chara" && dof.who !== who && dof.blur > 0) el.style.setProperty("--dof-sprite", `blur(${dof.blur / 2}px)`);
    else el.style.removeProperty("--dof-sprite");
  }

  /** 立ち絵ごとの現在適用中の色調行列と SVG <feColorMatrix> フィルタ要素。 */
  private readonly tones = new Map<string, { matrix: number[]; node: SVGFEColorMatrixElement; id: string; frame: number }>();
  private toneDefs: SVGSVGElement | null = null;

  /** 全立ち絵に直近で適用した背景連動の色調名。 */
  private backgroundToneNow: string | null = null;

  private atmosphereToken = 0;
  private atmosphereKey = "";

  /** 現在のステージ状態と UI 設定から実効的な空気感プリセットを解決する。 */
  private currentAtmosphere(stage: StageState | null | undefined): ResolvedAtmosphere | null {
    return resolveAtmosphere(stage?.atmosphere, this.ui?.atmosphere);
  }

  /** 背景画像に適用する色調名を解決する（@bg の grade= 指定を優先し、未指定時は空気感プリセットの bgGrade を用いる）。 */
  private effectiveBackgroundGrade(explicit: string | undefined, stage: StageState | null | undefined): string | undefined {
    if (explicit !== undefined && explicit !== "") return explicit;
    return this.currentAtmosphere(stage)?.bgGrade;
  }

  /**
   * 場面の空気感レイヤー（環境光ベール・周辺減光）、背景の色調フィルタ、立ち絵の環境色調を同期する。
   * syncTones=true の場合は背景画像の filter と立ち絵の色調も ms かけて遷移させる。
   */
  private async applyAtmosphere(stage: StageState | null | undefined, ms: number, syncTones: boolean): Promise<void> {
    const resolved = this.currentAtmosphere(stage);
    const key = resolved ? JSON.stringify(resolved) : "";
    const token = ++this.atmosphereToken;
    const jobs: Promise<unknown>[] = [];
    if (key !== this.atmosphereKey || (resolved === null && this.atmosphere.childElementCount > 0)) {
      this.atmosphereKey = key;
      const previous = [...this.atmosphere.children] as HTMLElement[];
      let veil: HTMLDivElement | null = null;
      if (resolved) {
        veil = document.createElement("div");
        veil.className = "fill lm-atmosphere-veil";
        veil.dataset.preset = resolved.preset;
        veil.style.setProperty("--atmo-bloom-bg", resolved.bloomBg);
        veil.style.setProperty("--atmo-bloom", String(resolved.bloom / 100));
        veil.style.setProperty("--atmo-vignette-bg", resolved.vignetteBg);
        veil.style.setProperty("--atmo-vignette", String(resolved.vignette / 100));
        this.atmosphere.append(veil);
      }
      if (ms <= 0) {
        for (const p of previous) p.remove();
      } else {
        if (veil) {
          jobs.push(veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: "ease" }).finished.then(() => undefined, () => undefined));
        }
        for (const p of previous) {
          jobs.push(
            p.animate([{ opacity: getComputedStyle(p).opacity || "1" }, { opacity: 0 }], { duration: ms, easing: "ease", fill: "forwards" })
              .finished.then(() => p.remove(), () => p.remove()),
          );
        }
      }
    }
    if (syncTones) {
      for (const img of this.background.querySelectorAll<HTMLElement>("img[data-bg]")) {
        const nextFilter = backgroundGrade(this.effectiveBackgroundGrade(img.dataset.grade, stage), this.ui);
        if (img.style.filter !== nextFilter) {
          img.style.transition = ms > 0 ? `filter ${ms}ms ease` : "";
          img.style.filter = nextFilter;
        }
      }
      if (stage) jobs.push(this.applyTones(stage, ms));
      if (ms > 0) jobs.push(this.delay(ms));
    }
    if (jobs.length > 0) await Promise.all(jobs);
    if (syncTones && ms > 0 && token === this.atmosphereToken) {
      for (const img of this.background.querySelectorAll<HTMLElement>("img[data-bg]")) img.style.removeProperty("transition");
    }
  }

  /** 現在の背景および空気感プリセットが立ち絵に適用する色調名を解決する（@bg の tone= 指定 → ui.backgroundTones → 空気感プリセットの spriteTone の順）。 */
  private backgroundTone(stage: StageState): string | null {
    if (stage.background && stage.backgroundTone?.image === stage.background && stage.backgroundTone.tone === "none") return null;
    return backgroundToneName(stage.background, stage.backgroundTone, this.ui?.backgroundTones) ?? this.currentAtmosphere(stage)?.spriteTone ?? null;
  }

  /** 背景連動の色調名が変化していれば、全立ち絵の色調を ms かけて更新する。 */
  private followBackgroundTone(stage: StageState, ms: number): void {
    if (this.backgroundTone(stage) !== this.backgroundToneNow) void this.applyTones(stage, ms);
  }

  /** 立ち絵の色調フィルタ（@tone 個別指定および背景色調）を StageState に同期する。only 指定時は該当キャラクターのみ更新する。 */
  private async applyTones(stage: StageState, ms: number, only?: string): Promise<void> {
    const jobs: Promise<void>[] = [];
    const background = this.backgroundTone(stage);
    if (only === undefined) this.backgroundToneNow = background;
    for (const [who, entry] of this.spriteEls) {
      if (only !== undefined && who !== only) continue;
      const name = spriteToneName(stage.tones, who, background);
      const tone = findTone(name, this.ui?.tones);
      if (tone === undefined) console.warn(`色調がありません: ${name}`);
      jobs.push(this.toneTo(who, entry.el, toneMatrix(tone), ms));
    }
    // 退場済み立ち絵の未使用 SVG フィルタを破棄する
    for (const [who, t] of this.tones) {
      if (this.spriteEls.has(who)) continue;
      cancelAnimationFrame(t.frame);
      t.node.parentElement?.remove();
      this.tones.delete(who);
    }
    await Promise.all(jobs);
  }

  private toneTo(who: string, el: HTMLElement, target: number[], ms: number): Promise<void> {
    const identity = target.every((v, i) => Math.abs(v - IDENTITY_MATRIX[i]!) < 1e-6);
    let t = this.tones.get(who);
    if (!t) {
      if (identity) {
        el.style.removeProperty("--tone-filter");
        return Promise.resolve();
      }
      this.toneDefs ??= document.createElementNS("http://www.w3.org/2000/svg", "svg");
      if (!this.toneDefs.isConnected) {
        this.toneDefs.setAttribute("aria-hidden", "true");
        Object.assign(this.toneDefs.style, { position: "absolute", width: "0", height: "0", overflow: "hidden" });
        this.stage.append(this.toneDefs);
      }
      const id = `lm-tone-${++toneSerial}`;
      const filter = document.createElementNS("http://www.w3.org/2000/svg", "filter");
      filter.id = id;
      filter.setAttribute("color-interpolation-filters", "sRGB");
      const node = document.createElementNS("http://www.w3.org/2000/svg", "feColorMatrix");
      node.setAttribute("type", "matrix");
      filter.append(node);
      this.toneDefs.append(filter);
      t = { matrix: [...IDENTITY_MATRIX], node, id, frame: 0 };
      this.tones.set(who, t);
    }
    const entry = t;
    cancelAnimationFrame(entry.frame);
    el.style.setProperty("--tone-filter", `url(#${entry.id})`);
    const set = (m: number[]) => {
      entry.matrix = m;
      entry.node.setAttribute("values", m.map((v) => v.toFixed(4)).join(" "));
    };
    const finish = () => {
      set(target);
      if (identity) el.style.removeProperty("--tone-filter");
    };
    if (ms <= 0) {
      finish();
      return Promise.resolve();
    }
    const from = entry.matrix;
    const start = performance.now();
    let skipped = false;
    const off = this.fastForwardHook()(() => (skipped = true));
    return new Promise((resolve) => {
      const step = (now: number) => {
        const k = skipped ? 1 : Math.min(1, (now - start) / ms);
        if (k >= 1) {
          off();
          finish();
          return resolve();
        }
        set(mixMatrix(from, target, k));
        entry.frame = requestAnimationFrame(step);
      };
      entry.frame = requestAnimationFrame(step);
    });
  }

  /**
   * ページ送り直後の最初のコマンド実行時に、前ページの話者名と本文をクリアする（TyranoScript の [p] 改ページと同等。ウィンドウ枠は維持）。
   * 話者フォーカスと顔ウィンドウは次の本文ページまで維持する（表情変更コマンド等でフォーカスが一瞬外れて戻るのを防ぐため）。
   * ui.message.keepText=true または @bg keep-text=true の場合は消去しない。NVL およびチャット対話モードでは何もしない。
   */
  private clearAfterPage(name: string, args: Record<string, Value>): void {
    if (this.ui?.message?.keepText === true || (name === "bg" && args["keep-text"] === true)) return;
    if (this.inDialogue || this.message.classList.contains("nvl")) return;
    this.setName("");
    this.clearText();
    this.placeBalloon();
  }

  /**
   * wait=true の @chara で新規キャラクターの登場を待機する間、前ページの話者名と本文をクリアする（前話者の名前と新規登場キャラがずれて見えるのを防ぐ）。
   * 地の文および登場キャラクター自身の台詞は維持し、NVL・チャットモードや ui.chara.keepText=true の場合も維持する。
   */
  private clearForEntrance(who: string): void {
    const speaker = this.speaker;
    if (this.ui?.chara?.keepText === true || speaker === null || this.inDialogue || this.message.classList.contains("nvl")) return;
    if ((this.options.cast[who]?.speaker ?? who) === speaker) return;
    this.speaker = null;
    this.setName("");
    this.clearText();
    this.applyFocus(false);
    this.placeBalloon();
    void this.updateFace();
  }

  private applyFocus(page: boolean): void {
    // 個別指定は @chara-config（spriteConfig）を優先し、未指定項目はプロジェクト設定（ui.chara）にフォールバックする
    const c = this.stageNow?.spriteConfig;
    const base = this.ui?.chara;
    const speaking = this.speakingCast(this.speaker);
    // 同時発話している副話者（coSpeakers）もフォーカス対象に含める
    for (const w of this.coSpeakers) for (const x of this.spriteEls.has(w) ? [w] : this.speakingCast(w)) speaking.add(x);
    const focus = c?.focus ?? base?.focus ?? "none";
    const dim = c?.dim ?? base?.dim ?? 0.6;
    const lower = c?.lower ?? base?.lower ?? 12;
    for (const [who, entry] of this.spriteEls) {
      const off = focus !== "none" && speaking.size > 0 && !speaking.has(who);
      const parts: string[] = [];
      if (off && (focus === "dim" || focus === "dim-blur" || focus === "dim-lower")) parts.push(`brightness(${dim})`);
      if (off && (focus === "blur" || focus === "dim-blur")) parts.push("blur(2px)");
      entry.el.style.setProperty("--focus-filter", parts.join(" "));
      // 立ち位置を下げる演出（lower）は margin-top 相当の CSS 変数で適用する（配置の top、登場退場の translate、@kanim の transform と競合させない）
      if (off && (focus === "lower" || focus === "dim-lower") && lower > 0) entry.el.style.setProperty("--focus-lower", `${lower}px`);
      else entry.el.style.removeProperty("--focus-lower");
    }
    if (page && (c?.jump ?? base?.jump) && this.speaker !== this.focusedSpeaker && !this.skipping) {
      for (const who of speaking) {
        this.spriteEls.get(who)?.el.animate([{ translate: "0 0" }, { translate: "0 -16px", offset: 0.4 }, { translate: "0 0" }], { duration: 320, easing: "ease-out" });
      }
    }
    if (page) this.focusedSpeaker = this.speaker;
  }

  /**
   * 吹き出し表示（@balloon on）: 話者の立ち絵が表示されていればメッセージ枠をその立ち絵の上部に吹き出しとして配置する。
   * 立ち絵が表示されていない台詞では明示座標（x, y）があればそこへ配置し、無ければ（地の文と同様に）通常のメッセージウィンドウ位置へ戻す。
   * しっぽの水平位置（tail-x）や非表示（tail=none）の指定にも対応し、立ち絵がある場合は上部配置なら下向き・下部配置なら上向きに自動調整する。
   */
  private placeBalloon(): void {
    const balloon = this.stageNow?.balloon;
    const nvl = this.message.classList.contains("nvl");
    const who = balloon && !nvl ? [...this.speakingCast(this.speaker)][0] : undefined;
    const box = who ? this.spriteEls.get(who)?.box : undefined;
    const fixed = balloon && !nvl && !box && this.speaker !== null && balloon.x !== undefined && balloon.y !== undefined;
    const m = this.message;
    if (!balloon || (!box && !fixed)) {
      if (m.classList.contains("balloon")) {
        m.classList.remove("balloon", "balloon-below", "balloon-no-tail");
        m.style.removeProperty("--balloon-tail");
        // 吹き出し解除時はプロジェクト設定（ui.message）または CSS 既定のウィンドウ位置に戻す
        this.setUi(this.baseUi);
      }
      return;
    }
    m.classList.toggle("balloon-no-tail", balloon.tail === "none");
    // メッセージ枠は UI 座標系（uiSpace）、立ち絵矩形はステージ論理座標系のためスケール換算する
    const scale = uiScale(this.screen);
    const { width: STAGE_W, height: STAGE_H } = uiSpace(this.screen);
    const tailAt = (width: number, auto: number) => `${Math.round(Math.max(24, Math.min(width - 24, balloon.tailX ?? auto)))}px`;
    if (!box) {
      // 立ち絵なしの台詞（画面外の声など）: 指定座標に配置し、しっぽは下向き（tail=up 指定時は上向き）にする
      const width = Math.min(STAGE_W - 32, balloon.width ?? 520);
      m.classList.add("balloon");
      m.classList.toggle("balloon-below", balloon.tail === "up");
      Object.assign(m.style, { left: `${balloon.x}px`, right: "auto", top: `${balloon.y}px`, bottom: "auto", width: `${width}px`, height: "auto", minHeight: "0" });
      m.style.setProperty("--balloon-tail", tailAt(width, width / 2));
      return;
    }
    const center = (box.x + box.width / 2) / scale;
    // 立ち絵上端付近（枠上端から 6%）を基準とし、上方に 2 行分の余白があれば立ち絵の上部、無ければ左右の空き領域に配置する
    const head = (box.y + box.height * 0.06) / scale;
    const ABOVE = 150;
    m.classList.add("balloon");
    m.classList.remove("balloon-below");
    if (head - 16 >= ABOVE) {
      const width = Math.min(STAGE_W - 32, balloon.width ?? 520);
      const left = Math.round(Math.max(16, Math.min(STAGE_W - width - 16, center - width / 2)));
      Object.assign(m.style, { left: `${left}px`, right: "auto", top: "auto", bottom: `${Math.round(STAGE_H - (head - 16))}px`, width: `${width}px`, height: "auto", minHeight: "0" });
      m.classList.remove("balloon-below");
      m.style.setProperty("--balloon-tail", tailAt(width, center - left));
      return;
    }
    // 上部にも左右にも余白がない場合は顎の下付近（枠上端から 42%）に配置し、しっぽを上向きにする（他キャラの顔を塞がない位置）
    const width = Math.min(STAGE_W - 32, balloon.width ?? 520);
    const left = Math.round(Math.max(16, Math.min(STAGE_W - width - 16, center - width / 2)));
    const top = Math.round(Math.max(16, Math.min(STAGE_H - 180, (box.y + box.height * 0.42) / scale)));
    m.classList.add("balloon-below");
    Object.assign(m.style, { left: `${left}px`, right: "auto", top: `${top}px`, bottom: "auto", width: `${width}px`, height: "auto", minHeight: "0" });
    m.style.setProperty("--balloon-tail", tailAt(width, center - left));
  }

  /** 文字送り効果音（@text-sound）を文字表示中 every 文字ごとに再生する。停止用の解除関数を返す。 */
  private textSound(chars: number, perChar: number): () => void {
    const sounds = this.stageNow?.textSound;
    const s = sounds ? ((this.speaker !== null ? sounds[this.speaker] : undefined) ?? sounds[""]) : undefined;
    if (!s || this.skipping || perChar <= 0) return () => undefined;
    let left = Math.ceil(chars / s.every);
    const play = () => {
      if (left-- <= 0 || this.skipping) return stop();
      this.audio.playBlip(s.file, s.volume);
    };
    const timer = setInterval(play, perChar * s.every);
    const stop = () => clearInterval(timer);
    play();
    return stop;
  }

  /** 話者名に対応する CastEntry を返す（キャスト ID 一致または cast.speaker 一致、未定義なら undefined）。 */
  private speakerEntry(speaker: string | null): CastEntry | undefined {
    if (!speaker) return undefined;
    const who = castForSpeaker(this.options.cast, speaker);
    return who ? this.options.cast[who] : undefined;
  }

  /**
   * 現在ページの話者別スタイル（cast.json の text / nameImage / windowImage）を適用する。
   * 文字スタイルは本文コンテナに CSS 変数で付与し（既読色 ui.text.readColor やユーザー選択フォントを優先）、名前画像とウィンドウ画像は話者変更のたびに更新する。
   */
  private applySpeakerLook(speaker: string | null): void {
    const entry = this.speakerEntry(speaker);
    applySpeakerText(this.textTarget, entry?.text);
    if (entry?.nameImage) this.nameEl.style.setProperty("--name-image", cssUrl(this.options.asset("images", entry.nameImage)));
    else this.nameEl.style.removeProperty("--name-image");
    this.speakerWindowImage = entry?.windowImage ?? null;
    if (this.stageNow) this.applyWindowImage(this.stageNow);
  }

  /** 現在話者の専用ウィンドウ画像パス（cast.json の windowImage。@window-image 指定がある場合はそちらを優先）。 */
  private speakerWindowImage: string | null = null;

  /** 指定話者の台詞テキストスタイル定義を返す（cast.json の text。バックログ画面での本文装飾にも使用）。 */
  speakerText(speaker: string): CastEntry["text"] {
    return this.speakerEntry(speaker)?.text;
  }

  /** 現在名前欄に表示中の話者情報（カスタム名前欄 WebPlugin.screens.name への通知用）。 */
  private nameShown: NameShown = { speaker: null, label: "", color: "" };
  private readonly nameListeners = new Set<(name: NameShown) => void>();
  /** カスタム名前欄のルート要素（未初期化時は undefined、カスタム差し替え無しなら null）。 */
  private nameCustom: HTMLElement | null | undefined = undefined;

  /** 名前欄に話者名を表示する（空文字なら非表示）。WebPlugin.screens.name で差し替えられている場合はリスナーへ通知する。 */
  private setName(label: string, speaker: string | null = null): void {
    const color = speaker && label ? this.nameColor(speaker) : "";
    this.nameShown = { speaker: label ? speaker : null, label, color };
    if (this.nameCustom === undefined) {
      const build = this.screens.name;
      this.nameCustom = null;
      if (build) {
        const host = this;
        const el = build({
          get current() {
            return host.nameShown;
          },
          onChange: (listener) => {
            this.nameListeners.add(listener);
            return () => this.nameListeners.delete(listener);
          },
        });
        this.nameEl.replaceChildren(el);
        this.nameEl.classList.add("lm-name-custom");
        this.nameCustom = el;
      }
    }
    if (this.nameCustom) {
      this.nameEl.classList.toggle("is-empty", label === "");
      for (const listener of this.nameListeners) listener(this.nameShown);
      return;
    }
    this.nameEl.textContent = label;
    this.nameEl.style.color = color;
  }

  nameColor(speaker: string): string {
    const cast = this.options.cast;
    const entry = cast[speaker]?.speaker === undefined || cast[speaker]?.speaker === speaker ? cast[speaker] : undefined;
    return (entry ?? Object.values(cast).find((c) => c.speaker === speaker))?.color ?? "";
  }

  /**
   * 指定キャラクターのリップシンク（口パク）開度（0〜1）を返す。該当話者のボイス再生中は音声レベルを返し、
   * ボイス未再生で該当話者のテキストを文字送り中の場合は時間周期で開閉させる。
   */
  private mouth(who: string, now: number, _level: number): number {
    const name = this.options.cast[who]?.speaker ?? who;
    // 再生中のボイスごとに該当話者のリップシンクを駆動する（複数話者の同時発話時は双方とも動かす）
    const voice = this.audio.speakerLevel([name, who]);
    if (voice !== undefined) return voice;
    if ((this.speaker === name || this.coSpeakers.includes(name) || this.coSpeakers.includes(who)) && this.revealing.size > 0 && !this.skipping) return (Math.sin(now / 55) + 1) / 2;
    return 0;
  }

  private shake(time: number, count: number, h: number, v: number, target: HTMLElement): Promise<void> {
    if (time === 0 || this.reduceShake) return Promise.resolve();
    const frames: Keyframe[] = [{ transform: "translate(0, 0)" }];
    for (let i = 0; i < count; i++) {
      const sx = (i % 2 === 0 ? 1 : -1) * h;
      const sy = (i % 2 === 0 ? -1 : 1) * v;
      frames.push({ transform: `translate(${sx}px, ${sy}px)` });
    }
    frames.push({ transform: "translate(0, 0)" });
    return target.animate(frames, { duration: time }).finished.then(() => undefined, () => undefined);
  }

  /** ルールトランジションの輝度マップを取得する（指定画像または組み込みパターンから生成）。 */
  private async ruleLevels(el: HTMLElement, rule: RuleArgs): Promise<RuleLevels> {
    if (rule.image) return ruleFromImage(el, await this.image(this.options.asset("images", rule.image)));
    return ruleFromPattern(el, rule.pattern ?? "wipe-right");
  }

  /**
   * 暗転マスクを表示（show）または解除（hide）する。ルール指定があればルールトランジション、crossfade / fadeIn は不透明度遷移、それ以外は @bg の method と同じアニメーションを使う。
   * 完全に覆った時点で常駐 HUD レイヤーを非表示にし、解除開始時に再表示する（マスクの下で画面と一緒に暗転・明転させるため）。
   */
  private async moveMask(mode: "show" | "hide", method: string, ms: number, rule: RuleArgs | null = null): Promise<void> {
    const token = ++this.maskToken;
    if (mode === "hide") this.setMasked(false);
    await this.runMask(mode, method, ms, rule, token);
    if (token !== this.maskToken) return;
    if (mode === "show") this.setMasked(true);
  }

  private async runMask(mode: "show" | "hide", method: string, ms: number, rule: RuleArgs | null, token: number): Promise<void> {
    if (rule && ms > 0) {
      const fastForward = this.fastForwardHook();
      const levels = await this.ruleLevels(this.mask, rule);
      if (token !== this.maskToken) return;
      return ruleTransition(this.mask, levels, ms, mode, rule.vague, fastForward);
    }
    if (method === "crossfade" || method === "fadeIn" || ms === 0) return this.fade(this.mask, mode === "show" ? 1 : 0, ms);
    this.mask.style.opacity = mode === "show" ? "1" : "0";
    return this.mask.animate(transitionKeyframes(method, mode), { duration: ms, easing: "ease" }).finished.then(() => undefined, () => undefined);
  }

  /** 完全暗転状態クラス（.lm-masked）を切り替え、暗転中は常駐 HUD レイヤーを非表示にする。 */
  private setMasked(on: boolean): void {
    this.stage.classList.toggle("lm-masked", on);
  }

  /** 暗転マスクがアニメーションを完了して画面を完全に覆っている状態か（遷移中は false）。 */
  private maskCovering(): boolean {
    return this.stage.classList.contains("lm-masked") && this.mask.getAnimations().length === 0 && getComputedStyle(this.mask).opacity === "1";
  }

  /** Studio の @camera 編集オーバーレイによる一時的なカメラ上書きパラメータ。 */
  private studioCameraOverride: CameraParams | null = null;
  private studioCameraToken = 0;

  private cameraView(camera: StageState["camera"]): StageState["camera"] {
    if (!isPortrait(this.screen) || this.stageNow?.extra["screen.bgPlace"]) return camera;
    return { ...camera, ...coverCamera(camera, this.screen) };
  }

  /** Studio の @camera 編集オーバーレイからの指示でカメラを一時的に等倍化・ライブ反映・プレビュー再生する。 */
  previewStudioCamera(msg: {
    mode: "neutral" | "live" | "play" | "clear";
    camera?: CameraParams;
    from?: CameraParams;
    durationMs?: number;
    ease?: string;
    yoyo?: boolean;
    restore?: "neutral" | "live";
  }): void {
    const token = ++this.studioCameraToken;
    cancelScriptedAnimations(this.camera);
    for (const p of this.planeEls.values()) cancelScriptedAnimations(p.el);
    const neutral: CameraParams = { zoom: 1, x: 0, y: 0, rotate: 0 };
    const applyImmediate = (c: CameraParams, clamped: boolean) => {
      const view = clamped ? this.cameraView(c) : c;
      this.camera.style.transform = cameraTransform(view);
      this.placePlanes(view);
    };
    if (msg.mode === "clear") {
      this.studioCameraOverride = null;
      applyImmediate(this.stageNow?.camera ?? neutral, true);
      return;
    }
    if (msg.mode === "neutral") {
      this.studioCameraOverride = neutral;
      applyImmediate(neutral, false);
      return;
    }
    if (msg.mode === "live") {
      const c = msg.camera ?? this.stageNow?.camera ?? neutral;
      this.studioCameraOverride = c;
      applyImmediate(c, true);
      return;
    }
    const start = msg.from ?? neutral;
    const target = msg.camera ?? this.stageNow?.camera ?? neutral;
    const duration = Math.max(0, msg.durationMs ?? 1000);
    const ease = msg.ease ?? "ease";
    const fromArgs: Record<string, Value> = {
      "from-zoom": start.zoom,
      "from-x": start.x,
      "from-y": start.y,
      "from-rotate": start.rotate,
    };
    this.studioCameraOverride = msg.yoyo ? start : target;
    const runLeg = (to: CameraParams, a: Record<string, Value>, ms: number) => this.moveCamera(to, a, ms, ease, "lim-studio-camera");
    const done = msg.yoyo
      ? runLeg(target, fromArgs, duration / 2).then(() => (token === this.studioCameraToken ? runLeg(start, {}, duration / 2) : undefined))
      : runLeg(target, fromArgs, duration);
    void done.then(() => {
      if (token !== this.studioCameraToken) return;
      if (msg.restore === "neutral") {
        setTimeout(() => {
          if (token !== this.studioCameraToken) return;
          this.studioCameraOverride = neutral;
          applyImmediate(neutral, false);
        }, 180);
      }
    });
  }

  private moveCamera(camera: StageState["camera"], a: Record<string, Value>, time: number, ease: string, animId?: string): Promise<void> {
    const hasFrom = ["from-zoom", "from-x", "from-y", "from-rotate"].some((k) => a[k] !== undefined);
    // 開始状態は現在の見た目（アニメーション途中ならその時点の計算済み変換行列）から逆算し、ズーム・回転・平行移動を線形に補間する
    const start: CameraParams = hasFrom ? { zoom: num(a["from-zoom"], 1), x: num(a["from-x"]), y: num(a["from-y"]), rotate: num(a["from-rotate"]) } : cameraParams(getComputedStyle(this.camera).transform);
    const end = cameraTransform(this.cameraView(camera));
    this.camera.style.transform = end;
    const timing = { duration: time, easing: EASINGS[ease] ?? "ease" };
    // 奥行きプレーン要素も同じ時間・同じイージングで中間キーフレームを刻んで同期アニメーションさせる（カメラ変換の逆行列と合成するため）
    const planes: Animation[] = [];
    for (const p of this.planeEls.values()) {
      for (const old of p.el.getAnimations()) old.cancel();
      const frames = Array.from({ length: PLANE_STEPS + 1 }, (_, i) => ({ transform: planeTransform(lerpCamera(start, camera, i / PLANE_STEPS), p.depth) }));
      p.el.style.transform = frames.at(-1)!.transform;
      if (time > 0) {
        const anim = p.el.animate(frames, timing);
        if (animId) anim.id = animId;
        planes.push(anim);
      }
    }
    const moving = this.camera.animate([{ transform: cameraTransform(start) }, { transform: end }], timing);
    if (animId) moving.id = animId;
    // 全アニメーションの startTime を同一タイムスタンプに揃える（高負荷時にフレームがずれてパララックス要素が揺れる WebKit の挙動を防ぐ）
    const now = document.timeline?.currentTime;
    if (planes.length && now !== null && now !== undefined) for (const animation of [moving, ...planes]) animation.startTime = now;
    return moving.finished.then(() => undefined, () => undefined);
  }

  /** メッセージウィンドウの背景画像を更新する（未指定時は ui.message.image の既定値に戻る）。 */
  private applyWindowImage(stage: StageState): void {
    // 優先順: @window-image → 話者別のウィンドウ画像（cast.json の windowImage） → ui.message.image
    const image = stage.windowImage ?? this.speakerWindowImage;
    if (image) this.message.style.setProperty("--message-image", cssUrl(this.options.asset("images", image)));
    else this.message.style.removeProperty("--message-image");
    this.message.classList.toggle("has-frame-image", !!(image || this.ui?.message?.image));
  }

  /** セーブ状態に含まれる既読 NVL 段落履歴を再描画する（現在ページの本文はこの直後にランタイムから再送される）。 */
  private async restoreNvlPages(stage: StageState): Promise<void> {
    if (stage.nvl !== true) return;
    const hurry = this.hurry;
    this.hurry = true;
    for (const page of stage.nvlPages ?? []) {
      if (page.choice) {
        // インライン選択肢（ui.choice.position: "inline"）の履歴は選択確定後の静的表示で復元する
        const el = document.createElement("div");
        el.className = "choice-inline is-done";
        for (const [i, o] of page.choice.options.entries()) {
          const line = Object.assign(document.createElement("span"), { textContent: o.text });
          if (i === page.choice.picked) line.className = "is-picked";
          el.append(line);
        }
        this.textEl.append(el);
        continue;
      }
      this.textTarget = this.nvlParagraph(page.speaker, page.label);
      for (const part of page.parts) {
        if ("br" in part) this.textTarget.append(document.createElement("br"));
        else await this.appendText(part.text, part.ruby, part.style);
      }
    }
    this.hurry = hurry;
  }

  /** クリック待ちなしで残された本文（{noclick}）をメッセージウィンドウに復元する（その本文を表示したまま選択肢等でセーブしたデータのロード用）。 */
  private restoreNoclickPage(stage: StageState): void {
    const page = stage.noclickPage;
    if (!page || stage.nvl === true || this.dialogue) return;
    this.setName(page.label ?? page.speaker ?? "", page.speaker);
    this.writeParts(this.textEl, page.parts);
  }

  private nvlParagraph(speaker: string | null, label?: string): HTMLElement {
    const p = document.createElement("p");
    p.className = "nvl-page";
    // 段落出現フェード（ui.nvl.fade）は復元時（hurry）およびスキップ中は省略する
    if (this.hurry || this.skipping) p.style.animation = "none";
    if (speaker) {
      const name = Object.assign(document.createElement("span"), { className: "nvl-name", textContent: label ?? speaker });
      name.style.color = this.nameColor(speaker);
      p.append(name);
    }
    this.textEl.append(p);
    return p;
  }

  /** 言語切り替え後に画面上の常駐テキスト要素を現在の言語で再描画する（Extensions.relocalizers を順次実行。stage は再翻訳済み）。 */
  async relocalize(stage: StageState): Promise<void> {
    for (const relocalize of this.options.extensions?.relocalizers ?? []) await relocalize(this.context, stage);
  }

  /** 直列化された reconcile 処理の実行キュー。 */
  private queuedReconcile: Promise<void> = Promise.resolve();
  private reconciledStage: string | null = null;
  /** 直前の reconcile で適用したステージ状態のうち、本文とウィンドウ開閉（noclickPage, nvlPages, window）を除いた比較用キー。 */
  private reconciledBase: string | null = null;

  /** スナップショットからステージを復元・同期する。同一状態の連続適用時は音声や演出を再始動しない。 */
  reconcile(snapshot: Pick<RuntimeSnapshot, "stage"> & Partial<Pick<RuntimeSnapshot, "dialogue">>, signal?: AbortSignal): Promise<void> {
    const stage = structuredClone(snapshot.stage);
    const dialogue = snapshot.dialogue ? structuredClone(snapshot.dialogue) : null;
    const key = JSON.stringify([stage, dialogue]);
    const { noclickPage: _nc, nvlPages: _np, window: _w, ...base } = stage;
    const baseKey = dialogue ? null : JSON.stringify(base);
    const pending = this.queuedReconcile.then(async () => {
      if (signal?.aborted) return;
      if (this.reconciledStage === key) {
        this.events.emit({ type: "restore", stage });
        return;
      }
      // 背景・立ち絵・BGM 等のステージ状態が同一で、本文とメッセージ枠の開閉のみ変化した場合はステージを再構築せず本文のみ差し替える
      if (baseKey !== null && this.reconciledBase === baseKey && this.reconciledStage !== null && !this.dialogue) {
        this.reconciledStage = null;
        await this.restorePageOnly(stage);
        if (signal?.aborted) return;
        this.reconciledStage = key;
        this.events.emit({ type: "restore", stage });
        return;
      }
      // 復元が途中で中断されると画面だけが新しい状態になる。以前の状態への復元を「適用済み」として省かないよう、先に記録を消す
      this.reconciledStage = null;
      this.reconciledBase = null;
      await this.restore(stage);
      if (signal?.aborted) return;
      if (dialogue) {
        await this.applyPresentation({ ...dialogue.header, revealed: true });
        for (const part of dialogue.page.parts) {
          if (signal?.aborted) return;
          await this.applyPresentation("br" in part ? { type: "br" } : { type: "text", ...part });
        }
      }
      if (signal?.aborted) return;
      this.reconciledStage = key;
      this.reconciledBase = baseKey;
      this.events.emit({ type: "restore", stage });
    });
    this.queuedReconcile = pending.catch(() => {
      // 呼び出し元には pending の reject を伝播させつつ、次回以降の reconcile がブロックされないようキャッシュキーをリセットする。
      this.reconciledStage = null;
      this.reconciledBase = null;
    });
    return pending;
  }

  /** 背景・立ち絵・BGM 等が一致している場合に、本文とメッセージ枠の開閉状態のみを更新する高速パス。 */
  private async restorePageOnly(stage: StageState): Promise<void> {
    this.previewStageKey = this.options.studio ? JSON.stringify(stage) : null;
    this.stageNow = stage;
    this.textEl.replaceChildren();
    this.setName("", null);
    this.lastSpeaker = undefined;
    this.speakerWindowImage = null;
    this.nameEl.style.removeProperty("--name-image");
    this.applyWindowImage(stage);
    await this.restoreNvlPages(stage);
    this.restoreNoclickPage(stage);
    this.setMessageVisible(stage.window);
    this.applyFocus(false);
    this.placeBalloon();
    void this.updateFace();
  }

  private async restore(stage: StageState): Promise<void> {
    // 復元前のステージで進行中だった非同期演出（@scene-change, @bg, @mask, @wait, カメラ, 画面揺れ等）の後続ステップを無効化する。
    this.stageEpoch++;
    this.bgToken++;
    this.maskToken++;
    if (this.rushFrame) {
      cancelAnimationFrame(this.rushFrame);
      this.rushFrame = 0;
    }
    this.rushing.clear();
    cancelScriptedAnimations(this.mask);
    cancelScriptedAnimations(this.camera);
    cancelScriptedAnimations(this.quake);
    cancelScriptedAnimations(this.background, true);
    for (const entry of [...this.fastForwards]) {
      this.fastForwards.delete(entry);
      entry.finish();
    }
    // 破棄される前ページの文字送り状態が残って復元後ページの初回クリック入力を消費しないよう、すべて完了させておく。
    for (const finish of [...this.revealing]) finish();
    this.previewGlyph?.remove();
    this.previewGlyph = null;
    this.previewStageKey = this.options.studio ? JSON.stringify(stage) : null;
    this.previewPage = null;
    this.reusingPage = false;
    this.previousParts = null;
    this.cancelAutoReflow();
    this.stageNow = stage;
    // 単発演出のスコープ（EffectScope）とメッセージ枠の一時非表示カウントを復元前にクリアする
    this.disposeScopes(false);
    this.notices.clear();
    this.windowHolds = 0;
    this.message.classList.remove("lm-window-held");
    this.lastSpeaker = undefined;
    // DialogueView の非同期ページ開始待機（入力中表示など）が残っていれば無効化する
    this.dialogueToken++;
    this.inDialogue = false;
    this.unquote = null;
    this.syncDialogue();
    this.setMessageSuppressed(stage.windowSuppressed === true);
    this.staleText = stage.windowSuppressed === true;
    this.background.replaceChildren();
    for (const entry of this.spriteEls.values()) {
      entry.watch?.disconnect();
      entry.part?.part.dispose();
    }
    this.sprites.replaceChildren();
    this.spriteEls.clear();
    this.leavingSprites.clear();
    for (const t of this.tones.values()) {
      cancelAnimationFrame(t.frame);
      t.node.parentElement?.remove();
    }
    this.tones.clear();
    for (const who of this.spriteTokens.keys()) this.nextSpriteToken(who);
    this.setNvl(stage.nvl === true, stage.nvlStyle);
    this.setVertical(stage);
    // 話者別のウィンドウ・名前画像は次のページイベントで再設定されるためリセットする
    this.speakerWindowImage = null;
    this.nameEl.style.removeProperty("--name-image");
    this.applyWindowImage(stage);
    await this.restoreNvlPages(stage);
    this.restoreNoclickPage(stage);
    this.audio.stopAll(stage.bgm?.paused || stage.bgm?.position !== undefined ? undefined : stage.bgm?.file);
    this.audioMix = stage.audioMix;
    this.audio.setMix(this.audioMix ? this.ui?.sound?.mixes?.[this.audioMix] : undefined);
    for (const p of this.planeEls.values()) p.el.remove();
    this.planeEls.clear();
    const spriteKeys = Object.keys(stage.sprites);
    // 背景・奥行きプレーン・立ち絵の画像を並列に読み込み・デコードしてから決定順で DOM に配置する。
    await Promise.all([
      this.reconcileBackground(stage, 0, true, "crossfade", false, false, undefined, false),
      this.syncPlanes(stage, 0),
      ...spriteKeys.map(async (who) => {
        const r = await this.resolveSprite(who, stage);
        if (r) await this.warmImage(r.url, true);
      }),
    ]);
    for (const who of spriteKeys) await this.showSprite(who, stage, 0, true, false);
    this.mask.style.background = stage.mask ?? "#000";
    this.mask.style.opacity = stage.mask ? "1" : "0";
    this.setMasked(!!stage.mask);
    this.setMessageVisible(stage.window);
    const effectiveCamera = this.studioCameraOverride ?? stage.camera;
    this.camera.style.transform = cameraTransform(this.studioCameraOverride ? effectiveCamera : this.cameraView(effectiveCamera));
    this.placePlanes(effectiveCamera);
    this.textSpeed = stage.textSpeed;
    // 一時停止中の音声は再生しない（@resume-bgm は bgm.pausedAt から、@resume-se は先頭から再開される）。
    this.reconcileBgm(stage, 0);
    for (const channel of Object.keys(stage.loopingSe)) this.reconcileLoopingSe(stage, channel, 0);
    this.atmosphereKey = "";
    this.atmosphere.replaceChildren();
    void this.applyAtmosphere(stage, 0, false);
    void this.applyTones(stage, 0);
    this.applyFocus(false);
    void this.applyDof(stage, 0);
    this.placeBalloon();
    void this.updateFace();
    await restorePlay(this, this.context, stage);
    for (const restore of this.options.extensions?.restorers ?? []) await restore(this.context, stage);
    this.lastSprites = "";
    this.noticeSprites(stage);
  }

  // ---- アセットプリフェッチ・画像キャッシュ ----

  /**
   * 後続シナリオで使用されるアセットを先行読み込みする（ランタイムがページ進行ごとに呼び出す）。
   * 画像はデコード済みの HTMLImageElement を LRU キャッシュ（warm）に保持して表示時の再デコードを防ぎ、音声はデコード済みバッファをキャッシュする。
   */
  prefetch(items: PrefetchItem[]): void {
    for (const item of items) {
      let url: string | null = null;
      if (item.kind === "sprite") {
        const entry = this.options.cast[item.who];
        const resolved = entry ? resolveVariant(entry, item.appearance, item.variant) : null;
        const variant = resolved?.variant;
        // パーツ合成立ち絵は合成済み Blob URL を先行生成してキャッシュに乗せる
        if (entry && resolved && variant && variant.parts) {
          void this.spriteUrl(entry.appearances[resolved.appearance], variant);
          continue;
        }
        if (variant) url = withCacheKey(this.options.asset("characters", variant.image), variant.cacheKey);
      } else if (item.folder === "bgm" || item.folder === "se" || item.folder === "voice") {
        this.audio.preload(item.folder, item.path);
        continue;
      } else if (item.folder === "backgrounds" || item.folder === "characters" || item.folder === "images") {
        url = this.options.asset(item.folder, item.path);
      }
      if (url === null || this.warm.has(url)) continue;
      void this.warmImage(url, false);
    }
  }

  /** 画像を読み込んでデコードし LRU キャッシュに登録する（キャッシュヒット時は順位のみ更新して返す）。 */
  private async warmImage(url: string, wait: boolean): Promise<HTMLImageElement> {
    let pending = this.warm.get(url);
    if (pending) this.warm.delete(url);
    else pending = this.loadImage(url);
    this.warm.set(url, pending);
    while (this.warm.size > PREFETCH_LIMIT) this.warm.delete(this.warm.keys().next().value!);

    // プリフェッチ開始済みの画像であっても、実際の描画待機が発生した時点から BUSY_AFTER タイマーを計測する。
    let shown = false;
    const timer = wait ? setTimeout(() => {
      shown = true;
      this.busy(true);
    }, BUSY_AFTER) : undefined;
    try {
      const img = await pending;
      if (!img.naturalWidth && this.warm.get(url) === pending) this.warm.delete(url);
      return img;
    } finally {
      clearTimeout(timer);
      if (shown) this.busy(false);
    }
  }

  /** 現在読み込み待機中のアセット数とローディングインジケータ要素（500ms 以上待機した場合のみ表示）。 */
  private busyCount = 0;
  private busyEl: HTMLDivElement | null = null;

  /** ローディング待機カウントを増減し、待機中の処理が存在する間ステージ隅にインジケータを表示する。 */
  private busy(on: boolean): void {
    this.busyCount = Math.max(0, this.busyCount + (on ? 1 : -1));
    if (this.busyCount > 0 && !this.busyEl) {
      this.busyEl = document.createElement("div");
      this.busyEl.className = "lm-busy";
      this.busyEl.setAttribute("aria-hidden", "true");
      this.stage.append(this.busyEl);
    }
    this.busyEl?.toggleAttribute("hidden", this.busyCount === 0);
  }

  /** 画像をネットワークから読み込み decode() まで完了させる（キャッシュ格納用）。 */
  private async loadImage(url: string): Promise<HTMLImageElement> {
    const img = new Image();
    img.src = url;
    img.draggable = false;
    try {
      await img.decode();
    } catch {
      console.warn(`画像を読み込めません: ${url}`);
    }
    if (img.naturalWidth > 0) this.naturalSizes.set(url, { width: img.naturalWidth, height: img.naturalHeight });
    return img;
  }

  /** デコード済みの HTMLImageElement を返す（キャッシュがあれば再デコードせず cloneNode で複製を返す）。 */
  private async image(url: string, wait = true): Promise<HTMLImageElement> {
    const base = await this.warmImage(url, wait);
    // デコード待機中に Studio でアセットが更新された場合は古いキャッシュを使わず最新 URL で再取得する。
    const current = this.previewImageUrl?.(url);
    if (current && current !== url) return this.image(current, wait);
    const clone = base.cloneNode(false) as HTMLImageElement;
    clone.draggable = false;
    return clone;
  }

  private fade(el: HTMLElement, to: number, ms: number): Promise<void> {
    const from = getComputedStyle(el).opacity;
    el.style.opacity = String(to);
    if (ms === 0) return Promise.resolve();
    return el.animate([{ opacity: from }, { opacity: String(to) }], { duration: ms, easing: "linear" }).finished.then(() => undefined, () => undefined);
  }
}

/** 待機付きコマンドの実行時間がこの閾値（ms）以上であれば、その間に表示されていた立ち絵を視認済み（次回再配置でスライド対象）とみなす。 */
const SEEN_WAIT_MS = 100;

/** 立ち絵の登場・退場モーション指定（@chara の enter、@chara-hide の exit）。 */
interface SpriteMotion {
  kind: "fade" | "left" | "right" | "top" | "bottom" | "zoom";
  distance: number;
}

function spriteMotion(v: Value | undefined): SpriteMotion["kind"] {
  return v === "left" || v === "right" || v === "top" || v === "bottom" || v === "zoom" ? v : "fade";
}

/** 立ち絵の重なり順（@chara の z）を適用する。0 または未指定時は DOM 順に従うため空文字にする。 */
function applyZ(el: HTMLElement, z: number | undefined): void {
  el.style.zIndex = z ? String(z) : "";
}

interface SpriteElement {
  el: HTMLDivElement;
  /** 現在表示中の画像 URL。 */
  image: string;
  /** 直近に適用した論理配置矩形。 */
  box: Box;
  /** アタッチされている動的パーツ（口パク、まばたき、Live2D / Spine 等）。key はパーツ種別識別子。 */
  part?: { part: SpritePart; key: string };
  /** 直近に適用した左右反転フラグと反転軸（配置枠幅に対する比率）。後から追加される動的パーツの canvas にも同じ反転を適用するため保持する。 */
  flip?: { on: boolean; axis: number };
  /** 直下に canvas が遅延追加された際に左右反転を適用する MutationObserver（非同期ロード後に canvas を挿入するプラグインパーツ用）。 */
  watch?: MutationObserver;
}

function geometry(box: Box): { left: string; top: string; width: string; height: string } {
  return { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` };
}

/** 2 つの配置矩形が同一とみなせるか判定する（0.5px 未満の差は TyranoScript 互換で同一扱い）。 */
function sameBox(a: Box, b: Box): boolean {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
}

/** 2 つの配置矩形が同じ立ち位置とみなせるか判定する（水平中心の差が狭い方の幅の 1/4 未満）。 */
function samePlace(a: Box, b: Box): boolean {
  return Math.abs(a.x + a.width / 2 - (b.x + b.width / 2)) < Math.min(a.width, b.width) / 4;
}

/** 本文の文字エフェクト（{fx …}）を解決する。画面揺れ軽減モード時は shake のみ無効化する（ネイティブ版の calmText と同一仕様）。 */
export function textFx(fx: TextStyle["fx"], reduceShake: boolean): TextStyle["fx"] {
  return reduceShake && fx === "shake" ? undefined : fx;
}

function applyFrame(entry: SpriteElement, box: Box, flip: boolean, axis: number): void {
  const g = geometry(box);
  Object.assign(entry.el.style, g);
  // サイズは外枠（.sprite）にのみ指定する。内部の img は枠全体に追従するため（style.css の .sprite img）、@chara-move や @anim の枠変形に自動追従する。
  // 左右反転は scaleX(-1) で指定し（選択肢の顔回避配置や画面効果がこれで反転を判定する）、反転軸が中央以外なら transform-origin に反映する
  // （選択肢配置や漫符もこの transform-origin から反転軸を読み取る）
  const origin = flip && axis !== 0.5 ? `${Number((axis * 100).toFixed(4))}% 50%` : "";
  for (const img of entry.el.querySelectorAll("img")) {
    img.style.transform = flip ? "scaleX(-1)" : "";
    img.style.transformOrigin = origin;
  }
  entry.flip = { on: flip, axis };
  flipPartCanvases(entry);
  entry.box = box;
}

/**
 * 動的パーツが立ち絵要素の直下に配置した canvas（揺れ立ち絵、Live2D、Spine 等）にも静止画と同じ反転軸で左右反転を適用する。
 * プラグイン側に反転処理を求めずエンジン側で一括反転させる設計とし、枠より大きい canvas でも絵の同じ軸で反転するようキャンバス幅に対する比率へ換算する。
 */
function flipPartCanvases(entry: SpriteElement): void {
  const on = entry.flip?.on === true;
  const axis = entry.flip?.axis ?? 0.5;
  for (const canvas of entry.el.querySelectorAll<HTMLCanvasElement>(":scope > canvas")) {
    canvas.style.transform = on ? "scaleX(-1)" : "";
    canvas.style.transformOrigin = on ? layerFlipOrigin(canvas, axis) : "";
  }
}

/**
 * 立ち絵要素の直下に canvas が追加されたら現在の左右反転を即時適用する（非同期初期化後に canvas を挿入するパーツ対応）。
 * 直下の子ノードの追加のみ監視し、孫要素や属性変化は監視しない。
 */
function watchPartCanvases(entry: SpriteElement): void {
  entry.watch = new MutationObserver((records) => {
    if (records.some((r) => [...r.addedNodes].some((n) => n instanceof HTMLCanvasElement))) flipPartCanvases(entry);
  });
  entry.watch.observe(entry.el, { childList: true });
}

/**
 * 配置枠の幅に対する反転軸の比率（0〜1）を、枠内に配置された子レイヤー自身の幅に対する transform-origin（%）へ換算する（中央 50% になる場合は空文字）。
 * 子レイヤーの style.left / width が % 指定（パーツの標準指定）ならそこから算出し、それ以外は実測サイズ（測定不能時は中央）にフォールバックする。
 */
function layerFlipOrigin(layer: HTMLElement, axis: number): string {
  const ratio = (v: string) => (v.trim().endsWith("%") ? Number.parseFloat(v) / 100 : Number.NaN);
  let left = ratio(layer.style.left);
  let width = ratio(layer.style.width);
  if (!Number.isFinite(left) || !Number.isFinite(width) || width <= 0) {
    const frame = layer.parentElement?.offsetWidth ?? 0;
    if (frame <= 0 || layer.offsetWidth <= 0) return "";
    left = layer.offsetLeft / frame;
    width = layer.offsetWidth / frame;
  }
  const at = (axis - left) / width;
  return Math.abs(at - 0.5) < 1e-6 ? "" : `${Number((at * 100).toFixed(4))}% 50%`;
}

/** 不透明クロスフェード用の加算ブレンド（mix-blend-mode: plus-lighter）にブラウザが対応しているか。非対応環境では通常ブレンドにフォールバックする。 */
const PLUS_LIGHTER = typeof CSS !== "undefined" && CSS.supports("mix-blend-mode", "plus-lighter");

/** 立ち絵のクロスフェード用に作成した一時ラッパーとブレンドモード指定を解除し、元の DOM 構造に戻す。 */
function endDissolve(el: HTMLElement): void {
  el.style.mixBlendMode = "";
  el.style.isolation = "";
  for (const img of el.querySelectorAll("img")) img.style.mixBlendMode = "";
  const group = el.parentElement;
  if (group?.dataset.dissolve !== undefined) {
    group.before(el);
    group.remove();
  }
}

/** セーフエリアのインセット値（CSS env(safe-area-inset-*)。viewport-fit=cover 時のみ非 0 になる）。 */
let safeProbe: HTMLDivElement | null = null;
function safeArea(): { top: number; right: number; bottom: number; left: number } {
  // Studio プレビューがモバイル端末のセーフエリアをエミュレートしている場合（data-safe-area="top right bottom left"）
  const emulated = document.documentElement.dataset.safeArea;
  if (emulated) {
    const [top = 0, right = 0, bottom = 0, left = 0] = emulated.split(" ").map(Number);
    return { top, right, bottom, left };
  }
  if (!safeProbe) {
    safeProbe = document.createElement("div");
    Object.assign(safeProbe.style, { position: "fixed", inset: "0", visibility: "hidden", pointerEvents: "none", padding: "env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)" });
    document.body.append(safeProbe);
  }
  const c = getComputedStyle(safeProbe);
  const px = (v: string) => Number.parseFloat(v) || 0;
  return { top: px(c.paddingTop), right: px(c.paddingRight), bottom: px(c.paddingBottom), left: px(c.paddingLeft) };
}

/** プリフェッチ画像の最大保持数（LRU）。 */
const PREFETCH_LIMIT = 48;
/** パーツ合成・顔切り出し Blob URL の最大キャッシュ数（LRU）。 */
const COMPOSITE_LIMIT = 48;
let toneSerial = 0;

/** 新しい背景の描画処理内で立ち絵の背景色調追従を行うコマンド集合（これ以外のコマンドは実行前に追従チェックを行う）。 */
const OWN_BACKGROUND_TONE = new Set(["bg", "scene-change", "restore", "atmosphere"]);
/** 効果音・BGM 字幕の表示時間（ミリ秒）。 */
const CAPTION_MS = 3500;

type CameraParams = StageState["camera"];
/** カメラアニメーション中にパララックス奥行きプレーンの軌道を分割補間するステップ数。 */
const PLANE_STEPS = 24;

function lerpCamera(a: CameraParams, b: CameraParams, k: number): CameraParams {
  return { zoom: a.zoom + (b.zoom - a.zoom) * k, x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, rotate: a.rotate + (b.rotate - a.rotate) * k };
}

/** 計算済み CSS transform 行列文字列からカメラパラメータ（zoom, rotate, 中心オフセット x/y）を逆算する。 */
function cameraParams(css: string): CameraParams {
  const m = css === "none" || css === "" ? new DOMMatrix() : new DOMMatrix(css);
  const zoom = Math.hypot(m.a, m.b) || 1;
  const rotate = (Math.atan2(m.b, m.a) * 180) / Math.PI;
  // 平行移動成分 (e, f) = S · R · (-x, -y) からカメラ中心座標を復元
  const p = new DOMMatrix().rotate(-rotate).scale(1 / zoom).transformPoint({ x: m.e, y: m.f });
  return { zoom, rotate, x: -p.x || 0, y: -p.y || 0 };
}

/**
 * 奥行き depth のプレーン要素に適用する CSS transform を算出する。
 * カメラ（拡大率 s, 回転角 θ, 中心 (x, y)）に対し、見かけの変換が拡大 1 + (s - 1)(1 - d)、回転 θ(1 - d)、移動 (x, y)(1 - d) になるよう、
 * 親であるカメラ要素の変換の逆行列を左から掛けて相殺する。
 */
function planeTransform(c: CameraParams, depth: number): string {
  const k = 1 - depth;
  const camera = new DOMMatrix(cameraTransform(c));
  const seen = new DOMMatrix(cameraTransform({ zoom: 1 + (c.zoom - 1) * k, rotate: c.rotate * k, x: c.x * k, y: c.y * k }));
  return camera.inverse().multiply(seen).toString();
}
/** 実行後に顔ウィンドウの表示・表情を再評価する対象コマンド集合。 */
const FACE_COMMANDS = new Set(["face", "face-off", "chara", "chara-hide", "chara-hide-all", "scene-change", "restore", "nvl", "balloon", "vertical", "clear", "window"]);

function withCacheKey(url: string, cacheKey: string | undefined): string {
  return cacheKey ? `${url}${url.includes("?") ? "&" : "?"}cache=${encodeURIComponent(cacheKey)}` : url;
}

/** 指定要素自身で実行中の有限アニメーション（無限反復でないもの）を最終状態まで完了させる。 */
function finishFiniteAnimations(...elements: HTMLElement[]): void {
  for (const el of elements) {
    for (const a of el.getAnimations()) {
      // 立ち絵のアクション演出（@chara-act）は表情差分の切り替えと並行して継続させる
      if (a.id === "lim-act") continue;
      if (a.playbackRate !== 0 && Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish();
    }
  }
}

/** 要素（subtree=true なら子孫を含む）に Element.animate() で付与されたスクリプトアニメーションのみをキャンセルする（CSS アニメーション・トランジションは維持）。 */
function cancelScriptedAnimations(el: HTMLElement, subtree = false): void {
  if (typeof el.getAnimations !== "function") return;
  for (const a of el.getAnimations(subtree ? { subtree: true } : undefined)) {
    if ("animationName" in a || "transitionProperty" in a) continue;
    a.cancel();
  }
}

/** 要素に Element.animate() で付与されたスクリプトアニメーションを最終状態まで進める（無限反復アニメーションはキャンセルして解除する）。 */
function finishScriptedAnimations(el: HTMLElement): void {
  for (const a of el.getAnimations()) {
    if ("animationName" in a || "transitionProperty" in a) continue;
    try {
      a.finish();
      // 無限反復アニメーションは finish() が例外を投げるため cancel() で停止させる
    } catch {
      a.cancel();
    }
  }
}
