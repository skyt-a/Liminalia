import { achievementGoals, endingKinds, endingRef, endingValueText, mapProjectTexts, OTHER_ENDING, pageKeys, parse, type ChapterInfo, type Diagnostic, type ExtraChapter, type ExtraReplay, type Flow, type FlowScene, type Script } from "@liminalia/lang";
import { argOrigin, equals, initialStage, projectRuntimeOptions, Runtime, saveProblem, type PresentEvent, type ProgramCache, type RunResult, type RuntimeSnapshot, type SaveData, type Sprite, type StageState, type Value } from "@liminalia/runtime";
import type { DomHost } from "../dom-host.ts";
import { screenActionName, SYSTEM_ACTIONS, type DefineScreenOptions, type ScreenAction } from "../plugin.ts";
import type { BacklogEntry, BacklogScreenApi, ConfigScreenApi, ConfirmScreenApi, EndingScreenApi, ExtraScreenApi, FlowchartScreenApi, HelpScreenApi, ImportData, ItemsScreenApi, LoadFrom, MenuScreenApi, SaveLoadScreenApi, ScreenContent, ScreenHandle, ScreenLifecycle, ScreenOptions, SeedSave, StandardScreens, SlotInfo, SystemController, SystemEnv, SystemEvent, SystemFactory, SystemRequest, SystemStatus, PlayerProject } from "../plugin.ts";
import { PreviewCache } from "../studio-stage.ts";
import { relocatedLine } from "./reload-here.ts";
import { Backlog, entryName, plainText, REWIND_IN_SAVE, spokenText, voiceSpeakers, type LogEntry } from "./backlog.ts";
import { ChoiceHistory, findChoiceAhead, unreadAhead } from "./choice-history.ts";
import { keyName, resetSettings } from "./config.ts";
import { anyExtraUnlocked, createExtra, extraCompletion, extraState, type Completion, type CompletionCount, type ExtraEnding, type ExtraTab } from "./extra.ts";
import { sendCrashRecord, takeCrashRecord } from "../crash.ts";
import { analyticsAskable, analyticsConsent, setAnalyticsConsent } from "../analytics-consent.ts";
import { Accessibility } from "./accessibility.ts";
import { createFlowchart, localizeFlow, sceneProgress } from "./flowchart.ts";
import { createItems } from "./items.ts";
import type { HelpRow } from "./help.ts";
import { MenuBar, menuItems, menuLabel, withScreens, type MenuAction, type MenuEntry } from "./menu.ts";
import { bindPlayerInput, type PlayerInput } from "./input.ts";
import { focusables, KEYED, keyMatches, PLAY_NAV, shown } from "./navigation.ts";
import type { ReadSet } from "./read-set.ts";
import { PAGE_SIZE, slotName } from "./saveload.ts";
import { padLabel } from "./pad-names.ts";
import { saveFile } from "./download.ts";
import { appearanceKey, autosaveSlotCount, autosaveTimings, chapterOf, quickSlotCount, backlogPages, UI_KEY_ACTIONS, baseVariant, DEFAULT_MENU_BAR_ITEMS, ITEMS_KEY, resolveTitle, resolveKeys, saveSlotCount, systemVoiceEntries, uiSpace, type UiKeyAction, type UiVoiceEntry } from "@liminalia/lang";
import { pickSystemVoice, systemCondition, systemVoiceCharacters } from "./system-voice.ts";
import { Session, type SessionOwner } from "./session.ts";
import { autoDelay, configureSettings, DUCK_LEVEL, PAD_BUTTONS, mergeSettings, normalizeSettings, playerTextEdge, fontFamilyOf, settingsDefaults, SKIP_PAGE_MS, type InactiveAction, type Settings, type SettingsPatch } from "./settings.ts";
import { fullscreen } from "./fullscreen.ts";
import { detectPlatform } from "../platform.ts";
import { canQuitApp, keepAwake, quitApp } from "../native.ts";
import { applyColorVision } from "./color-vision.ts";
import { autoSlotIds, flushSaveStore, onSaveStoreError, quickSlotIds, Storage, type ChoicePoint, type SlotId, type SlotRecord } from "./storage.ts";
import { setUiLanguage, TEXT, translatedUi } from "./strings.ts";
import { createTranslator, pickLanguage, setDataTranslation } from "./translation.ts";
import type { Translator } from "@liminalia/runtime";
import { captureStage, captureThumbnail } from "./thumbnail.ts";
import { button, el, swallow, toast } from "./ui.ts";
import { confirmScreen } from "./confirm.ts";
import { lazyScreensNow, loadScreenTemplates, screenTemplates, type LazyScreens } from "./standard-templates.ts";
import { playSound } from "../ui-parts.ts";
import { runBackHandler } from "../back.ts";
import { playSplash } from "./splash.ts";
import "./default.css";
import "./portrait.css";

/** テキストをクリップボードにコピーする（Clipboard API が使えない場合は非表示の textarea 経由にフォールバック）。成功時は true を返す。 */
async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API が拒否された環境では textarea 選択コピーを試す
    const area = document.createElement("textarea");
    area.value = text;
    Object.assign(area.style, { position: "fixed", opacity: "0", pointerEvents: "none" });
    document.body.append(area);
    area.select();
    try {
      return document.execCommand("copy");
    } catch {
      // execCommand も利用できない環境では false を返す
      return false;
    } finally {
      area.remove();
    }
  }
}

/** 設定で確認ダイアログを省略していても必ず確認を求める種別（セーブ削除、インポート、データ引き継ぎ、クラッシュレポート送信、統計送信）。 */
const ALWAYS_CONFIRM: ReadonlySet<string> = new Set(["delete", "import", "carry", "crash-report", "analytics"]);
const ANALYTICS_ENABLED = typeof __LIMINALIA_ANALYTICS__ === "undefined" || __LIMINALIA_ANALYTICS__;
/**
 * デフォルトのシステム UI コントローラ。プロジェクトのプラグインでシステム画面全体を差し替えない場合に使用される。
 *
 * 画面遷移: 「クリックで開始」→ タイトル画面（はじめから / つづきから / おまけ / コンフィグ / 終了）→ ゲーム本編（終了後はタイトル画面へ戻る）。
 * おまけ画面（CG / 回想 / 音楽 / 実績。liminalia.json の extra）は、いずれか1件以上解放された時点でタイトルメニューに表示される。
 * 回想再生は完了または @replay-end でおまけ画面へ戻る（回想中はセーブ不可）。
 *
 * ゲーム本編の操作:
 * - クイックメニューバー: Qセーブ、Qロード、セーブ、ロード、オート、スキップ、バックログ、設定、ウィンドウ非表示、タイトルへ戻る
 * - 右クリック / Esc でシステムメニューを開閉（デスクトップ版は「終了」も含む）。開いているモーダル画面は右クリック / Esc で閉じる
 * - クリック / Enter / Space / ホイール下でテキスト送り、ホイール上でバックログ、Ctrl 押下中はスキップ、S / L でクイックセーブ / ロード
 * - オート・スキップ中のクリック / Enter / Space は解除のみ行い、選択肢到達時にも自動停止する
 * - メッセージウィンドウ非表示中は、クリック / 右クリック / キー / ホイール操作で再表示のみ行う
 * - タッチ端末: タップで送り、長押しでメニュー、下スワイプでバックログ、上スワイプでウィンドウ非表示。下部バーの代わりに右上のメニューボタンを表示し、横長プロジェクトを縦持ちした際は横向き案内を表示する
 * - 矢印キーおよびゲームパッド十字キー（左スティック）でモーダル画面・タイトル・選択肢のフォーカスを移動。
 *   ゲームパッドは A: 決定・送り、B: キャンセル・メニュー、X: ウィンドウ非表示、Y: バックログ、RB 押下中: スキップ、START: メニュー、SELECT: 設定
 *
 * 既読位置・環境設定・システム変数は全セーブスロット共通で永続化する。
 * スタイルは default.css の CSS カスタムプロパティ（--lm-*）で調整でき、UI 文言は strings.ts で管理する。
 */

/** 表示中の選択可能な選択肢要素（CHOICE_BUTTONS）と、ステージクリック時にテキスト送りより要素本来の操作を優先する対話要素セレクタ（CONTROL_SELECTOR）。 */
const CHOICE_BUTTONS =
  ".choices button:not(:disabled), .choices [role=button]:not(button):not([aria-disabled=true]), .choice-inline button:not(:disabled), .choice-inline [role=button]:not(button):not([aria-disabled=true])";
const CONTROL_SELECTOR = "button, a[href], input, select, textarea, label, [role=button], [role=option], [role=checkbox], [role=radio], [contenteditable=\"true\"]";
function mergeProfile(profile: Record<string, Value>, before: Record<string, Value>, after: Record<string, Value>): Record<string, Value> {
  const result = { ...profile };
  const record = (value: Value | undefined): value is Record<string, Value> => !!value && typeof value === "object" && !Array.isArray(value);
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = Object.hasOwn(before, key) ? before[key] : undefined;
    const value = Object.hasOwn(after, key) ? after[key] : undefined;
    if (old === value || (old !== undefined && value !== undefined && equals(old, value))) continue;
    if (value === undefined) delete result[key];
    else Object.defineProperty(result, key, {
      value: record(value) && (old === undefined || record(old))
        ? mergeProfile(record(profile[key]) && Object.hasOwn(profile, key) ? profile[key] : {}, old ?? {}, value)
        : structuredClone(value),
      enumerable: true, configurable: true, writable: true,
    });
  }
  return result;
}

export const createDefaultSystem: SystemFactory = (env) => new DefaultSystem(env);

type Mode = "boot" | "title" | "game";

/** ロールバック後に再進行（ロールフォワード）するステップ情報。key はページなら "ファイル:行"、選択肢ならランタイム位置、log はその時点のバックログ件数。 */
interface RollStep {
  kind: "page" | "choice";
  key: string;
  log: number;
  save: SaveData;
}

/** 表示中のシステム画面スタック要素（末尾ほど前面）。 */
interface OpenScreen {
  name: string;
  el: HTMLElement;
  /** Esc / 右クリック / 閉じるボタン押下時に画面を閉じる処理。 */
  close(): void;
  /**
   * プレイヤー入力を待機するゲーム内カスタム画面かどうか（カスタム画面の allowMenu や @item-select のアイテム選択画面）。
   * true の場合、この画面を開いたままメニュー・セーブ・ロード・バックログ・設定画面を上に重ねて開くことができ、閉じると元の画面に戻る。
   */
  allowMenu?: boolean;
  /** 戻る操作（Esc / 右クリック / パッド B）を画面側で消費したか返す（false の場合、allowMenu 画面ではシステムメニューを開く）。未定義時は close() を呼んで消費扱いとする。 */
  back?(): boolean;
  /** 表示中に後続のシナリオコマンド実行を一時停止するか（カスタム画面は openScreen の pauseScenario、標準画面は ui.screen.pauseScenario に従う）。 */
  pause?: boolean;
  /** ロードやタイトル復帰などで開いている画面を一括破棄する際のコールバック（カスタム画面では結果 Promise を null で解決する）。 */
  discard?(): void;
  /** 画面が閉じた際に実行するクリーンアップコールバック一覧（ScreenLifecycle.onClose）。 */
  closed?: (() => void)[];
  /** 画面クローズ時の退場アニメーション（ScreenLifecycle.leave）。完了後に DOM から除去する。 */
  leave?: (el: HTMLElement) => Promise<void> | void;
  /** 画面を開く直前にフォーカスしていた要素（閉じた際にフォーカスを復元する）。 */
  returnFocus?: HTMLElement | null;
}

/** モーダル画面の見出し要素に採番する aria-labelledby 用連番。 */
let screenHeadingId = 0;

/** オートモード中にエンディングカード（@title-screen ending=）を表示し続ける時間（ミリ秒）。 */
const ENDING_AUTO_MS = 4000;

/** 表示するエンディング情報（EndingScreenApi の name / kind / label / title に対応）。 */
interface EndingShown {
  kind: string;
  label: string;
  title: string;
  name: string;
}

/** クローズ演出（ScreenLifecycle.leave）の最大待機時間（ミリ秒）。 */
const LEAVE_LIMIT = 2000;

/** フォーカス移動用の矢印キー集合（input.ts 側で先にカスタム画面へ渡される）。 */
const NAV_ARROWS: Readonly<Record<string, true>> = { ArrowUp: true, ArrowDown: true, ArrowLeft: true, ArrowRight: true };

/**
 * ゲーム内対話画面（調査画面、マップ、アイテム選択、テキスト入力、確認ダイアログ等）の表示中も有効なショートカット対応表
 * （キー割り当てアクション名 → 実行するメニューアクション名）。テキスト進行系の操作は含めない。
 */
const OVER_SCREEN_KEYS: readonly (readonly [UiKeyAction, MenuAction])[] = [
  ["menu", "menu"],
  ["quickSave", "quick-save"],
  ["quickLoad", "quick-load"],
  ["save", "save"],
  ["load", "load"],
  ["backlog", "backlog"],
  ["config", "config"],
  ["screenshot", "screenshot"],
];

/** ゲームパッドのボタン名からカスタム画面（ExtraScreenApi.onKey）へ渡すキー名への変換マップ。 */
const PAD_KEYS: Readonly<Record<string, string>> = { up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", a: "Enter", b: "Escape", lb: "PageUp", rb: "PageDown" };

/**
 * カスタム画面用のライフサイクル管理ヘルパー（onClose コールバック登録と leave 演出のバインド）。
 * 画面生成前に api へ onClose を渡し、生成された OpenScreen に対して bind() で紐付ける。
 */
function lifecycle(): { onClose: ScreenLifecycle["onClose"]; bind(screen: OpenScreen, api: Partial<ScreenLifecycle>): void } {
  const closed: (() => void)[] = [];
  return {
    onClose: (listener) => {
      closed.push(listener);
      return () => {
        const i = closed.indexOf(listener);
        if (i >= 0) closed.splice(i, 1);
      };
    },
    bind: (screen, api) => {
      for (const l of screen.closed ?? []) if (!closed.includes(l)) closed.push(l);
      screen.closed = closed;
      screen.leave = (el) => api.leave?.(el);
    },
  };
}

/** 開いているカスタム画面の状態配列（{ key, state }）をセーブデータに保存する stage.extra のキー。 */
const SCREENS_KEY = "lm.screens";
/** 現在のプレイで最後に到達したチャプタータイトル（セーブ一覧の章名表示用）を保存する stage.extra のキー。 */
const CHAPTER_KEY = "lm.chapter";


/** 名前指定で開ける標準システム画面の一覧（@open-screen / openScreenByName 用。log と backlog は同義）。 */
const STANDARD_SCREENS: ReadonlySet<string> = new Set(["save", "load", "log", "backlog", "menu", "config", "extra", "items", "help", "flowchart"]);

/** セーブデータに保存する直近のバックログ件数。 */
const LOG_IN_SAVE = 50;
/** セーブデータに保存する「前の選択肢へ」用のスナップショット上限数（1件あたりセーブ1回分のサイズがあるためメモリ保持数より絞る）。 */
const CHOICES_IN_SAVE = 10;
/** マウスホイールによる連続テキスト送りの最小間隔（ミリ秒）。 */
const WHEEL_INTERVAL = 150;

class DefaultSystem implements SystemController, SessionOwner {
  mode: Mode = "boot";
  runtime: Runtime | null = null;
  pages = 0;
  devSkipUntil = 0;

  private readonly storage: Storage;
  private readonly layer: HTMLDivElement;
  private readonly bar: MenuBar;
  /** プロジェクト側でカスタム定義されたメニューバー要素（WebPlugin.screens.menuBar）。 */
  private readonly customBar: HTMLElement | null;
  /** @title-screen 実行後、シナリオ停止時にタイトル画面へ戻るフラグ。 */
  private returnToTitle = false;
  /** タッチ長押し・スワイプ・ゲームパッド・矢印キー・タッチ用メニューボタンの入力ハンドラ（input.ts）。 */
  private input!: PlayerInput;
  private profile: Record<string, Value>;
  private profileBaseline: Record<string, Value> | null = null;
  private get system(): Record<string, Value> { return this.runtime?.system ?? this.profile; }
  private readonly read: ReadSet;
  /** 環境設定の現在値（外部公開は settings / updateSettings）。 */
  private prefs: Settings;
  /** バックログ管理インスタンス（外部公開は backlog）。 */
  private readonly log: Backlog;
  /** タイトル画面 BGM を再生中かどうか（本編開始時に停止する）。 */
  private titleBgm = false;
  /** 現在フルスクリーン状態かどうか（ブラウザ・OS 側の操作による変化も onChange で同期する）。 */
  private fullscreenNow = false;
  /** 最前面のカスタム画面によるキーイベント優先ハンドラ（ExtraScreenApi.onKey。処理済みの場合は true）。 */
  private screenKey: ((e: KeyboardEvent) => boolean) | null = null;
  private session: Session | null = null;
  private screens: OpenScreen[] = [];
  private titleEl: HTMLElement | null = null;
  /** 標準タイトル画面テンプレートのスクリプト破棄コールバック。 */
  private titleDispose: (() => void) | null = null;

  // ゲーム進行中の状態
  private auto = false;
  private skip = false;
  /** 「次の選択肢へ」の高速スキップ実行中フラグ（未読も通過し、選択肢表示時点で停止する）。 */
  private toChoice = false;
  /** 「次の未読へ」のスキップ実行中フラグ（設定にかかわらず未読ページまたは選択肢で停止する）。 */
  private toUnread = false;
  /** 「次の未読へ」を実行した開始ページを通過させるフラグ（開始ページ自体が未読でも停止せず、次ページ進入時に解除する）。 */
  private passUnreadPage = false;
  /** 「前の選択肢へ」で戻るための選択肢スナップショット履歴。 */
  private readonly choices = new ChoiceHistory();
  /** テキスト読み上げおよびスクリーンリーダー連携。 */
  private a11y!: Accessibility;
  /**
   * ロールバック後にロールフォワードで再進行できるステップの配列（現在位置に近い順。ページ先頭または選択肢表示時点のスナップショット）。
   * 再び読み進めて同じステップに到達したら先頭から消化し、別ルートへ分岐した場合は破棄する。
   */
  private future: RollStep[] = [];
  /** ロールバック時に退避した選択肢履歴（ロールフォワード時に復元する。前回選択したインデックス chosen を保持）。 */
  private futureChoices: ChoicePoint[] = [];
  /** ロールバックによる再構築直後の最初のページまたは選択肢かどうか（passRoll での future 照合を1回スキップする）。 */
  private rolling = false;
  /** ロールバック・ロールフォワードによるステージ再構築中フラグ（完了前の重複操作を無視する）。 */
  private rollBusy = false;
  /** 現在表示中の選択肢がロールバック前に選択済みだった場合、その選択肢スナップショット。 */
  private revisited: ChoicePoint | null = null;
  private ctrlHeld = false;
  private hidden = false;
  private choosing = false;
  /** 現在のページが表示前から既読だったかどうか。 */
  private pageWasRead = true;
  private readSaveTimer: ReturnType<typeof setTimeout> | undefined;
  /** 開発用の startAt 指定で開始したプレイにおいて、シナリオ終端到達後も画面を維持するフラグ（スクリーンショット撮影用）。 */
  private stayOnEnd = false;
  /** シナリオコマンド（@menu-button）によるメニューバーの表示許可フラグ。 */
  private menuButton = true;
  /** すべてのシステム画面が閉じるのを待機している Promise の解決コールバック配列（@open-screen 用）。 */
  private screenWaiters: (() => void)[] = [];
  /** loadSave 実行時に最初のページまたは選択肢の表示開始を待機するコールバック。 */
  private shownWaiter: (() => void) | null = null;
  /** 現在再生中の回想エントリ（おまけ画面から開始した場合のみ非 null）。 */
  private replaying: ExtraReplay | null = null;
  /** 現在のプレイ言語コード（単一言語プロジェクトでは空文字）と翻訳器（原文言語の場合は null）。 */
  private language = "";
  private translator: Translator | null = null;
  /** 読み込み中の翻訳データの Promise（完了後は null。ゲーム開始時に読み込み完了を待つために使用）。 */
  private translationLoading: Promise<unknown> | null = null;
  /** 現在のプレイ言語に翻訳適用済みのプロジェクト設定キャッシュ（言語切り替え時や開発中の設定更新時に再生成する）。 */
  private localized: PlayerProject | null = null;

  /**
   * 現在のプレイ言語にローカライズされたプロジェクト設定（おまけ、チャプター、アイテム、UI の章名・注意書き・操作説明・字幕など）。
   * 翻訳データがない場合は元のプロジェクト設定をそのまま返す（ID やアセットパスは変更しない）。
   */
  private get project(): PlayerProject {
    const tr = this.translator;
    if (!tr?.text) return this.env.project;
    return (this.localized ??= mapProjectTexts(this.env.project, (source) => tr.text?.(source) || source));
  }

  constructor(private readonly env: SystemEnv) {
    this.programCache = import.meta.hot && env.preview ? new PreviewCache(12, 800_000, true) : new Map();
    this.storage = new Storage(env.project.id, undefined, { protect: env.project.saves?.protect ?? false });
    this.profile = this.storage.loadSystemVariables();
    this.read = this.storage.loadReadSet();
    // プロジェクト側の設定値レンジを先に反映してから保存済み設定を読み込む（レンジ外の保存値はクランプされる）
    configureSettings(env.project.ui?.settings);
    const defaults = settingsDefaults(env.project.ui?.defaults);
    // 試遊用の初期値だけを変更する。プレビューや親ページの消音ボタンと二重に消音しない。
    if (import.meta.env.VITE_LIMINALIA_DEFAULT_MUTED === "1" && !env.preview) {
      if (window.frameElement?.getAttribute("data-controls-sound") === "true") env.host.audio.setMuted(true);
      else defaults.mute = true;
    }
    this.prefs = this.storage.loadSettings({ ...defaults, contentFilter: env.project.ui?.contentFilter?.default === true });
    this.log = new Backlog(backlogPages(env.project.ui));
    this.layer = el("div", "layer lm-sys");
    // プロジェクト演出用のシステムレイヤー（RenderContext.systemLayer）を設定し、ロード復元完了イベントを購読する
    env.host.systemLayer = this.layer;
    env.host.context.on("restore", () => this.loadRestored());
    this.bar = new MenuBar((a) => void this.act(a), env.project.ui?.menuBar, (path) => env.host.context.asset("images", path), (name) => this.screenLabel(name));
    // プロジェクト側でカスタムメニューバーが提供されていれば標準バーの代わりに配置する
    this.customBar = env.screens?.menuBar ? this.makeCustomBar(env.screens.menuBar) : null;
    this.layer.append(this.customBar ?? this.bar.el);
    // オート・スキップ状態インジケータ（カスタム定義があればそちらを使用）
    this.indicator = this.makeIndicator();
    this.layer.append(this.indicator);
    env.host.stage.append(this.layer);
    // 初期読み込みの失敗は登録時に同期通知されるため、表示先ができてから受け取る。
    onSaveStoreError(() => toast(this.layer, TEXT.toast.saveFailed));
    // フルスクリーン動画などが UI を覆っている間はメニューバーを非表示にする
    env.host.onUiCoverChange(() => this.sync());
    env.host.onMessageVisibilityChange(() => this.sync());
    // フルスクリーン設定と外部操作（Esc / F11 / Alt+Enter）による状態変化を同期する。Web ブラウザでは起動時の自動フルスクリーン復元は不可
    fullscreen.allow(env.project.ui?.screen?.fullscreen !== false);
    if (!fullscreen.restorable()) this.prefs = { ...this.prefs, fullscreen: false };
    // 前回終了時のフルスクリーン状態やウィンドウ倍率を復元して起動したデスクトップ版では、その状態を現在値として扱い再適用しない
    if (typeof window !== "undefined" && window.liminaliaDesktop?.fullscreenAtStart) this.fullscreenNow = true;
    if (typeof window !== "undefined" && window.liminaliaDesktop?.windowRestored) this.windowScaleNow = this.prefs.windowScale;
    fullscreen.onChange((on) => {
      this.fullscreenNow = on;
      if (this.prefs.fullscreen === on) return;
      this.prefs = { ...this.prefs, fullscreen: on };
      this.storeSettings(this.prefs);
    });
    this.a11y = new Accessibility(env.host.stage);
    this.applySettings();
    this.setupGlossary();
    this.setupItems();
    this.setupCaptions();
    this.bindInput();
    this.input.setPadMap(this.prefs.pad);
    env.host.stage.addEventListener("pointermove", () => this.wakeCursor());
    this.sync();
    // ページ終了時やバックグラウンド移行時（タブ切り替え、モバイルのホーム遷移、最小化）に共通データをフラッシュしてオートセーブを実行する
    window.addEventListener("pagehide", () => this.leave());
    document.addEventListener("visibilitychange", () => {
      const hidden = document.visibilityState === "hidden";
      if (hidden) this.leave();
      // フォアグラウンドへ復帰したら、バックグラウンド移行時に記録した再開マーカー（resume）を削除する。
      // バックグラウンド中に WebView が破棄・再読み込みされたモバイルアプリでは、前回のマーカーが残った状態で起動するため resumeLeft で復元される
      else if (this.leftMarked) {
        this.leftMarked = false;
        this.storage.remove("resume");
      }
      this.syncInactive();
    });
    // デスクトップ版: 最小化イベント（backgroundThrottling 無効時は visibilitychange が発火しない）およびウィンドウのフォーカス喪失を監視する
    window.liminaliaDesktop?.onWindowVisible?.((visible) => {
      this.windowMinimized = !visible;
      if (!visible) this.leave();
      this.syncInactive();
    });
    window.addEventListener("blur", () => {
      this.unfocused = true;
      this.syncInactive();
    });
    window.addEventListener("focus", () => {
      this.unfocused = false;
      this.syncInactive();
    });
    // 言語初期化: システム UI の文言は組み込み辞書で即時反映し、翻訳ファイルは非同期読み込み完了後に適用する
    const languages = env.project.languages ?? [];
    this.language = pickLanguage(languages, env.language && languages.includes(env.language) ? env.language : this.prefs.language, typeof navigator === "undefined" ? [] : navigator.languages);
    setUiLanguage(this.language || "ja", env.texts ?? {});
    this.useAssetLanguage();
    this.relabel();
    void this.loadLanguage(this.language);
    // 解除済み実績を起動時に再送する（Steam オフライン時に解除した実績の同期用。重複送信はストア側で無視される）
    const achieved = this.system.achievements;
    if (env.onAchievement && achieved && typeof achieved === "object") for (const id of Object.keys(achieved)) env.onAchievement(id);
    // カウント型実績の進捗値も同様に再送する
    const progress = this.system.achievement_progress;
    const goals = achievementGoals(env.project.extra);
    if (env.onAchievementProgress && progress && typeof progress === "object" && !Array.isArray(progress))
      for (const [id, value] of Object.entries(progress)) if (typeof value === "number") env.onAchievementProgress(id, value, goals[id] ?? 0);
  }

  /** 現在のプレイ言語に応じたローカライズ用アセット切り替えを適用する（原文言語の場合は差し替えない）。 */
  private useAssetLanguage(): void {
    const original = this.env.project.languages?.[0] ?? "";
    this.env.setAssetLanguage?.(this.language && this.language !== original ? this.language : "");
    // 言語別の UI スタイル（ui.languages のフォントや文字サイズ。原文言語にも設定可能）を反映する
    this.host.setUiLanguage(this.language || original);
    // スクリーンリーダーの読み上げ言語やブラウザの自動翻訳判定のため html[lang] を更新する（単一言語プロジェクトは index.html の値を維持）
    const lang = this.language || original;
    if (lang && typeof document !== "undefined") document.documentElement.lang = lang;
    // デスクトップ版の macOS メニューおよびダイアログ言語も同期する（プロジェクトで言語未定義の場合は空文字となり OS ロケールに従う）
    if (typeof window !== "undefined") window.liminaliaDesktop?.setLanguage?.(lang);
  }

  /** 言語切り替え後に常駐 UI コンポーネントのラベルを再描画する。 */
  private relabel(): void {
    this.bar.relabel();
    delete this.indicator.dataset.state;
    this.syncIndicator();
    this.input.relabel({ menu: TEXT.menu.heading, rotate: TEXT.rotate, rotateKeep: TEXT.rotateKeep });
  }

  /** 指定言語の翻訳ファイルを読み込み、システム UI 文言および実行中ランタイムの翻訳器を更新する。 */
  private async loadLanguage(language: string): Promise<void> {
    const original = (this.env.project.languages ?? [])[0] ?? "";
    const pending = language && language !== original && this.env.loadTranslation ? this.env.loadTranslation(language).catch(() => null) : null;
    this.translationLoading = pending;
    const file = pending ? ((await pending) ?? null) : null;
    if (this.translationLoading === pending) this.translationLoading = null;
    if (this.language !== language) return; // 読み込み中に別言語へ切り替えられた場合は破棄する
    this.translator = file ? createTranslator(file) : null;
    // プロジェクト定義データ（std の図鑑などが dataText で参照する文字列）の翻訳データを更新する
    setDataTranslation(file);
    this.localized = null;
    this.setupGlossary();
    this.chapterAt = null;
    if (this.runtime) {
      this.runtime.translator = this.translator;
      this.runtime.language = this.language;
      // ステージ上に表示中の常駐テキスト（@layer-text やチャット吹き出し）も現在の言語で再描画する
      if (this.runtime.retranslate()) void this.host.relocalize(this.runtime.state.stage);
    }
    setUiLanguage(language || "ja", { ...translatedUi(file?.ui), ...(this.env.texts ?? {}) });
    // ドキュメントタイトル（ブラウザタブ名）も翻訳後のプロジェクトタイトルに更新する
    if (this.env.project.title && typeof document !== "undefined") document.title = this.project.title;
    this.relabel();
    if (this.mode === "title" && this.titleEl && !this.screen) this.renderTitle();
  }

  private get host(): DomHost {
    return this.env.host;
  }

  get screen(): string | null {
    return this.screens.at(-1)?.name ?? null;
  }

  /** ゲーム本編中で、メニュー呼び出しを許可するゲーム内画面（allowMenu）のみが開いている状態か（上からメニュー・セーブ・バックログ・設定を開ける）。 */
  private get overScreen(): boolean {
    return this.mode === "game" && this.screens.length > 0 && this.screens.every((s) => s.allowMenu === true);
  }

  /** インラインパネル（@text-input の文字入力や @dialog の確認パネル）が表示中かどうか。 */
  private get panelShown(): boolean {
    return this.host.stage.querySelector(".lm-panel") !== null;
  }

  /** メニュー・バックログ・アイテム・操作説明・フローチャートを開けない状態か（標準モーダル画面またはメニュー不可のカスタム画面が表示中）。 */
  private get menuBlocked(): boolean {
    return this.screen !== null && !this.overScreen;
  }

  // ---- 起動・タイトル画面 ----

  showGate(): void {
    this.mode = "boot";
    const touch = typeof matchMedia === "function" && matchMedia("(any-pointer: coarse)").matches;
    const gate = el("div", "lm-gate", touch ? TEXT.gateTouch : TEXT.gate);
    // タイトル背景画像があれば暗くしてゲート画面に敷く（Web ページ埋め込み時に真っ黒な矩形になるのを防ぐ）
    const background = resolveTitle(this.env.project.ui?.title, (c) => systemCondition(c, this.system))?.background;
    if (background) {
      const url = this.env.host.context.asset("backgrounds", background).replace(/"/g, '\\"');
      gate.style.backgroundImage = `linear-gradient(rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0.55)), url("${url}")`;
      gate.classList.add("has-image");
    }
    gate.addEventListener(
      "click",
      (e) => {
        e.stopPropagation();
        void this.host.audio.unlock().catch(() => undefined);
        void this.boot();
      },
      { once: true },
    );
    this.layer.append(gate);
  }

  async boot(): Promise<void> {
    this.mode = "boot";
    this.layer.querySelector(".lm-gate")?.remove();
    // 通常起動時は前回のバックグラウンド移行時に残った自動再開マーカー（resume）をクリアする
    this.storage.remove("resume");
    // シーン到達時のスナップショット記録に備えてフローチャート定義を先行読み込みしておく
    void this.loadFlow();
    // 体験版等からのセーブデータ引き継ぎ確認（初回起動時にセーブが空の場合のみ1回だけ表示）
    if (await this.offerCarry()) return;
    // 前回起動時の未送信クラッシュログがあれば送信確認を表示する
    await this.offerCrashReport();
    // プレイ統計（analytics 設定があるプロジェクトのみ）の送信同意を初回起動時に1回だけ確認する
    await this.askAnalytics();
    // アップデート確認（デスクトップ版で build.update.startup が有効な場合）。バックグラウンドで確認し、タイトル画面表示中に通知する
    if (window.liminaliaDesktop?.update?.startup) void this.offerUpdate(false);
    // コンテンツ注意書き（同意しない場合は起動を中断する）
    if (!(await this.showContentWarning())) return;
    let unlockTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.host.audio.unlock().catch(() => undefined),
      new Promise<void>((r) => { unlockTimer = setTimeout(r, 1000); }),
    ]).finally(() => clearTimeout(unlockTimer));
    // 起動スプラッシュ演出（WebPlugin.splash または liminalia.json の ui.splash）は起動後に1回だけ再生する
    if (this.env.splash && !this.splashed) {
      this.splashed = true;
      try {
        await this.env.splash(this.host.context);
      } catch (e) {
        console.warn("起動時の演出（splash）を表示できません", e);
      }
    } else if (this.env.project.ui?.splash && !this.splashed) {
      this.splashed = true;
      try {
        await playSplash(this.layer, this.env.project.ui.splash, { asset: (path) => this.host.context.asset("images", path) });
      } catch (e) {
        console.warn("起動時の演出（ui.splash）を表示できません", e);
      }
    }
    await this.showTitle(false);
  }

  /** @title-screen ending= で終了した際にタイトル画面へ戻る前に表示するエンディングカード情報（card=false の場合は null）。 */
  private ending: (EndingShown & { text: string }) | null = null;

  /**
   * シナリオ終了後にタイトル画面へ戻る。エンディングカード指定（@title-screen ending=）があれば表示して入力を待ち、
   * 終了スプラッシュ演出（WebPlugin.endSplash）が定義されていれば再生する。
   */
  private async endToTitle(): Promise<void> {
    const ending = this.ending;
    this.ending = null;
    // 自動実行モード（lim shot / lim playtest）ではユーザー入力待ちになるエンディングカード表示をスキップする
    if (ending && !this.host.automated) await this.showEnding(ending);
    if (this.env.endSplash) {
      this.endGame();
      try {
        await this.env.endSplash(this.host.context);
      } catch (e) {
        console.warn("終わりの演出（endSplash）を表示できません", e);
      }
    }
    await this.showTitle(true);
  }

  /**
   * エンディングカードを表示し、クリックまたは Esc / 右クリックされるまで待機する（カスタムの screens.ending があればそれを使用）。
   * オートモード中は一定時間表示後に自動で閉じ、動画撮影（lim shot --video）には進行アクションを通知する。
   */
  private async showEnding(ending: EndingShown & { text: string }): Promise<void> {
    const views = this.env.screens?.ending ? null : await this.loadViews();
    return new Promise<void>((resolve) => {
      let done = false;
      let withdraw = () => {
        // offer 登録前に終了した場合は解除処理不要
      };
      let timer = 0;
      const finish = () => {
        if (done) return;
        done = true;
        withdraw();
        clearTimeout(timer);
        this.closeScreen(screen);
        resolve();
      };
      const life = lifecycle();
      const api: EndingScreenApi = { name: ending.name, kind: ending.kind, label: ending.label, title: ending.title, text: ending.text || TEXT.ending.mark, proceed: TEXT.ending.proceed, close: finish, onClose: life.onClose };
      const custom = this.env.screens?.ending;
      if (!custom && !views) {
        // ビルド環境で画面テンプレートの遅延読み込みに失敗した場合はカード表示をスキップしてタイトル画面へ進む
        resolve();
        return;
      }
      const made = custom ? null : views!.createEnding(this.templatesNow(), api);
      const screen = this.openStandard("ending", made ? made.el : custom!(api), finish);
      if (made) this.whenGone(screen, made.dispose);
      life.bind(screen, api);
      if (done) return;
      withdraw = this.host.offer({ options: [TEXT.ending.proceed], proceed: 0, choose: finish });
      if (this.auto) timer = window.setTimeout(finish, ENDING_AUTO_MS);
    });
  }

  /** プロジェクトのエンディング種別定義（liminalia.json の endingKinds と組み込み種別を統合したもの）。 */
  private get endingKinds() {
    return endingKinds(this.env.project.endingKinds);
  }

  /** エンディング種別の表示ラベルを現在の言語で返す（プロジェクトの endingKinds 翻訳 → 既定 UI の ending.kinds の順。other は空文字）。 */
  private endingKindLabel(kind: string): string {
    const own = this.project.endingKinds?.[kind];
    if (typeof own === "string") return own;
    return TEXT.ending.kinds[kind] ?? "";
  }

  /**
   * 終了コマンドの ending= および title= パラメータ（ランタイム翻訳済み）から表示用のエンディング情報を組み立てる（両方未指定なら null）。
   * 旧形式（ending= に直接表示テキストを記述する形式）では記述された文字列（の翻訳結果）をそのままエンディング名とする。
   */
  private endingShown(args: Record<string, unknown>): EndingShown | null {
    const value = endingValueText(args.ending);
    const title = typeof args.title === "string" ? args.title.trim() : "";
    if (value === "" && title === "") return null;
    const kinds = this.endingKinds;
    if (value !== "" && !kinds.names.has(value)) {
      // 種別判定は翻訳前の原文テキストから行う（翻訳後の文字列では種別キーワードを判別できない場合があるため）
      const source = argOrigin(args as Record<string, Value>, "ending")?.source ?? value;
      return { kind: endingRef(source, title, kinds)!.kind, label: "", title, name: value };
    }
    const kind = value === "" ? OTHER_ENDING : value;
    const label = this.endingKindLabel(kind);
    return { kind, label, title, name: title || label };
  }

  /** フローチャートの終端シーンからエンディング表示情報を生成する（一覧表示名は name を使用）。 */
  private flowEnding(scene: FlowScene): EndingShown {
    const end = scene.end!;
    const file = scene.id.split("#")[0]!;
    if (end.legacy) return { kind: end.ending, label: "", title: "", name: this.translator?.arg?.(file, end.legacy) || end.legacy };
    const title = end.title ? this.translator?.arg?.(file, end.title) || end.title : "";
    const label = end.ending ? this.endingKindLabel(end.ending) : "";
    return { kind: end.ending, label, title, name: title && label ? TEXT.ending.listName(label, title) : title || label };
  }

  private splashed = false;
  /** 次回のタイトル画面生成時にイントロ演出を再生するか（アプリ起動後の初回タイトル表示時のみ true）。 */
  private titleIntro = false;

  async showTitle(skipIntro: boolean): Promise<void> {
    this.titleIntro = !skipIntro;
    this.endGame();
    this.closeAllScreens();
    if (!this.env.project.titleScreen) {
      void this.newGame();
      return;
    }
    this.mode = "title";
    window.liminaliaDesktop?.presence?.("");
    this.renderTitle();
    this.sayOnTitle();
    void this.emit({ type: "title" });
  }

  /** タイトルコール音声を再生する（タイトル画面表示時、イントロ演出中でも即座に再生する）。 */
  private sayOnTitle(): void {
    this.sayVoice(this.env.project.ui?.systemVoice?.title);
  }

  /** システムボイス候補（ui.systemVoice）から設定中の担当キャラクターと条件式（if）に合致する1件を選んで再生する。 */
  private sayVoice(list: readonly UiVoiceEntry[] | undefined): void {
    const file = pickSystemVoice(list, this.prefs.systemVoice, this.system);
    if (file) void this.host.audio.playSystemVoice(file, this.env.project.ui?.systemVoice?.volume ?? 100);
  }

  /** 指定アクションに対応するシステムボイス（ui.systemVoice.actions.<action>）を再生する。 */
  private sayAction(action: string): void {
    this.sayVoice(this.env.project.ui?.systemVoice?.actions?.[action]);
  }

  /** タイトル画面を生成・再描画する（言語切り替え時も含む）。標準タイトル使用時にテンプレート未読み込みの場合は読み込み完了後に生成する。 */
  private renderTitle(): void {
    // クリア状況などのシステム変数条件に応じて切り替わるタイトル設定（ui.title.variants）を解決する
    const t = resolveTitle(this.env.project.ui?.title, (c) => systemCondition(c, this.system));
    const asset = (kind: "backgrounds" | "images", path: string) => this.env.host.context.asset(kind, path);
    if (t?.bgm && !this.titleBgm) {
      this.titleBgm = true;
      void this.env.host.audio.playBgm(t.bgm, t.bgmVolume ?? 100, true, 1000);
    }
    let made: HTMLElement;
    let dispose: (() => void) | null = null;
    if (this.env.title) {
      this.removeTitleEl();
      // プラグイン定義のカスタムタイトル画面（WebPlugin.title）。各アクションのコールバックは標準タイトルと同じものを渡す
      const latest = () => this.latestSave();
      made = el(
        "div",
        "lm-title lm-title-custom",
        this.env.title({
          // タイトルやチャプター等のテキストが現在のプレイ言語に翻訳されたプロジェクト設定を渡す
          project: this.project,
          host: this.env.host,
          start: () => {
            this.sayAction("start");
            void this.newGame();
          },
          load: () => {
            this.sayAction("load");
            this.openSaveLoad("load");
          },
          loadLatest: async () => {
            const slot = latest();
            if (slot !== null) await this.loadFrom(slot);
          },
          hasSave: () => latest() !== null,
          config: () => {
            this.sayAction("config");
            this.openConfig();
          },
          extra: () => {
            this.sayAction("extra");
            this.openExtra();
          },
          hasExtra: () => this.hasExtra(),
          flowchart: () => void this.openFlowchart(),
          hasFlowchart: () => this.hasFlowchart(),
          exit: () => {
            if (canQuitApp()) this.quit();
          },
          canExit: () => canQuitApp(),
          ask: (m, kind) => this.ask(m, kind),
          intro: this.titleIntro,
        }),
      );
    } else {
      const views = lazyScreensNow();
      if (!views) return this.waitTitle();
      this.removeTitleEl();
      const title = this.standardTitle(views, t, asset);
      made = title.el;
      dispose = title.dispose;
    }
    this.titleEl = made;
    this.titleDispose = dispose;
    // イントロ演出は初回表示の1回のみ再生する（言語切り替えによる再描画時は再生しない）
    this.titleIntro = false;
    if (t?.background) {
      made.style.backgroundImage = `url("${asset("backgrounds", t.background).replace(/"/g, '\\"')}")`;
      made.classList.add("has-image");
      const focus = this.env.project.ui?.backgroundFocus;
      const at = focus?.[t.background] ?? focus?.["*"];
      if (at) made.style.backgroundPosition = at;
    }
    this.layer.prepend(made);
    this.sync();
  }

  /** 標準タイトル画面テンプレートの非同期読み込み待ちフラグ。 */
  private titleWaiting = false;

  /** 標準タイトル画面のテンプレートモジュールを読み込み、完了次第タイトルを描画する（読み込み失敗時はタイトル画面に留まっている間1秒おきに再試行する）。 */
  private waitTitle(): void {
    if (this.titleWaiting) return;
    this.titleWaiting = true;
    const again = () => {
      this.titleWaiting = false;
      if (this.mode === "title") this.renderTitle();
    };
    void this.loadViews().then((views) => (views ? again() : setTimeout(again, 1000)));
  }

  /** 標準タイトル画面（タイトル名またはロゴとメニューボタン一覧）を生成する。 */
  private standardTitle(views: LazyScreens, t: ReturnType<typeof resolveTitle>, asset: (kind: "backgrounds" | "images", path: string) => string): { el: HTMLElement; dispose(): void } {
    // ボタン押下時のシステムボイス（ui.systemVoice.actions の start / load / extra / flowchart / config / help / exit）を再生するラッパー
    const said = (action: string, run: () => void) => () => {
      this.sayAction(action);
      run();
    };
    // ui.title.resume が有効な場合、「つづきから」でロード画面を開かず最新セーブから直接再開する
    const resume = t?.resume === true;
    return views.createTitle(this.templatesNow(), {
      // プロジェクトタイトルは現在のプレイ言語への翻訳済みテキストを使用する
      name: this.project.title,
      logo: t?.logo ? asset("images", t.logo) : "",
      showName: t?.showName !== false,
      canLoad: this.latestSave() !== null,
      jump: (target) => void this.newGameAt(target),
      fields: this.systemFields(),
      roles: {
        start: said("start", () => void this.newGame()),
        load: said("load", () => {
          const latest = this.latestSave();
          if (resume && latest !== null) void this.loadFrom(latest);
          else this.openSaveLoad("load");
        }),
        resume: this.latestSave() !== null ? said("load", () => {
          const latest = this.latestSave();
          if (latest !== null) void this.loadFrom(latest);
        }) : null,
        extra: this.hasExtra() ? said("extra", () => this.openExtra()) : null,
        flowchart: this.hasFlowchart() ? said("flowchart", () => void this.openFlowchart()) : null,
        config: said("config", () => this.openConfig()),
        help: this.env.project.ui?.help?.title ? said("help", () => this.openHelp()) : null,
        exit: canQuitApp() ? said("exit", () => this.quit()) : null,
      },
    });
  }

  async newGame(): Promise<void> {
    this.closeAllScreens();
    const rt = this.createRuntime();
    // start イベントのリスナー（プラグインによる初期変数設定やステージ初期化）の完了を待ってからタイトル画面を除去する
    await this.emit({ type: "start", runtime: rt });
    if (this.runtime !== rt) return;
    this.removeTitle();
    this.stayOnEnd = false;
    this.resetPlayTime();
    this.enterGame();
    this.run(rt, this.startTranslated(rt, this.env.project.entry));
  }

  /**
   * タイトル画面のチャプター選択ボタン等（data-role="jump:<ファイル>#<ラベル>"）から指定位置で新規プレイを開始する。
   * 全セーブ共通のシステム変数（system.*）は引き継がれるため、チャプター解放フラグ等は維持される。
   */
  private async newGameAt(target: string): Promise<void> {
    this.closeAllScreens();
    const rt = this.createRuntime();
    await this.emit({ type: "start", runtime: rt });
    if (this.runtime !== rt) return;
    this.removeTitle();
    this.stayOnEnd = false;
    this.resetPlayTime();
    this.enterGame();
    this.run(rt, this.startTranslated(rt, target));
  }

  /** タイトル画面テンプレートの data-if / data-field に渡すシステム変数マップを生成する（真偽値は 1 / 0 に変換し、配列やオブジェクトは除外する）。 */
  private systemFields(): Record<string, string | number | undefined> {
    const out: Record<string, string | number | undefined> = {};
    for (const [k, v] of Object.entries(this.system)) {
      if (typeof v === "boolean") out[`system.${k}`] = v ? 1 : 0;
      else if (typeof v === "string" || typeof v === "number") out[`system.${k}`] = v;
    }
    return out;
  }

  /**
   * 翻訳ファイルの読み込み途中であれば完了を待ってからシナリオを開始する（最初のページや `@set 変数 = "文字列"` の翻訳漏れを防ぐため）。
   * 待機中に別のランタイムへ切り替わっていた場合は開始しない。
   */
  private startTranslated(rt: Runtime, target: string): Promise<RunResult> {
    const pending = this.translationLoading;
    if (!pending) return rt.start(target);
    return pending.then(() => (this.runtime === rt ? rt.start(target) : { reason: "stopped" as const, at: { ...rt.state.position } }));
  }

  startAt(target: string): void {
    void this.loadFlow();
    this.removeTitle();
    // 開発用の高速スキップ指定（?skip=N）はこの開始プレイにのみ適用する（createRuntime 内でリセットされるため退避して戻す）
    const skip = this.devSkipUntil;
    const rt = this.createRuntime();
    this.devSkipUntil = skip;
    this.stayOnEnd = true;
    this.resetPlayTime();
    this.enterGame();
    // 開発用の高速スキップは最初のページに到達する前の演出から有効にする
    this.host.devSkipping = this.devSkipUntil > 0;
    this.host.skipping = this.devSkipUntil > 0;
    this.run(rt, this.startTranslated(rt, target));
  }

  // ---- セーブ・ロード ----

  saveTo(slot: SlotId, meta?: Record<string, Value>): boolean {
    const record = this.slotRecord(meta);
    return record !== null && this.storage.saveSlot(slot, record);
  }

  /** 現在のプレイ状態をスロット保存用レコードに変換する（回想中または未プレイ時は null）。save 指定時はそのセーブデータを使用する（バックグラウンド移行時の退避用）。 */
  private slotRecord(meta?: Record<string, Value>, save?: SaveData): SlotRecord | null {
    const rt = this.runtime;
    // 回想再生中はセーブを作成しない
    if (!rt || this.replaying) return null;
    this.flush();
    const tagged = { ...(this.env.slotMeta?.(rt) ?? {}), ...(meta ?? {}) };
    const title = plainText(this.log.current).replace(/\s+/g, " ").trim().slice(0, 60);
    const chapter = this.chapterName(rt);
    const choiceRemaining = this.host.choiceRemaining();
    const bgm = this.host.audio.bgmSample();
    const data = save ?? rt.save({ ...(choiceRemaining === undefined ? {} : { choiceRemaining }), ...(bgm ? { bgm } : {}) });
    return {
      version: 1,
      save: data,
      date: new Date().toISOString(),
      title,
      ...(chapter ? { chapter } : {}),
      playTime: Math.round(this.playTime()),
      thumb: captureThumbnail(this.host.stage),
      // ロード直後でもロールバックやバックログジャンプが使えるよう、直近ページの再開用セーブデータを差分圧縮して含める
      log: this.log.tail(LOG_IN_SAVE, REWIND_IN_SAVE, data),
      ...(Object.keys(tagged).length > 0 ? { meta: tagged } : {}),
      ...this.choicesForSave(),
    };
  }

  /**
   * セーブスロット一覧に表示する章名を決定する。
   * 優先順位: プラグイン（slotChapter）→ ui.chapterNames（"ファイル#ラベル" / "ファイル"）→
   * liminalia.json の chapters（対象ファイルの章番号・タイトル）→ 現在のプレイで最後に到達したおまけ章タイトル → シナリオファイル名。
   */
  private chapterName(rt: Runtime): string {
    const at = rt.label;
    const custom = this.env.slotChapter?.(rt, at);
    if (typeof custom === "string") return custom;
    const names = this.project.ui?.chapterNames;
    const named = at && names ? ((at.label !== null ? names[`${at.file}#${at.label}`] : undefined) ?? names[at.file]) : undefined;
    if (named) return named;
    const chapter = at ? chapterOf(this.project.chapters, at.file) : null;
    if (chapter) return typeof chapter.number === "string" && chapter.number !== "" && chapter.number !== chapter.title ? `${chapter.number} ${chapter.title}` : chapter.title;
    const reached = rt.state.stage.extra[CHAPTER_KEY];
    if (typeof reached === "string" && reached) return reached;
    return at?.file ?? "";
  }

  // ---- プレイ時間計測 ----

  /** 確定済みの累積プレイ時間（ミリ秒）。 */
  private playMs = 0;
  /** 現在進行中の計測開始タイムスタンプ（本編プレイ中で回想・バックグラウンド停止中でない場合のみ非 null）。 */
  private playFrom: number | null = null;

  /** 現在のプレイの累積時間（ミリ秒。新規開始またはロード元セーブデータのプレイ時間からの通算）。 */
  private playTime(): number {
    return this.playMs + (this.playFrom !== null ? performance.now() - this.playFrom : 0);
  }

  /** プレイ時間を指定ミリ秒（ms）にリセットして計測を再開する（新規開始・ロード・チャプター開始時）。 */
  private resetPlayTime(ms = 0): void {
    this.playMs = ms;
    this.playFrom = null;
    this.tickPlayTime();
  }

  /** 現在のプレイ状態（本編実行中・回想中・バックグラウンド停止中）に応じてプレイ時間の計測を開始・一時停止する。 */
  private tickPlayTime(): void {
    const counting = this.mode === "game" && this.runtime !== null && !this.replaying && !this.backgrounded;
    if (counting && this.playFrom === null) this.playFrom = performance.now();
    else if (!counting && this.playFrom !== null) {
      this.playMs += performance.now() - this.playFrom;
      this.playFrom = null;
    }
  }

  /** オートセーブのスロット数（liminalia.json の ui.autosave.slots）。 */
  private get autoCount(): number {
    return autosaveSlotCount(this.env.project.ui);
  }

  autosave(meta?: Record<string, Value>, save?: SaveData): SlotId | null {
    // Studio のプレビュー実行中はテストプレイ用セーブデータへの混入を防ぐためオートセーブを行わない
    if (this.autoCount === 0 || this.mode !== "game" || this.host.context.studio) return null;
    const record = this.slotRecord(meta, save);
    const slot = record ? this.storage.saveAuto(this.autoCount, record) : null;
    if (slot !== null) this.pagesSinceAuto = 0;
    return slot;
  }

  // ---- タイミング指定オートセーブ（ui.autosave.on） ----

  /** 前回のオートセーブ以降に進行したページ数（ui.autosave.on.pages 判定用）。 */
  private pagesSinceAuto = 0;
  /** 直前ページのチャプター ID（liminalia.json の chapters。プレイ開始後の最初のページ到達前は undefined）。 */
  private lastChapterKey: string | null | undefined = undefined;
  /** 現在表示中のページがチャプター先頭かどうか（ページ先頭セーブ生成時にオートセーブを予約する）。 */
  private chapterHead = false;

  /** 定期・節目オートセーブが有効な状態か（回想中、開発用の途中開始プレイ、開発用スキップ中は無効）。 */
  private get timedAutosave(): boolean {
    return this.mode === "game" && !this.replaying && !this.stayOnEnd && this.pages > this.devSkipUntil;
  }

  /** ページ表示開始時にチャプター先頭かどうかを記録する（おまけ章の開始位置、または liminalia.json の chapters が切り替わった最初のページ）。 */
  private noteChapterHead(at: { file: string; line: number }): void {
    if (!autosaveTimings(this.env.project.ui).chapter) return;
    const key = chapterOf(this.project.chapters, at.file)?.id ?? null;
    const extraHead = this.chapterAt?.has(`${at.file}:${at.line}`) === true;
    if (this.lastChapterKey !== undefined && ((key !== null && key !== this.lastChapterKey) || extraHead)) this.chapterHead = true;
    this.lastChapterKey = key;
  }

  /** テキスト表示完了待ちのページ先頭セーブデータ（本文表示完了後にその本文を見出しに含めてオートセーブへ書き出す）。 */
  private pendingAutosave: SaveData | null = null;

  /** ページ先頭セーブが生成された際、チャプター先頭または指定ページ数到達時にオートセーブを予約する。 */
  private autosavePage(save: SaveData): void {
    const timing = autosaveTimings(this.env.project.ui);
    this.pagesSinceAuto++;
    const head = this.chapterHead;
    this.chapterHead = false;
    if (!this.timedAutosave) return;
    if (head || (timing.pages > 0 && this.pagesSinceAuto >= timing.pages)) this.pendingAutosave = save;
  }

  /** 予約中のオートセーブを実行する（本文表示完了時、またはクリック待ちなしで次ページ・選択肢へ進んだ時点）。 */
  private flushPendingAutosave(): void {
    const save = this.pendingAutosave;
    this.pendingAutosave = null;
    if (save && this.timedAutosave) this.autosave(undefined, save);
  }

  autoSlots(): SlotInfo[] {
    return this.newestFirst(autoSlotIds(this.autoCount));
  }

  quickSlots(): SlotInfo[] {
    return this.newestFirst(quickSlotIds(this.quickCount));
  }

  /** 指定スロット一覧を更新日時の新しい順にソートして返す（空スロットは末尾）。 */
  private newestFirst(ids: readonly SlotId[]): SlotInfo[] {
    const time = (s: SlotInfo) => (s.empty ? -Infinity : Date.parse(s.date ?? "") || 0);
    return ids.map((id) => this.slot(id)).sort((a, b) => time(b) - time(a));
  }

  /** クイックセーブのスロット数（liminalia.json の ui.quickSave.slots）。 */
  private get quickCount(): number {
    return quickSlotCount(this.env.project.ui);
  }

  /**
   * 終了時およびバックグラウンド移行時のオートセーブを有効にするか（ui.autosave.leave）。
   * 未指定時は標準セーブ／ロード画面を使用している場合のみ有効とする（カスタムのロード画面ではオートセーブ枠が表示されない場合があるため）。
   */
  private get leaveAutosave(): boolean {
    const leave = this.env.project.ui?.autosave?.leave;
    return leave ?? !this.env.screens?.saveload;
  }

  /** 直近のバックグラウンド移行オートセーブ実行時刻（pagehide と visibilitychange の連続発火をデバウンスするため）。 */
  private leftAt = -Infinity;
  /** 現在のページセッションがバックグラウンド移行時に再開マーカー（resume）を書き込んだかどうか。 */
  private leftMarked = false;

  leave(): void {
    this.flush();
    const rt = this.runtime;
    // 未プレイ時、回想中、開発用の途中開始プレイ（Studio プレビューを含む）、ロールバック再構築中はオートセーブしない
    if (!this.leaveAutosave || !rt || this.mode !== "game" || this.replaying || this.stayOnEnd || this.rollBusy) {
      // 本編プレイ外でバックグラウンドに移行した場合は、自身が以前残した再開マーカーを削除する（リロード前の別セッションが残したマーカーは消さない）
      if (this.leftMarked) {
        this.leftMarked = false;
        this.storage.remove("resume");
      }
      return;
    }
    // クリック待ちまたは選択肢表示中なら現在状態、演出途中なら直近の確定ページ（または選択肢）先頭のスナップショットを保存する
    const settled = this.host.waiting || this.choosing;
    const save = settled ? undefined : this.stableSave;
    if (!settled && !save) return;
    const now = performance.now();
    if (now - this.leftAt < 1000) return;
    this.leftAt = now;
    const slot = this.autosave(undefined, save ?? undefined);
    // バックグラウンド中にモバイルアプリの WebView プロセスが破棄・再読み込みされた際、このオートセーブから自動再開できるようマーカーを記録する
    if (slot !== null) this.leftMarked = this.storage.write("resume", slot);
  }

  /**
   * バックグラウンド移行時のオートセーブからプレイを自動再開する（モバイルアプリで破棄された WebView が再生成された際の ?resume=1 用）。
   * 未復帰の再開マーカーが存在すれば該当オートセーブをロードして true を返し、無ければ false を返して通常起動へ進む。
   */
  async resumeLeft(): Promise<boolean> {
    const slot = this.storage.read<string>("resume");
    this.storage.remove("resume");
    if (typeof slot !== "string" || !slot.startsWith("auto:") || !this.storage.loadSlot(slot as SlotId)) return false;
    await this.loadFrom(slot as SlotId);
    return this.mode === "game";
  }

  /**
   * ゲームを終了する（メニューおよびタイトル画面の「終了」）。
   * デスクトップ版でもレンダラー側から閉じると onBeforeClose を経由しない場合があるため、先に leave() とストレージフラッシュを実行してから終了する。
   */
  private quit(): void {
    this.leave();
    // IndexedDB への書き込み完了を最大 1 秒待機してから終了する（タイムアウトした未完了分は終了時に JOURNAL へ退避される）
    void Promise.race([flushSaveStore(), new Promise((r) => setTimeout(r, 1000))]).then(() => quitApp());
  }

  /**
   * 戻る操作を処理する（Android のシステム戻るボタン・ジェスチャー、モバイルブラウザの履歴戻る用。SystemController.back）。消費した場合は true。
   * 優先順位: 開いているモーダル画面を閉じる（allowMenu 画面が消費しなければシステムメニューを開く）→ 非表示中のメッセージウィンドウを再表示 →
   * ゲーム本編中はシステムメニューを開く（ショートカット無効時は無視）→
   * タイトル画面ではアプリ終了が可能な環境なら終了確認を出し、不可なら false を返してブラウザの履歴戻るに委ねる。
   */
  back(): boolean {
    if (this.screens.length > 0) {
      this.backScreen();
      return true;
    }
    if (this.mode === "game") {
      if (this.hidden) this.setHidden(false);
      else if (this.host.shortcuts) this.openMenu();
      return true;
    }
    if (this.mode === "title" && canQuitApp()) {
      void this.ask(TEXT.confirm.exit, "exit").then((yes) => yes && this.quit());
      return true;
    }
    return false;
  }

  /** 通常・クイック・オートセーブ全枠の中で最も新しいセーブスロット ID を返す（タイトル画面の「つづきから」用）。 */
  private latestSave(): SlotId | null {
    return this.storage.latestSlot(this.slotCount, this.autoCount, this.quickCount);
  }

  /** セーブデータに含める選択肢履歴を抽出する（バックログ位置 log はセーブに保存する末尾 LOG_IN_SAVE 件基準に補正する）。 */
  private choicesForSave(): { choices?: ChoicePoint[] } {
    if (this.choices.points.length === 0) return {};
    return { choices: this.choices.forSave(Math.max(0, this.log.entries.length - LOG_IN_SAVE), CHOICES_IN_SAVE) };
  }

  /** 指定スロットのセーブデータをロードして再開する。ロード開始時点で解決し、シナリオ終了までは待機しない。 */
  async loadFrom(slot: SlotId): Promise<void> {
    const record = this.storage.loadSlot(slot);
    if (!record) return;
    // 新しいバージョンのエンジンで作成されたセーブや破損セーブの場合は、現在のプレイを破棄する前にトーストで通知して中断する
    const problem = saveProblem(record.save);
    if (problem) return toast(this.layer, problem === "newer" ? TEXT.saves.newer : TEXT.saves.broken);
    await this.emit({ type: "load-start", from: "slot" });
    this.closeAllScreens();
    this.removeTitle();
    // ステージの DOM は load 時の restore イベントで再構築されるため、ここでは事前クリアしない
    const rt = this.createRuntime();
    this.log.restore(record.log, record.save);
    this.choices.replace(record.choices ?? []);
    this.stayOnEnd = false;
    this.resetPlayTime(typeof record.playTime === "number" && Number.isFinite(record.playTime) ? Math.max(0, record.playTime) : 0);
    this.enterGame();
    this.run(rt, rt.load(record.save, { system: rt.system }));
    this.reopenScreens(record.save);
  }

  /**
   * 現在の進行状態を保持したままシナリオを再読み込みし、同じ位置から再開する（Studio テストプレイの「この場所から読み直す」用。SystemController.reloadHere）。
   * 通常ロードと同様にバックログ・選択肢履歴・プレイ時間を引き継ぎ、新しい Runtime でシナリオを再パースする（行番号がずれていても前後ページから追従する）。
   * 開発用の途中開始フラグ（stayOnEnd）も維持する。未プレイ時や回想再生中は false を返す。
   */
  async reloadHere(): Promise<boolean> {
    const rt = this.runtime;
    if (!rt || this.mode !== "game" || this.replaying) return false;
    this.flush();
    const save = rt.save();
    const log = this.log.tail(LOG_IN_SAVE, REWIND_IN_SAVE, save);
    const { choices } = this.choicesForSave();
    const playTime = this.playTime();
    const stay = this.stayOnEnd;
    // 現在ページの本文が編集されていても同じページへ復帰できるよう、前後の未変更ページのキーから編集後の行番号を推定する
    const file = save.position.unit.split("::")[0]!;
    const oldKeys = rt.pageKeysOf(file);
    // 選択肢ジャンプ先の既読判定用にキャッシュしていたパース済みスクリプトもクリアする
    this.scripts.clear();
    this.closeAllScreens();
    const next = this.createRuntime();
    const anchor = save.position.anchor;
    if (anchor && oldKeys) {
      try {
        const oldProgram = await rt.program(file, true);
        const newProgram = await next.program(file);
        const line = relocatedLine(oldProgram, newProgram, anchor.line);
        if (line !== null) save.position.anchor = { ...anchor, line };
      } catch {
        // シナリオ取得に失敗した場合は通常のロード時アンカー解決に委ねる（エラー通知も load 側で行う）
      }
      if (this.runtime !== next) return false;
    }
    this.log.restore(log, save);
    this.choices.replace(choices ?? []);
    this.stayOnEnd = stay;
    this.resetPlayTime(playTime);
    this.enterGame();
    this.run(next, this.loadSnapshot(next, save));
    this.reopenScreens(save);
    return true;
  }

  /** 指定の SaveData から直接ゲームを開始する（Studio のプレビュー等）。最初のページまたは選択肢の表示開始時点で解決し、終端到達後もタイトルへ戻らない。 */
  async loadSave(save: SaveData, options?: { instant?: boolean }): Promise<void> {
    this.markShown();
    this.closeAllScreens();
    this.removeTitle();
    const rt = this.createRuntime();
    this.stayOnEnd = true;
    this.enterGame();
    let waiter: (() => void) | null = null;
    const shown = new Promise<void>((resolve) => (waiter = this.shownWaiter = resolve));
    this.host.instantPage = options?.instant === true;
    const done = this.loadSnapshot(rt, save, options?.instant || this.env.preview ? { reusePage: (stage, file, line) => this.host.reusePreviewPage(stage, file, line) } : {});
    this.reopenScreens(save);
    this.run(rt, done);
    // ページ表示到達前にシナリオが終了した場合も待機を解除する（既に破棄された旧プレイの終了で次回の loadSave 待機を解除しないようガード）
    void done.finally(() => this.shownWaiter === waiter && this.markShown());
    await shown;
  }

  private loadSnapshot(rt: Runtime, save: SaveData, options: Parameters<Runtime["load"]>[1] = {}): Promise<RunResult> {
    this.profileBaseline = structuredClone(save.system ?? rt.system);
    return rt.load(save, options);
  }

  private markShown(): void {
    const resolve = this.shownWaiter;
    this.shownWaiter = null;
    resolve?.();
  }

  installSeedSaves(seeds: SeedSave[]): void {
    const applied = this.storage.read<string[]>("seed-applied") ?? [];
    for (const seed of seeds) {
      if (applied.includes(seed.id)) continue;
      if (this.storage.loadSlot(seed.slot) && !seed.overwrite) {
        console.info(`テスト用セーブデータ ${seed.id} は、スロット ${seed.slot} が使用中のため追加しませんでした`);
        continue;
      }
      if (this.storage.saveSlot(seed.slot, { version: 1, save: seed.save, date: new Date().toISOString(), title: seed.title })) applied.push(seed.id);
    }
    this.storage.write("seed-applied", applied);
  }

  // ---- プレイセッションと Runtime 管理 ----

  /** パース済みシナリオのキャッシュ（プレイセッションをまたいで再利用する Runtime の ProgramCache）。 */
  private readonly programCache: ProgramCache;

  /** 現在のプレイセッションを終了し（ステージ描画は残したまま）、新しい Runtime インスタンスを生成する。 */
  private createRuntime(): Runtime {
    this.endGame(false);
    this.returnToTitle = false;
    this.ending = null;
    this.replaying = null;
    this.pages = 0;
    // 開発用の高速スキップ（devSkipUntil）は startAt 開始プレイ専用のため、ロールバック・ロード・新規開始での再生成時はリセットする
    this.devSkipUntil = 0;
    this.log.clear();
    this.choices.clear();
    this.future = [];
    this.futureChoices = [];
    this.rolling = false;
    this.revisited = null;
    this.stableSave = null;
    this.pagesSinceAuto = 0;
    this.lastChapterKey = undefined;
    this.chapterHead = false;
    this.pendingAutosave = null;
    const session = new Session(this.host, this, this.log);
    const rt = new Runtime(session, {
      // プロジェクト設定から共通の Runtime オプションを構築する（ヘッドレス実行の lim trace / lim test や Studio プレビューと同一の生成関数を使用）。
      // チャプター名とおまけ定義（CG・実績）には現在のプレイ言語への翻訳済みデータを渡す
      ...projectRuntimeOptions({
        config: { ...this.env.project, chapters: this.project.chapters, extra: this.project.extra },
        speakers: this.env.speakers,
        commands: this.env.commands,
        cast: this.env.host.cast,
        voiceLock: this.env.project.voiceLock ?? null,
        // 条件式用の lang() と翻訳器を設定する（言語切り替え時は loadLanguage 側で差し替える）
        language: this.language,
        translator: this.translator,
      }),
      onError: "continue",
      // ロールバックやロードで Runtime を再生成しても、未変更のシナリオファイルは再パースせずキャッシュを再利用する
      programCache: this.programCache,
      ...(this.env.onAssign ? { onAssign: this.env.onAssign } : {}),
      // シナリオ一時停止指定の画面（openScreen の pauseScenario 等）が開いている間は次のコマンド実行を待機する
      beforeStep: (at: { file: string; line: number }) => {
        const gate = this.scenarioGate();
        return gate ? gate.then(() => this.env.beforeStep?.(at)) : this.env.beforeStep?.(at);
      },
      // 台詞外側の括弧・引用符の除去設定（ui.text.quotes）はホスト側の最新設定を動的に参照する（開発中の設定変更や言語切り替えが次ページから反映される）
      stripQuotes: () => this.host.stripsQuotes,
    });
    this.profileBaseline = null;
    rt.system = this.profile;
    // 条件式用の platform() / app() 情報を設定する
    rt.platform = detectPlatform();
    this.session = session;
    this.runtime = rt;
    return rt;
  }

  private enterGame(): void {
    this.mode = "game";
    this.pageWasRead = true;
    this.sync();
  }

  private run(rt: Runtime, done: Promise<RunResult>): void {
    void done.then((result) => {
      if (this.runtime !== rt) return; // ロードやタイトル復帰で既に破棄された旧セッションの終了は無視する
      this.flush();
      this.env.onEnd?.(result);
      if (this.replaying) {
        void this.endReplay();
        return;
      }
      // @title-screen コマンドで明示的に終了した場合は、開発用の ?start= で開始したプレイでもタイトル画面へ戻る
      if (this.returnToTitle) {
        this.returnToTitle = false;
        void this.endToTitle();
        return;
      }
      if (this.stayOnEnd || result.reason === "stopped") return;
      void this.endToTitle();
    });
  }

  /** 現在のプレイセッションを終了して破棄する。clear が true の場合はステージ描画もクリアする。 */
  private endGame(clear = true): void {
    if (this.runtime) {
      this.session?.close();
      this.runtime.dispose();
      this.flush();
      this.runtime = null;
      this.session = null;
      if (clear) void this.host.present({ type: "command", name: "restore", args: {}, wait: false, stage: initialStage() });
    }
    this.auto = false;
    this.skip = false;
    this.toChoice = false;
    this.toUnread = false;
    this.hidden = false;
    this.choosing = false;
    this.afterChoice = null;
    this.host.devSkipping = false;
    this.host.skipping = false;
    this.host.instantPage = false;
    this.sync();
  }

  /** タイトル画面の DOM 要素を除去し、テンプレートスクリプトの破棄処理を実行する。 */
  private removeTitleEl(): void {
    this.titleEl?.remove();
    this.titleEl = null;
    const dispose = this.titleDispose;
    this.titleDispose = null;
    dispose?.();
  }

  private removeTitle(): void {
    this.removeTitleEl();
    if (this.titleBgm) {
      this.titleBgm = false;
      this.env.host.audio.stopBgm(500);
    }
  }

  // ---- Session コールバック ----

  afterPage(): void {
    // Runtime はページ先頭での再開位置と状態を保持しているため、ここで取得するセーブデータはこのページの先頭から再開するスナップショットになる
    const rt = this.runtime;
    if (!rt || this.mode !== "game" || this.replaying) return;
    const save = rt.historySnapshot(this.stableSave ?? undefined);
    this.log.attachResume(save);
    this.stableSave = save;
    this.autosavePage(save);
  }

  /** 直近に表示開始したページ先頭（または選択肢表示時点）のスナップショット。演出途中でバックグラウンド移行した際のオートセーブ再開位置として使用する。 */
  private stableSave: RuntimeSnapshot | null = null;

  beforePage(at: { file: string; line: number; key?: string }): void {
    this.markShown();
    // 前ページで保留中だったオートセーブ（クリック待ちなしで進行したページ等）を先に書き出す
    this.flushPendingAutosave();
    this.pages++;
    this.a11y?.stop();
    if (!this.env.preview) this.snapshotScene(at);
    this.reachChapter(at);
    this.noteChapterHead(at);
    this.passRoll("page", `${at.file}:${at.line}`, this.log.entries.length);
    this.pruneScreenEntries();
    const devSkipping = this.pages < this.devSkipUntil;
    // 旧バージョンで行番号ベースで保存されていた既読データを、対象ファイル読み込み時に現行のページキー形式へ移行する
    this.adoptLegacyRead(at.file);
    this.pageWasRead = this.read.has(at);
    this.passUnreadPage = false;
    this.host.setPageRead(this.pageWasRead && !devSkipping);
    // 開発用の高速スキップで通過したページは既読として記録しない
    if (!devSkipping && this.read.add(at)) this.scheduleReadSave();
    // 未読スキップ無効時（または「次の未読へ」実行中）は未読ページ到達時点でスキップを解除する
    if (this.skip && (!this.prefs.skipUnread || this.toUnread) && !this.pageWasRead && !this.toChoice) {
      this.skip = false;
      this.toUnread = false;
    }
    this.updateSkipping(false);
    this.sync();
  }

  autoDelay(chars: number): number | null {
    if (!this.auto || this.mode !== "game" || this.screen || this.hidden || this.choosing || this.host.skipping || this.backgrounded) return null;
    return autoDelay(this.prefs, chars);
  }

  speaking(): boolean {
    return this.a11y.speaking;
  }

  choiceTimers(): boolean {
    return this.prefs.choiceTimer;
  }

  /** 本文以外の演出テキスト（チャプター扉タイトル等）をスクリーンリーダーおよび音声読み上げへ即時通知する（スキップ中は通知しない）。 */
  announce(text: string): void {
    if (this.host.skipping) return;
    this.a11y.announce(text);
  }

  heardVoice(speaker: string): void {
    if (this.prefs.voiceSpeakers.includes(speaker)) return;
    this.prefs = { ...this.prefs, voiceSpeakers: [...this.prefs.voiceSpeakers, speaker] };
    this.storeSettings(this.prefs);
  }

  /**
   * ステージへ送出されたコマンドのフック処理（@movie 再生時のムービー解放、@chara 表示時の立ち絵差分記録、アクセシビリティ読み上げ登録）。
   * CG の解放判定自体はスキップ中やヘッドレス実行でも同じ結果になるよう Runtime 側（options.cg）で行う。
   */
  command(name: string, args: Record<string, Value>): void {
    // 読み上げ専用テキスト（@describe）および画像の代替テキスト（@bg / @chara / @image の alt）を次の本文読み上げに付加する（スキップ中は無視）
    if (!this.host.skipping) {
      if (name === "describe" && typeof args.text === "string") this.a11y.describe(args.text);
      else if ((name === "bg" || name === "chara" || name === "image") && typeof args.alt === "string" && args.alt !== "") this.a11y.describe(args.alt);
    }
    this.noteSeen(name, args, this.runtime?.state.stage.sprites);
  }

  /**
   * 再生されたムービーや表示された立ち絵差分をおまけ鑑賞用に記録する。
   * sprites にはそのコマンド実行直後の立ち絵状態を渡す（「次の選択肢へ」の先行実行時はその時点のスナップショットを渡す）。
   */
  private noteSeen(name: string, args: Record<string, Value>, sprites: Readonly<Record<string, Sprite>> | undefined): void {
    const extra = this.project.extra;
    if (name === "movie" && typeof args.file === "string" && extra?.movies?.some((m) => m.file === args.file)) {
      ((this.system.movies_seen ??= {}) as Record<string, Value>)[args.file] = true;
      return;
    }
    if (name === "chara" && typeof args.who === "string" && extra?.characters?.some((c) => c.who === args.who)) {
      this.seeSprite(args.who, sprites?.[args.who]);
      return;
    }
  }

  /** 表示されたキャラクター立ち絵差分を立ち絵鑑賞用に記録する（sprites_seen: キャスト ID → 立ち絵セット名 → 差分キー）。 */
  private seeSprite(who: string, sprite: Sprite | undefined): void {
    const entry = this.host.context.cast[who];
    if (!sprite || !entry) return;
    const appearance = appearanceKey(entry, sprite.appearance);
    const set = entry.appearances[appearance];
    const name = sprite.variant.split("+")[0] || baseVariant(set);
    if (!name || !set?.variants[name]) return;
    const seen = (this.system.sprites_seen ??= {}) as Record<string, Record<string, Record<string, Value>>>;
    ((seen[who] ??= {})[appearance] ??= {})[name] = true;
  }

  /** 選択肢決定後に再開するオート・スキップ状態（設定の「選択肢後のオート継続」「選択肢後のスキップ継続」用）。 */
  private afterChoice: { auto: boolean; skip: boolean } | null = null;

  setChoosing(active: boolean): void {
    if (active) this.markShown();
    const was = this.choosing;
    this.choosing = active;
    if (active) {
      // 選択肢到達時はオート・スキップを停止し、選択後に継続設定が有効なら再開用に状態を保持する（「次の選択肢へ」「次の未読へ」は継続しない）
      this.afterChoice = {
        auto: this.auto && this.prefs.autoAfterChoice,
        skip: this.skip && this.prefs.skipAfterChoice && !this.toChoice && !this.toUnread,
      };
      this.auto = false;
      this.skip = false;
      this.toChoice = false;
      this.toUnread = false;
      const rt = this.runtime;
      const at = rt ? `${rt.state.position.unit}:${rt.state.position.index}` : "";
      const log = this.log.entries.length;
      this.revisited = this.futureChoices.find((p) => p.at === at && p.log === log) ?? null;
      // ロールバック再構築による選択肢再表示かどうか（true の場合はオートセーブを行わない）
      const rebuilt = this.rolling;
      this.flushPendingAutosave();
      this.passRoll("choice", at, log);
      this.rememberChoice();
      if (rt && !this.replaying) this.stableSave = rt.save();
      // 選択肢表示時のオートセーブ（ui.autosave.on.choice。既定で有効）
      if (!rebuilt && this.stableSave && this.timedAutosave && autosaveTimings(this.env.project.ui).choice) this.autosave(undefined, this.stableSave);
      // 選択肢ボタンの描画完了後にスクリーンリーダーへ読み上げさせる（初回表示時はテンプレートの遅延読み込みを待ってリトライする）
      const announce = (tries: number) =>
        setTimeout(() => {
          if (!this.choosing) return;
          const options = [...this.host.stage.querySelectorAll<HTMLElement>(CHOICE_BUTTONS)].map((b) => b.getAttribute("aria-label") || b.textContent || b.querySelector("img")?.alt || "");
          if (options.length > 0) this.a11y.choices(options, TEXT.a11y.choices);
          else if (tries > 0) announce(tries - 1);
        }, 80);
      announce(25);
    }
    this.updateSkipping(false);
    this.sync();
    // 選択肢決定後、退避しておいたオート・スキップ継続状態を復元する
    const resume = !active && was ? this.afterChoice : null;
    if (!active) this.afterChoice = null;
    if (resume?.auto) this.setAuto(true);
    else if (resume?.skip) this.setSkip(true);
  }

  onDiagnostic(d: Diagnostic): void {
    this.env.onDiagnostic(d);
  }

  // ---- オート・スキップ・ウィンドウ非表示 ----

  /** 現在の状態からスキップ実行可否を判定して host.skipping に反映する。kick が true の場合、スキップ開始時に現在の待機を即座に進行させる。 */
  private updateSkipping(kick = true): void {
    const dev = this.pages < this.devSkipUntil;
    const wanted = (this.skip || this.ctrlHeld) && this.mode === "game" && !this.choosing && !this.screen && !this.hidden;
    const allowed = (this.prefs.skipUnread && !this.toUnread) || this.pageWasRead || this.toChoice || (this.toUnread && this.passUnreadPage);
    const was = this.host.skipping;
    this.host.devSkipping = dev;
    this.host.skipping = dev || (wanted && allowed);
    if (kick && this.host.skipping && !was) this.host.advance();
    if (this.host.skipping !== was) this.syncIndicator();
  }

  private setAuto(on: boolean): void {
    this.auto = on && this.mode === "game";
    if (this.auto) this.skip = false;
    this.updateSkipping();
    this.sync();
    this.session?.scheduleAuto();
  }

  private setSkip(on: boolean): void {
    this.skip = on && this.mode === "game" && !this.choosing;
    if (!this.skip) {
      this.toChoice = false;
      this.toUnread = false;
    }
    if (this.skip) this.auto = false;
    this.updateSkipping();
    this.sync();
  }

  private setHidden(hidden: boolean): void {
    // メッセージウィンドウが表示されていない状態（@window hide 直後やカスタム画面のみ表示中）ではウィンドウ非表示モードに入らない。
    // 非表示扱いにしてしまうと次のクリックがウィンドウ復帰に消費され、画面上のクリック操作が1回無効になるため
    this.hidden = hidden && this.status.window && !this.choosing;
    this.updateSkipping();
    this.sync();
    if (!this.hidden) this.session?.scheduleAuto();
  }

  /** メニューバー・メッセージウィンドウ・インジケータの表示状態とタイマー一時停止を現在の状態に同期する。 */
  private sync(): void {
    const game = this.mode === "game" && this.runtime !== null;
    // @window hide でメッセージウィンドウが消えている間はメニューバーも連動して隠す（ui.menuBar.hideWithWindow === false の場合は維持）
    const withWindow = this.env.project.ui?.menuBar?.hideWithWindow !== false;
    const windowShown = game && this.runtime!.state.stage.window;
    const barVisible = game && this.menuButton && !this.screen && !this.hidden && !this.host.uiCovered && !this.host.messageSuppressed && (!withWindow || windowShown);
    const { canRollback, canRollforward, canReplayVoice } = this.status;
    this.bar.sync({ visible: barVisible, auto: this.auto, skip: this.skip, replay: this.replaying !== null, canRollback, canRollforward, canReplayVoice: canReplayVoice === true });
    // タッチ端末用の右上メニューボタンは、allowMenu のゲーム内画面（調査画面・マップ等）の表示中も維持する（下部バーは背面に隠れるため非表示）。
    // ボタンと重ならないようステージに lm-menu-room クラスを付与して右上余白を確保する（余白サイズは input.css の --lm-menu-room-x / y）
    this.input?.setMenuButtonVisible(barVisible || (game && this.menuButton && this.overScreen && !this.hidden && !this.host.uiCovered));
    this.host.stage.classList.toggle("lm-menu-room", game && this.menuButton && this.screens.some((s) => s.allowMenu === true));
    this.host.stage.classList.toggle("lm-window-hidden", game && this.hidden);
    this.host.stage.classList.toggle("lm-choosing", game && this.choosing);
    this.syncIndicator();
    this.tickPlayTime();
    // モーダル画面の表示中およびバックグラウンド一時停止中は、ui.screen.pauseScenario の設定にかかわらず選択肢の制限時間タイマーを停止する
    this.host.pauseTimers(this.screens.length > 0 || this.backgrounded);
    // オートモード実行中はディスプレイのスリープを抑止する
    keepAwake("auto", game && this.auto);
    this.emitStatus();
  }

  // ---- バックグラウンド移行・非アクティブ時の制御 ----

  /**
   * 一時停止の要因セット。"background" はタブ非表示・最小化・非フォーカス時、"rotate" は横長プロジェクトの縦持ち警告オーバーレイ表示時。
   * いずれかが存在する間は音声・動画・オート進行・選択肢タイマーを一時停止する。
   */
  private readonly pauseReasons = new Set<"background" | "rotate">();
  /** 一時停止時に中断した再生中の HTMLMediaElement 一覧（復帰時に再生を再開する）。 */
  private pausedMedia: HTMLMediaElement[] = [];
  /** デスクトップ版でウィンドウが最小化されているかどうか（Electron メインプロセスから通知される）。 */
  private windowMinimized = false;
  /** ゲームウィンドウがフォーカスを失っているかどうか。 */
  private unfocused = false;
  /** バックグラウンドまたは非フォーカス時の設定により一時ミュート中かどうか。 */
  private inactiveMute = false;

  /** 最小化・バックグラウンド移行時の動作設定。プレイヤー設定が未指定の場合はプロジェクト設定（ui.screen.pauseInBackground）に従う。 */
  private get hiddenAction(): InactiveAction {
    return this.prefs.whenHidden || (this.env.project.ui?.screen?.pauseInBackground === false ? "play" : "pause");
  }

  /** 現在の非表示・非フォーカス状態とプレイヤー設定に基づき、一時停止・ミュート・継続再生を切り替える。 */
  private syncInactive(): void {
    const hidden = (typeof document !== "undefined" && document.visibilityState === "hidden") || this.windowMinimized;
    const action = hidden ? this.hiddenAction : this.unfocused ? this.prefs.whenUnfocused : "play";
    this.setBackground(action === "pause");
    if (this.inactiveMute !== (action === "mute")) {
      this.inactiveMute = action === "mute";
      this.host.audio.setVolume(this.prefs.master, this.prefs.mute || this.inactiveMute);
    }
  }

  /**
   * デスクトップ版の最小化時における描画・タイマースロットリングを同期する。
   * 最小化中も進行させる設定（ミュートまたは継続再生）の場合はスロットリングを無効化する（有効だと文字表示やオート進行が停止するため）。
   */
  private syncThrottling(): void {
    window.liminaliaDesktop?.setBackgroundThrottling?.(this.hiddenAction === "pause");
  }

  /** 現在一時停止状態かどうか（バックグラウンド停止中、または縦持ち回転案内オーバーレイ表示中）。 */
  private get backgrounded(): boolean {
    return this.pauseReasons.size > 0;
  }

  /** バックグラウンド要因の一時停止フラグを更新する（実際の有効・無効は syncInactive が設定に基づいて決定する）。 */
  private setBackground(hidden: boolean): void {
    this.setPaused("background", hidden);
  }

  /** 一時停止要因を追加・解除し、Web Audio・再生中の動画・音声読み上げ・オート・選択肢タイマーの停止と再開を切り替える。 */
  private setPaused(reason: "background" | "rotate", on: boolean): void {
    const was = this.backgrounded;
    if (on) this.pauseReasons.add(reason);
    else this.pauseReasons.delete(reason);
    const hidden = this.backgrounded;
    if (hidden === was) return;
    const context = this.host.audio.context;
    const speech = typeof speechSynthesis === "undefined" ? null : speechSynthesis;
    if (hidden) {
      void context.suspend().catch(() => {
        /* すでに閉じている AudioContext は無視する */
      });
      this.pausedMedia = [...this.host.stage.querySelectorAll<HTMLMediaElement>("video, audio")].filter((m) => !m.paused && !m.ended);
      for (const m of this.pausedMedia) m.pause();
      speech?.pause?.();
    } else {
      void context.resume().catch(() => {
        /* ユーザー操作前で再開できない場合は次の操作時に再開される */
      });
      for (const m of this.pausedMedia.splice(0))
        if (m.isConnected)
          void m.play().catch(() => {
            /* 自動再生制限で拒否されたメディアは無視する */
          });
      speech?.resume?.();
    }
    this.sync();
    // 一時停止から復帰した際はオート送りの待機タイマーを再スケジュールする
    if (!hidden) this.session?.scheduleAuto();
  }

  // ---- オート・スキップ状態インジケータ ----

  /** オート・スキップ状態の画面表示要素（表示位置は ui.indicator、カスタム差し替えは screens.indicator）。 */
  private readonly indicator: HTMLElement;

  private makeIndicator(): HTMLElement {
    const custom = this.env.screens?.indicator;
    const status = () => this.status;
    const node = custom
      ? custom({
          get status() {
            return status();
          },
          onStatusChange: (l) => this.onStatusChange(l),
          label: (state) => (state === "auto" ? TEXT.menu.auto : TEXT.menu.skip),
        })
      : el("div", "", el("span", "lm-indicator-mark"), el("span", "lm-indicator-label"));
    node.classList.add("lm-indicator");
    node.setAttribute("role", "status");
    node.hidden = true;
    return node;
  }

  /** インジケータの表示位置。未指定時は左上（top-left）だが、カスタムメニューバーのみ差し替えられている場合はバー側の表示に委ねて非表示（hidden）とする。 */
  private get indicatorAt(): string {
    return this.env.project.ui?.indicator ?? (this.env.screens?.menuBar && !this.env.screens.indicator ? "hidden" : "top-left");
  }

  /** インジケータの表示を現在のオート・スキップ状態（Ctrl / RB 押下中の一時スキップを含む）に同期する。 */
  private syncIndicator(): void {
    const node = this.indicator;
    if (!node) return;
    const at = this.indicatorAt;
    const playing = this.mode === "game" && this.runtime !== null && !this.screen && !this.hidden;
    const state = !playing ? "" : this.auto ? "auto" : this.skip || (this.ctrlHeld && this.host.skipping) ? "skip" : "";
    for (const c of [...node.classList]) if (c.startsWith("lm-indicator-at-")) node.classList.remove(c);
    node.classList.add(`lm-indicator-at-${at}`);
    node.hidden = at === "hidden" || state === "";
    if (node.dataset.state === state) return;
    node.dataset.state = state;
    const label = node.querySelector(":scope > .lm-indicator-label");
    if (label && state) label.textContent = state === "auto" ? TEXT.menu.auto : TEXT.menu.skip;
  }

  // ---- システム変数とセーブ引き継ぎ ----

  get systemVariables(): Record<string, Value> {
    return this.system;
  }

  importData(data: ImportData): number {
    let failed = 0;
    for (const s of data.slots ?? []) {
      const ok = this.storage.saveSlot(s.slot, { version: 1, save: s.save, date: s.date ?? new Date().toISOString(), title: s.title ?? "", ...(s.thumb ? { thumb: s.thumb } : {}), ...(s.meta ? { meta: s.meta } : {}) });
      if (!ok) failed++;
    }
    if (data.system) Object.assign(this.system, structuredClone(data.system));
    for (const [file, pages] of Object.entries(data.read ?? {})) if (Array.isArray(pages)) this.read.merge(file, pages);
    if (data.settings) this.updateSettings(data.settings);
    this.flush();
    return failed;
  }

  // ---- システム状態とイベント通知（カスタム UI 連携用） ----

  private readonly statusListeners = new Set<(s: SystemStatus) => void>();
  private readonly eventListeners = new Set<(e: SystemEvent) => void | Promise<void>>();
  private lastStatus = "";

  /** プラグインにより差し替えられた標準システム画面の定義（WebPlugin.screens）。標準コマンド画面（図鑑等）からも参照される。 */
  get standardScreens(): Readonly<StandardScreens> | undefined {
    return this.env.screens;
  }

  /** 選択中の UI テーマプリセット名（ui.system.preset。標準テーマの場合は null）。 */
  get theme(): string | null {
    return this.env.project.ui?.system?.preset ?? null;
  }

  /** フルスクリーンとウィンドウ表示を切り替える（Alt+Enter および fullscreen アクション用。非対応環境では何もしない）。 */
  private toggleFullscreen(): void {
    if (!fullscreen.supported() && !window.liminaliaDesktop?.setFullscreen) return;
    this.updateSettings({ fullscreen: !this.fullscreenNow });
  }

  get status(): SystemStatus {
    const game = this.mode === "game" && this.runtime !== null;
    const window = game && this.runtime!.state.stage.window;
    return {
      mode: this.mode,
      screen: this.screen,
      choosing: this.choosing,
      hidden: this.hidden,
      window,
      waiting: game && this.host.waiting && !this.choosing,
      auto: this.auto,
      skip: this.skip,
      replay: this.replaying !== null,
      menuBar: game && !this.screen && !this.hidden && window && !this.choosing && !this.host.uiCovered && !this.host.messageSuppressed,
      canPrevChoice: game && this.choices.previous(this.choosing) !== null,
      canRollback: game && this.rollbackTarget() !== null,
      canRollforward: game && this.rollbackOn && !this.replaying && this.future.length > 0,
      canReplayVoice: game && !!this.pageVoice(),
    };
  }

  onStatusChange(listener: (s: SystemStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onEvent(listener: (e: SystemEvent) => void | Promise<void>): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** システム状態（SystemStatus）に変化があれば登録リスナーへ通知する。 */
  private emitStatus(): void {
    // カスタムメニューバーはメッセージウィンドウ表示中かつ選択肢非表示のときのみ表示する（status.menuBar）。
    // @window hide のように sync() を経由せずステージ状態のみ変化するコマンドにも追従できるよう、ステータス通知のたびに更新する
    if (this.customBar) this.customBar.hidden = !(this.menuButton && this.status.menuBar && this.env.project.ui?.menuBar?.position !== "hidden");
    if (this.statusListeners.size === 0) return;
    const status = this.status;
    const key = JSON.stringify(status);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    for (const l of this.statusListeners) l(status);
  }

  /** システムイベントを全リスナーへ配信し、返された Promise の完了を待機する（個別リスナーの例外は握りつぶして継続する）。 */
  private async emit(event: SystemEvent): Promise<void> {
    await Promise.all([...this.eventListeners].map(async (l) => {
      try {
        await l(event);
      } catch (e) {
        console.warn(e);
      }
    }));
    if (event.type === "load-start") {
      // ロード開始トランジション（WebPlugin.transitions.load.cover）の完了を待ってから現在のプレイを破棄し、復元完了後に load-end で開ける
      this.pendingLoad = event.from;
      try {
        await this.env.transitions?.load?.cover(this.host.context, { from: event.from });
      } catch (e) {
        console.warn("ロードの幕（transitions.load）を下ろせません", e);
      }
    }
  }

  /** load-start 発火後、ステージ復元完了（restore）を待機しているロード元種別。 */
  private pendingLoad: LoadFrom | null = null;

  /** ステージ復元完了時に保留中の load-end イベントを発火し、ロードトランジション（reveal）を実行する。 */
  private loadRestored(): void {
    const from = this.pendingLoad;
    if (from === null) return;
    this.pendingLoad = null;
    void this.emit({ type: "load-end", from });
    this.host.emitRender({ type: "load-end", from });
    try {
      void Promise.resolve(this.env.transitions?.load?.reveal(this.host.context, { from })).catch((e: unknown) => console.warn("ロードの幕（transitions.load）を上げられません", e));
    } catch (e) {
      console.warn("ロードの幕（transitions.load）を上げられません", e);
    }
  }

  afterCommand(): void {
    this.emitStatus();
  }

  waitingChanged(waiting?: boolean): void {
    // ページのテキスト表示完了時にメニューバーの「ボイス再生」ボタン有効状態を同期する（行途中の @voice は表示進行中に確定するため）
    if (waiting) this.sync();
    else this.emitStatus();
    // ページのテキスト表示完了時に予約中のオートセーブを書き出す（そのページの本文が見出しに入る）
    if (waiting) this.flushPendingAutosave();
    // ページのテキスト表示完了時に音声読み上げとスクリーンリーダーへ本文を渡す（スキップ中は読み上げない）
    const entry = this.log.current;
    if (waiting && entry && !this.host.skipping) this.a11y.page(entryName(entry), plainText(entry), !!entry.voice, spokenText(entry));
  }

  // ---- メニューアクション実行 ----

  perform(action: MenuEntry): Promise<void> {
    return this.act(action);
  }

  get toggles(): { auto: boolean; skip: boolean; hidden: boolean } {
    return { auto: this.auto, skip: this.skip, hidden: this.hidden };
  }

  // ---- チャプター情報（ゲーム開始前でも参照可能） ----

  get chapters(): readonly ChapterInfo[] {
    return this.project.chapters ?? [];
  }

  chapterOf(file: string): ChapterInfo | null {
    return chapterOf(this.project.chapters, file);
  }

  // ---- 設定・バックログ・セーブスロット API（カスタム画面向け） ----

  private readonly settingsListeners = new Set<(s: Readonly<Settings>) => void>();

  get settings(): Readonly<Settings> {
    return this.prefs;
  }

  /**
   * 旧仕様の後方互換セッター（settings プロパティへの直接代入）。永続化や画面反映は行われないため、通常は updateSettings() を使用すること。
   */
  set settings(next: Readonly<Settings>) {
    this.prefs = normalizeSettings(next, this.prefs);
  }

  updateSettings(patch: SettingsPatch): Readonly<Settings> {
    const before = this.prefs;
    this.prefs = mergeSettings(this.prefs, patch);
    this.storeSettings(this.prefs);
    this.applySettings();
    // 表示言語が変更された場合は UI 文言を即時更新して設定画面を開き直す（翻訳ファイル本体は非同期読み込み完了後に反映される）
    const language = this.prefs.language;
    if (language !== before.language && language !== "" && language !== this.language) {
      this.language = language;
      setUiLanguage(language, this.env.texts ?? {});
      this.useAssetLanguage();
      void this.loadLanguage(language).then(() => this.reopenConfig());
      this.reopenConfig();
    }
    return this.prefs;
  }

  onSettingsChange(listener: (s: Readonly<Settings>) => void): () => void {
    this.settingsListeners.add(listener);
    return () => this.settingsListeners.delete(listener);
  }

  /** 設定をストレージに永続化し、変更リスナーへ通知する。 */
  private storeSettings(s: Settings): void {
    this.storage.saveSettings(s);
    for (const listener of this.settingsListeners) listener(s);
  }

  get backlog(): readonly BacklogEntry[] {
    const all = this.log.entries;
    const list = all.map((e, i) => ({
      speaker: e.speaker,
      label: entryName(e),
      ...(e.with?.length ? { with: e.with.map((w) => w.speaker) } : {}),
      parts: e.parts,
      voice: e.voice ?? null,
      at: e.at,
      canJump: i < all.length - 1 && !!e.resume,
      ...(e.choice ? { choice: true } : {}),
    }));
    // 旧仕様の後方互換プロパティ（backlog.entries / backlog.current）を参照するプラグインが動作するよう定義を残す
    Object.defineProperties(list, { entries: { value: all }, current: { value: this.log.current } });
    return list;
  }

  /** 現在表示中のページ（選択済み選択肢の記録エントリを除いた最新ページ）のボイス情報を返す。無ければ null。 */
  private pageVoice(): LogEntry["voice"] | null {
    for (let i = this.log.entries.length - 1; i >= 0; i--) {
      const e = this.log.entries[i]!;
      if (!e.choice) return e.voice ?? null;
    }
    return null;
  }

  /** 現在ページの本文テキストをクリップボードへコピーする（話者名がある場合は先頭に付加する）。 */
  private async copyPage(): Promise<void> {
    const entry = this.log.entries.findLast((e) => !e.choice);
    const text = plainText(entry ?? null).trim();
    if (!entry || !text) return;
    const speaker = entryName(entry);
    // 鉤括弧・丸括弧で始まる台詞は話者名に直結し（ユイ「…」）、欧文引用符で始まる台詞は半角スペースを挟む（Yui "…"）
    const line = speaker ? `${speaker}${/^[「『（(]/.test(text) ? "" : /^["“]/.test(text) ? " " : "："}${text}` : text;
    toast(this.layer, (await copyToClipboard(line)) ? TEXT.toast.textCopied : TEXT.toast.copyFailed);
  }

  /** 現在ページのボイスを再生し直す（V キー、メニュー、クイックメニューの "replay-voice" アクション）。 */
  private replayVoice(): void {
    const voice = this.pageVoice();
    const speaker = this.log.entries.findLast((e) => !e.choice)?.speaker ?? null;
    if (voice) this.host.playVoiceCue(voice, speaker);
  }

  playBacklogVoice(index: number): void {
    const e = this.log.entries[index];
    if (e?.voice) this.host.playVoiceCue(e.voice, e.speaker);
  }

  async jumpToBacklog(index: number): Promise<void> {
    if (index < this.log.entries.length - 1) await this.jumpBack(index);
  }

  slots(range?: { from: number; to: number }): SlotInfo[] {
    const from = Math.max(0, range?.from ?? 0);
    const to = Math.min(this.slotCount - 1, range?.to ?? this.slotCount - 1);
    const out: SlotInfo[] = [];
    for (let n = from; n <= to; n++) out.push(this.slot(n));
    return out;
  }

  slot(slot: SlotId): SlotInfo {
    const r = this.storage.loadSlot(slot);
    if (!r) return { slot, empty: true };
    // Unit ID の先頭セグメントからシナリオファイル名を取得する（例: "chapter1::title-card" → "chapter1"）
    const unit = r.save?.position?.unit;
    const slotChapterId = typeof unit === "string" ? this.chapterOf(unit.split("::")[0]!)?.id : undefined;
    return {
      slot,
      empty: false,
      date: r.date,
      title: r.title,
      ...(r.thumb ? { thumb: r.thumb } : {}),
      ...(r.meta ? { meta: structuredClone(r.meta) } : {}),
      ...(r.chapter ? { chapter: r.chapter } : {}),
      ...(slotChapterId ? { chapterId: slotChapterId } : {}),
      ...(typeof r.playTime === "number" ? { playTime: r.playTime } : {}),
    };
  }

  deleteSlot(slot: SlotId): void {
    this.storage.deleteSlot(slot);
  }

  private async act(entry: MenuEntry): Promise<void> {
    if (this.mode !== "game" || !this.runtime) return;
    // カスタム登録画面アクション（"screen:<名前>"。defineScreen で登録された画面）
    const named = screenActionName(entry);
    if (named !== null) {
      await this.openScreenByName(named);
      return;
    }
    const a = entry as MenuAction;
    this.sayAction(a);
    // 回想再生中はセーブ・ロード系アクション（S / L キーを含む）をすべて無効化する
    if (this.replaying && (a === "quick-save" || a === "quick-load" || a === "save" || a === "load")) return;
    switch (a) {
      case "quick-save": {
        // 空きスロットまたは最古のスロットへローテーション保存する（ui.quickSave.slots 件を循環使用）
        const record = this.slotRecord();
        toast(this.layer, record && this.storage.saveQuick(this.quickCount, record) ? TEXT.toast.quickSaved : TEXT.toast.saveFailed);
        return;
      }
      case "quick-load": {
        const slot = this.storage.latestQuick(this.quickCount);
        if (slot) await this.loadFrom(slot);
        else toast(this.layer, TEXT.toast.noQuickSave);
        return;
      }
      case "save":
      case "load":
        this.openSaveLoad(a);
        return;
      case "auto":
        this.setAuto(!this.auto);
        return;
      case "skip":
        this.setSkip(!this.skip);
        return;
      case "rollback":
        await this.rollback();
        return;
      case "rollforward":
        await this.rollforward();
        return;
      case "prev-choice":
        await this.prevChoice();
        return;
      case "next-choice":
        await this.nextChoice();
        return;
      case "next-unread":
        await this.nextUnread();
        return;
      case "backlog":
        this.openBacklog();
        return;
      case "replay-voice":
        this.replayVoice();
        return;
      case "config":
        this.openConfig();
        return;
      case "flowchart":
        await this.openFlowchart();
        return;
      case "items":
        this.openItems();
        return;
      case "help":
        this.openHelp();
        return;
      case "screenshot":
        await this.screenshot();
        return;
      case "menu":
        this.openMenu();
        return;
      case "hide":
        this.setHidden(true);
        return;
      case "title":
        if (this.replaying) {
          if (await this.ask(TEXT.confirm.endReplay, "end-replay")) await this.endReplay();
          return;
        }
        if (await this.ask(TEXT.confirm.title, "title")) await this.showTitle(true);
        return;
      case "exit":
        if (await this.ask(TEXT.confirm.exit, "exit")) this.quit();
        return;
      case "check-update":
        await this.offerUpdate(true);
        return;
      case "fullscreen":
        this.toggleFullscreen();
        return;
    }
  }

  // ---- モーダル画面管理 ----

  private openStandard(name: string, element: HTMLElement, close?: () => void): OpenScreen {
    // モーダル画面内のクリック・ホイール操作が背面のテキスト送りへ伝播しないよう遮断する（カスタム差し替え画面も同様）
    swallow(element);
    const screen: OpenScreen = { name, el: element, close: close ?? (() => this.closeScreen(screen)) };
    // ui.screen.pauseScenario: 画面を開いている間は後続のシナリオコマンド実行を一時停止する（既定で有効、false 指定時は従来どおり停止しない）
    if (this.env.project.ui?.screen?.pauseScenario !== false) screen.pause = true;
    return this.pushScreen(screen);
  }

  private pushScreen(screen: OpenScreen): OpenScreen {
    const element = screen.el;
    // スクリーンリーダー向けにモーダルダイアログ属性を設定して背面を inert にし、フォーカスを画面内へ移す（閉じた際に元の要素へ戻す）。
    // 内部に role="dialog" または role="alertdialog" を持つ要素（確認ダイアログ等）があればそちらを対象にする
    const dialog = element.matches("[role=dialog], [role=alertdialog]") ? element : (element.querySelector<HTMLElement>("[role=dialog], [role=alertdialog]") ?? element);
    if (!dialog.hasAttribute("role")) dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    element.dataset.lmScreen = screen.name;
    // メニュー併用可能なゲーム内画面であることを示す属性（タッチ端末で右上のメニューボタン領域を空ける CSS セレクタが参照する）
    if (screen.allowMenu) element.dataset.lmAllowMenu = "true";
    const heading = element.querySelector<HTMLElement>(".lm-screen-title, h1, h2");
    if (heading && !dialog.hasAttribute("aria-label") && !dialog.hasAttribute("aria-labelledby")) {
      heading.id ||= `lm-screen-heading-${++screenHeadingId}`;
      dialog.setAttribute("aria-labelledby", heading.id);
    }
    if (!element.hasAttribute("tabindex")) element.tabIndex = -1;
    screen.returnFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    requestAnimationFrame(() => {
      if (this.screens.at(-1) === screen && !element.contains(document.activeElement)) element.focus({ preventScroll: true });
    });
    // モーダル画面を開いた時点でスキップは解除する（オートは画面を閉じるまで待機する）
    this.skip = false;
    this.toChoice = false;
    this.toUnread = false;
    this.screens.push(screen);
    this.layer.append(element);
    this.updateSkipping(false);
    this.sync();
    playSound("open");
    void this.emit({ type: "screen-open", name: screen.name, from: this.mode });
    this.screenTransition(screen.name, true);
    return screen;
  }

  /** 画面開閉時のトランジション演出（WebPlugin.transitions.screen）を非同期再生する。 */
  private screenTransition(name: string, open: boolean): void {
    const play = this.env.transitions?.screen;
    if (!play) return;
    try {
      void Promise.resolve(play(this.host.context, { name, open })).catch((e: unknown) => console.warn("画面の切り替えの演出（transitions.screen）が失敗しました", e));
    } catch (e) {
      console.warn("画面の切り替えの演出（transitions.screen）が失敗しました", e);
    }
  }

  /** 画面のクローズまたは一括破棄を onClose リスナーおよびホスト側へ通知する。 */
  private screenGone(screen: OpenScreen): void {
    for (const l of screen.closed?.splice(0) ?? []) {
      try {
        l();
      } catch (e) {
        console.warn(e);
      }
    }
    this.host.emitRender({ type: "screen-close", name: screen.name });
    if (screen.name === "menu") this.host.emitRender({ type: "menu-close" });
  }

  private closeScreen(screen: OpenScreen): void {
    const i = this.screens.indexOf(screen);
    if (i < 0) return;
    this.screens.splice(i, 1);
    const hadFocus = screen.el.contains(document.activeElement);
    this.removeScreenEl(screen);
    // 画面表示中に非表示にしていたメニューバー等を先に復帰させる（hidden 状態のままだと元のボタンへフォーカスを戻せないため）
    this.releaseScenario();
    this.updateSkipping();
    this.sync();
    // 画面を開く前にフォーカスしていた要素（背面画面やメニューバーのボタン等）へフォーカスを戻す（背面がインラインパネルの場合はその入力欄・ボタンへ移す）
    if (hadFocus || document.activeElement === document.body) {
      const back = screen.returnFocus;
      if (back?.isConnected && !back.closest("[inert]") && !back.closest("[hidden]")) back.focus({ preventScroll: true });
      else if (this.screens.length > 0) this.screens.at(-1)!.el.focus({ preventScroll: true });
      else this.host.stage.querySelector<HTMLElement>(".lm-panel input, .lm-panel button")?.focus({ preventScroll: true });
    }
    playSound("close");
    void this.emit({ type: "screen-close", name: screen.name, from: this.mode });
    this.screenGone(screen);
    this.screenTransition(screen.name, false);
    if (!this.screen) {
      this.session?.scheduleAuto();
      for (const resolve of this.screenWaiters.splice(0)) resolve();
    }
  }

  /**
   * 閉じた画面の DOM 要素を除去する。退場アニメーション（ScreenLifecycle.leave）がある場合は操作を無効化したうえで完了を待ってから除去する
   * （最大 LEAVE_LIMIT ミリ秒で打ち切り、高速スキップ中は待機しない）。
   */
  private removeScreenEl(screen: OpenScreen): void {
    const el = screen.el;
    let pending: Promise<void> | void = undefined;
    if (screen.leave && !this.host.skipping) {
      try {
        pending = screen.leave(el);
      } catch (e) {
        console.warn("画面の閉じる演出（leave）が失敗しました", e);
      }
    }
    if (!pending || typeof (pending as Promise<void>).then !== "function") {
      el.remove();
      return;
    }
    el.inert = true;
    el.dataset.lmLeaving = "true";
    let timer = 0;
    const limit = new Promise<void>((r) => (timer = window.setTimeout(r, LEAVE_LIMIT)));
    const done = Promise.resolve(pending).catch((e: unknown) => console.warn("画面の閉じる演出（leave）が失敗しました", e));
    void Promise.race([done, limit]).then(() => {
      clearTimeout(timer);
      el.remove();
    });
  }

  // ---- シナリオコマンドからのシステム要求 ----

  async request(req: SystemRequest): Promise<boolean> {
    const a = req.args;
    switch (req.name) {
      case "title-screen":
        // シナリオ実行終了後（Runtime がこのコマンドの直後に停止する）にタイトル画面へ遷移させる
        this.returnToTitle = true;
        // エンディング指定（ending= / title=）がある場合はタイトルへ戻る前にエンディングカードを表示する（card=false 指定時は非表示）
        {
          const shown = a.card !== false ? this.endingShown(a) : null;
          this.ending = shown ? { ...shown, text: typeof a.text === "string" ? a.text : "" } : null;
        }
        // 到達済みエンディングの記録（Runtime がシステム変数へ書き込んだ値）を即座にストレージへ永続化する
        this.flush();
        return true;
      case "auto":
        this.setAuto(a.mode === "start");
        return true;
      case "skip":
        this.setSkip(a.mode === "start");
        return true;
      case "open-screen": {
        // 標準システム画面または登録済みカスタム画面（defineScreen）を開き、閉じられるまでシナリオ進行を待機する
        const name = String(a.screen ?? "");
        // 動画撮影モード（lim shot --video）では、画面内容を一定時間表示してから自動で閉じる選択肢を登録する（カスタム画面側が独自に offer した場合はそちらを優先）
        const withdraw = this.host.offer({ options: [TEXT.close], proceed: 0, choose: () => this.screens.at(-1)?.close() });
        try {
          if (!(await this.openScreenByName(name)) && !STANDARD_SCREENS.has(name)) {
            const at = this.runtime?.at;
            this.env.onDiagnostic({ severity: "warning", code: "unknown-screen", message: `@open-screen ${name} の画面がありません（標準の画面か、プラグインが system.defineScreen で登録した名前を書きます）`, file: at?.file ?? "", line: at?.line ?? 0 });
          }
        } finally {
          withdraw();
        }
        return true;
      }
      case "menu-button":
        this.menuButton = a.mode === "show";
        this.sync();
        return true;
      case "shortcuts":
        this.host.shortcuts = a.mode === "on";
        return true;
      case "backlog":
        this.log.paused = a.mode === "off";
        return true;
      case "backlog-add":
        this.log.add(String(a.text ?? ""), a.join === true, this.log.current?.at ?? { file: "", line: 0 });
        return true;
      case "replay-end":
        if (this.replaying) await this.endReplay();
        return true;
      case "achieve": {
        const id = String(a.id ?? "");
        const entry = this.project.extra?.achievements?.find((x) => x.id === id);
        toast(this.layer, TEXT.toast.achieved(entry?.title ?? id), 2600);
        this.flush();
        this.env.onAchievement?.(id);
        return true;
      }
      case "achieve-progress": {
        // カウント型実績の進捗更新。目標値に到達して解除された場合は @achieve と同様にストア連携とトースト通知を行う
        const id = String(a.id ?? "");
        const entry = this.project.extra?.achievements?.find((x) => x.id === id);
        const value = typeof a.value === "number" ? a.value : 0;
        const goal = typeof a.goal === "number" ? a.goal : 0;
        this.env.onAchievementProgress?.(id, value, goal);
        if (a.unlocked === true) {
          toast(this.layer, TEXT.toast.achieved(entry?.title ?? id), 2600);
          this.env.onAchievement?.(id);
        }
        this.flush();
        return true;
      }
      case "check-update":
        await this.offerUpdate(true);
        return true;
      case "quit":
        // アプリ終了が不可能な環境（Web ブラウザや iOS アプリ）では、確認ダイアログを出してタイトル画面へ戻る
        if (!canQuitApp()) {
          if (this.mode !== "game") return true;
          if (a.ask !== false && !(await this.ask(TEXT.confirm.cannotQuit, "title"))) return true;
          if (a.ask === false) toast(this.layer, TEXT.toast.cannotQuit, 2600);
          await this.showTitle(true);
          return true;
        }
        // メニューの「終了」と同じ確認ダイアログを表示し、セーブデータをフラッシュしてからアプリを終了する
        if (a.ask === false || (await this.ask(TEXT.confirm.exit, "exit"))) this.quit();
        return true;
      case "autosave":
        // オートセーブ枠が 0 件の設定（ui.autosave.slots === 0）では何もしない
        this.autosave();
        return true;
      case "autoload": {
        // 最新のオートセーブをロードして再開する（オートセーブが存在しない場合は何もせず次のコマンドへ進む）
        const slot = this.storage.latestAuto(this.autoCount);
        if (slot !== null && this.mode === "game" && !this.replaying) await this.loadFrom(slot);
        return true;
      }
      case "config": {
        const s = { ...this.prefs };
        if (typeof a["bgm-volume"] === "number") s.bgm = a["bgm-volume"];
        if (typeof a["se-volume"] === "number") s.se = a["se-volume"];
        if (typeof a["voice-volume"] === "number") s.voice = a["voice-volume"];
        if (typeof a["text-speed"] === "number") s.textSpeed = a["text-speed"];
        if (typeof a["auto-wait"] === "number") s.autoWait = a["auto-wait"];
        this.prefs = s;
        this.storeSettings(s);
        this.applySettings();
        return true;
      }
      default:
        // fullscreen / window-title / open-url はホスト（DomHost）側の既定処理に委譲する
        return false;
    }
  }

  private closeAllScreens(): void {
    for (const s of [...this.screens].reverse()) (s.discard ?? s.close)();
    for (const s of this.screens) {
      s.el.remove();
      this.screenGone(s);
    }
    this.screens = [];
    for (const resolve of this.screenWaiters.splice(0)) resolve();
    this.releaseScenario();
    this.sync();
  }

  // ---- カスタム画面（openScreen / defineScreen） ----

  /** 現在開いているキー付きカスタム画面のマップ（key → ScreenHandle）。 */
  private readonly customScreens = new Map<string, ScreenHandle<unknown, Value>>();
  /** defineScreen で登録されたカスタム画面の定義マップ（ロード時の自動再表示やメニュー呼び出しに使用）。 */
  private readonly screenDefs = new Map<string, { build: ScreenContent<unknown, Value>; options: ScreenOptions<Value>; label?: string | Readonly<Record<string, string>>; menu: boolean; extra?: boolean | (() => boolean); state?: Value }>();

  /** おまけ画面に並べるカスタム画面の一覧を返す（defineScreen の extra オプションが有効なもの）。 */
  private extraScreens(): { name: string; label: string }[] {
    return [...this.screenDefs].filter(([, d]) => (typeof d.extra === "function" ? d.extra() : d.extra === true)).map(([key]) => ({ name: key, label: this.screenLabel(key) ?? key }));
  }

  /** タイトル画面に「おまけ」ボタンを表示するか（おまけ要素が1件以上解放済み、または extra 指定のカスタム画面が存在する場合）。 */
  private hasExtra(): boolean {
    return anyExtraUnlocked(this.project.extra, this.system) || this.extraScreens().length > 0;
  }
  /** シナリオを一時停止中の画面がすべて閉じるのを待機する Promise の解決コールバック配列。 */
  private scenarioWaiters: (() => void)[] = [];

  openScreen<T = unknown, S extends Value = Value>(content: ScreenContent<T, S>, o: ScreenOptions<S> = {}): ScreenHandle<T, S> {
    if (o.key && this.customScreens.has(o.key)) return this.customScreens.get(o.key) as unknown as ScreenHandle<T, S>;
    const frame = el("div", "lm-custom-screen");
    // 画面内のクリック・ホイール操作が背面のテキスト送りやバックログへ伝播するのを防ぐ（右クリック / Esc はシステム側で最前面画面の close を呼ぶ）
    swallow(frame);
    let settle: (v: T | null) => void = () => undefined;
    const result = new Promise<T | null>((resolve) => (settle = resolve));
    const saved = o.key ? this.screenEntries().find((e) => e.key === o.key) : undefined;
    let state = (saved ? saved.state : (o.state ?? null)) as S;
    let done = false;
    const life = lifecycle();
    let back: () => boolean = () => false;
    const finish = (value: T | null, remove: boolean) => {
      if (done) return;
      done = true;
      if (remove) this.closeScreen(screen);
      if (o.key) {
        this.customScreens.delete(o.key);
        this.writeScreenEntry(o.key, undefined);
      }
      settle(value);
    };
    const handle: ScreenHandle<T, S> = {
      el: frame,
      result,
      get state() {
        return state;
      },
      setState: (next: S) => {
        state = next;
        if (o.key) this.writeScreenEntry(o.key, next);
      },
      close: (value?: T) => finish(value ?? null, true),
      onClose: life.onClose,
      onBack: (handler) => {
        back = handler;
      },
    };
    const screen: OpenScreen = {
      name: o.name ?? o.key ?? "custom",
      el: frame,
      pause: o.pauseScenario !== false,
      allowMenu: o.allowMenu === true,
      close: () => void screen.back?.(),
      back: () => {
        if (back()) return true;
        if (!o.closeOnBack) return false;
        finish(null, true);
        return true;
      },
      discard: () => finish(null, false),
    };
    life.bind(screen, handle);
    frame.append(typeof content === "function" ? content(handle) : content);
    if (o.key) {
      this.customScreens.set(o.key, handle as unknown as ScreenHandle<unknown, Value>);
      this.writeScreenEntry(o.key, state);
    }
    this.pushScreen(screen);
    return handle;
  }

  defineScreen<T = unknown, S extends Value = Value>(key: string, build: ScreenContent<T, S>, options: DefineScreenOptions<S> = {}): void {
    const { label, menu, state, extra, ...open } = options;
    this.screenDefs.set(key, {
      build: build as unknown as ScreenContent<unknown, Value>,
      options: open as ScreenOptions<Value>,
      ...(label !== undefined ? { label } : {}),
      menu: menu === true,
      ...(extra !== undefined ? { extra } : {}),
      ...(state !== undefined ? { state } : {}),
    });
    // メニューバーに "screen:<名前>" が配置されている場合に備えてラベルを再描画する
    this.bar.relabel();
  }

  /** カスタム画面の表示ラベルを返す（defineScreen の label。言語別マップの場合は現在の言語に対応する文字列、未定義時は null）。 */
  private screenLabel(name: string): string | null {
    const label = this.screenDefs.get(name)?.label;
    if (label === undefined) return null;
    if (typeof label === "string") return label;
    const lang = this.language || "ja";
    return label[lang] ?? label[lang.split("-")[0]!] ?? label.ja ?? Object.values(label)[0] ?? null;
  }

  /** メニュー項目の表示ラベルを返す（カスタム画面アクションは登録ラベルまたは画面名）。 */
  private actionLabel(entry: MenuEntry): string {
    const name = screenActionName(entry);
    return name === null ? menuLabel(entry as MenuAction) : (this.screenLabel(name) ?? name);
  }

  /** システムメニューに追加表示するカスタム画面アクションの一覧（defineScreen の menu: true）。 */
  private menuScreens(): ScreenAction[] {
    return [...this.screenDefs].filter(([, d]) => d.menu).map(([key]) => `screen:${key}` as const);
  }

  async openScreenByName(name: string): Promise<boolean> {
    const def = this.screenDefs.get(name);
    if (def) {
      // 同名のカスタム画面が既に開いている場合は重複して開かず、既存の画面が閉じるまで待機する
      const handle = this.openScreen(def.build, { ...def.options, key: name, ...(def.state !== undefined ? { state: def.state } : {}) });
      await handle.result;
      return true;
    }
    if (!STANDARD_SCREENS.has(name)) return false;
    const before = this.screens.length;
    if (name === "save" || name === "load") this.openSaveLoad(name);
    else if (name === "log" || name === "backlog") this.openBacklog();
    else if (name === "menu") this.openMenu();
    else if (name === "config") this.openConfig();
    else if (name === "extra") this.openExtra();
    else if (name === "items") this.openItems();
    else if (name === "help") this.openHelp();
    else if (name === "flowchart") await this.openFlowchart();
    if (this.screens.length === before) return false;
    // 開いた画面（およびその上に重ねて開かれた子画面）がすべて閉じるまで待機する
    await new Promise<void>((resolve) => this.screenWaiters.push(resolve));
    return true;
  }

  persist(): void {
    this.flush();
  }

  /** セーブデータ（stage.extra）に記録されている表示中カスタム画面のエントリ一覧を返す。 */
  private screenEntries(): { key: string; state: Value }[] {
    const list = this.runtime?.state.stage.extra[SCREENS_KEY];
    return Array.isArray(list) ? (list as unknown as { key: string; state: Value }[]) : [];
  }

  /** カスタム画面の状態をセーブデータ用の stage.extra に記録する（state が undefined の場合はエントリを削除）。 */
  private writeScreenEntry(key: string, state: Value | undefined): void {
    const rt = this.runtime;
    if (!rt) return;
    const list = this.screenEntries().filter((e) => e.key !== key);
    if (state !== undefined) list.push({ key, state: structuredClone(state) });
    if (list.length > 0) rt.state.stage.extra[SCREENS_KEY] = list as unknown as Value;
    else delete rt.state.stage.extra[SCREENS_KEY];
  }

  /** セーブデータのロード時に、defineScreen で定義登録されているカスタム画面を保存時の状態で再表示する（未登録の一時画面はコマンド再実行で開かれる）。 */
  private reopenScreens(save: SaveData): void {
    const list = save.stage.extra[SCREENS_KEY];
    if (!Array.isArray(list)) return;
    for (const e of list as unknown as { key: string; state: Value }[]) {
      const def = this.screenDefs.get(e.key);
      if (def) this.openScreen(def.build, { ...def.options, key: e.key, state: e.state });
    }
  }

  /** ページ進行時に、既に閉じられているカスタム画面の残存エントリを stage.extra から除去する。 */
  private pruneScreenEntries(): void {
    for (const e of this.screenEntries()) if (!this.customScreens.has(e.key)) this.writeScreenEntry(e.key, undefined);
  }

  /** シナリオ停止フラグ（pause）を持つ画面が開いていれば、すべて閉じるまで解決しない Promise を返す（Runtime の beforeStep 用）。 */
  private scenarioGate(): Promise<void> | undefined {
    if (!this.screens.some((s) => s.pause)) return undefined;
    return new Promise((resolve) => this.scenarioWaiters.push(resolve));
  }

  private releaseScenario(): void {
    if (this.screens.some((s) => s.pause)) return;
    for (const resolve of this.scenarioWaiters.splice(0)) resolve();
  }

  /** 画面テンプレート管理オブジェクトに最新のプロジェクトテンプレート（ui.templates）を適用して返す（docs/design/screen-templates.md）。 */
  private templatesNow() {
    screenTemplates.setAuthor(this.env.project.templates);
    // テンプレートスクリプトの api.perform: メニューやメニューバーと同じアクションを画面内スクリプトから実行する（SYSTEM_ACTIONS および screen:<名前>）
    screenTemplates.perform = (action) => {
      if (!(SYSTEM_ACTIONS as readonly string[]).includes(action) && !action.startsWith("screen:")) return false;
      void this.act(action as MenuEntry);
      return true;
    };
    return screenTemplates;
  }

  /** 画面テンプレート描画モジュールを遅延読み込みする（ビルド環境では初回表示時にチャンクを取得する。失敗時は警告を出して null を返す）。 */
  private loadViews(): Promise<LazyScreens | null> {
    return loadScreenTemplates().catch((e: unknown) => {
      console.warn(e);
      return null;
    });
  }

  /** 指定した画面が閉じた際（一括破棄時を含む）に実行するクリーンアップ関数を登録する。 */
  private whenGone(screen: OpenScreen, f: () => void): void {
    (screen.closed ??= []).push(f);
  }

  /** テンプレートモジュールの遅延読み込み完了を待っている画面名のセット（読み込み中の重複オープンを防止する）。 */
  private readonly viewsWaiting = new Set<string>();

  /** 遅延読み込みモジュールを使って標準画面を開く。読み込み済みなら即時実行し、未読み込みなら取得完了後に実行する（待機中の同一画面の重複呼び出しは無視）。 */
  private withViews(name: string, run: (views: LazyScreens) => void): void {
    const now = lazyScreensNow();
    if (now) return run(now);
    if (this.viewsWaiting.has(name)) return;
    this.viewsWaiting.add(name);
    void this.loadViews().then((views) => {
      this.viewsWaiting.delete(name);
      if (views) run(views);
    });
  }

  /** はい／いいえの確認ダイアログを表示する（Esc / 右クリックはキャンセル扱い）。kind は確認種別。レンダラー側からは RenderSystem.ask 経由で呼ばれる。 */
  async ask(message: string, kind = "confirm"): Promise<boolean> {
    // 設定で確認ダイアログ省略が有効な場合はスキップして true を返す（ただし削除・インポート・送信同意などの重要確認 ALWAYS_CONFIRM は省略しない）
    if ((!this.prefs.confirm || this.prefs.confirmOff.includes(kind)) && !ALWAYS_CONFIRM.has(kind)) return true;
    this.sayVoice(this.env.project.ui?.systemVoice?.confirm);
    // プラグインの screens.confirm（TypeScript 実装）を優先し、未定義なら画面テンプレート（ui.templates.confirm + 標準テンプレート）を使用する
    const custom = this.env.screens?.confirm;
    if (!custom) {
      const dialog = confirmScreen(this.templatesNow(), message, kind);
      const screen = this.openStandard("confirm", dialog.el, dialog.close);
      const ok = await dialog.answer;
      this.closeScreen(screen);
      return ok;
    }
    let settle: (ok: boolean) => void = () => undefined;
    const answer = new Promise<boolean>((resolve) => (settle = resolve));
    const life = lifecycle();
    const api: ConfirmScreenApi = { kind, message, yes: TEXT.confirm.yes, no: TEXT.confirm.no, answer: (ok) => settle(ok), onClose: life.onClose };
    const screen = this.openStandard("confirm", custom(api), () => settle(false));
    life.bind(screen, api);
    const ok = await answer;
    this.closeScreen(screen);
    return ok;
  }

  /** プラグイン定義のカスタムメニューバー（WebPlugin.screens.menuBar）を生成する。 */
  private makeCustomBar(build: NonNullable<NonNullable<SystemEnv["screens"]>["menuBar"]>): HTMLElement {
    const items = this.env.project.ui?.menuBar?.items ?? DEFAULT_MENU_BAR_ITEMS;
    const status = () => this.status;
    const bar = build({
      items,
      label: (a) => this.actionLabel(a),
      perform: (a) => void this.act(a),
      get status() {
        return status();
      },
      onStatusChange: (l) => this.onStatusChange(l),
    });
    // メニューバー上のクリックがステージのテキスト送りに伝播しないよう止める
    bar.addEventListener("click", (e) => e.stopPropagation());
    bar.hidden = true;
    return bar;
  }

  uiChanged(): void {
    this.localized = null;
    configureSettings(this.env.project.ui?.settings);
    // 開発中のホットリロードでおまけ定義（用語集・チャプター）が更新された場合も再反映する
    this.setupGlossary();
    this.chapterAt = null;
    fullscreen.allow(this.env.project.ui?.screen?.fullscreen !== false);
    this.bar.configure(this.env.project.ui?.menuBar);
    this.sync();
    if (this.mode === "title" && this.titleEl) this.renderTitle();
  }

  /** 通常セーブスロットの総数（liminalia.json の ui.saveSlots）。 */
  private get slotCount(): number {
    return saveSlotCount(this.env.project.ui);
  }

  private openSaveLoad(mode: "save" | "load"): void {
    if (mode === "save" && this.mode !== "game") return;
    const custom = this.env.screens?.saveload;
    if (!custom) {
      this.withViews(mode, (views) => {
        if (mode === "save" && this.mode !== "game") return;
        const made = views.createSaveLoad(this.templatesNow(), {
          mode,
          storage: this.storage,
          save: (slot, expected) => {
            const record = this.slotRecord();
            return record !== null && this.storage.commitSlot(slot, expected, record, "save");
          },
          load: (slot) => void this.loadFrom(slot),
          confirmLoad: this.mode === "game",
          slots: this.slotCount,
          autoSlots: this.autoCount,
          quickSlots: this.quickCount,
          ask: (m, kind) => this.ask(m, kind),
          notify: (m) => toast(this.layer, m),
          close: () => screen.close(),
          // ゲーム本編中であれば、画面内からセーブモードとロードモードを切り替え可能にする（いったん閉じて開き直す）
          switchMode: this.mode === "game" ? (next) => {
            if (next === mode) return;
            screen.close();
            this.openSaveLoad(next);
          } : undefined,
        });
        const screen = this.openStandard(mode, made.el);
        this.whenGone(screen, made.dispose);
      });
      return;
    }
    const life = lifecycle();
    const api: SaveLoadScreenApi = {
      mode,
      system: this,
      slotCount: this.slotCount,
      autoSlotCount: this.autoCount,
      quickSlotCount: this.quickCount,
      lastSlot: this.storage.lastSlot(),
      latestSlot: this.storage.latestSlot(this.slotCount, this.autoCount, this.quickCount),
      pageSize: PAGE_SIZE,
      chapterId: this.mode === "game" ? (this.runtime?.chapter?.id ?? null) : null,
      inGame: this.mode === "game",
      save: (slot) => this.saveTo(slot),
      load: (slot) => void this.loadFrom(slot),
      ask: (m, kind) => this.ask(m, kind),
      notify: (m) => toast(this.layer, m),
      close: () => screen.close(),
      onClose: life.onClose,
    };
    const screen = this.openStandard(mode, custom(api));
    life.bind(screen, api);
  }

  private openBacklog(): void {
    if (this.mode !== "game" || this.menuBlocked) return;
    const custom = this.env.screens?.backlog;
    if (!custom) {
      this.withViews("backlog", (views) => {
        if (this.mode !== "game" || this.menuBlocked) return;
        const made = views.createBacklogView(
          this.templatesNow(),
          this.log.entries,
          () => screen.close(),
          (entry) => entry.voice && this.host.playVoiceCue(entry.voice, entry.speaker),
          {
            color: (speaker) => this.host.nameColor(speaker),
            textStyle: (speaker) => this.host.speakerText(speaker),
            // 現在表示中の最新ページ（末尾エントリ）へのバックログジャンプは無効にする
            jump: (entry, index) => (index < this.log.entries.length - 1 && entry.resume ? () => void this.jumpBack(index) : null),
            image: (path) => this.host.context.asset("images", path),
          },
        );
        const screen = this.openStandard("backlog", made.el);
        this.whenGone(screen, made.dispose);
      });
      return;
    }
    const life = lifecycle();
    const api: BacklogScreenApi = {
      entries: this.backlog,
      playVoice: (i) => this.playBacklogVoice(i),
      jump: (i) => this.jumpToBacklog(i),
      color: (speaker) => this.host.nameColor(speaker),
      textStyle: (speaker) => this.host.speakerText(speaker) ?? null,
      asset: (kind, path) => this.host.context.asset(kind, path),
      close: () => screen.close(),
      onClose: life.onClose,
    };
    const screen = this.openStandard("backlog", custom(api));
    life.bind(screen, api);
  }

  /** バックログの指定ページからプレイを再開する（確認ダイアログ承認後、そのページ以降の進行状態は破棄される）。 */
  private async jumpBack(index: number): Promise<void> {
    const entry = this.log.entries[index];
    if (!entry?.resume || !(await this.ask(TEXT.backlog.jumpConfirm, "backlog-jump"))) return;
    await this.emit({ type: "load-start", from: "backlog" });
    const save = entry.resume;
    this.closeAllScreens();
    // createRuntime() でバックログと選択肢履歴が初期化されるため、ジャンプ先より前の履歴を退避して復元する
    const log = this.log.entries.slice(0, index);
    // ジャンプ先ページより前に表示された選択肢履歴（直前の選択肢を含む）のみ残す
    const points = this.choices.points.filter((p) => p.log <= index);
    const rt = this.createRuntime();
    this.log.restoreKeeping(log);
    this.choices.replace(points);
    this.stayOnEnd = false;
    this.enterGame();
    this.run(rt, this.loadSnapshot(rt, save));
    this.reopenScreens(save);
  }

  /**
   * 現在表示中のページまたは選択肢からサブルーチンシーンを呼び出す（常駐 HUD ボタンの call= 用）。
   * ページ表示中ならそのページ先頭から再構築して対象シーンを call し、return 後に元のページを再表示する。
   * 選択肢表示中なら選択肢表示時点から call し、return 後に同じ選択肢を再表示する（選択前にメモや所持品画面を確認する用途）。
   * バックログ・選択肢履歴・一時変数（temp）は維持する。クリック待ち中または選択肢表示中（モーダル画面非表示時）のみ実行可能。
   */
  async callScene(target: string): Promise<boolean> {
    const rt = this.runtime;
    const entries = this.log.entries;
    if (!rt || this.mode !== "game" || this.screen || this.replaying || this.rollBusy) return false;
    // 選択肢表示中の場合は直近の選択肢スナップショットを取り出す（return 後の選択肢再表示時に再記録されるため履歴からは外す）
    const point = this.choosing ? this.choices.points.at(-1) : undefined;
    const page = entries.at(-1);
    let from: { save: SaveData; log: LogEntry[]; points: ChoicePoint[] };
    if (this.choosing) {
      if (!point) return false;
      from = { save: point.save, log: entries.slice(0, point.log), points: this.choices.points.filter((p) => p !== point) };
    } else {
      if (!this.host.waiting || !page?.resume) return false;
      from = { save: page.resume, log: entries.slice(0, -1), points: this.choices.points.filter((p) => p.log < entries.length) };
    }
    const { save, log, points } = from;
    const temp = rt.state.temp;
    const next = this.createRuntime();
    next.state.temp = temp;
    this.log.restoreKeeping(log);
    this.choices.replace(points);
    this.stayOnEnd = false;
    this.enterGame();
    this.run(next, next.load(save, { call: target, system: next.system }));
    return true;
  }

  // ---- ロールバック・ロールフォワード ----

  /** ロールバック機能が有効か（ui.rollback.enabled。既定で有効）。 */
  private get rollbackOn(): boolean {
    return this.env.project.ui?.rollback?.enabled !== false;
  }

  /**
   * 1ステップ戻る対象を決定する。現在ページの直前に選択肢があればその選択肢、無ければ1つ前のページ
   * （選択肢表示中であればその直前のページ）を返す。戻れる先がない場合は null を返す。
   */
  private rollbackTarget(): { kind: "page"; index: number } | { kind: "choice"; point: ChoicePoint } | null {
    if (!this.rollbackOn || this.replaying || this.mode !== "game" || !this.runtime) return null;
    const entries = this.log.entries;
    const length = entries.length;
    const point = this.choices.points.at(-1);
    // バックログに記録された選択結果エントリ（ui.backlogChoices）はページではないため除外して数える
    if (!this.choosing && point && point.log < length && entries.slice(point.log).filter((e) => !e.choice).length === 1) return { kind: "choice", point };
    let index = length - (this.choosing ? 1 : 2);
    while (index >= 0 && entries[index]?.choice) index--;
    return index >= 0 && entries[index]?.resume ? { kind: "page", index } : null;
  }

  /** 確認なしで1ステップ前へロールバックする。現在位置までのステップはロールフォワード先（future）として退避する。 */
  private async rollback(): Promise<void> {
    const target = this.rollbackTarget();
    if (!target || this.screen || this.rollBusy) return;
    const entries = this.log.entries;
    const step = (e: LogEntry, log: number): RollStep[] => (e.resume ? [{ kind: "page", key: `${e.at.file}:${e.at.line}`, log, save: e.resume }] : []);
    if (target.kind === "choice") {
      // 現在ページの直前にある選択肢へ戻る（前回選んだ選択肢インデックスは ChoicePoint.chosen に保持されている）
      const { point } = target;
      this.future = [...step(entries.at(-1)!, entries.length - 1), ...this.future];
      this.futureChoices = [...this.choices.points.filter((p) => p.log >= point.log), ...this.futureChoices];
      await this.rollTo(point.save, entries.slice(0, point.log), this.choices.points.filter((p) => p.log < point.log), "back", false);
      return;
    }
    const { index } = target;
    const ahead = entries.slice(index + 1).flatMap((e, i) => step(e, index + 1 + i));
    // 現在選択肢を表示中の場合は、ロールフォワードでその選択肢へ戻れるよう future に追加する
    const shown = this.choosing ? this.choices.points.at(-1) : undefined;
    if (shown) ahead.push({ kind: "choice", key: shown.at, log: shown.log, save: shown.save });
    this.future = [...ahead, ...this.future];
    this.futureChoices = [...this.choices.points.filter((p) => p.log > index), ...this.futureChoices];
    await this.rollTo(entries[index]!.resume!, entries.slice(0, index), this.choices.points.filter((p) => p.log <= index), "back", true);
  }

  /** ロールバックした位置から1ステップ先へロールフォワードする（前回選択した選択肢履歴も復元する）。 */
  private async rollforward(): Promise<void> {
    const next = this.future[0];
    if (!next || !this.rollbackOn || this.replaying || this.screen || this.rollBusy || !this.runtime) return;
    this.future = this.future.slice(1);
    // ロールフォワード先より前の選択肢履歴を復元する（選択肢自体へ進む場合は再表示時に記録される）
    const back = (p: ChoicePoint) => p.log < next.log || (next.kind === "page" && p.log === next.log);
    // 同一位置の選択肢エントリが重複する場合は、前回の選択結果（chosen）を保持している側を残す
    const merged = [...this.choices.points, ...this.futureChoices.filter(back)];
    const points = merged.filter((p, i) => !merged.slice(i + 1).some((q) => q.at === p.at && q.log === p.log));
    this.futureChoices = this.futureChoices.filter((p) => !back(p));
    await this.rollTo(next.save, this.log.entries.slice(0, next.log), points, "forward", next.kind === "page");
  }

  /** 指定スナップショットからステージを再構築する（ロールバック／ロールフォワード共通）。バックログと選択肢履歴を該当時点に戻し、ページ復帰時はテキストを即時表示する。 */
  private async rollTo(save: SaveData, log: readonly LogEntry[], points: readonly ChoicePoint[], direction: "back" | "forward", instant: boolean): Promise<void> {
    this.rollBusy = true;
    try {
      await this.emit({ type: "rollback", direction });
      const future = this.future;
      const futureChoices = this.futureChoices;
      const stay = this.stayOnEnd;
      const rt = this.createRuntime();
      this.future = future;
      this.futureChoices = futureChoices;
      this.log.restoreKeeping(log);
      this.choices.replace(points);
      this.stayOnEnd = stay;
      this.rolling = true;
      this.host.instantPage = instant;
      this.enterGame();
      this.run(rt, this.loadSnapshot(rt, save));
      this.reopenScreens(save);
    } finally {
      this.rollBusy = false;
    }
  }

  /**
   * 通常進行で到達したページまたは選択肢をロールフォワード履歴（future）の先頭と照合する。
   * 一致すれば先頭を1件消化し、異なるルートへ進んだ場合は future をすべて破棄する。ロールバック直後の初回再構築時は照合をスキップする。
   */
  private passRoll(kind: RollStep["kind"], key: string, log: number): void {
    if (this.rolling) {
      this.rolling = false;
      return;
    }
    const next = this.future[0];
    if (!next) return;
    if (next.kind === kind && next.key === key && next.log === log) {
      this.future.shift();
      // ここまでに通過した選択肢は再表示時に再記録されているため退避リストから除外する
      this.futureChoices = this.futureChoices.filter((p) => p.log > log || (kind === "choice" && p.log === log));
    } else this.dropFuture();
  }

  private dropFuture(): void {
    this.future = [];
    this.futureChoices = [];
  }

  /** ロールバック後の選択肢で前回と同じ項目のみ選択可能に固定する場合、そのインデックスを返す（ui.rollback.fixChoices）。制限なしなら null。 */
  fixedChoice(): number | null {
    const chosen = this.revisited?.chosen;
    return this.env.project.ui?.rollback?.fixChoices === true && chosen !== undefined ? chosen : null;
  }

  /** 選択した選択肢のテキストをバックログに記録する（ui.backlogChoices === false の場合は記録しない。回想中も記録する）。 */
  chosenText(text: string): void {
    const at = this.runtime?.at;
    if (this.env.project.ui?.backlogChoices === false || !at) return;
    this.log.choice(text, at);
  }

  chose(index: number): void {
    // ロールバック前と異なる選択肢を選んだ場合は、それ以降のロールフォワード履歴を破棄する
    if (this.revisited && this.revisited.chosen !== index) this.dropFuture();
    if (this.revisited) this.futureChoices = this.futureChoices.filter((p) => p !== this.revisited);
    this.revisited = null;
    const point = this.choices.points.at(-1);
    if (point && this.runtime) point.chosen = index;
  }

  // ---- スクリーンショット ----

  /**
   * ゲーム画面のスクリーンショットを保存する。
   * デスクトップ版ではウィンドウ全体をキャプチャしてピクチャフォルダ配下の <タイトル>/ に保存する。
   * Web / モバイル版ではステージの描画レイヤー（メッセージウィンドウやシステム UI を除く）を論理サイズでレンダリングして画像保存する。
   * メニューから実行された場合はメニューが閉じた後のフレームで撮影する。
   */
  private async screenshot(): Promise<void> {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const desktop = window.liminaliaDesktop?.screenshot;
    if (desktop) {
      const path = await desktop().catch(() => "");
      toast(this.layer, path ? TEXT.toast.screenshot : TEXT.toast.screenshotFailed);
      return;
    }
    const url = captureStage(this.host.stage, this.host.stage.offsetWidth || 1280, this.host.stage.offsetHeight || 720);
    if (!url) return toast(this.layer, TEXT.toast.screenshotFailed);
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const name = `${this.env.project.title} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.png`;
    // モバイルアプリ版では OS の共有シート経由で保存・共有する（system/download.ts）
    toast(this.layer, (await saveFile(name, url)) ? TEXT.toast.screenshot : TEXT.toast.screenshotFailed);
  }

  // ---- コンテンツフィルタと注意書き ----

  /** コンテンツフィルタが有効かどうか（ビルドバリアントで強制有効化されている場合は変更不可）。 */
  private get filtered(): boolean {
    return this.env.project.variant?.contentFilter === true || (!!this.env.project.ui?.contentFilter && this.prefs.contentFilter);
  }

  private filterApplied: boolean | null = null;

  /** コンテンツフィルタ状態に応じてアセット差し替えとシステム変数（system.content_filter / system.variant）を更新し、変化時はゲーム画面を再構築する。 */
  private applyContentFilter(): void {
    const on = this.filtered;
    this.system.content_filter = on;
    if (this.env.project.variant) this.system.variant = this.env.project.variant.name;
    this.host.setAssetRemap(on ? (this.env.project.ui?.contentFilter?.assets ?? null) : null);
    const changed = this.filterApplied !== null && this.filterApplied !== on;
    this.filterApplied = on;
    const rt = this.runtime;
    if (changed && rt && this.mode === "game") void this.host.present({ type: "command", name: "restore", args: {}, wait: false, stage: rt.state.stage });
  }

  /** 起動時のコンテンツ注意書き（ui.contentWarning）を表示する。一度同意すれば（文面が変わらない限り）次回以降は省略し、always 指定時は毎回表示する。拒否時は false。 */
  private async showContentWarning(): Promise<boolean> {
    const w = this.project.ui?.contentWarning;
    if (!w?.text) return true;
    const seen = this.storage.read<string>("warning-ack");
    if (!w.always && seen === w.text) return true;
    const root = el("div", "lm-screen lm-warning");
    const ok = button("lm-button lm-primary", w.button ?? TEXT.warning.agree, () => undefined);
    const quit = window.liminaliaDesktop ? button("lm-button", TEXT.warning.quit, () => undefined) : null;
    root.append(el("div", "lm-warning-panel", el("h2", "lm-screen-title", w.title ?? TEXT.warning.heading), el("p", "lm-warning-text", w.text), el("div", "lm-warning-buttons", ...(quit ? [quit] : []), ok)));
    swallow(root);
    this.layer.append(root);
    requestAnimationFrame(() => ok.focus({ preventScroll: true }));
    const agreed = await new Promise<boolean>((resolve) => {
      ok.onclick = () => resolve(true);
      if (quit) quit.onclick = () => resolve(false);
    });
    root.remove();
    if (!agreed) {
      window.close();
      return false;
    }
    this.storage.write("warning-ack", w.text);
    return true;
  }

  // ---- プレイ統計（analytics.ts） ----

  /** ビルド済みゲームで build.analytics が設定されており未回答の場合、統計送信の同意を確認する（開発サーバーや自動テストでは確認せず、同意するまで送信しない）。 */
  private async askAnalytics(): Promise<void> {
    if (!ANALYTICS_ENABLED) return;
    if (import.meta.hot || !this.env.project.analytics || !analyticsAskable(this.host) || analyticsConsent(this.env.project.id) !== null) return;
    setAnalyticsConsent(this.env.project.id, await this.ask(TEXT.analytics.ask, "analytics"));
  }

  // ---- クラッシュレポート送信 ----

  private async offerCrashReport(): Promise<void> {
    const url = this.env.project.crashReport?.url;
    const r = takeCrashRecord(this.env.project.id);
    if (!r || !url) return;
    if (!(await this.ask(TEXT.crash.ask, "crash-report"))) return;
    // 確認画面を閉じたら、通信の完了を待たずに起動を続ける。
    void sendCrashRecord(url, this.env.project.id, r).then((sent) => toast(this.layer, sent ? TEXT.crash.sent : TEXT.crash.failed));
  }

  // ---- アップデート確認 ----

  /**
   * アップデートを確認し、更新があればダイアログで案内して適用する（system/update.ts）。manual はメニューや @check-update からの手動実行かどうか。
   * 起動時の自動確認はタイトル画面で他のモーダルが開いていないときのみ表示し、ゲーム本編進行中は表示しない。
   */
  private async offerUpdate(manual: boolean): Promise<void> {
    if (typeof __LIMINALIA_BROWSER_ONLY__ !== "undefined" && __LIMINALIA_BROWSER_ONLY__) return;
    const update = window.liminaliaDesktop?.update;
    if (!update) return;
    const ask = async (message: string, kind: string) => {
      while (!manual && (this.mode !== "title" || this.screen)) await new Promise((r) => setTimeout(r, 500));
      return this.ask(message, kind);
    };
    const { runUpdate } = await import("./update.ts");
    await runUpdate(update, {
      ask,
      toast: (message) => toast(this.layer, message, 3000),
      language: this.language || "ja",
      declined: { get: () => this.storage.read<string>("update-declined"), set: (key) => void this.storage.write("update-declined", key) },
    }, manual);
  }

  // ---- 体験版等からのセーブ引き継ぎ ----

  /**
   * liminalia.json の saves.carryFrom に指定された別プロジェクト（体験版など）のセーブデータが存在し、かつ現在のプロジェクトにセーブが未作成の場合、
   * 初回のみ引き継ぎ確認ダイアログを表示する。Web 版は同一オリジンのストレージから、デスクトップ版は対象アプリのデータフォルダから読み込み、引き継ぎ完了時はリロードして true を返す。
   */
  private async offerCarry(): Promise<boolean> {
    const from = Object.entries(this.env.project.saves?.carryFrom ?? {});
    if (from.length === 0 || this.storage.read("carry-asked") !== null || this.latestSave() !== null) return false;
    for (const [id, title] of from) {
      const found = this.storage.foreign(id) ?? (await window.liminaliaDesktop?.carry?.({ id, title }).catch(() => null)) ?? null;
      if (!found || !Object.keys(found.entries).some((k) => k.startsWith("slot:"))) continue;
      // 一度確認を表示したら回答にかかわらず次回以降は表示しない（対象セーブが見つからなかった場合は、後から体験版を遊んだ際に案内できるよう記録しない）
      this.storage.write("carry-asked", true);
      if (!(await this.ask(TEXT.saves.carryConfirm(title), "carry"))) return false;
      const problem = await this.storage.importAll({ format: "liminalia-saves", version: 1, project: id, date: "", entries: found.entries }, [id], { mergeProgress: true });
      if (problem) {
        toast(this.layer, problem === "full" ? TEXT.saves.full : TEXT.saves.invalid);
        return false;
      }
      this.storage.write("carry-asked", true);
      await flushSaveStore();
      location.reload();
      return true;
    }
    return false;
  }

  // ---- フローチャート ----

  /** フローチャート機能が有効かどうか（liminalia.json の extra.flowchart）。 */
  private get flowOn(): boolean {
    return !!this.project.extra?.flowchart;
  }

  private flow: Flow | null = null;
  private flowLoading: Promise<Flow | null> | null = null;
  /** 各シーンの最初の本文位置（"ファイル:行"）からシーン ID への逆引きマップ。 */
  private sceneAt = new Map<string, string>();

  /** フローチャートデータ（project/flow.json）を1回だけ非同期読み込みする。 */
  private loadFlow(): Promise<Flow | null> {
    if (!this.flowOn || !this.env.loadFlow) return Promise.resolve(null);
    this.flowLoading ??= this.env.loadFlow().then(
      (flow) => {
        this.flow = flow;
        this.sceneAt = new Map((flow?.scenes ?? []).flatMap((s) => (s.anchor ? [[`${s.anchor.file}:${s.anchor.line}`, s.id] as const] : [])));
        return flow;
      },
      () => null,
    );
    return this.flowLoading;
  }

  /** フローチャート画面を開ける状態か（機能が有効かつ既読ページが1件以上ある場合）。 */
  private hasFlowchart(): boolean {
    return this.flowOn && this.read.size > 0;
  }

  // ---- 操作説明（ヘルプ） ----

  private openHelp(): void {
    if (this.menuBlocked) return;
    const custom = this.env.screens?.help;
    if (!custom) {
      this.withViews("help", (views) => {
        if (this.menuBlocked) return;
        const rows = this.helpRows();
        const made = views.createHelp(this.templatesNow(), { rows, pages: this.project.ui?.help?.pages ?? [], asset: (k, p) => this.host.context.asset(k, p), close: () => screen.close() });
        const screen = this.openStandard("help", made.el);
        this.whenGone(screen, made.dispose);
      });
      return;
    }
    const life = lifecycle();
    const api: HelpScreenApi = { rows: this.helpRows(), pages: this.project.ui?.help?.pages ?? [], asset: (k, p) => this.host.context.asset(k, p), close: () => screen.close(), onClose: life.onClose };
    const screen = this.openStandard("help", custom(api));
    life.bind(screen, api);
  }

  /** 操作説明テーブルの行データを生成する（キー表示はプレイヤー設定 → プロジェクトの ui.keys → 既定値の優先順、ゲームパッドはリマップ後のボタン名）。 */
  private helpRows(): HelpRow[] {
    const T = TEXT.help;
    const map = this.keyMap();
    const keys = (action: UiKeyAction) => [...new Set(map[action].map(keyName))];
    const join = (...parts: (string | false | undefined)[]) => parts.filter((x): x is string => !!x).join(T.or);
    const pad = (role: string) => padLabel(PAD_BUTTONS.find((p) => (this.prefs.pad[p] ?? p) === role) ?? role, this.prefs.padStyle);
    const wheelUpRollback = this.env.project.ui?.input?.wheelUp === "rollback";
    const swipeSide = this.env.project.ui?.input?.swipeSide !== "none";
    const label = (action: UiKeyAction) => TEXT.config.keyActions[action] ?? action;
    return [
      { label: label("advance"), keyboard: join(T.click, ...keys("advance"), T.wheelDown), touch: T.tap, pad: pad("a") },
      { label: label("menu"), keyboard: join(T.rightClick, ...keys("menu")), touch: T.longPress, pad: join(pad("start"), pad("b")) },
      ...(this.env.project.ui?.input?.numberKeys === false ? [] : [{ label: T.choose, keyboard: T.numberKeys, touch: T.tap, pad: pad("a") }]),
      { label: label("backlog"), keyboard: join(!wheelUpRollback && T.wheelUp, ...keys("backlog")), touch: T.swipeDown, pad: pad("y") },
      { label: label("hide"), keyboard: join(...keys("hide"), this.env.project.ui?.input?.middleClick !== "none" && T.middleClick, T.menuBar), touch: T.swipeUp, pad: pad("x") },
      { label: label("skip"), keyboard: join(T.holdCtrl, ...keys("skip")), touch: "", pad: join(T.holdPad(pad("rb")), pad("l3")) },
      { label: label("auto"), keyboard: join(...keys("auto"), T.menuBar), touch: "", pad: pad("rt") },
      { label: label("rollback"), keyboard: join(wheelUpRollback && T.wheelUp, ...keys("rollback")), touch: swipeSide ? T.swipeRight : "", pad: pad("lb") },
      { label: label("rollforward"), keyboard: join(...keys("rollforward")), touch: swipeSide ? T.swipeLeft : "", pad: pad("lt") },
      { label: label("quickSave"), keyboard: join(...keys("quickSave")), touch: "", pad: T.dpadRight },
      { label: label("quickLoad"), keyboard: join(...keys("quickLoad")), touch: "", pad: T.dpadLeft },
      { label: label("config"), keyboard: join(...keys("config"), T.menuBar), touch: "", pad: pad("select") },
      { label: label("mute"), keyboard: join(...keys("mute")), touch: "", pad: pad("r3") },
      { label: label("replayVoice"), keyboard: join(...keys("replayVoice")), touch: "", pad: "" },
      { label: label("copyText"), keyboard: join(T.copyKey, ...keys("copyText")), touch: "", pad: "" },
      // ショートカットキー付きの常駐ボタン等（[data-lm-key]。条件非表示中の要素は除く）も一覧に追加する
      ...[...this.host.stage.querySelectorAll<HTMLElement>(KEYED)]
        .filter((el) => !el.closest("[hidden]"))
        .map((el) => ({
          label: (el.getAttribute("aria-label") || el.textContent || "").trim(),
          keyboard: join(T.click, keyName(el.dataset.lmKey!)),
          touch: T.tap,
          pad: el.closest(PLAY_NAV) ? T.dpadChoose(pad("a")) : "",
        }))
        .filter((r) => r.label !== ""),
    ];
  }

  // ---- 聴覚サポート字幕（クローズドキャプション） ----

  /** 音声・効果音の字幕解決関数を設定する（効果音は caption= 引数または ui.captions.sounds、BGM は ui.captions.music 有効時におまけ音楽の曲名を返す）。 */
  private setupCaptions(): void {
    this.host.captionText = (kind, file, caption) => {
      const c = this.project.ui?.captions;
      if (kind === "se") return caption ?? c?.sounds?.[file] ?? null;
      // 本文テキストを伴わない単体ボイス（@voice の caption= 引数）の字幕
      if (kind === "voice") return caption ?? null;
      if (!c?.music) return null;
      const title = this.project.extra?.music?.find((m) => m.file === file)?.title;
      return title ? TEXT.captions.music(title) : null;
    };
  }

  // ---- 所持アイテム ----

  /** プロジェクトにアイテム定義（liminalia.json の items）が存在するかどうか。 */
  private hasItems(): boolean {
    return Object.keys(this.project.items ?? {}).length > 0;
  }

  /** 現在のプレイにおけるアイテム所持数マップ（ゲーム変数内の @items）を返す。 */
  private heldItems(): Record<string, number> {
    const bag = this.runtime?.state.game[ITEMS_KEY];
    if (!bag || typeof bag !== "object" || Array.isArray(bag)) return {};
    return Object.fromEntries(Object.entries(bag).filter((e): e is [string, number] => typeof e[1] === "number"));
  }

  /** アイテム選択要求（@item-select）および入手トースト通知（@item-add）のハンドラをホストに登録する。 */
  private setupItems(): void {
    this.host.pickItem = (title) =>
      new Promise((resolve) => {
        let done = false;
        // 動画撮影モード（lim shot --video）では一定時間表示後にキャンセル扱いで閉じる（自動テストの autoplay と同様）
        const withdraw = this.host.offer({ options: [TEXT.close], proceed: 0, choose: () => finish(null) });
        const finish = (key: string | null) => {
          if (done) return;
          done = true;
          withdraw();
          screen.close();
          resolve(key);
        };
        const life = lifecycle();
        const api: ItemsScreenApi = { items: this.project.items ?? {}, held: this.heldItems(), asset: (k, p) => this.host.context.asset(k, p), select: { ...(title ? { title } : {}), pick: (key) => finish(key) }, close: () => finish(null), onClose: life.onClose };
        const custom = this.env.screens?.items;
        const screen = this.openStandard("items", custom ? custom(api) : createItems({ ...api, held: { ...api.held } }), () => {
          this.closeScreen(screen);
          finish(null);
        });
        life.bind(screen, api);
        // アイテム選択待機中もメニュー・セーブ・バックログ・設定画面を開けるようにする（Esc / 右クリックは従来どおり選択キャンセル）
        screen.allowMenu = true;
        screen.el.dataset.lmAllowMenu = "true";
        this.sync();
      });
    this.host.onItemAdded = (key) => {
      const item = this.project.items?.[key];
      if (item && !this.host.skipping) toast(this.layer, TEXT.items.added(item.name));
    };
  }

  private openItems(): void {
    if (!this.hasItems() || this.menuBlocked) return;
    const life = lifecycle();
    const api: ItemsScreenApi = { items: this.project.items ?? {}, held: this.heldItems(), asset: (k, p) => this.host.context.asset(k, p), close: () => screen.close(), onClose: life.onClose };
    const custom = this.env.screens?.items;
    const screen = this.openStandard("items", custom ? custom(api) : createItems({ ...api, held: { ...api.held } }));
    life.bind(screen, api);
  }

  // ---- 用語集・チャプター管理 ----

  /** 用語集エントリをホストへ登録する（本文中に登場した時点で自動解放し、クリック時に解説ポップアップを表示する）。 */
  private setupGlossary(): void {
    const items = this.project.extra?.glossary ?? [];
    this.host.setGlossary(
      items.length === 0
        ? null
        : {
            words: items.flatMap((g) => [g.term, ...(g.aliases ?? [])].map((word) => ({ word, id: g.id, link: g.link !== false }))),
            shown: (id) => this.unlockTerm(id),
            open: (id, at) => this.openTerm(id, at),
          },
    );
  }

  private unlockTerm(id: string): void {
    if (this.replaying) return;
    const unlocked = (this.system.glossary_unlocked ??= {}) as Record<string, Value>;
    if (unlocked[id]) return;
    unlocked[id] = true;
    this.persistSystem();
    const g = this.project.extra?.glossary?.find((x) => x.id === id);
    if (g) toast(this.layer, TEXT.extra.termAdded(g.term));
  }

  /** 用語の解説ポップアップを該当テキストの近くに表示する（外側クリック等で閉じる）。 */
  private openTerm(id: string, at: HTMLElement): void {
    const g = this.project.extra?.glossary?.find((x) => x.id === id);
    if (!g) return;
    this.layer.querySelector(".lm-term-pop")?.remove();
    const pop = el("div", "lm-term-pop", el("span", "lm-term-name", g.term), el("span", "lm-term-desc", g.description));
    const stage = this.host.stage.getBoundingClientRect();
    const box = at.getBoundingClientRect();
    // ステージ論理座標系での表示位置を算出する（system/default.css の .lm-sys は --lm-ui-scale でスケーリングされる）
    const space = uiSpace(this.env.project.screen);
    const scale = stage.width / space.width;
    pop.style.left = `${Math.max(16, Math.min((box.left - stage.left) / scale, space.width - 436))}px`;
    pop.style.bottom = `${Math.max(16, (stage.bottom - box.top) / scale + 10)}px`;
    const close = (e: Event) => {
      e.stopPropagation();
      pop.remove();
      window.removeEventListener("keydown", dismiss, true);
      this.host.stage.removeEventListener("click", close, true);
    };
    const dismiss = (e: KeyboardEvent) => {
      if (e.key !== "Escape" && e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close(e);
    };
    window.addEventListener("keydown", dismiss, true);
    this.host.stage.addEventListener("click", close, true);
    this.layer.append(pop);
    this.a11y.announce(`${g.term} ${g.description}`);
  }

  /** チャプター開始ページの最初の本文位置（"ファイル:行"）からチャプター ID へのマップ。 */
  private chapterAt: Map<string, string> | null = null;

  private async loadChapters(): Promise<void> {
    if (this.chapterAt) return;
    const at = new Map<string, string>();
    for (const c of this.project.extra?.chapters ?? []) {
      const page = await this.firstPage(c.target);
      if (page) at.set(`${page.file}:${page.line}`, c.id);
    }
    this.chapterAt = at;
  }

  /**
   * チャプター開始位置への到達時にチャプターを解放し、初回到達時はチャプター再開用のセーブスナップショットを保存する。
   * stage にはセーブ一覧用の章名を書き込む対象 StageState を渡す（省略時は現在の Runtime の stage。「次の選択肢へ」の先行実行時はジャンプ先セーブの stage）。
   */
  private reachChapter(at: { file: string; line: number }, save?: () => SaveData, stage?: StageState): void {
    const rt = this.runtime;
    if (!rt || this.replaying || !this.project.extra?.chapters?.length || this.pages <= this.devSkipUntil) return;
    if (!this.chapterAt) {
      void this.loadChapters().then(() => this.runtime === rt && this.reachChapter(at, save, stage));
      return;
    }
    const id = this.chapterAt.get(`${at.file}:${at.line}`);
    if (!id) return;
    // チャプター到達時にデスクトップ版のステータステキスト（Steam Rich Presence 等）をチャプター名に更新する
    const chapter = this.project.extra?.chapters?.find((c) => c.id === id);
    if (chapter) window.liminaliaDesktop?.presence?.(chapter.title);
    // セーブ一覧表示用の現在チャプター名を stage.extra に記録する（セーブデータに含まれるためロード後も引き継がれる）
    if (chapter) (stage ?? rt.state.stage).extra[CHAPTER_KEY] = chapter.title;
    const unlocked = (this.system.chapters_unlocked ??= {}) as Record<string, Value>;
    if (this.storage.read(`chapter:${id}`) === null) this.storage.write(`chapter:${id}`, save ? save() : rt.save());
    if (!unlocked[id]) {
      unlocked[id] = true;
      this.persistSystem();
    }
  }

  /** 保存されたチャプター開始スナップショットから新規プレイとして再開する（確認ダイアログ承認後）。 */
  private async startChapter(chapter: ExtraChapter, close: () => void): Promise<void> {
    const save = this.storage.read<SaveData>(`chapter:${chapter.id}`);
    if (!save || !(await this.ask(TEXT.extra.chapterConfirm(chapter.title), "chapter"))) return;
    close();
    await this.emit({ type: "load-start", from: "chapter" });
    this.closeAllScreens();
    this.removeTitle();
    const rt = this.createRuntime();
    this.stayOnEnd = false;
    this.resetPlayTime();
    this.enterGame();
    this.run(rt, this.loadSnapshot(rt, save));
    this.reopenScreens(save);
  }

  /** フローチャートのシーン先頭本文に初回到達した際、シーンジャンプ用のスナップショットを全セーブ共通領域へ保存する。 */
  private snapshotScene(at: { file: string; line: number }, save?: () => SaveData): void {
    const rt = this.runtime;
    if (!this.flowOn || !rt || this.replaying || this.pages <= this.devSkipUntil) return;
    if (!this.flow) {
      void this.loadFlow().then(() => this.runtime === rt && this.snapshotScene(at, save));
      return;
    }
    const id = this.sceneAt.get(`${at.file}:${at.line}`);
    if (!id || this.storage.read(`scene:${id}`) !== null) return;
    this.storage.write(`scene:${id}`, save ? save() : rt.save());
  }

  private flowProgress(flow: Flow, targets: readonly FlowScene[]) {
    return sceneProgress(flow, targets, (id) => this.storage.read(`scene:${id}`) !== null, (anchor) => this.read.has(anchor));
  }

  /** フローチャート内の全本文ページ数と既読ページ数を集計する。 */
  private readCount(flow: Flow): CompletionCount {
    let total = 0;
    let done = 0;
    for (const [file, lines] of Object.entries(flow.pages)) {
      const keys = flow.keys?.[file];
      lines.forEach((line, i) => {
        total++;
        if (this.read.has({ file, line, key: keys?.[i] })) done++;
      });
    }
    return { done, total };
  }

  /** シナリオから生成されたフローチャートデータを取得する（extra.flowchart 無効のプロジェクトでもコンプリート率やエンディング集計のために読み込む）。 */
  private async storyFlow(): Promise<Flow | null> {
    if (this.flowOn) return this.loadFlow();
    if (!this.env.loadFlow) return null;
    this.flowLoading ??= this.env.loadFlow().then(
      (f) => (this.flow = f),
      () => null,
    );
    return this.flowLoading;
  }

  /** おまけ画面用のエンディング一覧（extra.endings）を生成する（フローチャートのエンディングタブと同じ種別・名称を使用）。 */
  private async extraEndings(): Promise<ExtraEnding[]> {
    const loaded = await this.storyFlow();
    if (!loaded) return [];
    const flow = localizeFlow(loaded, this.translator);
    const config = this.project.extra?.flowchart;
    const titles = typeof config === "object" ? (config.titles ?? {}) : {};
    let n = 0;
    const ends = flow.scenes.filter((s) => s.end);
    const progress = this.flowProgress(flow, ends);
    return ends.map((scene) => {
      const ending = this.flowEnding(scene);
      const name = ending.name || TEXT.flowchart.endingName(++n);
      const reached = progress.reached.has(scene.id);
      const canJump = progress.saved.has(scene.id);
      return { name, kind: ending.kind, title: titles[scene.id] ?? scene.title ?? "", reached, ...(canJump ? { jump: () => void this.jumpToScene(scene) } : {}) };
    });
  }

  async completion(): Promise<Completion> {
    const flow = await this.storyFlow();
    if (!flow) return extraCompletion(this.project.extra, this.system, null);
    const ends = flow.scenes.filter((s) => s.end);
    const { reached } = this.flowProgress(flow, ends);
    return extraCompletion(this.project.extra, this.system, { read: this.readCount(flow), endings: { done: ends.filter((s) => reached.has(s.id)).length, total: ends.length } });
  }

  /** フローチャート画面を開く（プラグインによるカスタム画面があればそちらを使用）。 */
  private async openFlowchart(): Promise<void> {
    if (this.menuBlocked || !this.flowOn) return;
    const loaded = await this.loadFlow();
    if (!loaded || this.menuBlocked) return;
    // シーンタイトルや選択肢ラベルを現在のプレイ言語へ翻訳する
    const flow = localizeFlow(loaded, this.translator);
    const config = this.project.extra?.flowchart;
    const titles = typeof config === "object" ? (config.titles ?? {}) : {};
    const { done, total } = this.readCount(flow);
    const choices = new Set(flow.links.filter((l) => l.choice).map((l) => l.from));
    const progress = this.flowProgress(flow, flow.scenes);
    let n = 0;
    // エンディング一覧は種別ラベルとタイトルで構成する（title= はコマンド引数文字列として翻訳適用）
    const endings = flow.scenes
      .filter((s) => s.end)
      .map((scene) => {
        const e = this.flowEnding(scene);
        return { scene, name: e.name || TEXT.flowchart.endingName(++n), reached: progress.reached.has(scene.id), kind: e.kind, label: e.label, title: e.title };
      });
    let back: () => boolean = () => false;
    const life = lifecycle();
    const api: FlowchartScreenApi = {
      flow,
      // 本文を持たないシーンで選択肢分岐がある場合は「選択肢」をフォールバックタイトルにする
      title: (scene) => titles[scene.id] ?? (scene.title || (choices.has(scene.id) ? TEXT.flowchart.choice : "")),
      reached: (scene) => progress.reached.has(scene.id),
      canJump: (scene) => progress.saved.has(scene.id),
      jump: (scene) => void this.jumpToScene(scene),
      readRate: total > 0 ? done / total : 0,
      endings,
      close: () => screen.close(),
      onBack: (handler) => (back = handler),
      onClose: life.onClose,
    };
    const custom = this.env.screens?.flowchart;
    const view = custom ? null : createFlowchart(api);
    const screen = this.openStandard("flowchart", custom ? custom(api) : view!.el, () => {
      if (back() || view?.back()) return;
      this.closeScreen(screen);
    });
    life.bind(screen, api);
  }

  /** フローチャート上の選択シーンからプレイを再開する（初回到達時のスナップショットを使用。確認ダイアログ承認後）。 */
  private async jumpToScene(scene: FlowScene): Promise<void> {
    const save = this.storage.read<SaveData>(`scene:${scene.id}`);
    if (!save || !(await this.ask(TEXT.flowchart.jumpConfirm, "flowchart-jump"))) return;
    await this.emit({ type: "load-start", from: "flowchart" });
    this.closeAllScreens();
    this.removeTitle();
    const rt = this.createRuntime();
    this.stayOnEnd = false;
    this.enterGame();
    this.run(rt, this.loadSnapshot(rt, save));
    this.reopenScreens(save);
  }

  // ---- 選択肢の既読ルート判定 ----

  /** パース済みシナリオのキャッシュ（選択肢のジャンプ先にある最初のページを特定するために使用）。 */
  private readonly scripts = new Map<string, Promise<Script | null>>();

  private script(file: string): Promise<Script | null> {
    let p = this.scripts.get(file);
    if (!p) {
      p = this.host.loadSource(file).then(
        (text) => parse(text, file, { speakers: this.env.speakers }),
        () => null,
      );
      this.scripts.set(file, p);
    }
    return p;
  }

  /** パース済みシナリオごとのページキー逆引きマップ（行番号 → ページキー）。 */
  private readonly scriptKeys = new WeakMap<Script, Map<number, string>>();

  private keysOf(script: Script): Map<number, string> {
    let keys = this.scriptKeys.get(script);
    if (!keys) this.scriptKeys.set(script, (keys = pageKeys(script)));
    return keys;
  }

  /** 旧バージョンで行番号として記録された既読情報を、現行シナリオのページキー形式へ変換する（対象ファイルがロード済みの場合）。 */
  private adoptLegacyRead(file: string): void {
    if (!this.read.hasLegacy(file)) return;
    const keys = this.runtime?.pageKeysOf(file);
    if (keys) this.read.adopt(file, keys);
    else void this.script(file).then((script) => script && this.read.adopt(file, this.keysOf(script)));
    this.scheduleReadSave();
  }

  /** 既読判定やチャプター開始位置解決で繰り返し参照する、トップレベルラベル直後のステートメント位置キャッシュ。 */
  private readonly labelStarts = new WeakMap<Script, Map<string, number>>();

  /** ジャンプ先（"ファイル" または "ファイル#ラベル"）の最初の本文ページ位置とページキーを返す。先頭の連続 @jump は最大3段まで追跡し、特定できなければ null を返す。 */
  private async firstPage(target: string, depth = 0): Promise<{ file: string; line: number; key?: string } | null> {
    const [file = "", label] = target.split("#");
    const script = await this.script(file);
    if (!script) return null;
    let start = 0;
    if (label) {
      let starts = this.labelStarts.get(script);
      if (!starts) {
        starts = new Map();
        for (const [i, s] of script.body.entries()) {
          if (s.kind === "label" && !starts.has(s.name)) starts.set(s.name, i + 1);
        }
        this.labelStarts.set(script, starts);
      }
      const found = starts.get(label);
      if (found === undefined) return null;
      start = found;
    }
    for (let i = start; i < script.body.length; i++) {
      const s = script.body[i]!;
      if (s.kind === "say" || s.kind === "prose") {
        const key = this.keysOf(script).get(s.line);
        return { file, line: s.line, ...(key ? { key } : {}) };
      }
      if (s.kind === "jump") return s.target.expr || depth >= 3 ? null : this.firstPage(`${s.target.file ?? file}${s.target.label ? `#${s.target.label}` : ""}`, depth + 1);
      if (s.kind === "choice" || s.kind === "call" || s.kind === "if") return null;
    }
    return null;
  }

  async choiceRead(targets: readonly (string | null)[]): Promise<boolean[]> {
    return Promise.all(targets.map(async (t) => {
      if (!t) return false;
      const at = await this.firstPage(t);
      return at !== null && this.read.has(at);
    }));
  }

  // ---- 前の選択肢へ・次の選択肢へ ----

  /** 選択肢表示時点のスナップショットを履歴に記録する（回想再生中は記録しない）。 */
  private rememberChoice(): void {
    const rt = this.runtime;
    if (!rt || this.replaying || this.mode !== "game") return;
    this.choices.remember(rt, this.log.entries.length);
  }

  /** 直前の選択肢（現在選択肢を表示中ならさらに1つ前の選択肢）へ戻って選び直す（確認ダイアログ承認後、以降の進行は破棄）。 */
  private async prevChoice(): Promise<void> {
    const back = this.choices.previous(this.choosing);
    if (!back) return toast(this.layer, TEXT.choice.noPrev);
    if (!(await this.ask(TEXT.choice.prevConfirm, "prev-choice"))) return;
    await this.emit({ type: "load-start", from: "choice" });
    this.closeAllScreens();
    const log = this.log.entries.slice(0, back.point.log);
    const rt = this.createRuntime();
    this.log.restoreKeeping(log);
    this.choices.replace(back.before);
    this.stayOnEnd = false;
    this.enterGame();
    this.run(rt, this.loadSnapshot(rt, back.point.save));
    this.reopenScreens(back.point.save);
  }

  /**
   * 次の選択肢まで高速ジャンプする。現在位置からヘッドレスで先行実行して次の選択肢位置を特定し、ロードと同様にステージを一括再構築する。
   * 通過した本文はバックログに追加し、CG・チャプター解放、フローチャートのシーンスナップショット、システム変数の更新、実績解除、
   * ボイス視聴記録など通常のスキップ通過時に発生する副作用はすべて反映する（ただし実際に読んでいないため既読フラグは付けない）。
   * 未読ページの扱いはスキップ設定に従い、「既読のみ」設定時は選択肢手前の最初の未読ページで停止する。
   * ui.nextChoice.readOnly が有効なプロジェクトでは途中に未読がある場合はトーストで通知してジャンプせず、後続に選択肢が無い場合も通知して停止する。
   */
  private async nextChoice(): Promise<void> {
    const rt = this.runtime;
    if (!rt || this.choosing || this.replaying) return;
    const readOnly = this.env.project.ui?.nextChoice?.readOnly === true;
    const stopAtUnread = readOnly || !this.prefs.skipUnread;
    const skipped = new Backlog(this.log.limit);
    // 通過途中のチャプターをステージ再構築前に解放できるよう、チャプター開始位置マップを事前に読み込んでおく
    const chapters = !!this.project.extra?.chapters?.length;
    if (chapters) await this.loadChapters();
    if (this.runtime !== rt) return;
    // ページ先頭ごとのセーブ生成はチャプターまたはフローチャートの記録が必要な場合のみ行う（毎ページのクローン負荷を避けるため）
    const wantSaves = this.flowOn || chapters;
    const passed: { event: PresentEvent; save: () => SaveData; sprites?: Record<string, Sprite> }[] = [];
    // 先行実行用の Runtime は現在の Runtime と同一のプロジェクト設定および現在の言語・翻訳器で生成する（choice-history.ts の AHEAD_RUNTIME_OPTIONS）
    const jump = await findChoiceAhead({
      runtime: rt,
      loadSource: (f) => this.host.loadSource(f),
      loadData: (name) => this.host.loadData(name),
      ...(stopAtUnread ? { isRead: (at: { file: string; line: number; key?: string }) => this.read.has(at) } : {}),
      present: (event, save, walker) => {
        // バックログ記録（@backlog off 中の抑止や @backlog-add も通常プレイと同様に反映する）
        if (event.type === "page") skipped.page(event.speaker, event.at, event.voice, event.label, event.with);
        else if (event.type === "text") skipped.text(event.text, event.ruby, event.style);
        else if (event.type === "br") skipped.br();
        else if (event.name === "voice") skipped.voice({ file: String(event.args.file ?? ""), volume: Number(event.args.volume ?? 100), folder: String(event.args.folder ?? "voice") });
        else if (event.name === "backlog") skipped.paused = event.args.mode === "off";
        else if (event.name === "backlog-add") skipped.add(String(event.args.text ?? ""), event.args.join === true, skipped.current?.at ?? { file: "", line: 0 });
        // ページ先頭のスナップショットはそのページ到達時点で即座に取得して保持する（後から呼ぶと進行後の状態になるため）
        if (event.type === "page" && wantSaves) {
          const at = save();
          passed.push({ event, save: () => at });
        } else if (event.type === "command" && event.name === "chara") {
          // 立ち絵鑑賞の差分記録は @chara 実行直後のスプライト状態で保持する（先行実行完了後の最終ステージでは別差分への変更や消去が起きているため）
          passed.push({ event, save, sprites: structuredClone(walker.state.stage.sprites) });
        } else passed.push({ event, save });
      },
    });
    if (this.runtime !== rt) return;
    if (!jump) return toast(this.layer, TEXT.choice.noNext);
    if (jump.kind === "unread") {
      if (readOnly) return toast(this.layer, TEXT.choice.unreadAhead);
      // 停止先となった未読ページ自体はステージ再構築後に通常表示するため、通過済みイベント一覧から除外する
      const last = passed.findLastIndex((p) => p.event.type === "page");
      const page = passed[last]?.event;
      if (last >= 0) passed.splice(last);
      // @backlog off 中のページはバックログに入っていないため、末尾エントリが同一位置のページである場合のみ取り除く
      const entry = skipped.entries.at(-1);
      if (page?.type === "page" && entry && entry.at.file === page.at.file && entry.at.line === page.at.line) skipped.truncate(skipped.entries.length - 1);
    }
    // 先行実行 Runtime で更新されたシステム変数（CG 解放、実績、@set system.* 等）を先にマージし、その後に通過イベント由来の解放情報
    // （チャプター、ムービー、立ち絵鑑賞）を追加する。順序が逆だと先行実行前のコピー由来の上位キー（chapters_unlocked 等）で上書きされてしまう
    Object.assign(this.system, jump.system);
    let speaker: string | null = null;
    for (const { event, save, sprites } of passed) {
      if (event.type === "page") {
        speaker = event.speaker;
        this.snapshotScene(event.at, save);
        // セーブ一覧用の現在チャプター名はジャンプ先セーブデータの stage に書き込む
        this.reachChapter(event.at, save, jump.save.stage);
        for (const who of voiceSpeakers(event.voice, speaker)) this.heardVoice(who);
      } else if (event.type === "command") {
        // 読み上げ用テキスト（@describe や画像の alt）はジャンプ通過分については読み上げない
        this.noteSeen(event.name, event.args, sprites);
        if (event.name === "voice" && speaker !== null) this.heardVoice(speaker);
        // 実績解除（カウント型実績の目標到達を含む）はストア連携と通知を実行する
        if (event.name === "achieve" || event.name === "achieve-progress") await this.request({ name: event.name, args: event.args });
      }
    }
    this.persistSystem();
    await this.emit({ type: "load-start", from: "choice" });
    this.closeAllScreens();
    const log = [...this.log.entries, ...skipped.entries].slice(-this.log.limit);
    const choices = [...this.choices.points];
    const next = this.createRuntime();
    this.log.restoreKeeping(log);
    this.choices.replace(choices);
    next.state.temp = jump.temp;
    this.stayOnEnd = false;
    this.enterGame();
    this.run(next, next.load(jump.save, { system: next.system }));
    this.reopenScreens(jump.save);
    if (jump.kind === "unread") toast(this.layer, TEXT.choice.stoppedAtUnread);
  }

  /**
   * 次の未読ページまでスキップする（スキップ設定が「未読もスキップ」でも未読ページまたは選択肢で停止する）。
   * 先にヘッドレスで先行探索して次の選択肢までに未読があるかを確認し、選択肢まで既読なら選択肢へジャンプ、最後まで既読ならトーストで通知する。
   */
  private async nextUnread(): Promise<void> {
    const rt = this.runtime;
    if (!rt || this.choosing) return;
    const ahead = await unreadAhead({
      runtime: rt,
      loadSource: (f) => this.host.loadSource(f),
      loadData: (name) => this.host.loadData(name),
      isRead: (at) => this.read.has(at),
    });
    if (this.runtime !== rt) return;
    if (ahead === "none") return toast(this.layer, TEXT.choice.noUnread);
    this.toUnread = true;
    // 実行開始時の現在ページが未読でもそのページ自体は通過させる（次ページから未読停止判定を行わないとスキップ開始直後にその場で止まるため）
    this.passUnreadPage = true;
    this.setSkip(true);
  }

  /** おまけ（Extra）画面を開く。 */
  private openExtra(tab?: ExtraTab): void {
    const screens = this.extraScreens();
    const extra = this.project.extra ?? (screens.length > 0 ? {} : undefined);
    if (!extra) return;
    const custom = this.env.screens?.extra;
    if (custom) {
      const s = extraState(extra, this.system);
      let back: () => boolean = () => false;
      const life = lifecycle();
      const keys = new Set<(key: string, e: KeyboardEvent | null) => boolean>();
      const api: ExtraScreenApi = {
          extra,
          ...(tab ? { tab } : {}),
          cgImages: s.cgImages,
          replayUnlocked: s.replay,
          musicUnlocked: s.music,
          movieUnlocked: s.movie,
          achievement: s.achievement,
          achievementProgress: s.achievementProgress,
          completion: () => this.completion(),
          glossaryUnlocked: s.glossary,
          chapterUnlocked: s.chapter,
          chapters: this.chapters,
          startChapter: (c) => void this.startChapter(c, () => screen.close()),
          asset: (kind, path) => this.host.context.asset(kind, path),
          audio: this.host.audio,
          replay: (entry) => {
            screen.close();
            this.startReplay(entry);
          },
          close: () => screen.close(),
          onBack: (handler) => (back = handler),
          onKey: (handler) => {
            keys.add(handler);
            return () => void keys.delete(handler);
          },
          onClose: life.onClose,
      };
      const screen = this.openStandard("extra", custom(api), () => {
        if (back()) return;
        this.closeScreen(screen);
      });
      life.bind(screen, api);
      // カスタム画面のキーハンドラ（ExtraScreenApi.onKey）は標準のフォーカス移動や決定より優先して処理する（矢印キーは input.ts 経由、それ以外は keydown で処理）
      const onKey = (e: KeyboardEvent) => this.screens.at(-1) === screen && !e.isComposing && [...keys].some((h) => h(e.key, e));
      this.screenKey = onKey;
      // ゲームパッドの十字キーや A / B ボタン等も対応するキー名に変換してカスタム画面へ渡す（input.ts の lm-pad イベント）
      screen.el.addEventListener("lm-pad", (e) => {
        const key = PAD_KEYS[String((e as CustomEvent<{ button?: string }>).detail?.button)];
        if (key && [...keys].some((h) => h(key, null))) e.preventDefault();
      });
      life.onClose(() => {
        if (this.screenKey === onKey) this.screenKey = null;
      });
      return;
    }
    const view = createExtra({
      extra,
      system: this.system,
      asset: (kind, path) => this.host.context.asset(kind, path),
      audio: this.host.audio,
      replay: (entry) => {
        screen.close();
        this.startReplay(entry);
      },
      startChapter: (c) => void this.startChapter(c, () => screen.close()),
      cast: this.host.context.cast,
      sprite: (who, appearance, variant) => this.host.spriteImage(who, appearance, variant),
      completion: this.completion(),
      ...(this.project.chapters ? { chapters: this.project.chapters } : {}),
      ...(extra.endings === true ? { endings: this.extraEndings() } : {}),
      close: () => screen.close(),
      ...(tab ? { tab } : {}),
      screens: screens.map((s) => ({ label: s.label, open: () => void this.openScreenByName(s.name) })),
    });
    const screen = this.openStandard("extra", view.el, () => {
      // Esc / 右クリック時、CG ビューア等の拡大表示が開いていればそちらだけを閉じる
      if (view.back()) return;
      view.dispose();
      this.closeScreen(screen);
    });
  }

  /** 回想シーンを開始する。終端到達または @replay-end 実行でおまけ画面の回想タブへ戻る。 */
  private startReplay(entry: ExtraReplay): void {
    this.closeAllScreens();
    this.removeTitle();
    const rt = this.createRuntime();
    this.replaying = entry;
    this.stayOnEnd = false;
    this.enterGame();
    // 回想再生中は条件式の replaying() が true になる。本編進行で決まる変数の初期値は extra.replay の variables から注入する
    this.run(rt, rt.start(entry.target, { replay: entry.id, ...(entry.variables ? { variables: entry.variables as Record<string, Value> } : {}) }));
  }

  private async endReplay(): Promise<void> {
    this.replaying = null;
    await this.showTitle(true);
    if (this.mode === "title") this.openExtra("replay");
  }

  private openConfig(): void {
    const custom = this.env.screens?.config;
    const defaults = settingsDefaults(this.env.project.ui?.defaults);
    if (!custom) {
      // 画面テンプレート（ui.templates.config + 標準テンプレート）から生成する。ビルド環境では初回オープン時に遅延読み込みする
      this.withViews("config", (views) => {
        const made = views.createConfig(this.templatesNow(), this.prefs, (s) => void this.updateSettings(s), () => screen.close(), this.env.project.languages ?? [], {
          defaults,
          exportSaves: () => this.exportSaves(),
          importSaves: () => void this.importSaves(),
          // コンテンツフィルタ切り替え項目（プロジェクトで有効かつビルドバリアントで固定されていない場合のみ表示）
          ...(this.env.project.ui?.contentFilter && !this.env.project.variant?.contentFilter ? { contentFilter: { label: this.project.ui!.contentFilter!.label ?? TEXT.config.contentFilter } } : {}),
          ...(this.env.project.ui?.systemVoice ? { systemVoice: { characters: systemVoiceCharacters(systemVoiceEntries(this.env.project.ui.systemVoice)) } } : {}),
          subscribe: (listener) => this.onSettingsChange(listener),
          controls: { keys: (action, player) => resolveKeys(this.env.project.ui, player)[action], capturePad: (take) => this.input?.capturePad(take) },
          ...(window.liminaliaDesktop?.setWindowScale ? { screenSize: { game: this.env.project.screen, available: { width: window.screen.availWidth, height: window.screen.availHeight - 40 } } } : {}),
          // 最小化時および非フォーカス時の動作設定（デスクトップ版のみ表示。最小化時の既定値はプロジェクト設定に従う）
          ...(window.liminaliaDesktop ? { inactive: { hiddenDefault: this.env.project.ui?.screen?.pauseInBackground === false ? ("play" as const) : ("pause" as const) } } : {}),
          // 各音量スライダーのサンプル試聴コールバック（ui.settings.samples）
          ...(this.env.project.ui?.settings?.samples ? { sample: (kind: "bgm" | "se" | "voice") => this.playSample(kind) } : {}),
          // 既読テキスト色の設定有無と、キャラクター別ボイス音量への未登場話者表示モード（ui.settings.voiceSpeakers）
          readColor: !!this.env.project.ui?.text?.readColor,
          fontFamilies: (this.env.project.ui?.fonts ?? []).map((f) => f.family),
          ...(this.env.project.ui?.settings?.voiceSpeakers === "all" || this.env.project.ui?.settings?.voiceSpeakers === "masked" ? { speakers: { all: this.env.speakers ?? [], masked: this.env.project.ui.settings.voiceSpeakers === "masked" } } : {}),
          // プレイ統計の送信設定（プロジェクトに build.analytics が設定されているビルド版のみ表示）
          ...(ANALYTICS_ENABLED && this.env.project.analytics && !import.meta.hot ? { analytics: { get: () => analyticsConsent(this.env.project.id) === true, set: (on: boolean) => setAnalyticsConsent(this.env.project.id, on) } } : {}),
        });
        const screen = this.openStandard("config", made.el);
        this.whenGone(screen, made.dispose);
        // 設定画面を閉じた際に再生中のサンプル音声を停止する
        this.whenGone(screen, () => this.host.audio.stopSample());
      });
      return;
    }
    const life = lifecycle();
    const api: ConfigScreenApi = {
      system: this,
      languages: this.env.project.languages ?? [],
      defaults,
      reset: () => this.updateSettings(resetSettings(this.prefs, defaults)),
      close: () => screen.close(),
      exportSaves: () => this.exportSaves(),
      importSaves: () => void this.importSaves(),
      onClose: life.onClose,
    };
    const screen = this.openStandard("config", custom(api));
    life.bind(screen, api);
    // 設定画面を閉じた際に再生中のサンプル音声を停止する
    this.whenGone(screen, () => this.host.audio.stopSample());
  }

  /** 音量設定用のサンプル音声を再生する（ui.settings.samples。該当種別が未設定の場合は再生しない）。 */
  private playSample(kind: "bgm" | "se" | "voice"): void {
    const file = this.env.project.ui?.settings?.samples?.[kind];
    if (file) void this.host.audio.playSample(kind, file);
  }

  /** 全セーブスロット・既読情報・設定を単一の JSON ファイルとしてエクスポートする（バックアップや別端末への移行用。モバイルアプリ版では共有シートを開く）。 */
  private exportSaves(): void {
    this.flush();
    const data = this.storage.exportAll();
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    void saveFile(`${this.env.project.id}-saves-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.json`, blob).then((ok) => ok || toast(this.layer, TEXT.toast.exportFailed));
  }

  /** エクスポートされたセーブファイルをインポートする（確認ダイアログ承認後、現在のセーブデータを上書きしてリロードする）。 */
  private async importSaves(): Promise<void> {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    const file = await new Promise<File | null>((resolve) => {
      input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
      input.click();
    });
    if (!file) return;
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      return toast(this.layer, TEXT.saves.invalid);
    }
    if (!(await this.ask(TEXT.saves.importConfirm, "import"))) return;
    const problem = await this.storage.importAll(data, Object.keys(this.env.project.saves?.carryFrom ?? {}));
    if (problem) return toast(this.layer, problem === "other-project" ? TEXT.saves.otherProject : problem === "full" ? TEXT.saves.full : TEXT.saves.invalid);
    // インポートした既読・設定・システム変数を確実に反映するため、IndexedDB へのフラッシュ完了後にページをリロードする
    await flushSaveStore();
    location.reload();
  }

  /** 表示中の設定画面をいったん閉じて開き直す（言語切り替え時に画面内の全ラベルを再構築するため）。 */
  private reopenConfig(): void {
    const current = this.screens.find((s) => s.name === "config");
    if (!current) return;
    this.closeScreen(current);
    this.relabel();
    if (this.mode === "title" && this.titleEl) this.renderTitle();
    this.openConfig();
  }

  private openMenu(): void {
    if (this.mode !== "game" || this.menuBlocked) return;
    // ゲーム内対話画面（文字入力や確認パネルを含む）の上に重ねて開いたメニューでは、テキスト進行系の操作（オート・スキップ・選択肢移動など）を除外する
    const overScreen = this.overScreen || (this.screen === null && this.panelShown);
    const custom = this.env.screens?.menu;
    if (custom) {
      const status = () => this.status;
      const life = lifecycle();
      const api: MenuScreenApi = {
          items: withScreens(menuItems({ desktop: canQuitApp(), replay: this.replaying !== null, flowchart: this.flowOn, items: this.hasItems(), update: !!window.liminaliaDesktop?.update, voice: !!this.pageVoice(), overScreen }), this.menuScreens()),
          label: (a) => this.actionLabel(a),
          perform: (a) => {
            screen.close();
            void this.act(a);
          },
          get status() {
            return status();
          },
          close: () => screen.close(),
          onClose: life.onClose,
      };
      const screen = this.openStandard("menu", custom(api));
      life.bind(screen, api);
      return;
    }
    this.withViews("menu", (views) => {
      if (this.mode !== "game" || this.menuBlocked) return;
      const made = views.menuPanel(this.templatesNow(), {
        desktop: canQuitApp(),
        auto: this.auto,
        skip: this.skip,
        replay: this.replaying !== null,
        flowchart: this.flowOn,
        items: this.hasItems(),
        update: !!window.liminaliaDesktop?.update,
        voice: !!this.pageVoice(),
        overScreen,
        screens: this.menuScreens().map((action) => ({ action, label: this.actionLabel(action) })),
        run: (a) => {
          screen.close();
          void this.act(a);
        },
        close: () => screen.close(),
      });
      const screen = this.openStandard("menu", made.el);
      this.whenGone(screen, made.dispose);
    });
  }

  private cursorTimer = 0;

  /** マウス移動時または設定変更時にカーソルを再表示し、自動非表示設定が有効なら本編中の一定時間アイドル後に非表示にする。 */
  private wakeCursor(): void {
    const stage = this.host.stage;
    stage.classList.remove("lm-cursor-idle");
    clearTimeout(this.cursorTimer);
    if (!this.prefs.hideCursor) return;
    this.cursorTimer = window.setTimeout(() => {
      if (this.mode === "game" && !this.screen) stage.classList.add("lm-cursor-idle");
    }, this.prefs.hideCursor);
  }

  /** 現在適用中のウィンドウ倍率（値が変化したときのみデスクトップ版のメインプロセスへ変更を要求する）。 */
  private windowScaleNow = 0;

  private applySettings(): void {
    if (fullscreen.supported() && this.fullscreenNow !== this.prefs.fullscreen) fullscreen.set(this.prefs.fullscreen);
    this.wakeCursor();
    if (!this.prefs.fullscreen && this.windowScaleNow !== this.prefs.windowScale) {
      this.windowScaleNow = this.prefs.windowScale;
      window.liminaliaDesktop?.setWindowScale?.(this.prefs.windowScale);
    }
    this.host.audio.setVolume(this.prefs.master, this.prefs.mute || this.inactiveMute);
    this.host.audio.setMasterVolume("bgm", this.prefs.bgm);
    this.host.audio.setMasterVolume("sound", this.prefs.se);
    this.host.audio.setMasterVolume("ambience", this.prefs.ambience);
    this.host.audio.setMasterVolume("voice", this.prefs.voice);
    this.host.audio.setSpeakerVolumes(this.prefs.speakerVoice);
    this.host.voiceStopOnPage = this.prefs.voiceStopOnPage;
    this.env.setTextSpeed(this.prefs.textSpeed);
    this.host.audio.setDucking(this.prefs.duckBgm ? DUCK_LEVEL : 1);
    // 最小化時・非フォーカス時の動作設定を現在のウィンドウ状態に再適用する
    this.syncInactive();
    this.syncThrottling();
    this.host.shakeReduced = this.prefs.reduceShake;
    this.host.flashReduced = this.prefs.reduceFlash;
    this.host.skipPageMs = SKIP_PAGE_MS[this.prefs.skipSpeed];
    this.host.stage.classList.toggle("lm-high-contrast", this.prefs.highContrast);
    // 既読テキスト色の強制切り替えクラス（style.css の lm-read-on / lm-read-off。未指定時はプロジェクトの ui.text.readColor に従う）
    this.host.stage.classList.toggle("lm-read-on", this.prefs.readColor === "on");
    this.host.stage.classList.toggle("lm-read-off", this.prefs.readColor === "off");
    applyColorVision(this.host.stage, this.prefs.colorVision);
    this.host.captions = this.prefs.captions;
    this.input?.setPadMap(this.prefs.pad);
    this.applyContentFilter();
    this.a11y?.set({ voice: this.prefs.selfVoicing, language: this.language || "ja" });
    // ウィンドウ不透明度・文字サイズ・フォントを CSS カスタムプロパティへ反映する（プロジェクト側のカスタム CSS からも参照可能）
    const style = this.host.stage.style;
    style.setProperty("--window-opacity", String(this.prefs.windowOpacity / 100));
    style.setProperty("--text-scale", String(this.prefs.textScale / 100));
    // 名前欄・バックログ・システム画面の文字サイズ倍率（ui.screen.textScale === "message" の場合は本文と選択肢のみ拡大する）
    const uiTextScale = this.env.project.ui?.screen?.textScale === "message" ? 1 : this.prefs.textScale / 100;
    style.setProperty("--lm-text-scale", String(uiTextScale));
    // 文字拡大率が大きい場合はシステム画面の余白・レイアウトをコンパクトに調整する（default.css の lm-text-large）
    this.host.stage.classList.toggle("lm-text-large", uiTextScale > 1.05);
    {
      const families = (this.env.project.ui?.fonts ?? []).map((f) => f.family);
      const family = fontFamilyOf(this.prefs.font, families);
      if (family) style.setProperty("--player-font", `${family}, var(--font-fallback)`);
      else style.removeProperty("--player-font");
    }
    // 本文の行間倍率（プロジェクト基準値に乗算）および文字縁取りスタイル（影・アウトラインの上書き）
    if (this.prefs.lineSpacing !== 100) style.setProperty("--player-line-spacing", String(this.prefs.lineSpacing / 100));
    else style.removeProperty("--player-line-spacing");
    const edge = playerTextEdge(this.prefs.textEdge);
    if (edge) {
      style.setProperty("--player-text-shadow", edge);
      style.setProperty("--player-text-stroke", "0 transparent");
    } else {
      style.removeProperty("--player-text-shadow");
      style.removeProperty("--player-text-stroke");
    }
  }

  // ---- 共通データの永続化 ----

  private scheduleReadSave(): void {
    if (this.env.preview) return;
    if (this.readSaveTimer !== undefined) return;
    this.readSaveTimer = setTimeout(() => {
      this.readSaveTimer = undefined;
      this.storage.saveReadSet(this.read);
    }, 1000);
  }

  private persistSystem(): void {
    if (this.env.preview) return;
    const current = this.system;
    if (this.runtime && this.profileBaseline) {
      this.profile = mergeProfile(this.profile, this.profileBaseline, current);
      this.profileBaseline = structuredClone(current);
    } else {
      this.profile = structuredClone(current);
    }
    this.storage.saveSystemVariables(this.profile);
  }

  /** 全セーブ共通データ（システム変数および既読情報）を即座にストレージへ書き出す。 */
  private flush(): void {
    if (this.env.preview) return;
    clearTimeout(this.readSaveTimer);
    this.readSaveTimer = undefined;
    this.persistSystem();
    if (this.read.dirty) this.storage.saveReadSet(this.read);
  }

  // ---- キーボード・ポインタ・ゲームパッド入力の振り分け ----

  /** ミュート切り替えキーの押下か判定する（他アクションに割り当て済みのキーやテキスト入力欄フォーカス時は除外）。 */
  private isMuteKey(e: KeyboardEvent): boolean {
    const target = e.target as HTMLElement | null;
    if (target?.isContentEditable || (target instanceof HTMLInputElement && target.type !== "range") || target instanceof HTMLTextAreaElement) return false;
    if (this.mode === "game" && !this.host.shortcuts) return false;
    // ゲーム本編中は同一キーが割り当てられた常駐ボタン等（[data-lm-key]）を優先する
    if (this.mode === "game" && !this.screen && !this.hidden && this.keyedControl(e.key)) return false;
    const keys = this.keyMap();
    if (!keys.mute.includes(e.key)) return false;
    return !UI_KEY_ACTIONS.some((a) => a !== "mute" && keys[a].includes(e.key));
  }

  /** ショートカットキー付きの操作要素（[data-lm-key]。std の @hud-button key= 等）のうち、表示中で該当キーに一致する要素を返す（無ければ null）。 */
  private keyedControl(key: string): HTMLElement | null {
    return [...this.host.stage.querySelectorAll<HTMLElement>(KEYED)].find((el) => keyMatches(el.dataset.lmKey, key) && shown(el)) ?? null;
  }

  /** ゲーム本編中に矢印キーやゲームパッドでフォーカスしている常駐ナビゲーション要素（[data-lm-play-nav] 配下）を返す（無ければ null）。 */
  private playFocused(): HTMLElement | null {
    const a = document.activeElement;
    return a instanceof HTMLElement && this.host.stage.contains(a) && a.closest(PLAY_NAV) ? a : null;
  }

  /** 各アクションの有効キー割り当てマップを返す（プレイヤー設定 → プロジェクトの ui.keys → 他アクションと競合しない既定キーの優先順）。 */
  private keyMap(): Record<UiKeyAction, readonly string[]> {
    return resolveKeys(this.env.project.ui, this.prefs.keys);
  }

  /** 数字キー（1〜9）で表示中の対応する選択肢を決定する（ui.input.numberKeys === false の場合は無効）。選択を実行したら true を返す。 */
  private chooseByNumber(key: string): boolean {
    if (!this.choosing || this.env.project.ui?.input?.numberKeys === false || !/^[1-9]$/.test(key)) return false;
    const options = [...this.host.stage.querySelectorAll<HTMLElement>(CHOICE_BUTTONS)].filter((b) => b.offsetParent !== null);
    const target = options[Number(key) - 1];
    if (!target) return false;
    target.click();
    return true;
  }

  /** ミュート状態を反転して設定を保存し、トーストで通知する。 */
  private toggleMute(): void {
    const muted = !this.prefs.mute;
    this.updateSettings({ mute: muted });
    toast(this.layer, muted ? TEXT.toast.muted : TEXT.toast.unmuted);
  }

  /** ゲームパッドからのクイックロード（十字キー左。誤操作による進行消失を防ぐため確認ダイアログを経由する）。 */
  private async padQuickLoad(): Promise<void> {
    const slot = this.storage.latestQuick(this.quickCount);
    if (!slot) return toast(this.layer, TEXT.toast.noQuickSave);
    if (await this.ask(TEXT.confirm.load(slotName(slot)), "load")) await this.act("quick-load");
  }

  /** 進行操作（Enter / Space / パッド A）。オート・スキップ中は解除のみ、ウィンドウ非表示中は再表示のみ行う。 */
  private pressAdvance(): void {
    if (this.hidden) {
      this.setHidden(false);
    } else if (this.auto || this.skip) {
      this.setAuto(false);
      this.setSkip(false);
    } else {
      this.host.advance();
    }
  }

  /** 最前面のモーダル画面内で Tab フォーカスを循環させる（フォーカストラップ。背面へフォーカスを逃がさない）。 */
  private trapTab(e: KeyboardEvent): void {
    // カスタム画面側が独自に Tab キーを処理済み（preventDefault 済み）の場合は委ねる
    if (e.defaultPrevented) return;
    const top = this.screens.at(-1)!.el;
    const items = focusables(top);
    const active = document.activeElement as HTMLElement | null;
    if (items.length === 0) {
      e.preventDefault();
      top.focus({ preventScroll: true });
      return;
    }
    // WebKit では既定の Tab 操作でボタン要素にフォーカスが移らずモーダル外へ抜けるため、手動で巡回させる
    e.preventDefault();
    const i = active ? items.indexOf(active) : -1;
    const next = i < 0 ? (e.shiftKey ? items.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + items.length) % items.length;
    items[next]!.focus();
  }

  /** Esc / 右クリック / パッド B により最前面の画面へ戻る操作を送る（キャンセル効果音 ui.sound.ui.cancel を再生）。 */
  private backScreen(): void {
    const top = this.screens.at(-1);
    if (!top) return;
    // allowMenu のゲーム内対話画面（調査画面・マップ等）のみが開いており、画面側が戻る操作を消費しなかった場合はシステムメニューを開く
    if (this.overScreen && top.back) {
      if (top.back()) playSound("cancel");
      else this.openMenu();
      return;
    }
    playSound("cancel");
    top.close();
  }

  /**
   * ゲーム内対話画面の表示中に有効なショートカット（メニュー、セーブ、ロード、バックログ、設定、スクリーンショット）を処理する。
   * テキスト進行系アクションや入力欄でのタイピングには反応しない。処理した場合は true を返す。
   */
  private screenShortcut(e: KeyboardEvent): boolean {
    if (e.altKey || e.metaKey || e.ctrlKey || e.repeat || !this.host.shortcuts) return false;
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable)) return false;
    const map = this.keyMap();
    const hit = OVER_SCREEN_KEYS.find(([action]) => map[action].includes(e.key));
    if (!hit) return false;
    e.preventDefault();
    void this.act(hit[1]);
    return true;
  }

  private bindInput(): void {
    const stage = this.host.stage;
    // キー入力はすべて DefaultSystem 側で一元処理する（DomHost の簡易キーハンドラは無効化する）
    this.host.keyboard = false;
    // インラインパネル（@text-input / @dialog）の表示中はパネル内のボタン操作を優先し、本編進行操作を無効にする
    const panel = () => stage.querySelector<HTMLElement>(".lm-panel");
    const playing = () => this.mode === "game" && !this.screen && !this.choosing && !panel();
    this.input = bindPlayerInput({
      stage,
      ignore: (target) => this.layer.contains(target),
      ...(this.env.project.ui?.menuBar?.touchButton === false ? {} : { touchMenu: { parent: this.layer, label: TEXT.menu.heading } }),
      // 横長プロジェクトを縦持ちした際の回転案内。画面に収まらない小画面ではオーバーレイ表示して一時停止し、収まる画面では「このまま遊ぶ」付きの通知のみ出す
      ...(this.env.project.screen.width > this.env.project.screen.height ? { rotateHint: { enabled: () => this.env.project.ui?.screen?.portraitReader !== true, text: TEXT.rotate, keep: TEXT.rotateKeep, onCover: (covering: boolean) => this.setPaused("rotate", covering) } } : {}),
      // 左右スワイプによるロールバック／ロールフォワード（ui.input.swipeSide === "none" の場合は無効）
      swipeSide: () => this.env.project.ui?.input?.swipeSide !== "none",
      // 非標準マッピングのゲームパッド接続時はボタン配置が異なる可能性があるため、設定画面で変更できる旨をトースト通知する
      onNonstandardPad: () => toast(this.layer, TEXT.toast.padNotStandard, 5000),
      controls: {
        playing,
        key: (e) => this.screenKey?.(e) ?? false,
        choosing: () => this.mode === "game" && this.choosing && !this.screen,
        navRoot: () => (this.screen ? this.screens.at(-1)!.el : (panel() ?? (this.mode === "title" && this.titleEl ? this.titleEl : this.choosing ? (stage.querySelector<HTMLElement>(".choice-inline") ?? stage.querySelector<HTMLElement>(".choices")) : null))),
        // ゲームアクションに割り当てられている矢印キーは、常駐ボタンのフォーカス移動には使用しない
        reserved: (key) => {
          const map = this.keyMap();
          return UI_KEY_ACTIONS.some((a) => map[a].includes(key));
        },
        screen: () => this.screen,
        // allowMenu 画面またはインラインパネルの表示中かどうか（パッドの START / Y / SELECT でメニュー・バックログ・設定を開ける状態）
        overScreen: () => (this.overScreen || (this.mode === "game" && this.screen === null && this.panelShown)) && !this.hidden,
        hidden: () => this.hidden,
        advance: () => this.mode === "game" && this.pressAdvance(),
        back: () => {
          if (!this.screen) return false;
          this.backScreen();
          return true;
        },
        menu: () => this.openMenu(),
        backlog: () => this.openBacklog(),
        setHidden: (hidden) => this.setHidden(hidden),
        config: () => this.openConfig(),
        rollback: () => void this.act("rollback"),
        rollforward: () => void this.act("rollforward"),
        mute: () => this.toggleMute(),
        auto: () => void this.act("auto"),
        skip: () => void this.act("skip"),
        quickSave: () => void this.act("quick-save"),
        quickLoad: () => void this.padQuickLoad(),
        skipHeld: (held) => {
          // 押下中のみスキップ（キーボードの Ctrl キー押下と同様）
          if (!this.host.shortcuts) return;
          this.ctrlHeld = held;
          this.updateSkipping();
        },
      },
    });
    this.sync();

    // DomHost のテキスト送り用ステージ click リスナーより先に評価する（キャプチャフェーズ）
    stage.addEventListener(
      "click",
      (e) => {
        if (this.mode !== "game" || this.screen || this.layer.contains(e.target as Node)) return;
        // ボタンや入力欄などの対話要素（@dialog の OK、選択肢、常駐ボタン、カスタム画面内要素）へのクリックは遮断しない
        // （ここで止めてしまうとオート解除だけが起きてクリック自体が無効になり、2回押す必要が生じるため）
        if (e.target instanceof Element && e.target.closest(CONTROL_SELECTOR)) return;
        if (this.hidden) {
          e.stopImmediatePropagation();
          this.setHidden(false);
        } else if (this.auto || this.skip) {
          e.stopImmediatePropagation();
          this.setAuto(false);
          this.setSkip(false);
        }
      },
      true,
    );

    stage.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.screen) this.backScreen();
      else if (this.mode !== "game") return;
      else if (this.hidden) this.setHidden(false);
      // rightClick 設定が "hide" の場合、右クリックでメッセージウィンドウを非表示にする（選択肢表示中は除く）
      else if ((this.prefs.rightClick || this.env.project.ui?.input?.rightClick) === "hide") {
        if (!this.choosing) this.setHidden(true);
      } else this.openMenu();
    });

    // ミドルクリック（ホイール押し込み）でメッセージウィンドウの表示・非表示を切り替える（ui.input.middleClick === "none" なら無効）。ブラウザの自動スクロール抑止のため mousedown も preventDefault する。
    // ステージ外側の余白領域でのミドルクリックも同様に扱う（WebKit ではターゲットが document になる場合があるため）
    const middle = (e: MouseEvent) => e.button === 1 && this.mode === "game" && !this.screen && this.env.project.ui?.input?.middleClick !== "none" && !this.layer.contains(e.target as Node);
    window.addEventListener("mousedown", (e) => {
      if (middle(e)) e.preventDefault();
    });
    window.addEventListener("auxclick", (e) => {
      if (!middle(e)) return;
      e.preventDefault();
      if (this.hidden) this.setHidden(false);
      else if (!this.choosing) this.setHidden(true);
    });

    let wheelAt = 0;
    stage.addEventListener(
      "wheel",
      (e) => {
        if (this.mode !== "game" || this.screen) return;
        // スクロール可能なメッセージ枠（ui.message.scroll）上で未スクロール領域が残っている間は、枠内のスクロールを優先する
        const text = (e.target as Element | null)?.closest?.(".message.scroll .text");
        if (text && (e.deltaY < 0 ? text.scrollTop > 0 : text.scrollTop + text.clientHeight < text.scrollHeight - 1)) return;
        const now = performance.now();
        if (now - wheelAt < WHEEL_INTERVAL) return;
        wheelAt = now;
        if (this.hidden) this.setHidden(false);
        // ホイール上: バックログ表示またはロールバック（ui.input.wheelUp）。ホイール下: ロールバック中ならロールフォワード、通常時はテキスト送り
        else if (e.deltaY < 0) {
          if (this.env.project.ui?.input?.wheelUp === "rollback") void this.rollback();
          else this.openBacklog();
        } else if (e.deltaY > 0 && this.future.length > 0 && this.rollbackOn) void this.rollforward();
        else if (e.deltaY > 0 && !this.choosing && !this.auto && !this.skip) this.host.advance();
      },
      { passive: true },
    );

    window.addEventListener("keydown", (e) => {
      // 開いているカスタム画面のキーハンドラへ優先的に渡す（ExtraScreenApi.onKey。矢印キーは input.ts 側で先に処理済み）
      if (!(e.key in NAV_ARROWS) && this.screenKey?.(e)) {
        e.preventDefault();
        return;
      }
      // Alt+Enter でフルスクリーンを切り替える（デスクトップ版は Electron メインプロセス側で処理されるため除外）
      if (e.key === "Enter" && e.altKey && !e.repeat && fullscreen.supported() && !window.liminaliaDesktop) {
        e.preventDefault();
        this.prefs = { ...this.prefs, fullscreen: !this.fullscreenNow };
        this.storeSettings(this.prefs);
        this.applySettings();
        return;
      }
      if (e.key === "Control") {
        if (!this.host.shortcuts) return;
        this.ctrlHeld = true;
        this.updateSkipping();
        return;
      }
      // Ctrl+C / Cmd+C: テキスト選択中や入力欄ではブラウザ標準のコピーに任せ、未選択のゲーム本編中なら現在ページの本文をコピーする
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "c" || e.key === "C")) {
        const selected = window.getSelection?.()?.toString() ?? "";
        const target = e.target as HTMLElement | null;
        const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable;
        if (!selected && !typing && this.mode === "game" && !this.screen) {
          e.preventDefault();
          void this.copyPage();
        }
        return;
      }
      // ミュート切り替えキー（タイトル画面やモーダル画面表示中も有効。入力欄フォーカス時および他アクションと競合するキーは除外）
      if (!e.repeat && !e.altKey && !e.metaKey && !e.ctrlKey && this.isMuteKey(e)) {
        e.preventDefault();
        this.toggleMute();
        return;
      }
      if (this.screen) {
        if (e.key === "Escape") {
          e.preventDefault();
          this.backScreen();
        } else if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) this.trapTab(e);
        // allowMenu のゲーム内対話画面（調査画面・マップ等）の表示中も、メニュー・セーブ・ロード・バックログ・設定のショートカットを有効にする
        else if (this.overScreen) this.screenShortcut(e);
        return;
      }
      if (this.mode !== "game" || e.altKey || e.metaKey || e.ctrlKey) return;
      // インラインパネル（@text-input / @dialog）の表示中もテキスト送り・オート等は無効化する。
      // パネル外クリックでフォーカスが外れていても、Esc キーでパネルのキャンセル（無ければメニュー表示）を実行する
      if (panel()) {
        if (e.key === "Escape" && !e.altKey && !e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          runBackHandler();
          return;
        }
        this.screenShortcut(e);
        return;
      }
      // キー割り当ては liminalia.json の ui.keys（未指定アクションは既定値）をベースに、
      // プレイヤー自身のキーコンフィグ設定（設定画面の「操作」）で上書き解決する
      const map = this.keyMap();
      const is = (action: UiKeyAction) => map[action].includes(e.key);
      const advanceKey = is("advance");
      if (this.hidden) {
        if (advanceKey || is("menu") || is("hide")) {
          e.preventDefault();
          this.setHidden(false);
        }
        return;
      }
      // ショートカットキー付きの常駐要素（std の @hud-button key= 等、[data-lm-key]）をシステム標準アクションより優先して発火させる
      const keyed = this.keyedControl(e.key);
      if (keyed && this.host.shortcuts) {
        e.preventDefault();
        if (!e.repeat) keyed.click();
        return;
      }
      // 矢印キーやゲームパッドでフォーカス中の常駐ナビゲーション要素（[data-lm-play-nav]）があれば、決定キーでクリックし Esc でフォーカスを外す
      const picked = this.playFocused();
      if (picked && (advanceKey || e.key === "Escape")) {
        e.preventDefault();
        if (e.key === "Escape") picked.blur();
        else if (!e.repeat) picked.click();
        return;
      }
      if (advanceKey) {
        // 選択肢表示中はフォーカス中の選択肢ボタン本来の Enter / Space 押下動作に任せる
        if (this.choosing) return;
        // メニューバー上のボタンにフォーカスが残っていても、決定キーではボタンを押さずテキスト送りを実行する
        e.preventDefault();
        this.pressAdvance();
        return;
      }
      if (e.repeat || !this.host.shortcuts) return;
      // 選択肢表示中: 他アクションに割り当てられていない数字キー（1〜9）で該当番号を選択する。Tab キーは選択肢間のフォーカス移動に委ねる
      if (this.choosing) {
        if (e.key === "Tab") return;
        if (!UI_KEY_ACTIONS.some((a) => is(a)) && this.chooseByNumber(e.key)) {
          e.preventDefault();
          return;
        }
      }
      const actions: [UiKeyAction, () => void][] = [
        ["menu", () => this.openMenu()],
        ["quickSave", () => void this.act("quick-save")],
        ["quickLoad", () => void this.act("quick-load")],
        ["backlog", () => this.openBacklog()],
        ["hide", () => void this.act("hide")],
        ["auto", () => void this.act("auto")],
        ["skip", () => void this.act("skip")],
        ["save", () => void this.act("save")],
        ["load", () => void this.act("load")],
        ["config", () => void this.act("config")],
        ["rollback", () => void this.act("rollback")],
        ["rollforward", () => void this.act("rollforward")],
        ["prevChoice", () => void this.act("prev-choice")],
        ["nextUnread", () => void this.act("next-unread")],
        ["screenshot", () => void this.act("screenshot")],
        ["nextChoice", () => void this.act("next-choice")],
        ["replayVoice", () => void this.act("replay-voice")],
        ["copyText", () => void this.copyPage()],
      ];
      const hit = actions.find(([action]) => is(action));
      if (hit) {
        e.preventDefault();
        hit[1]();
      }
    });
    const releaseCtrl = () => {
      if (!this.ctrlHeld) return;
      this.ctrlHeld = false;
      this.updateSkipping();
    };
    window.addEventListener("keyup", (e) => {
      if (e.key === "Control") releaseCtrl();
    });
    window.addEventListener("blur", releaseCtrl);
  }
}
