import type { Api } from "../api.ts";
import type { Look } from "../look.tsx";
import type { ScriptSession } from "./script-session.ts";
import type { StudioStateWriter } from "./studio-state.ts";
import type { ViewUndo } from "./view-undo.ts";
import type { ViewHost } from "../views.tsx";
import type { MobileHost, MobileShell } from "../mobile.tsx";
import type { Panel } from "./state.ts";
import type { FileText, StageTrack, Sweep } from "../../protocol.ts";
import type { HereAction } from "./here-actions.ts";
import type { StageVarControl } from "../stage-vars-control.ts";
import type { TimelineView } from "../timeline-view.tsx";
import type { Agents } from "../agents-view.tsx";
import type { PhoneAgentsView } from "../phone-agents.tsx";
import type { PartsHandle } from "../parts-pane.tsx";
import type { LayoutAction } from "./layout-actions.ts";
import type { MarksAction } from "./marks-actions.ts";
import type { SplitPane } from "../split-pane.tsx";
import type { EditorState } from "@codemirror/state";
import type { ReviewAction } from "../../protocol.ts";
import type { ReviewsAction } from "./reviews-actions.ts";
import type { StatusPopoverHandle } from "../status-popover.tsx";
import type { TocHandle } from "../panes/toc.tsx";
import type { PaneHost } from "../plugin-panes.tsx";
import type { ReviewsView } from "../reviews-view.tsx";
import type { AssetSuggestion, AssetSuggestRequest, StudioAssetRef, StudioCommand, StudioPlugin } from "../../plugin.ts";
import type { PluginAssetButton } from "../plugin-asset-actions.ts";
import type { CheckAction } from "./check-actions.ts";
import type { CheckViewHandle } from "../panes/check.tsx";
import type { ImportTextHandle } from "../panes/import-text.tsx";
import type { ShellRefs } from "./context.ts";
import type { AgentsSession } from "../agents-session.tsx";
import type { InlineReview } from "../agents-inline.tsx";
import type { CharacterRef } from "../agents-shared.ts";
import type { AskedLine } from "../model/character-ask.ts";
import type { ConsultActionId } from "@liminalia/editor/agent-types";
import type { JSX } from "@solidjs/web";
import type { ProblemAskItem } from "../model/problem-ask.ts";
import type { Picked } from "../model/pick.ts";
import type { AgentRoutinesSource } from "../agent-routines-view.tsx";
import type { PlaytestSource } from "../agent-playtest-view.tsx";
import type { PlaytestMarksSource } from "../playtest-marks.tsx";

/**
 * 通知トーストに添えるアクションボタン（「元に戻す」など）。クロージャはプロキシ化せず生の値として保持する。
 * `more` は第2ボタン（反映通知の「元に戻す」に並べる「変更履歴」など）。ピン留めされた通知履歴には第1ボタンのみ表示する。
 */
export interface NoticeButton {
  label: string;
  run: () => void;
  more?: { label: string; run: () => void };
}

/**
 * Studio 全体で共有するサービス群。状態（store）には含めず、`AppContext` に `store`・`dispatch` と並べて保持する。
 * ユースケースは `createDispatch` 経由で受け取り、UI コンポーネントは `useContext(AppContext).tools` から参照する。
 * - 各プロパティは呼び出し時に都度参照する（分割代入や `bind` で保持しない）。初期化途中で後から設定される項目があるほか、開発用ツールが `api` メソッドを動的に差し替えるため。
 * - DOM の計測・読み取り・フォーカス移動や CodeMirror 操作を伴う境界レイヤーのみが `paint()` を呼ぶ。通常の Action（`dispatch`）は store の更新のみを行う。
 */
export interface StudioTools {
  /** 起動時に確定する不変の環境設定（Studio の起動オプション由来）。 */
  readonly env: StudioEnv;
  /** 開発サーバー API クライアント（`dev/snap-shell.ts` が `s.api.reimport` などを動的に差し替えるため、利用時に都度ここから参照する）。 */
  readonly api: Api;
  /** キャラクターのテーマカラーおよび立ち絵・背景プレビューの描画設定。 */
  readonly look: Look;
  /** store の更新を即座に DOM へ同期描画する（再入しない flush。境界レイヤー専用）。 */
  paint(): void;
  /** Studio ルート Owner のスコープ下でリアクティブ計算やタブ画面を生成する（この中では store への書き込み不可）。 */
  owned<T>(make: () => T): T;
  /** 下部バーに通知を表示する（store 更新のみ。描画は次の microtask で行い、履歴ポップオーバーの位置計測は描画後に `Notices` が行う）。 */
  notify(text: string, action?: NoticeButton): void;
  /** シナリオ編集セッション（CodeMirror インスタンスと自動保存・ファイル切り替え時のフラッシュを管理）。 */
  readonly script: ScriptSession;
  /** Studio 用メタデータ（`studio.json`）への書き込みを直列化するライター。 */
  readonly state: StudioStateWriter;
  /** 各画面単位の編集履歴（Undo / Redo）管理。 */
  readonly undo: ViewUndo;
  /** シェル外枠の操作のうち、store 更新直後に同期描画して DOM 計測やフォーカス移動を行う境界サービス（`app/layout-actions.ts`）。 */
  readonly layout: LayoutTools;
  /** カーソル行時点のプレビュー状態・変数・到達ルートの管理（`app/here-actions.ts`）。 */
  readonly here: HereTools;
  /** 行マーカー（ブックマーク・ブレークポイント）およびシーンマーカーの管理（`app/marks-actions.ts`）。 */
  readonly marks: MarksTools;
  /** レビューコメントの管理（`app/reviews-actions.ts`）。 */
  readonly reviews: ReviewsTools;
  /** 構文チェック・カバレッジ検証の管理（`app/check-actions.ts`）。 */
  readonly check: CheckTools;
  /** エディタヘッダーの診断件数・文字数ポップオーバー（`app/file-actions.ts` の `statusPopovers`。開く際にコンポーネントが表示位置を計測する）。 */
  readonly popovers: StatusPopovers;
  /** ステージ状態パネル上でプレビュー用変数を一時変更して試すコントローラ（初期化後に設定）。 */
  readonly stageVars: StageVarControl;
  /** タイムライン画面ハンドル（初期化後に設定。カーソル・ドキュメント・現在位置の変化時に再描画する）。 */
  readonly timeline: TimelineView | null;
  /** AI エージェント機能（初期化後に設定。タスク進行時に状態を更新する）。 */
  readonly agents: Agents | null;
  /** LAN 接続スマホ向けのエージェント承認・確認ビュー（初期化後に設定。LAN スマホ接続時以外は `null`）。 */
  readonly phoneAgents: PhoneAgentsView | null;
  /** パーツ挿入パネルの手続き型ハンドル（初期化後に設定）。 */
  readonly parts: PartsHandle;
  /** 分割エディタペイン（初期化後に設定。モバイル版では `null`）。 */
  readonly split: SplitPane | null;
  /** 組み込みタブ画面のホスト（初期化後に設定。`app/views-wiring.ts`）。 */
  readonly views: ViewHost;
  /** 組み込み画面を他領域から操作する連携インターフェース（初期化後に設定。`app/views-wiring.ts`）。 */
  readonly screens: ScreenTools;
  /** プロジェクトプラグインの画面・パネル・コマンド・素材補完の統合管理（初期化後に設定。`app/plugins.ts`）。 */
  readonly plugins: PluginTools;
  /** シーン一覧（TOC）の外部操作ハンドル（TOC コンポーネントのマウント時に設定）。 */
  readonly toc: TocHandle;
  /** テキスト・表インポートパネルの操作ハンドル（開いた際のインデント初期値設定・変換・フォーカス移動用。未マウント時は `null`）。 */
  readonly importText: ImportTextHandle | null;
  /** シェル外枠の DOM 要素参照（サイズ計測・オーバーレイ配置・フォーカス移動用。各コンポーネントの `ref` が設定）。 */
  readonly refs: ShellRefs;
  /** モバイル版シェル制御（モバイル版以外は `null`）。 */
  readonly mobile: MobileShell | null;
  /**
   * デスクトップ版ホストアプリへの専用リクエスト（`STUDIO_PLAY`・`STUDIO_EXPORT`・`STUDIO_LANGUAGE`・`STUDIO_RESTART`。アプリ側がナビゲーションを捕捉する）。
   * ページ遷移ではないため、`beforeunload` の未保存確認は出さない（`app/desktop.ts` の `appAsk`）。
   */
  askApp(url: string): void;
}

/** 起動時に確定する環境設定（Studio の起動オプションから `app/assemble.ts` が生成）。 */
export interface StudioEnv {
  /** プロジェクトプラグインの Studio エントリ一覧（`"./studio"` エクスポート）。 */
  readonly plugins: readonly StudioPlugin[];
  /** プレビューペインに埋め込むゲームプレイヤーの URL。 */
  readonly playerUrl: string | undefined;
  /** 「キャラクター」タブの「位置」で開く立ち絵位置調整（Caster）画面の URL。 */
  readonly casterUrl: string | undefined;
  /** モバイル版（`@liminalia/studio-mobile`）ホスト（モバイル版以外は `null`。ブラウザ単体版を PC で開いた場合も保持する）。 */
  readonly mobile: MobileHost | null;
  /** タッチ操作向けレイアウトか（モバイル版かつ `wide` レイアウトでない場合）。 */
  readonly touch: boolean;
}

/** シェル外枠の操作のうち、store 更新直後に同期描画して DOM 計測やフォーカス移動を行う境界処理（effect の `apply`・`onSettled`・Owner スコープ内からは呼ばない）。 */
export interface LayoutTools {
  /** 外枠 Action（`shell/…`）のユースケース実行（`dispatch` から呼ばれ、同期描画は行わない）。 */
  run(action: LayoutAction): void;
  /** アクティブ画面を切り替える（シナリオエディタ・チェック・各タブ画面）。切り替え前の画面は「戻る」履歴に記録する。 */
  setSurface(surface: string): void;
  /** 「AI を使う」設定を切り替える。`studio.json` に保存して画面をリロードする（AI 画面の有無は起動時の組み立てで決まるため。書き込み失敗時は reject）。 */
  setAiEnabled(enabled: boolean): Promise<void>;
  /** 指定パネルの開閉を切り替える。 */
  togglePanel(id: Panel): void;
  /**
   * 「AI」タブ（会話を広く表示するレイアウト）の有効・無効を切り替える。シナリオ画面のペイン配分切り替えであるため、別画面にいる場合はシナリオ画面へ移動する。
   */
  setAiWide(on: boolean): void;
  /** 右ペイン下部タブ（詳細 / AI / ステージ）を切り替え、選択状態を保存する。 */
  setRightTab(tab: "detail" | "ai" | "stage"): void;
  /**
   * 右ペインの AI タブを開閉する。`open` 省略時は現在の状態を反転する。開く際はシナリオ画面へ移動し、右ペインが閉じていれば開いて AI タブを選択する。
   */
  toggleAi(open?: boolean): void;
  /** シーン一覧で検索結果を表示している間、左ペインの幅を広げる。 */
  searching(on: boolean): void;
  /** Studio の表示言語を切り替える（未保存の変更をフラッシュしてから再読み込みする）。 */
  switchLanguage(): Promise<void>;
  /** プレビュー拡大表示を切り替える（外枠の状態を同期描画したあと、ペイン幅を再適用してエディタを再計測する）。 */
  large(): void;
}

/** カーソル位置連動サービス（`app/here-actions.ts`。カーソル行のプレビュー・変数状態・演出トラック・到達ルートを更新する）。 */
export interface HereTools {
  /** 現在位置 Action（`here/…`）のユースケース実行（`dispatch` から呼ぶ）。 */
  run(action: HereAction): Promise<void>;
  /** 現在のカーソル行の状態に基づいて、プレビュー・変数・演出トラック・到達ルートを即座に再描画する。 */
  placeNow(): void;
  /** 演出ミニマップ（フィルム帯）に現在開いているファイルのドキュメントと演出トラックを反映する（パネルが閉じている間はスキップ）。 */
  film(): void;
  /** キャッシュ済みの演出トラックを返す（最新のファイル内容と一致するかは問わず、表紙背景などに利用）。 */
  trackOf(file: string): StageTrack | undefined;
  /** ファイル内容のハッシュが現在と一致するキャッシュ済み演出トラックを返す。 */
  cachedTrack(file: string): StageTrack | undefined;
  /** 他ファイルの演出トラックを取得する（負荷を抑えるため間隔を空けて順次取得。取得失敗時は `null`）。 */
  trackFor(file: string): Promise<StageTrack | null>;
  /**
   * カーソル移動時の通知（`typing` はキー入力中か）。シーン一覧の現在位置ハイライトを即座に更新し（モバイル版での入力中は入力停止まで遅延）、
   * 入力が落ち着いてからプレビュー・変数・演出トラック・到達ルートを更新する（同一行内の移動のみなら再描画しない）。
   */
  moved(line: number, typing: boolean): void;
  draft(base: FileText, text: string, line: number): boolean;
  blockDraft(read: (() => { text: string; line: number }) | null): void;
  setPreviewVisible(visible: boolean): void;
  /** ファイルオープン完了時の処理（キャッシュ済みの現在位置情報と演出トラックをエディタへ反映して再取得し、演出ミニマップを更新する）。 */
  opened(file: string, disk: FileText): void;
  /**
   * 分割表示ファイルの指定行における状態スイープと取得範囲を返す。キャッシュ範囲内ならそれを返し、範囲外なら指定行の前後を取得してキャッシュする
   * （取得失敗または保存済み内容とハッシュが異なる場合は `null`）。
   */
  sweepAt(file: string, line: number, hash: string): Promise<{ sweep: Sweep; window: { from: number; to: number } } | null>;
}

/**
 * 行マーカー管理サービス（ブックマーク・ブレークポイント・シーンマーカー。`app/marks-actions.ts`）。
 * CodeMirror コールバックやファイルオープン処理からの呼び出しと、`marks/…` Action を扱う。TOC 行を再構築する更新は即座に同期描画する。
 */
export interface MarksTools {
  /** マーカー Action（`marks/…`）のユースケース実行（`dispatch` から呼ぶ）。 */
  run(action: MarksAction): Promise<void>;
  /** 全ブックマーク一覧を返す（ファイル名順・行番号順。現在開いているファイルは編集中の行番号と本文を使用）。 */
  bookmarkList(): { file: string; line: number; text: string }[];
  /** シーン一覧内のブックマーク一覧を最新のマーカー状態で更新し、即座に描画する。 */
  showBookmarks(): void;
  /** 開いているファイルの行マーカー変更を通知する（次の microtask でエディタのガター表示を更新）。 */
  lineChanged(): void;
  /** 指定ファイルを開く際のブックマーク行番号リストを返す（保存済みマーカーを現在のテキスト内容に照合して復元）。 */
  bookmarkLinesFor(file: string, text: string): number[];
  /** エディタ（メインまたは分割表示）でブックマークが変更されたときの同期処理（トグル操作および行挿入・削除による移動を含む）。 */
  bookmarksChanged(file: string, state: EditorState, lines: number[]): void;
  /** ファイル名変更時のマーカー移行（開発サーバー側でも `studio.json` を更新するため、メモリ上のマーカーも新ファイル名へ移す）。 */
  renameFile(from: string, to: string): void;
  /** 開いたファイルのブレークポイントを現在の本文から再特定して行番号リストを返す（エディタへの反映は呼び出し側で行う）。 */
  placeFileBreakpoints(file: string, text: string): number[];
  /** エディタ上のブレークポイント変更（トグル操作および行編集による移動）を保存し直す。行テキストで再記録し、停止条件を引き継ぐ。 */
  breakpointsChanged(file: string, doc: readonly string[], lines: number[]): void;
}

/** レビューコメント管理サービス（`app/reviews-actions.ts`）。`reviews/…` Action の実行と他モジュールからの操作を提供する。 */
export interface ReviewsTools {
  /** レビューコメント Action（`reviews/…`）のユースケース実行（`dispatch` から呼ぶ）。 */
  run(action: ReviewsAction): Promise<void>;
  /** コメントの追加・返信・解決・削除を実行する。保存後に一覧を再取得してマーカーとパネルを更新したら `true`、失敗時は通知を出して `false` を返す。 */
  act(action: ReviewAction): Promise<boolean>;
  /**
   * テストプレイウィンドウから送信されたコメントを保存する（`app/test-play.ts`）。`made`: 新規保存、`saved`: 同一通知のコメントが保存済み（他タブが先に保存）、
   * `failed`: 保存失敗。通知トーストは出さない（ゲームスクリプトからも送信できるため、失敗は Studio の通知に積まずテストプレイ側へ返す）。
   */
  fromTestPlay(action: Extract<ReviewAction, { kind: "create" }> & { testPlay: string }): Promise<"made" | "saved" | "failed">;
  /** 分割表示中のファイルにレビューコメントの行マーカーを再適用する。 */
  applySplit(): void;
  /** 右ペインのコメント欄にカーソル行と該当スレッドをセットする（描画は次の microtask）。 */
  here(): void;
  /** コメント画面で行位置を特定するための他ファイル本文キャッシュ（ハッシュ一致中のみ有効。テストからも参照）。 */
  readonly texts: ReadonlyMap<string, { hash: string; text: string }>;
  /** コメント画面で行検索に使うファイル本文を取得する（開いているファイルは編集中の本文。取得失敗時は `null`）。 */
  text(file: string): Promise<string | null>;
}

/** 構文チェック・カバレッジサービス（`app/check-actions.ts`）。`check/…`・`coverage/…` Action の実行とエディタ波線反映、チェック画面連携を担う。 */
export interface CheckTools {
  /** チェック関連 Action のユースケース実行（`dispatch` から呼ぶ）。 */
  run(action: CheckAction): Promise<void>;
  /**
   * 構文チェック結果を、開いているファイル（未保存変更がない場合）および分割表示ファイルの波線デコレーションへ反映する
   * （CodeMirror を操作する境界処理。ファイルオープン完了時とチェック完了時に呼ばれる）。
   */
  applyToEditors(): void;
  /** チェック画面の問題一覧のスクロール位置復元用ハンドル（チェック画面マウント前は `null`）。 */
  view(): CheckViewHandle | null;
  setView(handle: CheckViewHandle): void;
}

/** エディタヘッダーのステータスポップオーバー（問題件数・文字数）の1項目。コンポーネント生成時にハンドルを登録し、開閉時は状態更新のみ行う（描画は次の microtask）。 */
export interface StatusPopover {
  set(handle: StatusPopoverHandle): void;
  showFrom(anchor: HTMLElement): void;
  close(): void;
}

export interface StatusPopovers {
  problems: StatusPopover;
  chars: StatusPopover;
}

/** チェック画面内のサブタブ（問題 / 定期実行 / AI テストプレイ）。 */
export type CheckTab = "problems" | "routines" | "playtest";

/** 組み込み画面を他領域（チェック画面・⌘K・行アクションなど）から呼び出す連携メソッド群（`app/views-wiring.ts`）。 */
export interface ScreenTools {
  /** キャラクター画面を開き、指定キャラクター（および立ち絵セット）を選択する。 */
  selectCast(who: string, appearance?: string): void;
  /** 素材画面を「重い素材」フィルタ付きで開く（チェック画面の「重い素材」から遷移）。 */
  showHeavyAssets(): void;
  /** フローチャート画面を開いてエンディング一覧パネルを表示する（チェック画面のエンディング件数から遷移）。 */
  openEndings(): void;
  /** コメント画面インスタンス（スレッド一覧の更新時に再描画する）。 */
  readonly reviews: ReviewsView;
  /**
   * AI 画面を開き、指定したシナリオ位置を対象にセットして入力欄へフォーカスする（シナリオの「AI に相談」）。
   * `at` 省略時はカーソル行（テキスト選択中はその範囲）、`label` のみの場合はシーン全体を対象にする。
   * `ask` を渡すと依頼文とモードも入力欄にセットする（プレビュー要素のミニ入力欄から「エージェントで開く」場合など）。
   */
  consultAgents(at?: { file?: string; from?: number; to?: number; label?: string }, ask?: { prompt?: string; kind?: "task" | "consult" }): void;
  /**
   * プレビュー上で選択した要素を「AI」タブの新規依頼の対象に追加する（該当行をピン留めし、要素とコンテキストを依頼に添付する。`ask` は初期プロンプトと種別）。
   * AI 無効時は何もしない。
   */
  pickedAgents(picked: Picked, ask?: { prompt?: string; kind?: "task" | "consult" }): void;
  /**
   * 「この場所を AI に相談」（⌥⌘A・右クリック・⌘K・チェック画面やフローチャートの「AI に相談」）。現在の画面で AI 会話パネルを開き、指定箇所を対象にした入力欄へフォーカスする。
   * `at` 省略時はカーソル行、`null` なら対象なし。`ask` 指定時はプロンプトと種別も入力欄にセットする（送信はユーザーが行う）。
   */
  consultHere(at?: { file?: string; from?: number; to?: number; label?: string } | null, ask?: { prompt?: string; kind?: "task" | "consult" }): void;
  /** クイック相談アクションを現在の選択範囲（カーソル行または選択行）を対象に即時送信する（⌘K）。右ペインの AI タブを開いて応答を待つ。 */
  operateHere(action: ConsultActionId): void;
  /** ⌘K から入力された自然言語の依頼または相談をそのまま AI へ送信する。 */
  submitHere(at: { file?: string; from?: number; to?: number; label?: string } | null, ask: { prompt: string; kind: "task" | "consult" }): void;
  /**
   * レビューコメントから「AI で修正」を開く（コメント ID 配列）。現在の画面で AI 会話パネルを開き、該当コメントを対象にした依頼入力欄へフォーカスする（送信はユーザーが行う）。
   * AI 無効時は何もしない（導線ボタン自体も非表示）。
   */
  fixReviews(ids: readonly string[]): void;
  /**
   * テストプレイウィンドウの「AI で修正」で保存されたコメントを AI 入力欄の対象に追加する（`app/test-play.ts`）。ゲームスクリプトからも通知できるため、
   * ユーザーが新規依頼を入力中でない場合のみ `fixReviews` と同様にセットする。すでに対象コメント一覧が開いている場合は未チェック状態で末尾に追加する。
   * 別の下書き入力中の場合は入力欄を書き換えず、通知トーストに「AI で修正」ボタンを表示する（押下時にセット）。いずれも既存入力の書き換えや自動送信は行わない。
   * AI 無効時は何もしない。
   */
  offerReviews(ids: readonly string[]): void;
  /**
   * チェック画面の診断項目や定期実行の指摘から「AI で修正」「AI に相談」を開く。現在の画面で AI 会話パネルを開き、該当項目を対象にした入力欄へフォーカスする
   * （送信はユーザーが行う）。`prompt` 省略時は依頼用の既定プロンプトを入れる。AI 無効時は何もしない。
   */
  askProblems(items: readonly ProblemAskItem[], kind: "task" | "consult", prompt?: string): void;
  /**
   * インポート・再インポート後の未対応箇所を AI で修正する。現在の画面で AI 会話パネルを開き、インポートレポートの内容を依頼入力欄へセットする
   * （送信や分割実行はユーザーが選択する）。AI 無効時は何もしない。
   */
  fixImport(fallback?: { count: number; items: readonly string[]; file?: string }): Promise<void>;
  /** ドロップされた素材ファイルを添付し、自動命名・配置・設定を行う AI 依頼の下書きを開く。 */
  importAssetsWithAi(input: { files: File[]; prompt: string }): void;
  /**
   * サブ画面右側に配置する AI サイドパネル（`ai-column.tsx` の `AiSide`。右ペインの AI と同じ会話を共有）。シナリオ画面以外で右側に AI を並べる対象画面（`app/state.ts` の `AI_SIDE_SURFACES`）が
   * アクティブかつパネルが開いている間のみマウントする。`where` は画面ごとのスロット識別子。AI 無効時は `null`。
   */
  aiSide(where: string): JSX.Element | null;
  /** チェック画面の現在のサブタブ（リアクティブな Accessor）と切り替え関数。定期実行と AI テストプレイは AI 有効時のみ利用可能。 */
  checkTab(): CheckTab;
  setCheckTab(tab: CheckTab): void;
  /** チェック画面を指定サブタブで開く（定期実行・テストプレイ完了通知や ⌘K から使用）。 */
  showCheck(tab: CheckTab): void;
  /** 定期実行サブタブのデータソース（AI 無効時は `null` となり、タブ自体も非表示）。 */
  readonly routines: AgentRoutinesSource | null;
  /** AI テストプレイサブタブのデータソース（AI 無効時は `null` となり、タブ自体も非表示）。 */
  readonly playtests: PlaytestSource | null;
  /** シナリオエディタ上の AI テストプレイ反応マーカーのデータソース（ヘッダーチップ・ガター印・右ペイン詳細が参照。AI 無効時は `null`）。 */
  readonly playtestMarks: PlaytestMarksSource | null;
  /** 指定行がキャラクターの台詞であれば該当キャラクター情報を返す（「キャラクターに聞く」用。地の文・未登録話者・AI 無効時は `null`）。 */
  characterAt(text: string): CharacterRef | null;
  /** 「キャラクターに聞く」の相談相手として選択可能なキャラクター一覧（AI 無効時は空配列）。 */
  characters(): readonly CharacterRef[];
  /** 選択行についてキャラクターに質問するインライン入力欄を行下に開く。`who` 省略時はその行の話者を使う。AI 無効時は何もしない。 */
  askCharacter(asked: AskedLine, who?: CharacterRef): void;
  rehearse?(file: string, from: number, to?: number): void;
  /** AI 会話セッション状態（`agents-session.tsx`。AI 無効時は `null`）。右ペインの AI タブと上部「AI」タブで共有表示する。 */
  readonly ai: AgentsSession | null;
  /** シナリオ内の AI 変更差分レビュー状態（`agents-inline.tsx`。AI 無効時は `null`）。エディタ上部の確認バーと差分表示が参照する。 */
  readonly review: InlineReview | null;
}

/** プロジェクトプラグインが登録したコマンド（上部バーの「…」メニュー・⌘K・ショートカットキーから実行）。 */
export interface PluginCommand {
  command: StudioCommand;
  plugin: string;
}

/**
 * プロジェクトプラグイン管理（`app/plugins.ts`）。カスタム画面・右ペイン拡張のホストと、コマンド実行・素材補完の統合インターフェース。各 UI の中身はプラグインの `mount(el, ctx)` が描画する。
 */
export interface PluginTools {
  /** プロジェクトプラグインが追加した画面ホスト（「プラグイン」タブ内に表示）。 */
  readonly views: ViewHost;
  /** プロジェクトプラグインが追加したシナリオ画面右ペインの拡張セクション。 */
  readonly panes: PaneHost;
  /** プロジェクトプラグインが登録したコマンド一覧。 */
  readonly commands: readonly PluginCommand[];
  /** プラグインコマンドを実行する（例外が投げられても Studio は停止させず、通知トーストにエラーを表示する）。 */
  run(c: PluginCommand): Promise<void>;
  /** 指定素材に対して表示するプラグインアクション一覧（素材画面・キャラクター画面のボタン。実行時エラーは通知トーストに表示）。 */
  assetActions(asset: StudioAssetRef): PluginAssetButton[];
  /**
   * 執筆中の場面に合う素材候補を、`suggestAssets` を実装したプラグインへ順に問い合わせる（オートコンプリート候補の上部に追加）。
   * 対応プラグインがなければ `null`。エラーになったプラグインはスキップし、補完自体は継続する。
   */
  suggestAssets(request: AssetSuggestRequest): Promise<AssetSuggestion[]> | null;
}
