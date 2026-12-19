import { createContext, type Accessor, type Owner } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Panel } from "./state.ts";
import type { MobileChrome } from "../mobile.tsx";
import type { ShellState } from "./state.ts";
import type { StudioStore } from "./store.ts";
import type { Dispatch } from "./actions.ts";
import type { StudioTools } from "./tools.ts";
import type { FileParts, ImportTextParts } from "./file.tsx";
import type { InspectorParts, ReviewParts } from "./right.tsx";
import type { TocParts } from "./toc.tsx";
import type { FileTabsActions } from "../file-tabs.tsx";
import type { SplitPaneParts } from "../split-pane.tsx";
import type { SplitterOptions } from "../splitter.tsx";
import type { ViewHost } from "../views.tsx";
import type { PaneHost } from "../plugin-panes.tsx";
import type { QuickFallbackOptions, QuickItem } from "../panes/overlays.tsx";
import type { QuickHistory } from "../quick-search.ts";
import type { DropImportHost } from "../import-dialog.tsx";
import type { TourStep } from "../tour.tsx";
import type { StatusPopoverHandle } from "../status-popover.tsx";
import type { Diagnostic } from "@liminalia/lang";
import type { PartsHandle, PartsHost } from "../parts-pane.tsx";

/** 外枠コンポーネントの UI 操作ハンドラ群（app/assemble.ts で各ツールや usecase に接続する）。 */
export interface ShellActions {
  setSurface(surface: string): void;
  navigate(dir: -1 | 1): void;
  setZoom(zoom: number): void;
  cycleTheme(): void;
  openQuick(): void;
  exportGame(): void;
  /** 動画書き出し・録画を開始する（デスクトップ版 Studio のみ）。 */
  recordVideo(): void;
  testPlay(): void;
  /** 上部バーの「…」メニューを開く（anchor は押下されたボタン要素）。 */
  topMenu(anchor: HTMLElement): void;
  /** 「その他の画面」メニューを開く。 */
  screensMenu(anchor: HTMLElement): void;
  /** 保存失敗バナーの「もう一度保存」を実行する。 */
  retrySave(): void;
  /** 制限モードで開いたプロジェクトの「プラグインを読み込む」を実行する（デスクトップ版 Studio）。 */
  loadPlugins(): void;
  togglePanel(id: Panel): void;
  /** 上部バーの「AI」／「シナリオ」切り替えに応じ、AI 対話を広く表示するレイアウトと通常レイアウトを切り替える。 */
  setAiWide(on: boolean): void;
  /** 右ペイン下部タブ（詳細・AI・ステージ状態）を切り替える。 */
  setRightTab(tab: "detail" | "ai" | "stage"): void;
  /** AI ペインの表示・非表示を切り替える（上部バーのボタン）。 */
  toggleAi(): void;
  /** シナリオヘッダーのファイル操作メニューを開く。 */
  fileMenu(anchor: HTMLElement): void;
  /** シナリオヘッダーの「…」メニュー（横幅が狭いときに折りたたまれた補助操作群）を開く。 */
  toolsMenu(anchor: HTMLElement): void;
  composeReview(): void;
  /** 現在のカーソル行または選択範囲について AI に相談する。 */
  consultAgents(): void;
  /** インポート管理下のシナリオの読み取り専用を解除して編集可能にする。 */
  unlock(): void;
  reimport(): void;
  previewLanguage(language: string): void;
  /** 上部バーで「その他の画面」メニューの手前に表示するタブ数を更新し、即座に再描画する。 */
  showTabs(count: number): void;
}

/**
 * 外枠シェルに配置する外部生成要素（各ペインのブリッジ要素やタブなど）と初期化時に確定する設定値。
 * シェルコンポーネントはこれらを JSX 子要素としてそのまま配置する。
 */
export interface ShellParts {
  /**
   * 追加画面タブのホスト管理（views.tsx）。上部バーにはマップタブを主要画面として、moreIds のタブを「その他の画面」の手前に HostedTab で配置し、
   * 画面コンテナ本体は HostedSurfaces で描画する。
   */
  views: ViewHost;
  moreIds: readonly string[];
  /** 常に「その他の画面」メニュー内に格納する画面 ID 集合（該当画面の表示中はメニューボタンを選択状態でハイライトする）。 */
  menuOnly: ReadonlySet<string>;
  /** 画面切り替えショートカットの表記を返す（⌘ 数字ショートカットが割り当てられていない画面は null）。 */
  keyOf(id: string): string | null;
  /** デスクトップ版 Studio で動作しているか（録画ボタン等の表示制御用）。 */
  desktop: boolean;
  /** ブラウザ単体版を PC で開いた際に「…」の手前へ配置する同期ボタン要素。 */
  sync: HTMLElement | null;
  /** 保存失敗バナーに表示する対処案内テキスト（デスクトップ版か CLI 版かに応じた文言）。 */
  saveFix: string;
  /** 制限モードで開いたプロジェクトに対してプラグイン読み込みを要求できるか（デスクトップ版のみ true）。 */
  canLoadPlugins: boolean;
  /** シーン一覧ペイン（app/toc.tsx）から初期化層（app/assemble.ts）へ委譲する操作群。 */
  toc: TocParts;
  /**
   * 編集画面（Desk）内の各ペイン構成データ。panes はプレビュー・ルート・フォーム・コメントの後に並べるプラグイン拡張ペイン（PluginPanes）。
   * その後に状態パネル・演出フロー、画面下部にフィルムストリップを配置する（app/file.tsx）。
   */
  desk: {
    /** 開いているファイルのタブバー（FileTabBar）用の操作と表示可否（モバイルタッチ版では非表示）。 */
    fileTabs: { actions: FileTabsActions; shown: boolean };
    /** シナリオ領域コンテナ（ScriptParts: パーツパネル＋コードエディタ）に渡す props。partsClosed は外枠側で store から補う。 */
    parts: ScriptPartsProps;
    /** 分割エディタ領域（SplitPaneSection）に渡す props（モバイルタッチ版では null）。 */
    split: SplitPaneParts | null;
    /** プレビュー領域のコントロール行要素（言語切り替え・ブレークポイント操作）と、プレビュー iframe からのキーイベント受け口。 */
    stage: { controls: () => JSX.Element; /** プレビュー領域上に重ねるオーバーレイ要素（カメラ調整枠やプレビュー上のコメントピン）。 */ overlay: () => JSX.Element; key(e: KeyboardEvent): boolean };
    panes: PaneHost;
    /**
     * メインエディタ右端に配置する分割エディタ幅調整スプリッターの設定（モバイルタッチ版では null）。シーン一覧と右ペインのスプリッターは Desk 側で生成する。
     */
    splitters: { row: PanelSplitterOptions | null };
  };
  /** シナリオヘッダーの問題数・文字数ポップオーバー（status-popover.tsx）用の操作とハンドル登録インターフェース。 */
  status: StatusParts;
  /** 開いているファイル関連パネルおよびコマンド編集フォーム用の操作群（app/file.tsx・app/right.tsx）。 */
  file: FileParts;
  inspector: InspectorParts;
  reviews: ReviewParts;
  /** モバイルタッチ版の上部・下部バー要素（モバイル初期化完了後に設定される）。 */
  mobile?: MobileChrome;
  /** シェル末尾に配置する各種オーバーレイ（app/shell.tsx の Overlays）が呼び出す操作群。 */
  overlays: OverlayParts;
  importText: ImportTextParts;
}

/** シナリオ領域コンテナに渡すホスト設定（PartsHost）と、マウント時に手続き型操作ハンドルを受け取るコールバック。 */
export type ScriptPartsProps = PartsHost & { handle(h: PartsHandle): void };

/** ペイン幅調整スプリッターの設定（host 以外）と、ズーム変更時に保存幅を再適用するハンドルの登録口。 */
export type PanelSplitterOptions = Omit<SplitterOptions, "host"> & { handle?(h: { restore(): void }): void };

/** シナリオヘッダーのステータスポップオーバーが呼び出す操作群。 */
export interface StatusParts {
  /** 問題リストの項目クリック時にポップオーバーを閉じて該当行へジャンプする。 */
  openProblem(d: Diagnostic): void;
  /** マウント時にポップオーバーの外部制御ハンドルを登録する（狭幅時のメニューからの表示やファイル切り替え時のクローズに使用）。 */
  problems(h: StatusPopoverHandle): void;
  chars(h: StatusPopoverHandle): void;
}

/** 各種オーバーレイが呼び出す操作と設定データ。 */
export interface OverlayParts {
  /** ⌘K パレットの入力クエリに対するフォールバック候補（全ファイル検索、AI への相談）を返す。 */
  quickFallback(query: string, opts?: QuickFallbackOptions): QuickItem[];
  /** ⌘K パレットの利用履歴（Frecency スコア管理）。 */
  quickHistory(): QuickHistory;
  /** ファイルドロップによる素材インポート確認ダイアログ用のホスト操作。 */
  dropImport: DropImportHost;
  /** 初回ガイドツアーのステップ一覧と、指定インデックスへ進める関数（最終ステップを超えたら終了）。 */
  tour: TourStep[];
  tourGo(index: number): void;
}

/** 外枠コンポーネントの DOM 計測・フォーカス移動用要素参照（各コンポーネントの ref で登録し、tools.refs から参照する）。 */
export interface ShellRefs {
  topbar?: HTMLElement;
  desk?: HTMLElement;
  /** チェック画面のルート要素（div.check-surface。画面切り替え時のトランジション表示用）。 */
  check?: HTMLElement;
  editorRow?: HTMLElement;
  editorHost?: HTMLElement;
  statusChars?: HTMLButtonElement;
  statusProblems?: HTMLButtonElement;
  /** テキスト／ブロック表示モード切り替え要素（ガイドツアーのハイライト対象）。 */
  modes?: HTMLElement;
  /** シーン一覧およびフィルムストリップ要素（F6 キーによるペイン間フォーカス移動用）。 */
  toc?: HTMLElement;
  film?: HTMLElement;
  /** デスク内ペイン幅スプリッター（シーン一覧・右ペイン）の保存幅復元ハンドル群（右ペイン拡大切り替え時などに呼ぶ）。 */
  widths?: { restore(): void }[];
  /** Studio ルートの Solid Owner（mountStudioRoot で確定し、後から動的ペインやブリッジを生成する際に使用する）。 */
  owner?: Owner | null;
}

export interface Shell {
  state: Accessor<ShellState>;
  act: ShellActions;
  /** プロジェクト読み込み完了前の未配線段階では null。 */
  parts: ShellParts | null;
  refs: ShellRefs;
}

export const ShellContext = createContext<Shell>();

/** Studio アプリケーション全体の単一 store、dispatch、および各種ツール群。ルート配下の全コンポーネントとペインから参照される。 */
export interface StudioApp {
  store: StudioStore;
  dispatch: Dispatch;
  tools: StudioTools;
}

export const AppContext = createContext<StudioApp>();
