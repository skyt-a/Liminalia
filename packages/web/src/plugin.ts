import type { ChapterInfo, CommandDefaults, UiHelpPage, Diagnostic, ExtraAchievement, ExtraCg, ExtraChapter, ExtraConfig, ExtraGlossary, ExtraMovie, ExtraMusic, ExtraReplay, Flow, FlowScene, ItemsConfig, TranslationFile, UiConfig, VoiceLock } from "@liminalia/lang";
import { PLUGIN_API_VERSION } from "@liminalia/lang";

export { PLUGIN_API_VERSION };
import type { AudioPlayer } from "./audio.ts";
import type { ChoiceLook, CommandImpl, RunResult, Runtime, SaveData, Value, VoiceCue } from "@liminalia/runtime";
import type { LogPart } from "./system/backlog.ts";
import type { Completion, CompletionCount } from "./system/extra.ts";

export type { Completion, CompletionCount };
import type { Settings, SettingsPatch } from "./system/settings.ts";
import type { DesktopUpdate } from "./system/update.ts";
import type { StoreBridge, StoreProducts } from "./store.ts";
import type { DomHost, Extensions, RenderContext, TextTheme } from "./dom-host.ts";
import type { ToastApi } from "./notices.ts";

/**
 * Web プレイヤー側のプラグイン定義。プロジェクト設定の `plugins` に指定したパッケージの `"./web"` エントリが default export する。
 * シナリオコマンド実装側（`"./commands"`、`@liminalia/sdk` の `CommandPlugin`）と対で使用する。
 */
export interface WebPlugin {
  name: string;
  /**
   * プラグインが対象とするプラグイン API バージョン（`PLUGIN_API_VERSION`）。エンジン側より新しい場合はブラウザの開発者コンソールに警告を出す
   * （コマンド側の `CommandPlugin.apiVersion` は `lim check` で検証する）。未指定時はチェックしない。
   */
  apiVersion?: number;
  /** カスタムコマンドの描画ハンドラ、ロード時の状態復元（restorer）、テキスト表示テーマの拡張。 */
  extensions?: Partial<Extensions>;
  /** システム画面全体（タイトル、セーブ／ロード、設定など）を丸ごと差し替えるファクトリ。複数指定時は後勝ち。 */
  system?: SystemFactory;
  /**
   * タイトル画面のみを差し替えるファクトリ（他のシステム画面は標準実装を維持）。複数指定時は後勝ち。
   * 標準システム画面を使用している場合のみ有効（`system` で全体を差し替えた場合はそちらでタイトルも管理する）。
   */
  title?: TitleFactory;
  /** レンダラ初期化直後に 1 度だけ呼ばれるフック（Web フォントの読み込みなど）。 */
  setup?(host: DomHost): void | Promise<void>;
  /**
   * 起動時のスプラッシュ演出（ロゴや注意書きなど）。「クリックで開始」の後、タイトル画面を表示する前に 1 度だけ実行し、完了時に解決する。
   * 標準システム画面を使用している場合のみ有効。複数指定時は後勝ち。
   */
  splash?(ctx: RenderContext): Promise<void>;
  /** シナリオ終了後にタイトル画面へ戻るたび、タイトル表示前に実行する演出フック（完了時に解決する Promise）。 */
  endSplash?(ctx: RenderContext): Promise<void>;
  /**
   * システム画面の初期化直後に 1 度だけ呼ばれるフック。
   * カスタム UI ボタンから標準アクション（`system.perform("auto")` 等）を呼び出すために `system` 参照を保持する用途などに使う。
   */
  ready?(api: { host: DomHost; system: SystemController }): void | Promise<void>;
  /**
   * 標準システム画面（設定、セーブ／ロード、バックログ等）の DOM 構築のみを個別に差し替える定義。
   * 開閉制御、背面入力のブロック、重なり順管理はシステム側が担当し、内部要素の生成と API 呼び出しのみを実装できる（CSS のみの調整なら不要）。
   * 複数プラグインが同じ画面を指定した場合は後勝ち。
   */
  screens?: StandardScreens;
  /**
   * テーマプリセット別の画面・演出定義。`ui.system.preset` が該当キーと一致するときのみ、`title`, `splash`, `screens`, `texts`, `transitions` および
   * `extensions.text` に上書き適用される（別テーマへ切り替えると標準画面へ戻る）。CSS を `rootClass` 配下に限定すればテーマ切り替え時に自動で外れる。
   */
  themes?: Readonly<Record<string, PluginTheme>>;
  /**
   * セーブ実行のたびに呼ばれ、スロット一覧に表示するプロジェクト固有のメタデータ（章名や作中日付など）を返す。
   * 標準のセーブ画面からの保存時にも付与され、複数プラグインの戻り値はマージされる。
   */
  slotMeta?(api: { runtime: Runtime; host: DomHost }): Record<string, Value> | undefined;
  /**
   * セーブ一覧に表示する章名を決定するフック（セーブ実行のたびに呼ばれる）。`label` は現在位置のファイル名とラベル。
   * 文字列を返せば採用し（`""` なら非表示）、`null` / `undefined` なら標準の決定順（`liminalia.json` の `ui.chapterNames` → おまけ章定義 → ファイル名）にフォールバックする。複数指定時は後勝ち。
   */
  slotChapter?(api: { runtime: Runtime; host: DomHost; label: { file: string; label: string | null } | null }): string | null | undefined;
  /**
   * 標準システム画面の UI 文言を上書きするマップ（`"confirm.title"` のようなドット区切りキー → 文字列。キー体系は `system/strings.ts` の `TEXT` に準拠）。
   * 多言語翻訳ファイル（`lang/<言語>.json` の `ui`）より後に適用され、複数プラグインで重複した場合は後勝ち。
   */
  texts?: Readonly<Record<string, string>>;
  /**
   * 画面遷移時のトランジション演出。`load` はロード実行時（スロット、バックログ、前の選択肢、章ジャンプ、フローチャート）に現在のプレイ破棄前に `cover` の完了を待ち、
   * 画面再構築後に `reveal` を呼ぶ（完了は待たない）。`screen` はシステム画面の開閉直後に呼ばれる（完了は待たない。画面より前面に描画する場合は `ctx.systemLayer` に配置する）。
   * 標準システム画面でのみ有効で、項目ごとに後勝ち。
   */
  transitions?: Transitions;
}

/** 画面遷移時のトランジション定義（`WebPlugin.transitions`）。 */
export interface Transitions {
  load?: Curtain;
  screen?(ctx: RenderContext, info: { name: string; open: boolean }): void | Promise<void>;
}

/** ロード時のトランジション演出。`cover` は画面を覆い終えたら解決し、`reveal` は開放アニメーションを開始する（完了は待たない）。`from` は `SystemEvent` の `load-start` と同じ。 */
export interface Curtain {
  cover(ctx: RenderContext, info: { from: LoadFrom }): void | Promise<void>;
  reveal(ctx: RenderContext, info: { from: LoadFrom }): void | Promise<void>;
}

/** ロード処理の起動元種別（`SystemEvent` の `load-start` / `load-end` の `from`）。 */
export type LoadFrom = "slot" | "backlog" | "choice" | "flowchart" | "chapter";

/** プラグインが提供するテーマプリセット別の画面・演出定義（`WebPlugin.themes`）。 */
export type PluginTheme = Pick<WebPlugin, "title" | "splash" | "screens" | "texts" | "transitions"> & {
  /** テキスト表示テーマ（`extensions.text` と同形式）。 */
  text?: TextTheme;
  /** このテーマが有効な間、ステージ要素に付与する CSS クラス名。 */
  rootClass?: string;
};

/** `ui.system.preset` に一致するテーマ定義があればプラグイン設定へマージして返す。一致しなければ元のプラグインをそのまま返す。 */
export function withActiveTheme(plugin: WebPlugin, preset: string | undefined): WebPlugin {
  const theme = preset === undefined ? undefined : plugin.themes?.[preset];
  if (!theme) return plugin;
  const { text, rootClass: _rootClass, ...parts } = theme;
  return {
    ...plugin,
    ...parts,
    ...(theme.screens ? { screens: { ...plugin.screens, ...theme.screens } } : {}),
    ...(theme.texts ? { texts: { ...plugin.texts, ...theme.texts } } : {}),
    ...(text ? { extensions: { ...plugin.extensions, text } } : {}),
  };
}

/** 指定テーマが有効な間にステージ要素へ付与する CSS クラス名一覧を返す。 */
export function themeRootClasses(plugins: readonly WebPlugin[], preset: string | undefined): string[] {
  if (preset === undefined) return [];
  return plugins.flatMap((p) => p.themes?.[preset]?.rootClass ?? []);
}

/**
 * `system.defineScreen` で登録したカスタム画面をアクション文字列として指定する形式（例: `"screen:demo.map"`）。
 * クイックメニュー（`ui.menuBar.items`）、`SystemController.perform`、`RenderContext.system.perform` で使用できる。
 */
export type ScreenAction = `screen:${string}`;

/** アクション文字列がカスタム画面の起動指定（`"screen:<名前>"`）であれば画面名を返し、それ以外は `null` を返す。 */
export function screenActionName(action: string): string | null {
  return action.startsWith("screen:") && action.length > "screen:".length ? action.slice("screen:".length) : null;
}

/**
 * プレイ中の標準システムアクション一覧（メニューバーやポーズメニューのボタンに対応）。`SystemController.perform` で実行する。
 * `title` と `exit` は確認ダイアログを経て実行される。`check-update` はデスクトップ版で `build.update` 設定がある場合のみメニューに表示される。
 * `fullscreen` は全画面とウィンドウ表示を切り替える（標準メニューには並ばず、`ui.menuBar.items` または `perform` から利用する）。
 */
export const SYSTEM_ACTIONS = ["quick-save", "quick-load", "save", "load", "auto", "skip", "rollback", "rollforward", "prev-choice", "next-choice", "next-unread", "backlog", "replay-voice", "items", "config", "help", "flowchart", "screenshot", "hide", "menu", "title", "exit", "check-update", "fullscreen"] as const;
export type SystemAction = (typeof SYSTEM_ACTIONS)[number];

export interface ScreenOptions<S extends Value = Value> {
  /** `system.screen` に公開する画面名（デフォルトは `key` または `"custom"`）。 */
  name?: string;
  /** 画面を開いている間、後続のシナリオコマンドの実行を一時停止するか（デフォルト `true`）。 */
  pauseScenario?: boolean;
  /** 右クリック、Esc、ゲームパッドの B ボタンで画面を閉じるか（閉じたときの結果は `null`。デフォルト `false`）。 */
  closeOnBack?: boolean;
  /**
   * プレイヤー操作を待つインゲーム画面（調査パート、マップ、図鑑など）として扱うか。
   * `true` の場合、画面を開いたままメニュー、セーブ、ロード、バックログ、設定画面を開き（ショートカットキー、モバイルのメニューボタン、パッドの START を含む）、閉じるとこの画面へ戻れる。
   * 右クリック / Esc / パッド B は、この画面の戻る処理（`onBack` や `closeOnBack`）が消費しなければメニューを開く。デフォルトは `false`（タイトルやメニューから開くおまけ画面など）。
   * シナリオコマンドから開いて結果を待つ画面の場合、セーブ位置はそのコマンドに記録され、ロード時に同じコマンドが再実行される。
   */
  allowMenu?: boolean;
  /** 画面状態をセーブデータに保存する際の識別キー（衝突を避けるため `"demo.map"` のようにプラグイン名プレフィックスを付ける）。 */
  key?: string;
  /** 初期状態（`key` 指定時にセーブデータへ保存済みの状態があればそちらが優先される）。 */
  state?: S;
}

/** `defineScreen` 用の画面定義オプション（`openScreen` のオプションにメニュー表示設定を追加したもの）。 */
export type DefineScreenOptions<S extends Value = Value> = Omit<ScreenOptions<S>, "key" | "state"> & {
  /** メニューやクイックメニューに表示するラベル（`{ ja, en }` のような言語別マップも指定可。省略時は画面名）。 */
  label?: string | Readonly<Record<string, string>>;
  /** 右クリック / Esc で開くポーズメニューに項目を追加するか（「タイトルへ」の前に配置）。 */
  menu?: boolean;
  /**
   * おまけ画面のタブバーにもこの画面を開くボタンを追加するか。関数の場合は `true` を返したときのみ表示する（解放条件付きの表示など）。
   * 有効な場合、他の要素が未解放でもタイトル画面に「おまけ」が表示される。おまけ画面経由で開いた場合は非プレイ状態（`system.runtime` が `null`）となる。
   */
  extra?: boolean | (() => boolean);
  /** 初期状態（セーブデータに状態が保存されていない場合に使用）。 */
  state?: S;
};

/**
 * 描画レイヤー（コマンド描画、restorer、カスタム画面）からシステム機能へアクセスするインターフェース（`RenderContext.system`）。
 * システム画面の初期化後に設定される（`setup` 実行中は `null`）。`system` でシステム全体を独自実装した場合は、そのコントローラが対応する機能のみ動作する。
 */
export interface RenderSystem {
  /** システムコントローラ本体（`ready` フックに渡される `system` と同一）。 */
  readonly controller: SystemController;
  /** 現在のシステム状態（オート、スキップ、開いている画面、選択肢表示中かなど）。非対応のカスタムシステム画面では `null`。 */
  readonly status: SystemStatus | null;
  /** システム状態が変化したときに呼ばれるリスナーを登録する。戻り値は解除関数。 */
  onStatusChange(listener: (status: SystemStatus) => void): () => void;
  /** 現在選択されている UI テーマプリセット名（`liminalia.json` の `ui.system.preset`。標準テーマ時は `null`）。 */
  readonly theme: string | null;
  /** 標準アクション（`SYSTEM_ACTIONS`）の実行、またはカスタム画面（`"screen:<名前>"`）を開く。 */
  perform(action: SystemAction | ScreenAction): Promise<void>;
  /** 登録名を指定して画面（標準画面または `defineScreen` で登録したカスタム画面）を開き、閉じるまで待機する。開けなければ `false`。 */
  openScreen(name: string): Promise<boolean>;
  /** カスタム画面を開く（`SystemController.openScreen` と同じ）。 */
  openScreen<T = unknown, S extends Value = Value>(content: ScreenContent<T, S>, options?: ScreenOptions<S>): ScreenHandle<T, S>;
  /** カスタム画面のビルダーを名前付きで登録する（`SystemController.defineScreen` と同じ）。 */
  defineScreen<T = unknown, S extends Value = Value>(key: string, build: ScreenContent<T, S>, options?: DefineScreenOptions<S>): void;
  /** 全セーブデータ共通のシステム変数（`system.*`）。読み書き可能で、変更を即座に永続化する場合は `saveSystemVariables` を呼ぶ。 */
  readonly systemVariables: Record<string, Value>;
  saveSystemVariables(): void;
  /**
   * 現在表示中のページから指定シーン（`#ラベル` または `ファイル#ラベル`）をサブルーチン呼び出しする（常駐ボタンの `call=` 相当）。
   * 呼び出し先が `@return` または次ラベルで終了すると元のページ（選択肢表示中なら選択肢）を再表示する。
   * クリック待ちまたは選択肢表示中のみ実行でき、実行した場合は `true`、非対応システムでは `false` を返す。
   */
  callScene(target: string): Promise<boolean>;
  /**
   * メッセージ枠外に表示したテキスト（章タイトル演出など）をスクリーンリーダーおよび TTS 読み上げ（プレイヤーが有効にしている場合のみ）へ即時通知する。
   * スキップ中は何もしない。非対応システムでは何もしない。
   */
  announce(text: string): void;
  /**
   * はい／いいえの確認ダイアログを表示する（`screens.confirm` で差し替えていればその UI を使用）。`kind` は `ConfirmScreenApi.kind` に渡される。
   * プレイヤーが設定で該当確認を省略している場合や非対応システムではダイアログを出さず `true` を返す。
   */
  ask(message: string, kind?: string): Promise<boolean>;
}

/** `SystemController` を描画側公開用の `RenderSystem` ラッパーに変換する（プレイヤーが `DomHost.system` に設定する）。 */
export function renderSystem(controller: SystemController): RenderSystem {
  function openScreen(name: string): Promise<boolean>;
  function openScreen<T = unknown, S extends Value = Value>(content: ScreenContent<T, S>, options?: ScreenOptions<S>): ScreenHandle<T, S>;
  function openScreen<T = unknown, S extends Value = Value>(content: string | ScreenContent<T, S>, options?: ScreenOptions<S>): Promise<boolean> | ScreenHandle<T, S> {
    if (typeof content === "string") return controller.openScreenByName ? controller.openScreenByName(content) : Promise.resolve(false);
    if (!controller.openScreen) throw new Error("このシステム画面は作品の画面を開けません（openScreen がありません）");
    return controller.openScreen(content, options);
  }
  return {
    controller,
    get status() {
      return controller.status ?? null;
    },
    onStatusChange: (listener) => controller.onStatusChange?.(listener) ?? (() => undefined),
    get theme() {
      return controller.theme ?? null;
    },
    perform: async (action) => {
      const name = screenActionName(action);
      if (name !== null) {
        if (!controller.perform && controller.openScreenByName) await controller.openScreenByName(name);
        else await controller.perform?.(action);
        return;
      }
      await controller.perform?.(action);
    },
    openScreen,
    defineScreen: (key, build, options) => controller.defineScreen?.(key, build, options),
    get systemVariables() {
      return controller.systemVariables ?? {};
    },
    saveSystemVariables: () => controller.persist?.(),
    callScene: (target) => controller.callScene?.(target) ?? Promise.resolve(false),
    announce: (text) => controller.announce?.(text),
    ask: (message, kind) => controller.ask?.(message, kind) ?? Promise.resolve(true),
  };
}

/**
 * すべての画面 API に共通するライフサイクル機能（`WebPlugin.screens` の各 API およびカスタム画面の `ScreenHandle` が継承）。
 * クローズ通知と退場アニメーションを提供する。
 */
export interface ScreenLifecycle {
  /** 画面が閉じたときに呼ばれるリスナーを登録する（閉じるボタン、Esc、右クリック、ロードやタイトル遷移による一括破棄を含む）。戻り値は解除関数。 */
  onClose(listener: () => void): () => void;
  /**
   * 退場アニメーション用フック。画面構築関数内で `api.leave = (el) => el.animate([...], 200).finished` のように設定すると、
   * クローズ時にルート要素を渡して呼び出し、完了後に DOM から除去する（アニメーション中は操作無効、最大 2 秒でタイムアウト）。
   * スキップ中やロード・タイトル遷移による一括破棄時は待機せず即座に除去する。
   */
  leave?: (el: HTMLElement) => Promise<void> | void;
}

export interface ScreenHandle<T = unknown, S extends Value = Value> extends ScreenLifecycle {
  /** カスタム画面のルートコンテナ要素（ステージ全体を覆い、`content` はこの内部に配置される）。 */
  readonly el: HTMLElement;
  /** 画面が閉じたときに解決する結果 Promise（`close(value)` の引数。戻る操作や破棄時は `null`）。 */
  readonly result: Promise<T | null>;
  readonly state: S;
  /** 画面状態を更新する（`key` が指定されていればセーブデータにも保存される）。 */
  setState(state: S): void;
  close(value?: T): void;
  /**
   * 戻る操作（Esc、右クリック、ゲームパッド B）のハンドラを登録する。`true` を返すと画面を閉じない（拡大表示中の画像だけを閉じる場合など）。
   * `false` を返した場合は `closeOnBack: true` のときのみ画面を閉じる。
   */
  onBack(handler: () => boolean): void;
}

export type ScreenContent<T = unknown, S extends Value = Value> = HTMLElement | ((handle: ScreenHandle<T, S>) => HTMLElement);

/** 標準システム画面の UI 要素を個別に差し替えるファクトリ群（`WebPlugin.screens`）。返された要素は標準画面と同じレイヤー枠に配置される。 */
export interface StandardScreens {
  config?(api: ConfigScreenApi): HTMLElement;
  saveload?(api: SaveLoadScreenApi): HTMLElement;
  backlog?(api: BacklogScreenApi): HTMLElement;
  /**
   * ゲーム中のクイックメニューバー（メッセージ枠付近の操作ボタン列）。初回に 1 度だけ生成され、`status.menuBar` が `true` の場面でのみ表示される。
   * オート・スキップ等のアクティブ表示は `api.onStatusChange` を購読して同期する。
   */
  menuBar?(api: MenuBarApi): HTMLElement;
  /** 右クリック、Esc、ゲームパッド START で開くポーズメニュー（開くたびに生成）。 */
  menu?(api: MenuScreenApi): HTMLElement;
  /** はい／いいえの確認ダイアログ（タイトルへ戻る、前の選択肢へ戻る、セーブ上書きなど。開くたびに生成）。 */
  confirm?(api: ConfirmScreenApi): HTMLElement;
  /**
   * エンディング表示画面（`@title-screen ending=` でプレイ終了後、タイトル画面へ戻る前に表示。開くたびに生成）。
   * `api.close()`（または Esc / 右クリック）でタイトルへ進み、オート中は一定時間表示後に自動遷移する。
   */
  ending?(api: EndingScreenApi): HTMLElement;
  /** おまけ画面（CG、回想、音楽、実績など。開くたびに生成）。表示内容は `liminalia.json` の `extra` と解放状態から決まる。 */
  extra?(api: ExtraScreenApi): HTMLElement;
  /** フローチャート・エンディング一覧画面（`liminalia.json` の `extra.flowchart`。開くたびに生成）。 */
  flowchart?(api: FlowchartScreenApi): HTMLElement;
  /**
   * オート／スキップ状態インジケータ（初回に 1 度だけ生成）。オートまたはスキップ中のみ表示され（それ以外は `hidden`）、`data-state` に `auto` / `skip` が設定される。
   * 表示位置は `liminalia.json` の `ui.indicator`（`lm-indicator-at-<位置>` クラス）に従う。ラベル文字列を動的に変える場合は `api.onStatusChange` を使う。
   */
  indicator?(api: IndicatorApi): HTMLElement;
  /**
   * アーカイブ／図鑑画面（`@archive`、メニュー、おまけから起動。`data/archive.json` があるプロジェクトのみ有効。開くたびに生成）。
   * 解放条件と既読記録の判定は `@liminalia/std` が行い、解放済みエントリ・セクション・相関図リンク・未読フラグおよび表示形式（`list` / `timeline` / `relations` / `map`）が `api` に渡される。
   */
  archive?(api: ArchiveScreenApi): HTMLElement;
  /**
   * トースト通知（`@notify` / `RenderContext.notify`）1 件分の要素を生成する（通知のたびに生成）。
   * スタック配置、表示上限、同一文言の集約、表示時間はシステム側が管理し、要素に `lm-notice`, `lm-notice--<種類>`, `data-kind`, `data-lm-state`（`enter` / `in` / `out`）, `data-lm-count` を付与する。
   * アニメーションは `data-lm-state` に合わせて CSS で定義する。
   */
  toast?(api: ToastApi): HTMLElement;
  /**
   * 選択肢 UI（`@choice` や選択肢ブロック。表示のたびに生成）。返された要素を `.choices` レイヤーに配置し、標準ボタンの生成を省略する。
   * 選択確定は `api.choose(index)` を呼ぶ。制限時間バー（`.choice-timer`）、数字キー選択（有効な `button` 要素を上から順に対応づけ）、録画フック通知、チャット画面連携はシステム側が処理する。
   * `ui.choice.position` は適用されないため、配置はカスタム要素側の CSS で指定する。
   */
  choice?(api: ChoiceScreenApi): HTMLElement;
  /**
   * 話者名表示欄（メッセージ枠内 `.name` の中身。初回に 1 度だけ生成）。返された要素を `.name` に配置し（`.name` に `lm-name-custom` が付与され標準の背景・枠線・余白が外れる）、
   * 話者が変わるたび `api.onChange` リスナーを呼ぶ。話者なし（地の文）のページでは `.name` に `is-empty` が付いて非表示になる。座標は `ui.name` の `x` / `y` に従い、NVL・チャット画面では使用されない。
   */
  name?(api: NameScreenApi): HTMLElement;
  /**
   * インゲームの確認・テキスト入力ダイアログ（`@dialog` / `@text-input`。表示のたびに生成）。返された要素を `.lm-panel` コンテナ内に配置する。
   * `api.ok(入力文字列)` で確定、`api.cancel()` でキャンセルする。戻る操作（Esc / 右クリック / パッド B）は `cancel`（`alert` のみ `ok`）として扱われ、
   * 本文送りへのキー伝播抑止、録画フック通知、ロード時の破棄はシステム側が担当する。
   */
  dialog?(api: DialogScreenApi): HTMLElement;
  /** 操作説明画面（メニューの「操作説明」および `@open-screen help`。開くたびに生成）。キーバインド一覧は現在の割り当て設定から自動生成される。 */
  help?(api: HelpScreenApi): HTMLElement;
  /** 持ち物画面（メニューの「持ち物」、`@open-screen items`、`@item-select` での選択時に表示。開くたびに生成）。 */
  items?(api: ItemsScreenApi): HTMLElement;
}

/** 操作説明画面のビルダーに渡される API（`StandardScreens.help`）。 */
export interface HelpScreenApi extends ScreenLifecycle {
  /** 操作一覧の行データ（操作名とキーボード、マウス／タッチ、ゲームパッドの割り当て表記。未割り当ては `""`）。 */
  rows: readonly { label: string; keyboard: string; touch: string; pad: string }[];
  /** プロジェクト固有の追加ヘルプページ（`liminalia.json` の `ui.help.pages`）。 */
  pages: readonly UiHelpPage[];
  asset(kind: "images", path: string): string;
  close(): void;
}

/** 持ち物画面のビルダーに渡される API（`StandardScreens.items`）。 */
export interface ItemsScreenApi extends ScreenLifecycle {
  /** アイテム定義マップ（`liminalia.json` の `items`）。 */
  items: ItemsConfig;
  /** 現在の所持数マップ（アイテム ID → 個数）。 */
  held: Readonly<Record<string, number>>;
  asset(kind: "images", path: string): string;
  /** アイテム選択モード（`@item-select`）時の見出しと選択確定コールバック（閲覧のみの場合は `undefined`）。 */
  select?: { title?: string; pick(key: string): void };
  /** 画面を閉じる（選択モード時は未選択キャンセルとして扱う）。 */
  close(): void;
}

/** 選択肢 1 件分の情報（`ChoiceScreenApi.options`）。 */
export interface ChoiceScreenOption {
  /** `choose` に渡す 0 始まりの選択肢インデックス（定義順）。 */
  index: number;
  /** 表示する選択肢テキスト（現在の表示言語に翻訳済み）。 */
  text: string;
  /** 選択不可状態か（`locked=true` の選択肢、またはロールバック時に前回選んだ選択肢以外をロックしている場合）。 */
  locked: boolean;
  /** 選択後の分岐先が既読か。 */
  read: boolean;
  /** 外観カスタマイズ用のパラメータ（`image`, `hover`, `x`, `y`, `width`, `height`, `tip`, `cursor`）。未指定時は `null`。 */
  look: ChoiceLook | null;
}

/** 選択肢 UI のビルダーに渡される API（`StandardScreens.choice`）。 */
export interface ChoiceScreenApi {
  options: readonly ChoiceScreenOption[];
  /** 制限時間（ミリ秒。`@choice timeout=`、未指定時は `0`）。残り時間バーはシステム側が `.choices` レイヤー先頭に配置する。 */
  time: number;
  /** 指定インデックスの選択肢を確定する（`locked` の項目は無視される）。決定効果音も再生する。 */
  choose(index: number): void;
  /** 画像アセットの URL を解決する（`RenderContext.asset` と同じ）。 */
  asset(kind: "images", path: string): string;
}

/** 名前欄に表示する現在の話者情報（`NameScreenApi`）。 */
export interface NameShown {
  /** 話者識別子（シナリオ上の話者名またはキャラクター ID）。地の文では `null`。 */
  speaker: string | null;
  /** 名前欄の表示文字列（翻訳適用済み。同時発話ページでは複数話者名を連結した文字列）。地の文では `""`。 */
  label: string;
  /** 話者名の表示色（`cast.json` の `color`。未設定時は `""`）。 */
  color: string;
}

/** 名前欄 UI のビルダーに渡される API（`StandardScreens.name`）。 */
export interface NameScreenApi {
  readonly current: NameShown;
  /** 話者が変化したとき（ページ開始時、ロード時、メッセージ消去時）に呼ばれるリスナーを登録する。戻り値は解除関数。 */
  onChange(listener: (name: NameShown) => void): () => void;
}

/** インゲームの確認・入力ダイアログのビルダーに渡される API（`StandardScreens.dialog`）。 */
export interface DialogScreenApi {
  /** ダイアログ種別: `alert` / `confirm` / `input`（`@dialog type=`）、または `text`（`@text-input`）。 */
  kind: "alert" | "confirm" | "input" | "text";
  /** 表示メッセージ（`@dialog` の `text`、または `@text-input` の `prompt`）。 */
  message: string;
  /** テキスト入力欄の設定（`input` / `text` 種別のときのみ非 `null`）。 */
  input: { initial: string; placeholder: string; max: number | null; mode: "text" | "number" | "password"; required: boolean } | null;
  /** ボタンラベル（`ok-label` / `cancel-label`、未指定時は標準文言 `dialog.ok` / `dialog.cancel`）。キャンセル不可の `alert` と `text` では `cancelLabel` は `null`。 */
  okLabel: string;
  cancelLabel: string | null;
  /** 入力文字列が確定条件（`@text-input` の `required=` および `pattern=`）を満たすか判定する。 */
  accepts(value: string): boolean;
  /** ダイアログを確定する（入力欄がある場合は文字列を渡す。`accepts` が `false` の場合は無視される）。 */
  ok(value?: string): void;
  /** ダイアログをキャンセルする（`alert` では OK と同等に閉じ、`text` ではキャンセル不可のため何もしない）。 */
  cancel(): void;
}

/** 図鑑のカテゴリ定義（`data/archive.json` の `categories`）。`type` は表示形式（`list`: 一覧、`timeline`: 年表、`relations`: 相関図、`map`: 地図。デフォルトは `list`）。 */
export interface ArchiveScreenCategory {
  id: string;
  label: string;
  labelEn?: string;
  sort?: "order" | "reading";
  type?: "list" | "timeline" | "relations" | "map";
  /** 背景マップ画像のパス（`map` / `relations` 形式の背景）。`backgrounds` 配下のパスを指定する（旧プロジェクトとの互換性のため、標準画面では未検出時に `images` も参照する）。 */
  map?: string;
}

/** 図鑑画面に表示する解放済みエントリ。`sections` と `links` も解放済み分のみ含まれ、`fresh` は未読バッジ表示フラグを表す。 */
export interface ArchiveScreenEntry {
  id: string;
  category: string;
  title: string;
  titleEn?: string;
  reading?: string;
  image?: string;
  summary?: string;
  summaryEn?: string;
  related: readonly string[];
  /** 年表での日付表記と並び順（`order` 未指定時は定義順インデックス）。 */
  date?: string;
  dateEn?: string;
  order: number;
  /** 相関図・地図上での配置座標（左上基準のパーセンテージ `0`〜`100`。未指定時は `undefined`）。 */
  x?: number;
  y?: number;
  sections: readonly { key: string; id?: string; title?: string; titleEn?: string; text: string; textEn?: string; fresh: boolean }[];
  /** 相関図の接続エッジ一覧（両端のエントリが解放済みのもののみ）。 */
  links: readonly { key: string; to: string; label?: string; labelEn?: string; tone: "positive" | "negative" | "neutral" }[];
  /** エントリ自体または解放済みセクションに未読が含まれるか。 */
  fresh: boolean;
}

/** 図鑑画面のビルダーに渡される API（`StandardScreens.archive`）。 */
export interface ArchiveScreenApi extends ScreenLifecycle {
  /** 図鑑タイトルとカテゴリ一覧（`data/archive.json` の `title` / `categories`）。 */
  data: { title?: string; titleEn?: string; categories: readonly ArchiveScreenCategory[] };
  /** 解放済みエントリ一覧（`data/archive.json` の定義順）。 */
  entries: readonly ArchiveScreenEntry[];
  /** 初期選択するエントリ ID（`@archive <id>` で開いた場合）。 */
  entry?: string;
  /** 本編プレイ中か（おまけ画面から開いた場合は `false`。未読バッジはプレイ中のみ有効）。 */
  playing: boolean;
  /** 指定したエントリ ID またはセクションキーを既読として記録する（未読バッジが消える）。 */
  markSeen(keys: readonly string[]): void;
  /** 現在の表示言語に応じた文字列を返す（英語表示時は `en` を優先し、なければ `ja`）。 */
  text(ja: string | undefined, en?: string): string;
  asset(kind: "backgrounds" | "characters" | "images", path: string): string;
  close(): void;
  /** Esc / 右クリック / パッド B の戻る操作ハンドラを登録する。`true` を返すと画面を閉じない（未登録時は閉じる）。 */
  onBack(handler: () => boolean): void;
}

/** オート／スキップ状態インジケータのビルダーに渡される API（`StandardScreens.indicator`）。 */
export interface IndicatorApi {
  readonly status: SystemStatus;
  onStatusChange(listener: (status: SystemStatus) => void): () => void;
  /** 現在の表示言語に対応する標準ラベル文字列（オート／スキップ）を返す。 */
  label(state: "auto" | "skip"): string;
}

/** フローチャート画面のビルダーに渡される API。シーン遷移グラフはシナリオから構築される（`@liminalia/lang` の `buildFlow`）。 */
export interface FlowchartScreenApi extends ScreenLifecycle {
  flow: Flow;
  /** シーンの表示タイトルを返す（`extra.flowchart.titles` の定義、またはシーン先頭の本文）。 */
  title(scene: FlowScene): string;
  /** シーンに到達済みか判定する（未到達シーンでは標準画面はタイトルや選択肢テキストを伏せる）。 */
  reached(scene: FlowScene): boolean;
  /** そのシーンへジャンプして再開可能か判定する（初回到達時のチェックポイントスナップショットが存在するか）。 */
  canJump(scene: FlowScene): boolean;
  /** 確認ダイアログを経たうえで現在の進行を破棄し、指定シーンから再開する。 */
  jump(scene: FlowScene): void;
  /** 全体の既読率（`0`〜`1`。全テキストページに対する既読ページの割合）。 */
  readRate: number;
  /**
   * エンディング（プレイ終了シーン）一覧。`kind` は種別 ID（`ending=` の `bad` 等、未指定時は `""`）、`label` は種別ラベル（`BAD END` 等）、`title` は `title=` の個別名（いずれも現在の言語に翻訳済み）。
   * `name` は一覧表示用の 1 行テキスト（種別ラベルと個別名の組み合わせ、旧形式の直書き文言、または両方未指定時の「エンディング n」）。
   */
  endings: { scene: FlowScene; name: string; reached: boolean; kind: string; label: string; title: string }[];
  close(): void;
  onBack(handler: () => boolean): void;
}

/** おまけ画面のビルダーに渡される API（`StandardScreens.extra`）。 */
export interface ExtraScreenApi extends ScreenLifecycle {
  extra: ExtraConfig;
  /** 初期表示するタブ（タイトルやメニューから開いた場合は未指定、回想再生から戻った場合は `"replay"`）。 */
  tab?: "cg" | "replay" | "music" | "movies" | "characters" | "chapters" | "glossary" | "achievements" | "endings";
  /** 指定 CG エントリのうち解放済みの差分画像パス一覧を返す（`images` の定義順。空配列なら未解放）。 */
  cgImages(cg: ExtraCg): string[];
  replayUnlocked(replay: ExtraReplay): boolean;
  musicUnlocked(music: ExtraMusic): boolean;
  /** ムービーが解放済みか（`@movie` で再生済みか）。 */
  movieUnlocked(movie: ExtraMovie): boolean;
  /** 実績の解放日時（ISO 8601 文字列、日時記録なしの場合は `""`）。未解放の場合は `null`。 */
  achievement(achievement: ExtraAchievement): string | null;
  /** カウント型実績（`goal` 付き）の現在進捗値を返す（未記録時は `0`）。 */
  achievementProgress(achievement: ExtraAchievement): number;
  /** コンプリート率集計を取得する（`SystemController.completion` と同じ）。 */
  completion(): Promise<Completion>;
  /** 用語集エントリが解放済みか（本文中に登場済み、または `@glossary-unlock` 実行済みか）。 */
  glossaryUnlocked(entry: ExtraGlossary): boolean;
  /** 章エントリが解放済みか（章の開始位置へ到達したことがあるか）。 */
  chapterUnlocked(entry: ExtraChapter): boolean;
  /** プロジェクトの章定義一覧（`liminalia.json` の `chapters`。タイトル・番号・サブタイトルは現在の表示言語に翻訳済み、未設定時は空配列）。 */
  chapters: readonly ChapterInfo[];
  /** 確認ダイアログを経たうえでおまけ画面を閉じ、指定した章からプレイを開始する。 */
  startChapter(entry: ExtraChapter): void;
  asset(kind: "backgrounds" | "characters" | "bgm" | "images", path: string): string;
  audio: AudioPlayer;
  /** おまけ画面を閉じて回想シーンを再生する（終了後はおまけ画面の `replay` タブへ戻る）。 */
  replay(entry: ExtraReplay): void;
  close(): void;
  /**
   * Esc / 右クリック / パッド B の戻る操作ハンドラを登録する。`true` を返すと画面を閉じない（拡大表示中の CG ビューアだけを閉じる場合など）。
   * 未登録時はおまけ画面自体を閉じる。
   */
  onBack(handler: () => boolean): void;
  /**
   * 画面表示中のキー入力（矢印キー、Enter 等、`KeyboardEvent.key` 形式）を受け取るハンドラを登録する。`true` を返すと標準のフォーカス移動・決定処理を抑制する。
   * ゲームパッドの十字キーや A ボタンも同じキー名（`ArrowUp`, `Enter` 等）で通知される。戻り値は解除関数。
   */
  onKey(handler: (key: string, e: KeyboardEvent | null) => boolean): () => void;
}

/** クイックメニューバーのビルダーに渡される API（`StandardScreens.menuBar`）。 */
export interface MenuBarApi {
  /** 配置するアクション一覧（`liminalia.json` の `ui.menuBar.items`、未指定時はデフォルト構成。カスタム画面は `"screen:<名前>"`）。 */
  items: readonly (SystemAction | ScreenAction)[];
  /** アクションの表示ラベルを返す（現在の表示言語に対応。カスタム画面は `defineScreen` の `label`）。 */
  label(action: SystemAction | ScreenAction): string;
  perform(action: SystemAction | ScreenAction): void;
  readonly status: SystemStatus;
  onStatusChange(listener: (status: SystemStatus) => void): () => void;
}

/** ポーズメニュー画面のビルダーに渡される API（`StandardScreens.menu`）。 */
export interface MenuScreenApi extends Partial<ScreenLifecycle> {
  /** 表示するメニュー項目一覧（回想中はセーブ／ロードが除外され、`exit` はデスクトップ版のみ含まれる）。 */
  items: readonly (SystemAction | ScreenAction)[];
  label(action: SystemAction | ScreenAction): string;
  /** メニューを閉じてから指定アクションを実行する。 */
  perform(action: SystemAction | ScreenAction): void;
  readonly status: SystemStatus;
  close(): void;
  /** メニューが閉じたとき（閉じるボタン、項目実行、ロードによる破棄）に呼ばれるリスナーを登録する。戻り値は解除関数。 */
  onClose?(listener: () => void): () => void;
}

/** エンディング画面のビルダーに渡される API（`StandardScreens.ending`）。 */
export interface EndingScreenApi extends ScreenLifecycle {
  /**
   * メイン見出しとして表示するエンディング名（現在の表示言語に翻訳済み）。`@title-screen` の `title=`、なければ種別ラベル（`label`）が入る。
   * 旧形式（`ending=` に直接表示文言を指定していた未移行プロジェクト）ではその文言が入る。
   */
  name: string;
  /** エンディング種別 ID（`ending=` の `bad` / `normal` / `good` / `true` / `other` または `endingKinds` のキー。旧形式では文言から推定した種別）。 */
  kind: string;
  /** 種別ラベル文字列（`BAD END` 等。プロジェクトの `endingKinds` が優先され、`other` や旧形式では `""`）。 */
  label: string;
  /** 個別エンディングタイトル（`title=` の翻訳済み文字列。未指定時は `""`）。 */
  title: string;
  /** 終幕表記（`@title-screen` の `text`。省略時は標準文言で日本語は「終」、英語は「The End」）。 */
  text: string;
  /** 次へ進む操作の案内文言（スクリーンリーダー読み上げ用。標準は「タイトルへ戻る」）。 */
  proceed: string;
  /** エンディング画面を閉じてタイトル画面へ進む。 */
  close(): void;
}

/** 確認ダイアログのビルダーに渡される API（`StandardScreens.confirm`）。 */
export interface ConfirmScreenApi extends ScreenLifecycle {
  /**
   * 確認ダイアログの用途識別子: `title`, `exit`, `end-replay`, `backlog-jump`, `prev-choice`, `import`, `delete`, `overwrite`, `load`、
   * `investigate-finish`（調査画面で未調査箇所を残したまま終了しようとした場合）、
   * またはカスタム画面の `api.ask(message, kind)` で指定された値（省略時は `"confirm"`）。
   */
  kind: string;
  /** 確認メッセージ本文（標準文言に翻訳と `WebPlugin.texts` の上書きを適用したもの）。 */
  message: string;
  /** 肯定／否定ボタンの標準ラベル文字列（はい／いいえ）。 */
  yes: string;
  no: string;
  /** ユーザーの選択結果を返す（いいえ、Esc、右クリック時は `false`）。 */
  answer(ok: boolean): void;
}

export interface ConfigScreenApi extends ScreenLifecycle {
  /** 設定の参照・更新・購読には `system.settings`, `updateSettings`, `onSettingsChange` を使用する（`ui.slider` 等の `setting` とも連動）。 */
  system: SystemController;
  /** 選択可能な言語コード一覧（先頭が原文言語。1 言語のみの場合は言語切り替え UI 不要）。 */
  languages: readonly string[];
  /** 「初期設定に戻す」で適用されるデフォルト設定値（`liminalia.json` の `ui.defaults`、未指定項目はエンジンのデフォルト値）。 */
  defaults: Readonly<Settings>;
  /**
   * 設定を初期値に戻す（標準設定画面の「初期設定に戻す」と同等。表示言語、全画面状態、話者別ボイス設定、視差効果軽減、読み上げ、
   * 色覚サポート、選択肢制限時間の設定はプレイヤーの選択を維持する）。リセット後の設定オブジェクトを返す。
   */
  reset(): Readonly<Settings>;
  close(): void;
  /** セーブデータ一式のエクスポート／インポートを実行する（標準設定画面下部のボタン機能）。 */
  exportSaves(): void;
  importSaves(): void;
}

export interface SaveLoadScreenApi extends ScreenLifecycle {
  mode: "save" | "load";
  /** スロット操作には `system.slots`, `slot`, `deleteSlot`、オートセーブ一覧には `system.autoSlots` を使用する。 */
  system: SystemController;
  /** 通常セーブスロットの総数（`liminalia.json` の `ui.saveSlots`）。 */
  slotCount: number;
  /** オートセーブスロットの総数（`liminalia.json` の `ui.autosave.slots`。`0` なら無効）。 */
  autoSlotCount: number;
  /** クイックセーブスロットの総数（`liminalia.json` の `ui.quickSave.slots`。識別子は `"quick"`, `"quick:1"`, ... で `system.quickSlots` から取得可能）。 */
  quickSlotCount?: number;
  /** 最後に保存した通常スロット番号（初期表示ページの決定用。未保存時は `null`）。 */
  lastSlot: number | null;
  /** 全スロット（通常・オート・クイック）の中で日時が最新のセーブスロット参照（「続きから」や NEW バッジ表示用。未保存時は `null`）。 */
  latestSlot: SlotRef | null;
  /** 標準セーブ画面の 1 ページあたりスロット数（ページネーション単位を合わせる場合に参照）。 */
  pageSize: number;
  /** 現在プレイ中の章 ID（`liminalia.json` の `chapters` の `id`。章定義がない場合や非プレイ時は `null`）。各スロットの章 ID は `SlotInfo.chapterId`。 */
  chapterId: string | null;
  /** 本編プレイ中か（ロード実行で現在の進行が失われるため、確認ダイアログを出すかの判定に使う）。 */
  inGame: boolean;
  /** 指定した通常スロットへセーブする（成功時 `true`。上書き確認は画面側で事前に行う）。 */
  save(slot: number): boolean;
  /** 指定スロットからロードして再開する（画面は自動で閉じる）。 */
  load(slot: SlotRef): void;
  /** はい／いいえの確認ダイアログを表示する。`kind` は確認種別（`ConfirmScreenApi.kind` の `delete`, `overwrite`, `load` 等）。 */
  ask(message: string, kind?: string): Promise<boolean>;
  /** トースト通知を表示する。 */
  notify(message: string): void;
  close(): void;
}

export interface BacklogScreenApi extends ScreenLifecycle {
  entries: readonly BacklogEntry[];
  playVoice(index: number): void;
  /** 確認ダイアログを経たうえで指定インデックスの履歴位置へジャンプして再開する（`canJump: true` の項目のみ有効）。 */
  jump(index: number): Promise<void>;
  /** 話者名の表示色を返す（`cast.json` の `color`）。 */
  color(speaker: string): string;
  /** 話者ごとの台詞テキストスタイル（`cast.json` の `text`: `color`, `font`, `italic`）を返す。未設定時は `null`。 */
  textStyle(speaker: string): { color?: string; font?: string; italic?: boolean } | null;
  /** アセット URL を解決する（立ち絵顔アイコンやインライン画像など。`RenderContext.asset` と同じ）。 */
  asset(kind: "backgrounds" | "characters" | "images", path: string): string;
  close(): void;
}

/** バックログ 1 件（1 ページ分）のデータ。`parts` は本文のトークン列（テキスト、ルビ、装飾、改行）。 */
export interface BacklogEntry {
  speaker: string | null;
  /** 名前欄に表示された話者ラベル（翻訳適用済み、未設定時は `speaker`。同時発話ページでは名前欄と同様に複数名を連結した文字列）。 */
  label: string | null;
  /** 同時発話した追加話者一覧（2 つ目以降のボイスの `who`、話者識別子のまま）。単独発話時は省略。 */
  with?: readonly string[];
  parts: readonly LogPart[];
  /** そのページで再生されたボイス情報。 */
  voice: VoiceCue | null;
  at: { file: string; line: number };
  /** この履歴位置へジャンプして再開可能か（`jumpToBacklog` 対応可否）。 */
  canJump: boolean;
  /** 選択した選択肢の履歴エントリか（`parts` に選択文言が入る。`ui.backlogChoices` が `false` の場合は記録されない）。 */
  choice?: boolean;
}

/**
 * セーブスロット識別子。`0` 始まりの通常スロット番号、クイックセーブ（`"quick"`, `"quick:1"`, ...、`ui.quickSave.slots` 個）、オートセーブ（`"auto:0"`, ...）。
 * クイックセーブとオートセーブは古い枠をローテーションで上書きする。
 */
export type SlotRef = "quick" | `quick:${number}` | number | `auto:${number}`;

/** セーブスロット 1 枠分の概要情報。 */
export interface SlotInfo {
  slot: SlotRef;
  empty: boolean;
  /** 保存日時（ISO 8601）。 */
  date?: string;
  /** スロット一覧に表示する見出しテキスト（保存時に表示していたページの先頭文）。 */
  title?: string;
  /** ステージのサムネイル画像（data URL）。 */
  thumb?: string;
  /** プロジェクト固有のメタデータ（`WebPlugin.slotMeta` と `saveTo` の `meta` をマージしたもの）。 */
  meta?: Record<string, Value>;
  /** 章タイトル（`WebPlugin.slotChapter`、`ui.chapterNames`、おまけ章定義、またはファイル名から解決。旧形式のセーブデータには存在しない）。 */
  chapter?: string;
  /** 保存位置に対応する章 ID（`liminalia.json` の `chapters` の `id`。章未定義または章範囲外では未設定）。 */
  chapterId?: string;
  /** 累計プレイ時間（ミリ秒。新規開始またはロード元セーブのプレイ時間から加算。旧形式のセーブデータには存在しない）。 */
  playTime?: number;
}

/** `SystemController.importData` に渡す一括インポート用データ構造。 */
export interface ImportData {
  slots?: { slot: SlotRef; save: SaveData; date?: string; title?: string; thumb?: string; meta?: Record<string, Value> }[];
  system?: Record<string, Value>;
  /** 既読ページ記録（ファイル名 → ページキー配列。旧バージョンの行番号形式も読み込み可）。 */
  read?: Record<string, readonly (string | number)[]>;
  settings?: SettingsPatch;
}

/** システムの現在状態（`SystemController.status`）。 */
export interface SystemStatus {
  /** 実行モード: `"boot"`（起動中）、`"title"`、`"game"`。 */
  mode: string;
  /** 最前面に開いている画面名（何も開いていなければ `null`）。 */
  screen: string | null;
  /** 選択肢を表示中か。 */
  choosing: boolean;
  /** プレイヤー操作（右クリックや Space 等）でメッセージウィンドウを一時非表示にしているか。 */
  hidden: boolean;
  /** シナリオ側でメッセージウィンドウを表示状態にしているか（`@window`）。 */
  window: boolean;
  /** ページ送りクリック待機中か（選択肢表示中は `false`）。 */
  waiting: boolean;
  auto: boolean;
  skip: boolean;
  /** おまけの回想シーンを再生中か。 */
  replay: boolean;
  /** 標準のクイックメニューバーを表示すべき状態か（ゲーム本編中で、別画面が開いておらず、ウィンドウ非表示でなく、メッセージ枠が表示中で、選択肢表示中でない）。 */
  menuBar: boolean;
  /** 「前の選択肢へ戻る」を実行可能か。 */
  canPrevChoice: boolean;
  /** 1 ページ前へロールバック可能か。 */
  canRollback: boolean;
  /** ロールバックした位置からロールフォワードで進め直せるか。 */
  canRollforward: boolean;
  /** 現在ページにボイスがあり再再生（`"replay-voice"`）可能か。 */
  canReplayVoice?: boolean;
}

/**
 * システムライフサイクルイベント（`SystemController.onEvent`）。
 * - `start`: 「はじめから」で `Runtime` を生成した直後、タイトル画面を閉じて本編を開始する前（初期変数の注入やステージ初期化用）
 * - `load-start`: ロード操作（スロット、バックログ、前の選択肢等）で現在のプレイ状態を破棄する直前（Studio プレビューからの `loadSave` では発火しない）
 * - `load-end`: `load-start` に続くロードでステージ状態を再構築（restorers 実行完了）した直後
 * - `rollback`: 1 ページ単位のロールバック／ロールフォワードで画面を再構築する直前（ロード演出は挟まないため `load-start` は発火しない）
 * - `screen-open` / `screen-close`: システム画面またはカスタム画面が開閉したとき（`from` は開いた時点の `mode`）
 * - `title`: タイトル画面を表示したとき
 */
export type SystemEvent =
  | { type: "start"; runtime: Runtime }
  | { type: "load-start"; from: LoadFrom }
  | { type: "load-end"; from: LoadFrom }
  | { type: "rollback"; direction: "back" | "forward" }
  | { type: "screen-open"; name: string; from: string }
  | { type: "screen-close"; name: string; from: string }
  | { type: "title" };

/** タイトル画面のみを差し替えるファクトリ（`TitleFactory`）へ渡される API（標準タイトル画面の各ボタンと同等の操作を提供）。 */
export interface TitleApi {
  project: PlayerProject;
  host: DomHost;
  /** 「はじめから」を開始する。 */
  start(): void;
  /** セーブ／ロード画面をロードモードで開く（「つづきから」）。 */
  load(): void;
  /** ロード画面を開かず、最新のセーブデータから直接再開する。 */
  loadLatest(): Promise<void>;
  /** セーブデータが 1 件以上存在するか（「つづきから」を有効にするかの判定用）。 */
  hasSave(): boolean;
  config(): void;
  /** おまけ画面を開く。 */
  extra(): void;
  /** おまけ要素が 1 件以上解放されているか（「おまけ」ボタンを表示するかの判定用）。 */
  hasExtra(): boolean;
  /** フローチャート画面を開く（`extra.flowchart` 設定がある場合）。 */
  flowchart(): void;
  /** フローチャートボタンを表示すべきか（`extra.flowchart` が設定されており、かつ既読シーンが 1 つ以上あるか）。 */
  hasFlowchart(): boolean;
  /** アプリを終了する（デスクトップ版のみ。`canExit()` が `false` の環境では何もしない）。 */
  exit(): void;
  canExit(): boolean;
  /** はい／いいえの確認ダイアログを表示する（差し替え済みならその UI を使用）。`kind` は `ConfirmScreenApi.kind` に渡される。 */
  ask(message: string, kind?: string): Promise<boolean>;
  /** 起動後最初のタイトル表示か（初回導入演出の出し分け用。ゲーム本編・おまけ・設定から戻った場合や言語切り替え再描画時は `false`）。 */
  intro: boolean;
}

/**
 * タイトル画面のルート要素を生成するファクトリ関数。返された要素はステージ全体に配置される（タイトル表示のたび、および言語切り替え時に再呼び出しされる）。
 * 背景画像と BGM は `liminalia.json` の `ui.title` 設定に従って標準システム側が再生する（不要な場合は設定側を省略する）。
 */
export type TitleFactory = (api: TitleApi) => HTMLElement;

export function defineWebPlugin(plugin: WebPlugin): WebPlugin {
  return plugin;
}

/** エンジン側の `PLUGIN_API_VERSION` より新しい `apiVersion` を要求している Web プラグインを抽出する（開発者コンソールへの警告出力用）。 */
export function newerWebPlugins(plugins: readonly WebPlugin[]): WebPlugin[] {
  return plugins.filter((p) => typeof p.apiVersion === "number" && p.apiVersion > PLUGIN_API_VERSION);
}

/** Web プレイヤーが参照するプロジェクト設定情報（`liminalia.json` から抽出）。 */
export interface PlayerProject {
  id: string;
  title: string;
  /** プロジェクトバージョン（`liminalia.json` の `version`。追加パックの `requires` との互換性チェックに使用）。 */
  version?: string;
  /** 「はじめから」で開始するエントリファイル／ラベル。 */
  entry: string;
  /** タイトル画面を表示するか。 */
  titleScreen: boolean;
  screen: { width: number; height: number };
  /** おまけ機能（CG、回想、音楽、実績など）の設定。 */
  extra?: ExtraConfig;
  /** 章定義一覧（`liminalia.json` の `chapters`）。`Runtime.chapter`、式の `chapter()`、セーブスロットの章名解決（`@liminalia/lang` の `chapterOf`）で使用する。 */
  chapters?: ChapterInfo[];
  /** アイテム定義（`liminalia.json` の `items`）。 */
  items?: ItemsConfig;
  /** 言語別差し替えアセット一覧（言語コード → `"<種類>/<パス>"` の配列。`assets/<種類>/@<言語>/<パス>` に存在するファイル）。 */
  localizedAssets?: Record<string, string[]>;
  /** 対応言語コード一覧（2 言語以上の場合のみ設定。先頭が原文言語）。 */
  languages?: string[];
  /** プロジェクト独自のエンディング種別と表示ラベルの定義（`liminalia.json` の `endingKinds`）。 */
  endingKinds?: Record<string, string>;
  /** 立ち絵の登場順自動レイアウト設定（`liminalia.json` の `autoLayout`。解釈は `@liminalia/lang` の `autoLayoutRules` が行う）。 */
  autoLayout?: unknown;
  /** 変数の初期値マップ（`liminalia.json` の `variables`。`"game.x"` / `"system.x"` → 初期値。`Runtime` の `options.variables` に渡される）。 */
  variables?: Record<string, Value>;
  /**
   * UI 外観・操作設定（`liminalia.json` の `ui`）。テキスト・メッセージ枠・選択肢・カーソルのスタイルは `DomHost.setUi` で適用される。
   * システム画面はスロット数、履歴上限、デフォルト設定、キーバインド、タイトル画面設定をここから参照する（開発中はホットリロードで更新されうる）。
   */
  ui?: UiConfig;
  /**
   * HTML 画面テンプレートマップ（画面名 → テンプレート HTML 文字列）。`liminalia.json` の `ui.templates` に指定されたファイルを開発サーバーまたはビルド処理が読み込んで格納する。
   * 標準テンプレートに対してパーツ単位で上書きし、同一画面にプラグインの `screens.*` がある場合はプラグイン側が優先される（`docs/design/screen-templates.md`）。
   */
  templates?: Record<string, string>;
  /**
   * セーブデータの保護・引き継ぎ設定（`liminalia.json` の `saves` のうちプレイヤーが使用する項目）。
   * `protect: true` の場合は難読化・改ざん検知を有効にする。`carryFrom` は引き継ぎ元プロジェクト（体験版など）の `id` → デスクトップ版アプリ名のマップ。
   */
  saves?: { protect?: boolean; carryFrom?: Record<string, string>; migrations?: unknown };
  /** コマンドごとのプロジェクト既定パラメータ（`liminalia.json` の `commandDefaults`。`Runtime` の `options.commandDefaults` に渡される）。 */
  commandDefaults?: CommandDefaults;
  /** クラッシュレポート送信先設定（`liminalia.json` の `build.crashReport`）。 */
  crashReport?: { url: string };
  /** プレイ統計の送信先設定（`liminalia.json` の `build.analytics`。ビルド成果物でのみ有効で、プレイヤーが同意した場合のみ送信する）。 */
  analytics?: { url: string };
  /** テストビルド用フィードバック送信設定（`lim build --feedback` 指定時のみ出力。`url` は `build.feedback.url`）。 */
  feedback?: { url?: string };
  /** ビルドバリアント情報（`lim build --variant`、シナリオからは `system.variant` で参照）。`contentFilter: true` の場合は表現フィルタを強制有効化して変更不可にする。 */
  variant?: { name: string; contentFilter?: boolean };
  /** 連番ボイスの割り当て固定マップ（`voice-lock.json`。`Runtime` の `options.voiceLock` に渡される）。 */
  voiceLock?: VoiceLock;
  /** ストア販売商品マップ（`liminalia.json` の `build.store.products`。内部商品名 → ストア別商品 ID。`store.ts` で使用）。 */
  store?: { products: StoreProducts };
  /** `paths.data` 配下に存在する `.json` ファイル名一覧。未掲載ファイルへの不要な HTTP リクエストを抑止する（追加パック内のデータは別途解決）。 */
  dataFiles?: string[];
  /** 翻訳ファイル（`lang/<言語>.json`）が存在する言語コード一覧。ビルド成果物では未掲載言語へのリクエストを行わない。 */
  translations?: string[];
}

/** システム画面ファクトリ（`SystemFactory`）に渡される実行環境オブジェクト。 */
export interface SystemEnv {
  /** Studio プレビュー用の埋め込み実行か（`true` の場合はグローバルプロフィールへの永続化を行わない）。 */
  preview?: boolean;
  host: DomHost;
  project: PlayerProject;
  /** 全プラグインの `extensions` を統合した描画拡張セット。 */
  extensions: Extensions;
  /** 組み込みおよびプラグインのシナリオコマンド実装一覧。 */
  commands: CommandImpl[];
  speakers: string[];
  onDiagnostic(d: Diagnostic): void;
  /** 1 文字あたりの基本表示間隔（ミリ秒）を更新する（設定画面の文字表示速度と連動）。 */
  setTextSpeed(ms: number): void;
  /** 現在の表示言語をアセットローダーへ通知する（`assets/<種類>/@<言語>/` へのパス差し替え用。原文言語の場合は `""`）。 */
  setAssetLanguage?(language: string): void;
  /** 外部から強制指定された言語コード（URL の `?lang=` や Studio プレビューの言語選択）。プロジェクトの `languages` に含まれていれば保存済み設定や OS 言語より優先する。 */
  language?: string;
  /** タイトル画面のみを差し替えるファクトリ（`WebPlugin.title`）。 */
  title?: TitleFactory;
  /** 標準システム画面の個別 UI 差し替え定義（全プラグインの `WebPlugin.screens` をマージしたもの）。 */
  screens?: StandardScreens;
  /** 起動時スプラッシュ演出フック（`WebPlugin.splash`）。 */
  splash?(ctx: RenderContext): Promise<void>;
  /** シナリオ終了後にタイトル画面へ戻る前の演出フック（`WebPlugin.endSplash`）。 */
  endSplash?(ctx: RenderContext): Promise<void>;
  /** 標準システム画面の UI 文言上書きマップ（全プラグインの `WebPlugin.texts` をマージしたもの）。 */
  texts?: Readonly<Record<string, string>>;
  /** 画面遷移トランジション定義（全プラグインの `WebPlugin.transitions` をマージしたもの）。 */
  transitions?: Transitions;
  /** セーブスロットに付与するプロジェクト固有メタデータの生成関数（全プラグインの `WebPlugin.slotMeta` を統合したもの）。 */
  slotMeta?(runtime: Runtime): Record<string, Value>;
  /** セーブ一覧に表示する章名の解決関数（`WebPlugin.slotChapter`。`null` なら標準ルールを使用）。 */
  slotChapter?(runtime: Runtime, label: { file: string; label: string | null } | null): string | null;
  /** 1 回のシナリオ実行が終了したときのコールバック（開発時表示やスクリーンショット自動撮影の完了検知用）。 */
  onEnd?(result: RunResult): void;
  /** 指定言語の翻訳データ（`project/lang/<言語>.json`）を読み込む。存在しなければ `null`。 */
  loadTranslation?(language: string): Promise<TranslationFile | null>;
  /** シナリオから生成されたフローチャートデータ（`project/flow.json`）を読み込む。存在しなければ `null`。 */
  loadFlow?(): Promise<Flow | null>;
  /** 実績が初回解放されたときの通知コールバック（`@achieve`）。デスクトップ版では Steam 実績、モバイル版では Game Center / Google Play Games へ連携する。 */
  onAchievement?(id: string): void;
  /** カウント型実績の進捗更新コールバック（`@achieve-progress`。`value` は現在値、`goal` は目標値、目標なしは `0`）。外部ストアの実績進捗 API へ送信する。 */
  onAchievementProgress?(id: string, value: number, goal: number): void;
  /**
   * ランタイムで変数代入が行われたときのフック（生成する `Runtime` の `options.onAssign` にそのまま渡される）。
   * Studio のプレビューで現在の変数値が代入されたシナリオ行を表示するために使う。
   */
  onAssign?(path: string, value: Value, at: { file: string; line: number }): void;
  /**
   * 各コマンドの実行直前に呼ばれるフック（`Runtime` の `options.beforeStep` にそのまま渡される）。Promise を返すと解決までコマンド実行を待機する。
   * Studio のプレビューでブレークポイント停止を実現するために使う。
   */
  beforeStep?(at: { file: string; line: number }): Promise<void> | void;
}

/** ビルド時に同梱する初期テスト用セーブデータ。 */
export interface SeedSave {
  id: string;
  slot: number;
  title: string;
  overwrite: boolean;
  save: SaveData;
}

/**
 * システム画面コントローラのインターフェース。プレイヤー本体、スクリーンショット撮影、自動テストはこのインターフェースのみを介して操作する。
 * `mode` は `"boot"`（開始前）/ `"title"` / `"game"`、`screen` は最前面のシステム画面名（開いていなければ `null`）。
 * 標準システム画面での `screen` 値は `"save"` / `"load"` / `"backlog"` / `"config"` / `"menu"` / `"confirm"` 等になる。
 * キーボードショートカット（送り、スキップ、クイックセーブ等）もシステム画面側が管理する。
 * 独自にキー入力を制御する場合は `host.keyboard = false` にして `DomHost` のデフォルトキー処理（Enter / Space 送り、Ctrl スキップ）を無効化する。
 */
export interface SystemController {
  readonly mode: string;
  readonly screen: string | null;
  readonly runtime: Runtime | null;
  /** 現在のプレイセッションで表示した累計ページ数。 */
  readonly pages: number;
  /** 開発用の高速スキップ目標ページ数。指定ページ数に達するまで未読も含め瞬時に進める。`startAt` 開始時のみ有効（ロールバック、ロード、タイトルからの開始時は `0` にリセットされる）。 */
  devSkipUntil: number;
  /** 「クリックで開始」ゲート画面を表示する（ブラウザの自動再生制限により音声再生にユーザー操作が必要なため）。 */
  showGate(): void;
  /** スプラッシュ演出からタイトル画面表示までを実行する（デスクトップ版はクリックゲートを挟まず直接これを呼ぶ）。 */
  boot(): Promise<void>;
  showTitle(skipIntro: boolean): Promise<void>;
  /** タイトル画面を経由せず、指定したファイル／ラベル位置から直接プレイを開始する（開発・テスト用）。 */
  startAt(target: string): void;
  /**
   * 指定スロット（`0` 始まりの番号または `"quick"`）へセーブする。
   * `meta` はスロット一覧に表示する追加メタデータで、`WebPlugin.slotMeta` の戻り値とマージされて `SlotInfo.meta` に格納される。
   */
  saveTo(slot: "quick" | number, meta?: Record<string, Value>): boolean;
  /** 指定スロット（オートセーブの `"auto:0"` 等を含む）からロードして再開する。 */
  loadFrom(slot: SlotRef): Promise<void>;
  /** プレイ中の標準アクション（オート、スキップ、バックログ、タイトルへ戻る等）を実行する。非プレイ時は何もしない。 */
  perform?(action: SystemAction | ScreenAction): Promise<void>;
  /** オート・スキップ・メッセージ枠非表示のトグル状態（カスタム UI ボタンの状態同期用）。 */
  readonly toggles?: { auto: boolean; skip: boolean; hidden: boolean };
  /**
   * プロジェクトの章定義一覧（`liminalia.json` の `chapters`、現在の表示言語に翻訳済み）。
   * `runtime` が `null` のプレイ開始前（`ready` 時点、タイトル画面、おまけ画面）でも参照可能。プレイ中の現在章は `runtime.chapter` で取得できる。
   */
  readonly chapters?: readonly ChapterInfo[];
  /**
   * 指定シナリオファイル（拡張子なし）が属する章情報を返す（`@liminalia/lang` の `chapterOf` と同一ロジック）。
   * 該当なしの場合は `null`。プレイ開始前でもセーブスロットの保存ファイル名から章を引く用途などで利用できる。
   */
  chapterOf?(file: string): ChapterInfo | null;
  /** 現在のシステム状態（カスタムメニューバーや操作ボタンの表示制御を標準メニューバーと同じ条件に揃えるために参照）。 */
  readonly status?: SystemStatus;
  /** 現在選択中のテーマプリセット名（`liminalia.json` の `ui.system.preset`。標準テーマ時は `null`）。 */
  readonly theme?: string | null;
  /** プラグインおよびアクティブテーマの `screens` を統合した標準画面差し替えマップ（図鑑などの標準コマンド画面から参照）。 */
  readonly standardScreens?: Readonly<StandardScreens> | undefined;
  /** システム状態が変化したときのみ呼ばれるリスナーを登録する。戻り値は解除関数。 */
  onStatusChange?(listener: (status: SystemStatus) => void): () => void;
  /**
   * システムライフサイクルイベント（新規開始、ロード開始／完了、画面開閉、タイトル表示）を購読する。戻り値は解除関数。
   * `start` と `load-start` ではリスナーが返した Promise の完了を待ってから次の処理へ進む（暗転完了後に画面を再構築する演出などに使用）。
   */
  onEvent?(listener: (event: SystemEvent) => void | Promise<void>): () => void;
  /** 現在の環境設定値（読み取り専用。変更には `updateSettings` を使う）。 */
  readonly settings?: Readonly<Settings>;
  /** 環境設定を更新・保存して即時反映する（音量、文字速度、全画面など。プロジェクト独自設定は `custom` に格納）。更新後の設定を返す。 */
  updateSettings?(patch: SettingsPatch): Readonly<Settings>;
  /** 環境設定が変更されたとき（設定画面、`updateSettings`、シナリオの `@config`、全画面切り替え）に呼ばれるリスナーを登録する。戻り値は解除関数。 */
  onSettingsChange?(listener: (settings: Readonly<Settings>) => void): () => void;
  /** 現在のプレイセッションのバックログ一覧（古い順、読み取り専用）。 */
  readonly backlog?: readonly BacklogEntry[];
  /** バックログの指定インデックスに記録されたボイスを再再生する（ボイスがない場合は何もしない）。 */
  playBacklogVoice?(index: number): void;
  /** 確認ダイアログを経たうえで以降の進行を破棄し、指定インデックスのバックログ位置から再開する（ジャンプ不可項目の場合は何もしない）。 */
  jumpToBacklog?(index: number): Promise<void>;
  /** 通常セーブスロットの一覧を取得する（`from` から `to` まで、空スロットも含む）。 */
  slots?(range?: { from: number; to: number }): SlotInfo[];
  /** 単一スロット（`"quick"` や `"auto:0"` 等も含む）の情報を取得する。 */
  slot?(slot: SlotRef): SlotInfo;
  /** オートセーブスロット一覧を返す（新しい順、空スロットは末尾）。 */
  autoSlots?(): SlotInfo[];
  /** クイックセーブスロット一覧を返す（新しい順、空スロットは末尾）。 */
  quickSlots?(): SlotInfo[];
  /** 指定スロットのセーブデータを削除する。 */
  deleteSlot?(slot: SlotRef): void;
  /**
   * オートセーブを実行する（`@autosave` と同等。スロット数 `0`、非プレイ時、回想中は何もせず `null` を返す）。保存先スロット参照を返す。
   * 最新オートセーブと同一位置の場合はそのスロットを上書き更新する。
   */
  autosave?(meta?: Record<string, Value>): SlotRef | null;
  /**
   * バックグラウンド移行時の退避オートセーブから復帰する（モバイルアプリで WebView プロセスが再生成され `?resume=1` 付きで再読み込みされた場合に使用）。
   * 未復帰の退避オートセーブがあればロードして `true` を返し、なければ `false` を返す（通常起動へ進む）。
   */
  resumeLeft?(): Promise<boolean>;
  /**
   * OS・ブラウザの「戻る」操作（Android の戻るボタン／ジェスチャー、モバイルブラウザの履歴戻る）を処理する。消費した場合は `true` を返す。
   * 標準システム画面では「開いている画面を閉じる（Esc 相当）→ 非表示のメッセージ枠を戻す → ゲーム中はメニューを開く →
   * タイトル画面ではアプリ終了可能な環境（Android アプリ・デスクトップ版）なら終了確認を出し、それ以外は未処理（`false`）」の順で動作する。
   */
  back?(): boolean;
  /**
   * アプリ終了前やバックグラウンド移行前（タブ切り替え、モバイルのホーム遷移、デスクトップ版のウィンドウクローズ時）に呼ばれるフック。
   * グローバルデータ（`system` 変数、既読、設定）を保存し、`ui.autosave.leave` 設定に従ってオートセーブを行う。
   */
  leave?(): void;
  /**
   * カスタム画面を開く（調査画面、マップ、独自セーブ画面など）。描画内容は `content`（要素または `ScreenHandle` を受け取るビルダー関数）で定義し、
   * システム側が以下を管理する:
   * - 標準システム画面と同じレイヤー・スタック順での配置（後から開いた画面が前面）
   * - 背面入力の遮断: 本文送りクリックやホイール操作を画面内で止め、右クリック / Esc / パッド B をこの画面の戻る操作へ割り当てる
   *   （`closeOnBack` なら閉じ、`allowMenu` ならメニューを開き、それ以外は無視）。オート・スキップも閉じるまで一時停止する
   * - `pauseScenario`（デフォルト `true`）が有効な間、後続シナリオコマンドの進行を止める
   * - `key` 指定時は状態（`handle.state` / `setState`）をセーブデータに含め、ロード時に復元する（`defineScreen` で登録しておけばロード時に自動で画面ごと再表示される）
   * 閉じると `handle.result` が `close(value)` の値（戻る操作や破棄時は `null`）で解決する。同一 `key` の画面が既に開いていればそのハンドルを返す。
   */
  openScreen?<T = unknown, S extends Value = Value>(content: ScreenContent<T, S>, options?: ScreenOptions<S>): ScreenHandle<T, S>;
  /**
   * カスタム画面のビルダーを識別キー（`key`）で登録する。セーブデータのロード時に同状態で自動復元できるようになるほか、名前指定で起動できる
   * （`@open-screen <名前>`、`perform("screen:<名前>")`、クイックメニューの `"screen:<名前>"`、`RenderContext.system.openScreen("<名前>")`）。
   * `menu: true` を指定するとポーズメニューにも `label` 名で項目が追加される。
   */
  defineScreen?<T = unknown, S extends Value = Value>(key: string, build: ScreenContent<T, S>, options?: DefineScreenOptions<S>): void;
  /**
   * 画面名を指定して標準画面（`save`, `load`, `log`, `menu`, `config`, `extra`, `items`, `help`, `flowchart`）または `defineScreen` 登録済みのカスタム画面を開き、
   * 閉じるまで待機する。未登録の名前や現在のモードで開けない画面の場合は `false` を返す。
   */
  openScreenByName?(name: string): Promise<boolean>;
  /** グローバル永続データ（`system` 変数・既読記録）を即座にストレージへ書き込む（通常はページ遷移時、セーブ時、バックグラウンド移行時に自動保存される）。 */
  persist?(): void;
  /**
   * コンプリート率（既読、エンディング、CG、回想、音楽、ムービー、実績それぞれの解放数／総数と総合達成率）を計算する。
   * 既読とエンディングの総数はフローチャートデータ（`project/flow.json`）から算出する（読み込み失敗時は `null`）。
   */
  completion?(): Promise<Completion>;
  /** テスト用の初期セーブデータ群をスロットへ登録する。 */
  installSeedSaves(seeds: SeedSave[]): void;
  /**
   * 全セーブ共通のシステム変数（`system.*`。CG や回想の解放フラグなど）。タイトル画面中も読み書きでき、セーブデータとは別にシステム側で永続化される。
   * 外部データの取り込み等で即座に永続化したい場合は `importData({ system })` または `persist()` を使用する。
   */
  readonly systemVariables?: Record<string, Value>;
  /**
   * 旧バージョンや他エンジンからの移行データを一括インポートする。`slots` は各スロットへ上書き保存し、
   * `system` はシステム変数へマージ、`read` は既読記録（ファイル名 → ページキーまたは行番号）へ追加、`settings` は環境設定へマージする。書き込みに失敗したスロット数を返す。
   */
  importData?(data: ImportData): number;
  /**
   * 指定したセーブデータ状態から即座にプレイを開始する（Studio のプレビューで特定行の実行状態を再現するための開発用 API）。
   * タイトルや開いている画面を閉じ、対象位置のページ（または選択肢）の表示を開始した時点で解決する（到達前にシナリオが終了した場合も解決）。
   * 以降は通常プレイと同様にクリック待ちとなり、終端に到達してもタイトル画面へは戻らない。未実装の場合は Studio プレビュー連携が動作しない。
   */
  loadSave?(save: SaveData, options?: { instant?: boolean }): Promise<void>;
  /**
   * 開発中に現在の実行状態を保持したままシナリオを再読み込みし、同じページ位置から再開する（テストプレイの「この場所から読み直す」および `⇧R` 用）。
   * バックログ、選択肢履歴、プレイ時間を引き継ぐ。タイトル画面など非プレイ時は何もせず `false` を返す。
   * 未実装の場合は現在ページのセーブデータを `loadSave` で読み直す動作（履歴引き継ぎなし）にフォールバックする。
   */
  reloadHere?(): Promise<boolean>;
  /**
   * 現在表示中のページから指定シーンをサブルーチン呼び出しする（`RenderSystem.callScene`、常駐ボタンの `call=` 用）。
   * クリック待ちまたは選択肢表示中に実行でき（復帰後は元のページ・選択肢を再表示）、実行できたら `true` を返す。バックログ、選択肢履歴、`temp` 変数はそのまま維持される。
   */
  callScene?(target: string): Promise<boolean>;
  /** メッセージ枠外の表示テキスト（章タイトルなど）をスクリーンリーダーおよび TTS 読み上げへ即時通知する（`RenderSystem.announce`）。 */
  announce?(text: string): void;
  /** はい／いいえの確認ダイアログを表示する（`RenderSystem.ask`。標準コマンドの画面等から利用）。 */
  ask?(message: string, kind?: string): Promise<boolean>;
  /** 開発中に `liminalia.json` の `ui` 設定がホットリロードされた際の通知フック（`project.ui` 更新後に呼ばれ、タイトル画面等を再描画する）。 */
  uiChanged?(): void;
  /**
   * シナリオコマンドからのシステム操作要求（`@auto`, `@skip`, `@open-screen` 等）を処理する。処理した場合は `true` を返す。
   * 画面を開く要求では画面が閉じるまで Promise を解決せずシナリオ進行を待機させる。未実装または `false` の場合はレンダラ側の最小限の既定動作にフォールバックする。
   */
  request?(req: SystemRequest): boolean | Promise<boolean>;
}

export type SystemFactory = (env: SystemEnv) => SystemController;

/** シナリオからシステムコントローラへ委譲されるコマンド名一覧（各パラメータは `docs/commands.md` の仕様に準拠）。 */
export const SYSTEM_REQUESTS = [
  "auto",
  "skip",
  "open-screen",
  "menu-button",
  "shortcuts",
  "config",
  "fullscreen",
  "quit",
  "title-screen",
  "window-title",
  "presence",
  "open-url",
  "autosave",
  "autoload",
  "backlog",
  "backlog-add",
  "replay-end",
  "achieve",
  "achieve-progress",
  "check-update",
  "purchase",
  "restore-purchases",
] as const;

/**
 * シナリオからシステムコントローラへの操作要求（`@auto start`, `@open-screen save` 等）。
 * `SystemController.request` が `true` を返せば処理完了とし、`false`（または未実装）の場合はレンダラ側の最小限のフォールバック動作を行う
 * （`skip` は高速送り、`config` は音量・文字速度変更、`fullscreen` / `quit` / `window-title` / `open-url` はブラウザ API 呼び出しとなり、
 * それ以外の画面表示要求やオートセーブは何もしない）。
 */
export interface SystemRequest {
  name: (typeof SYSTEM_REQUESTS)[number];
  args: Record<string, Value>;
}

/** デスクトップ版ストレージへのセーブ書き込み結果（失敗時の `code` は `EPERM`, `ENOSPC` 等の OS エラーコード）。 */
export type DesktopWriteResult = { ok: true } | { ok: false; code: string; message: string };

declare global {
  interface Window {
    /** デスクトップ版アプリの preload スクリプトが公開するネイティブ連携ブリッジ。`achievement` は Steam へ実績解除を送信する（未接続時は何もしない）。 */
    liminaliaDesktop?: {
      platform: string;
      achievement?(id: string): void;
      /** カウント型実績の進捗をストア側へ送信する（Steam では `build.steam.stats` で紐づけた統計値を更新する）。 */
      achievementProgress?(id: string, value: number, goal: number): void;
      setFullscreen?(on: boolean): void;
      /** 起動時点で全画面表示にすべきか（前回終了時に全画面だった場合、ウィンドウ表示前に全画面化する）。 */
      fullscreenAtStart?: boolean;
      /** ウィンドウ内のゲーム画面サイズを基本解像度の `scale` 倍に変更する（`0` は初期サイズ、ディスプレイに収まらない場合は自動縮小）。 */
      setWindowScale?(scale: number): void;
      /** 前回終了時のウィンドウ位置・サイズを復元して起動したか（`true` の場合、起動時に設定値のウィンドウ倍率で上書きしない）。 */
      windowRestored?: boolean;
      onFullscreen?(listener: (on: boolean) => void): void;
      /** ウィンドウの可視状態変化（最小化時 `false`、復帰時 `true`）を購読する。 */
      onWindowVisible?(listener: (visible: boolean) => void): void;
      /** 最小化時に描画とタイマーのスロットリングを有効にするか（バックグラウンド音声再生を継続する場合は無効化する）。 */
      setBackgroundThrottling?(on: boolean): void;
      /** 画面スリープの抑止を切り替える（`true`: 抑止、`false`: 解除。オート進行中や動画再生中に使用）。 */
      keepAwake?(on: boolean): void;
      /** 現在の表示言語をネイティブシェルへ通知する（macOS のアプリケーションメニュー文言の同期用。未指定時は空文字列）。 */
      setLanguage?(language: string): void;
      packs?(): Promise<string[]>;
      /**
       * デスクトップ版のセーブファイルストレージ（保存先 `saves/` 配下。`load` は起動時に全エントリを同期読み込みする）。
       * `set` と `remove` は非同期で書き込み結果を返す（失敗時は `ok: false`、旧バージョンのシェルは戻り値なし）。
       */
      storage?: { deviceId?: string; load(): Record<string, string>; set(key: string, value: string): void | Promise<DesktopWriteResult>; remove(key: string): void | Promise<DesktopWriteResult>; replace?(expected: Record<string, string | null>, changes: Record<string, string | null>): Promise<DesktopWriteResult> };
      /**
       * Steam オーバーレイのソフトウェアキーボード（Steam Deck やゲームパッド操作時）を開いてテキスト入力を受け取る。
       * 入力確定時は文字列、キャンセルまたは利用不可時は `null` を返す（Steam 未接続時やキーボード／マウス操作時はメソッド自体が未定義になる場合がある）。
       */
      gamepadText?(o: { description: string; max: number; text: string }): Promise<string | null>;
      /** ゲーム画面のスクリーンショットを撮影し、ピクチャフォルダ配下の `<タイトル>/` に保存して保存先パスを返す。 */
      screenshot?(): Promise<string>;
      /** クラッシュログを保存先 `logs/` ディレクトリへ書き出す。 */
      crash?(text: string): void;
      /** スリープ抑止を切り替える（オート進行中・動画再生中。メインプロセスの `powerSaveBlocker`、未対応時はブラウザの Screen Wake Lock を使用）。 */
      keepAwake?(on: boolean): void;
      /** Steam のステータステキスト（Rich Presence）を更新する。空文字列でクリアする。 */
      presence?(text: string): void;
      /** 別アプリ（体験版など。`title` とプロジェクト `id` で指定）のセーブデータをエクスポート形式のオブジェクトとして読み込む（存在しなければ `null`）。 */
      carry?(from: { id: string; title: string }): Promise<{ project: string; entries: Record<string, string> } | null>;
      /** アプリ本体のアップデート確認・適用ブリッジ（`liminalia.json` に `build.update` がある場合のみ公開。`system/update.ts`）。 */
      update?: DesktopUpdate;
      /** ストア（Steam DLC またはプラグイン独自ストア）の購入・所有確認ブリッジ（`store.ts`）。 */
      store?: StoreBridge;
      /** ストア側のコントローラ入力通知（Steam Input アクションの押下・解放イベント。`store-input.ts`）。 */
      onInputAction?(listener: (action: string, pressed: boolean) => void): void;
      /**
       * ウィンドウを閉じる直前（メニュー終了、閉じるボタン、`Cmd+Q` 等）に呼ばれるフック。処理完了（Promise 解決）後にウィンドウを閉じる
       * （2 秒経過しても完了しない場合はタイムアウトして閉じる）。
       */
      onBeforeClose?(listener: () => void | Promise<void>): void;
    };
    /** モバイル版ネイティブシェルが公開するアプリ内課金ブリッジ（iOS の StoreKit 2、Android の Google Play Billing。`store.ts`）。 */
    liminaliaStore?: StoreBridge;
    /** スクリーンショット自動撮影（`lim shot`）および自動テスト用の内部フック（プレイヤー起動時に設定）。 */
    __liminalia?: {
      host: DomHost;
      system: SystemController;
      runtime: () => SystemController["runtime"];
      pages: () => number;
      screen: () => { mode: string; screen: string | null };
      /** スクリーンショット撮影が可能な状態か（プラグイン等が `host.holdShot()` で撮影待機をかけていないか）。 */
      shotReady: () => boolean;
      /**
       * 自動撮影モード（`lim shot`、`?autoplay=shot` 指定時）における撮影準備状態を返す。`skip` は撮影対象ページ番号（`?skip=` と同じ）。
       * `ready` は撮影可能状態（`page`: 指定ページでのクリック待ち、`choice`: 選択肢表示、`input`: 入力待ち画面、`end`: シナリオ終了）、
       * `blocked` は目標ページ到達前の選択肢で停止している状態（自動選択は行わない）、未到達時は `null` を返す。
       */
      shotState?: (skip: number) => { ready: "page" | "choice" | "input" | "end"; pages: number } | { blocked: "choice"; pages: number } | null;
      ended: boolean;
      /** バックグラウンド移行前の保存処理を実行する（モバイルアプリの `onPause` / `sceneWillResignActive` から呼ばれ、`SystemController.leave` とストレージ書き込み完了を待つ）。 */
      leave?: () => void | Promise<void>;
      /** 保留中のセーブデータ書き込みが永続ストレージ（IndexedDB 等）へ完了するまで待機する。 */
      flushSaves?: () => Promise<void>;
      /** OS・ブラウザの「戻る」操作を処理する（入力ダイアログ → `SystemController.back` の順に委譲し、消費したら `true` を返す）。 */
      back?: () => boolean;
      /** セーブストレージの検査・操作用デバッグツール（自動テスト・撮影・開発用。`system/storage.ts` の `saveStoreTools`）。 */
      saves?: ReturnType<typeof import("./system/storage.ts").saveStoreTools>;
      /** Web ビルドのデプロイ先に新しいビルドが公開されていないか即時チェックする（`build-watch.ts`。更新があれば通知を出して `true` を返す）。 */
      checkBuild?: () => Promise<boolean>;
    };
  }
}
