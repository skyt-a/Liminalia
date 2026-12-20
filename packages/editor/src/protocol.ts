import type { AutoLayoutRules, Cast, CommandSpec, DataDeclaration, Diagnostic, HeadMark, PunctuationConfig, TextStats, TranslationFile, UiConfig, VariantGroup, VoiceScriptRow } from "@liminalia/lang";
import type { ProjectConfig } from "@liminalia/project";
import type { SaveData, StageState, Value } from "@liminalia/runtime";
import type { ApprovalRule } from "./agent-types.ts";
import type { PickDetailKind } from "./pick.ts";
import type { AiRoutine } from "./routine-types.ts";
import type { Origin, RouteStep } from "./protocol/sweep.ts";

/**
 * Studio（ブラウザ）と開発サーバー（Node.js）間の通信プロトコル定義。
 * シナリオのソースオブトゥルースは .lim ファイルであり、Studio はそれを読み取って表示し、書き込みはすべて PUT /file を経由する。
 *
 * シナリオファイルは paths.scenario からの相対パスから拡張子 .lim を除いたシナリオ名（例: "start", "part1/chapter2"）で指定する。
 * 行番号は 1 始まり。HTTP エンドポイントはすべて STUDIO_API 配下に置かれる。
 */

export const STUDIO_API = "/__liminalia/studio/api";
/** Studio 画面のベースパス。 */
export const STUDIO_PAGE = "/__liminalia/studio";
/** 開発サーバーから Studio への通知用イベント名（Vite WebSocket カスタムイベント）。 */
export const STUDIO_EVENT = "liminalia:studio";
/** Studio から開く別ウィンドウプレビューのウィンドウ名。 */
export const STUDIO_STAGE_WINDOW = "liminalia-stage";

// ---- Studio とゲーム画面のオリジン分離（packages/cli の origin-split.ts） ----

/**
 * 開発サーバーが Studio とゲーム画面（プレビュー、UI プレビュー、テストプレイ）を別ポートで配信する際、
 * HTML の <head> 内に埋め込む <meta> タグの name 属性値（content は DevOrigins の JSON）。
 * Studio はこれを使ってゲーム画面の URL を構築し、ゲーム画面側は postMessage 送信先オリジンの検証に使う。
 * この meta タグがない場合（LAN 共有、スマホ版、旧バージョンの開発サーバー）は同一オリジンで動作している。
 */
export const ORIGINS_META = "liminalia-origins";
export interface DevOrigins {
  /** Studio のポート番号。 */
  studio: number;
  /** ゲーム画面のポート番号。 */
  game: number;
}

/** 「ここからテストプレイ」の一時セーブデータをゲーム画面が ID 指定で取得するエンドポイント（GET ?id=、レスポンスは { save }）。 */
export const PLAY_FROM_SAVE_ROUTE = "/play-from/save";

/**
 * ゲーム側のオリジンからも呼び出しを許可する Studio API エンドポイント一覧（読み取り専用。プロジェクト本体のファイル読み書きは含まない）。
 */
export const GAME_ORIGIN_ALLOWED: readonly { method: string; path: string; prefix?: boolean }[] = [
  { method: "GET", path: `${STUDIO_API}/ui/themes` },
  { method: "GET", path: `${STUDIO_API}${PLAY_FROM_SAVE_ROUTE}` },
  // AI タスクのドラフト（作業コピー）のシナリオ・画像取得（読み取り専用。案の試遊や並列比較で使用）
  { method: "GET", path: `${STUDIO_API}/agents/draft` },
  { method: "GET", path: `${STUDIO_API}/agents/draft-image` },
  // スマホ向けプレビュー配信（ビルド済みプレイヤーとプロジェクトデータ。@liminalia/web の phone-studio.ts）
  { method: "GET", path: `${STUDIO_PAGE}/phone-preview/`, prefix: true },
];

/** 開発サーバー内部で、スクリーンショット撮影・パフォーマンス計測用のゲーム画面ベース URL を API ハンドラへ渡すリクエストヘッダー（外部リクエストに付与されていた場合は破棄する）。 */
export const GAME_BASE_HEADER = "x-liminalia-game-base";

/** LAN 共有プロキシ（studio-desktop の lan.ts）が付与するリクエストヘッダー。プロキシ経由のリクエストは別ポートへ遷移できないため単一オリジンのまま配信する。 */
export const LAN_PROXY_HEADER = "x-liminalia-lan-proxy";

/**
 * ブラウザのテストプレイ（別タブ・ゲーム側オリジン）と Studio 間のメッセージ中継用イベント名（TestPlayMessage）。
 * オリジンが異なると BroadcastChannel が使えないため、Vite の WebSocket カスタムイベント経由で接続中の全ページへ配信する。
 */
export const TEST_PLAY_HOT_EVENT = "liminalia:test-play";

/**
 * テストプレイ用セーブデータを削除するページのパス（ゲーム側オリジン、`?project=<id>`）。
 * Studio が非表示 iframe で開くと、ゲーム側オリジンの localStorage から "liminalia:<id>:" プレフィックスのキーを削除し、
 * 開いているテストプレイ画面へ通知したうえで親ウィンドウへ PlayDataCleared を返す。
 */
export const PLAY_DATA_PAGE = "/play-data.html";
export interface PlayDataCleared {
  type: "liminalia:play-data-cleared";
  /** 削除したキーの件数（失敗時は null となり error に理由が入る）。 */
  count: number | null;
  error?: string;
}

/**
 * プレビュー画面（ゲーム側オリジン）でのキー入力およびマウスの戻る／進むボタン操作を Studio へ転送するメッセージ。
 * プレビューにフォーカスがある状態でも Studio のショートカットを機能させるため、⌘/Ctrl 系や F2/F6/F12 のブラウザ既定動作（保存・印刷など）を抑止して送信する。
 */
export type StageInputMessage =
  | { type: "liminalia:stage-key"; key: string; code: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; repeat: boolean }
  | { type: "liminalia:stage-mouse"; button: number };

/** UI プレビュー内の要素の矩形座標（プレビュー iframe 内の座標系）。 */
export interface PartRect {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** UI プレビュー上でヒットした画面要素の情報。 */
export interface PartHit {
  screen: string;
  selector: string;
  /** 同一セレクタに一致した要素群の中でのインデックス（0 始まり）。 */
  index: number;
  rect: PartRect | null;
}

/**
 * 「ゲームの画面」タブの要素選択（UI パーツ選択）用メッセージ:
 * Studio から UI プレビュー（ゲーム側オリジン）へ探索対象の要素とハイライト枠の表示対象を通知し（parts-watch）、
 * プレビュー側が毎フレーム各枠の座標を返す（parts-boxes）。クリック位置の要素判定は parts-hit で問い合わせる。
 * - candidates: 優先順の要素リスト（現在選択中の画面の要素が先頭）
 * - related: 編集中の設定値が影響する他の要素のセレクタ一覧
 * - css: CSS エディタのカーソル位置にあるルールのセレクタ候補（selectorsToFind で最初に一致したもの）
 * - hover: ホバー中のポインタ座標
 */
export type PartsMessage =
  | { type: "liminalia:parts-watch"; candidates: { screen: string; selector: string }[]; picked: { selector: string; index: number } | null; related: string[]; css: string[]; hover: { x: number; y: number } | null }
  | { type: "liminalia:parts-unwatch" }
  | { type: "liminalia:parts-hit"; id: number; x: number; y: number; candidates: { screen: string; selector: string }[] };
export type PartsReply =
  | { type: "liminalia:parts-boxes"; hover: PartRect | null; picked: PartRect | null; related: PartRect[]; css: PartRect[] }
  | { type: "liminalia:parts-hit"; id: number; hit: PartHit | null };


// ---- プロジェクトプラグインの開発サーバー側 API（STUDIO_API/plugin/<name>/...、../server-plugin.ts） ----

/** プラグイン API のベースパス（STUDIO_API/plugin/<name>/<path>）。 */
export const STUDIO_PLUGIN_API = `${STUDIO_API}/plugin`;
/**
 * プラグイン API 呼び出し時に必須となるカスタムヘッダー（値は "1"、未付与のリクエストは 403 で拒否）。
 * 外部ページの <img> やフォーム送信など Origin ヘッダーを伴わないリクエストから、子プロセス起動などの処理が実行されるのを防ぐ。
 */
export const STUDIO_PLUGIN_HEADER = "x-liminalia-studio";
// ---- デスクトップ版 Studio 専用 API（window[STUDIO_DESKTOP_GLOBAL]、packages/studio-desktop の preload-studio が公開） ----

/** デスクトップ版 Studio の window に公開されるグローバルオブジェクト名。ブラウザ版（lim studio）には存在しない。 */
export const STUDIO_DESKTOP_GLOBAL = "liminaliaDesktop";
/** デスクトップ版 Studio の IPC メソッド名一覧（Electron IPC チャンネル名は studio:<名前>）。 */
export const STUDIO_DESKTOP_CHANNELS = ["showProjectPicker", "pickPluginFolder", "pickAssetFiles", "pickSettingsPath", "pickPlaytestKnowledge", "showFile", "focusStagePopup", "tourSeen", "markTourSeen", "setTheme", "askLoadPlugins", "notify", "testPlayReply"] as const;

/**
 * アセットファイル選択ダイアログ（pickAssetFiles）のオプション。
 * kind はアセット種別（"characters" など）、folder はその配下のサブフォルダ（未指定時は種別ルートフォルダ）。
 * extensions は選択可能な拡張子一覧（先頭の "." は除く。空配列なら全ファイル許可）。
 */
export interface AssetFilePick {
  kind: string;
  folder?: string;
  extensions: string[];
  multiple: boolean;
}

export interface SettingsPathPick {
  base: "project" | "assets";
  directories: boolean;
  current: string;
}

/** ダイアログで選択されたファイル（ファイル名とバイナリデータ）。 */
export interface PickedFile {
  name: string;
  data: Uint8Array;
}

/** デスクトップ版 Studio 専用 API。OS ネイティブダイアログ表示やアプリ設定の読み書きなど、用途別に限定したメソッドのみを公開する（ipcRenderer 自体は公開しない）。 */
export interface StudioDesktopApi {
  /** 編集中のウィンドウを残して、スタート画面で別のプロジェクトを選ぶ。 */
  showProjectPicker(): Promise<void>;
  /** OS のフォルダ選択ダイアログでプラグインフォルダを選択し、そのパスを返す（キャンセル時は null）。 */
  pickPluginFolder(): Promise<string | null>;
  /**
   * OS のファイル選択ダイアログでアセットファイルを選択し、ファイル内容を返す（キャンセル時は空配列）。
   * ダイアログの初期フォルダは、同プロジェクト・同種別で前回選択したフォルダ、初回は対応するアセットフォルダ（assets/<kind>/<folder>）になる。
   */
  pickAssetFiles(pick: AssetFilePick): Promise<PickedFile[]>;
  /** 設定用のファイルまたはフォルダを OS のダイアログで選択し、base からの相対パスを返す（キャンセル時は null）。 */
  pickSettingsPath(pick: SettingsPathPick): Promise<string | null>;
  /** OS のダイアログで指定した前作資料を読み込み、テストプレイ用の抜粋テキストを返す。 */
  pickPlaytestKnowledge(kind: "file" | "project"): Promise<string | null>;
  /** プロジェクト内のファイル（プロジェクトルートからの相対パス）を OS のファイルマネージャー（Finder / エクスプローラー）で選択状態で表示する。 */
  showFile(path: string): Promise<void>;
  /** このプロジェクトの別ウィンドウプレビューを前面に表示する。開いていない場合は false。 */
  focusStagePopup(): Promise<boolean>;
  /** 初回ツアーを表示済みかどうかを返す。デスクトップ版はプロジェクトごとにポート（オリジン）が異なり localStorage を共有できないため、アプリ本体側で保持する。 */
  tourSeen(): Promise<boolean>;
  /** 初回ツアーを表示済みとしてアプリ本体側に記録する。 */
  markTourSeen(): Promise<void>;
  /** Studio のテーマ設定（自動 / ライト / ダーク）をデスクトップアプリに通知する。エクスポートウィンドウの配色もこれに同期される。 */
  setTheme(theme: "auto" | "light" | "dark"): Promise<void>;
  /**
   * 制限モードで開いたプロジェクトのプラグイン読み込みを要求する（ヘッダーバーのボタンから呼び出し）。
   * デスクトップアプリ側で確認ダイアログを表示し、許可された場合は開発サーバーを再起動して Studio を開き直す。
   */
  askLoadPlugins(): Promise<void>;
  /**
   * OS ネイティブ通知を表示する（Studio が非アクティブ時の AI 承認待ちやタスク完了通知に使用）。
   * 通知がクリックされると、対象プロジェクトのウィンドウを前面に出して指定された view（"agents" など）を開く。
   */
  notify(notice: { title: string; body: string; view: string }): Promise<void>;
  /** テストプレイウィンドウからのメッセージ（現在の行をエディタで開く、実行時診断など）を受信する。アプリ側で Studio ウィンドウを前面に出してからコールバックが呼ばれる。 */
  onTestPlay?(listener: (message: TestPlayMessage) => void): void;
  /**
   * テストプレイウィンドウへ応答メッセージ（ACK と未解決コメント件数のみ。アプリ側で testPlayNotice による検証を行ってから転送）を送る。
   * テストプレイウィンドウが開いていれば true を返す。旧バージョンのアプリには存在しないため、呼び出し側でメソッドの有無を確認すること。
   */
  testPlayReply(message: TestPlayMessage): Promise<boolean>;
}

// ---- テストプレイから Studio への通信（開発サーバー実行時のみ。packages/web の play-dev.ts が送信） ----

/**
 * ブラウザで開いたテストプレイ画面と Studio 間の BroadcastChannel 名（同一オリジン時）。
 * デスクトップ版 Studio のテストプレイウィンドウでは、代わりに preload API（window[TEST_PLAY_GLOBAL]）経由でアプリ本体を通して送信する。
 * プレイヤー側はエディタ用モジュールをバンドルに含めないため、play-dev.ts 側にも同じチャンネル名を定義している。
 */
export const TEST_PLAY_CHANNEL = "liminalia:test-play";
/** デスクトップ版 Studio のテストプレイウィンドウに preload が公開するグローバルオブジェクト名（パッケージ出力されたデスクトップ版ゲームの liminaliaDesktop とは別）。 */
export const TEST_PLAY_GLOBAL = "liminaliaTestPlay";

/** テストプレイ中に発生した実行時の診断情報（不足アセット、式の評価エラーなど）。 */
export interface TestPlayDiagnostic {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  file: string;
  line: number;
}

/**
 * テストプレイ画面と Studio 間で送受信するメッセージ。
 * テストプレイ画面はゲーム側オリジンで動作し、プロジェクト内のスクリプト（プラグインや画面 JS）からも同じ経路で送信できるため、
 * 受信時に testPlayNotice でスキーマを検証し、ファイル名・行番号・件数上限は Studio 側および開発サーバー側であらためて検証する。
 *
 * テストプレイ → Studio（TEST_PLAY_FROM_PLAY）
 * - test-play-start: テストプレイ開始通知（session ごとに 1 回。前回のテストプレイ診断をクリアする）
 * - test-play-diagnostic: 実行時のエラー・警告（Studio のチェック画面の「テストプレイ」カテゴリに表示）
 * - test-play-open: 現在表示中の位置をシナリオエディタで開く（⇧E またはメニュー）。id は応答（test-play-ack）の紐付けに使用
 * - test-play-comment: 現在の場面にレビューコメントを追加する。送信内容は位置（file, line）、本文、スクリーンショット添付有無（shot）、
 *   保存後に AI 入力欄の対象に追加するか（ai）のみ。画像データ・行テキスト・投稿者名・日時は含めず Studio と開発サーバー側で決定する。
 *   reviews/ への書き込みは受信した Studio 側が行う。id は重複書き込み防止キーおよび ACK 応答に使用
 * - test-play-reviews: Studio のコメント一覧を開く
 *
 * Studio → テストプレイ（TEST_PLAY_FROM_STUDIO）
 * - test-play-ack: test-play-open / test-play-comment / test-play-reviews の受信応答。処理を実行しなかった場合（コメント未保存など）は ok: false
 * - test-play-comments: プロジェクト全体の未解決コメント件数と AI 機能の有効状態（コメント本文・投稿者名・ファイル別内訳は含めない）
 */
export type TestPlayMessage =
  | { type: "test-play-start"; session: string }
  | { type: "test-play-diagnostic"; session: string; diagnostic: TestPlayDiagnostic }
  | { type: "test-play-open"; id: string; file: string; line: number }
  | { type: "test-play-comment"; id: string; session: string; file: string; line: number; body: string; shot: boolean; ai: boolean }
  | { type: "test-play-reviews"; id: string }
  | { type: "test-play-ack"; id: string; ok?: boolean }
  | { type: "test-play-comments"; count: number; ai: boolean };

/** テストプレイ → Studio 方向のメッセージ種別と、Studio → テストプレイ方向のメッセージ種別。 */
export const TEST_PLAY_FROM_PLAY = ["test-play-start", "test-play-diagnostic", "test-play-open", "test-play-comment", "test-play-reviews"] as const;
export const TEST_PLAY_FROM_STUDIO = ["test-play-ack", "test-play-comments"] as const;

/** メッセージ id および session 文字列の最大文字数。 */
export const TEST_PLAY_ID_MAX = 64;
/** コメント通知用の id および session の形式（reviews/ 配下のファイル名に使われるため英小文字と数字のみ）。 */
export const TEST_PLAY_COMMENT_ID = /^[a-z0-9]{1,32}$/;
/** ファイル名・診断コードの最大文字数と、診断メッセージ本文の最大文字数。 */
export const TEST_PLAY_NAME_MAX = 200;
export const TEST_PLAY_TEXT_MAX = 2000;
/** テストプレイから投稿するコメント本文の最大文字数（Studio 上での上限 10,000 文字より短く制限）。 */
export const TEST_PLAY_COMMENT_MAX = 2000;
/** 1 回のテストプレイセッション（session）あたりに受け付けるコメント件数の上限。session は送信側の自己申告値のため、プロジェクト全体の上限も別途設ける。 */
export const TEST_PLAY_SESSION_COMMENTS = 30;
/** 「テストプレイで追加」された未解決コメントのプロジェクト全体の上限件数（開発サーバー側で集計）。 */
export const TEST_PLAY_OPEN_COMMENTS = 200;
/** テストプレイ側へ通知する未解決コメント件数の表示上限（これを超える場合はこの値に丸める）。 */
export const TEST_PLAY_COUNT_MAX = 9999;

/** テストプレイから追加されたコメントのスレッド ID を生成する（メッセージ id から一意に決定）。 */
export const testPlayThreadId = (id: string): string => `tp-${id}`;

/**
 * テストプレイからの受信データを検証・サニタイズし、正規の TestPlayMessage に整形する（未知のプロパティは破棄し、形式不正なら null を返す）。
 * ブラウザ中継（@liminalia/cli の origin-split.ts）とデスクトップ版 IPC（studio-desktop の shared/test-play.ts）の両方で共通して使用する。
 * ここでは型と文字列長のみを検証し、ファイルの実在・行番号の範囲・件数上限は受信した Studio（client/model/test-play-comments.ts）と開発サーバー側で検証する。
 */
export function testPlayNotice(raw: unknown): TestPlayMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
  const id = (v: unknown): v is string => text(v, TEST_PLAY_ID_MAX) && v !== "";
  const line = (v: unknown, min: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v < 10_000_000;
  switch (m.type) {
    case "test-play-start":
      return id(m.session) ? { type: "test-play-start", session: m.session } : null;
    case "test-play-open":
      return id(m.id) && text(m.file, TEST_PLAY_NAME_MAX) && line(m.line, 0) ? { type: "test-play-open", id: m.id, file: m.file, line: m.line } : null;
    case "test-play-diagnostic": {
      const d = m.diagnostic as Record<string, unknown> | null | undefined;
      if (!id(m.session) || !d || typeof d !== "object") return null;
      if (d.severity !== "error" && d.severity !== "warning" && d.severity !== "info") return null;
      if (!text(d.code, TEST_PLAY_NAME_MAX) || !text(d.message, TEST_PLAY_TEXT_MAX) || !text(d.file, TEST_PLAY_NAME_MAX) || !line(d.line, 0)) return null;
      return { type: "test-play-diagnostic", session: m.session, diagnostic: { severity: d.severity, code: d.code, message: d.message, file: d.file, line: d.line } };
    }
    case "test-play-comment": {
      const key = (v: unknown): v is string => typeof v === "string" && TEST_PLAY_COMMENT_ID.test(v);
      if (!key(m.id) || !key(m.session) || !text(m.file, TEST_PLAY_NAME_MAX) || m.file === "" || !line(m.line, 1)) return null;
      if (!text(m.body, TEST_PLAY_COMMENT_MAX) || m.body.trim() === "" || typeof m.shot !== "boolean" || typeof m.ai !== "boolean") return null;
      return { type: "test-play-comment", id: m.id, session: m.session, file: m.file, line: m.line, body: m.body, shot: m.shot, ai: m.ai };
    }
    case "test-play-reviews":
      return id(m.id) ? { type: "test-play-reviews", id: m.id } : null;
    case "test-play-ack":
      if (!id(m.id) || (m.ok !== undefined && typeof m.ok !== "boolean")) return null;
      return { type: "test-play-ack", id: m.id, ...(m.ok === false ? { ok: false } : {}) };
    case "test-play-comments":
      return typeof m.count === "number" && Number.isInteger(m.count) && m.count >= 0 && m.count <= TEST_PLAY_COUNT_MAX && typeof m.ai === "boolean" ? { type: "test-play-comments", count: m.count, ai: m.ai } : null;
    default:
      return null;
  }
}

/** デスクトップ版 Studio のテストプレイウィンドウ用 API（preload が window[TEST_PLAY_GLOBAL] に公開）。 */
export interface TestPlayDesktopApi {
  /** Studio ウィンドウへメッセージを送信する。Studio ウィンドウが開いていれば true を返す。 */
  send(message: TestPlayMessage): Promise<boolean>;
  /** アプリメニューからの操作コマンド（「この場所から再読み込み」「このページをシナリオで開く」）を受信する。 */
  onCommand(listener: (command: "reload" | "open") => void): void;
  /** Studio からの応答メッセージ（ACK および未解決コメント件数）を受信する。旧バージョンのアプリには存在しない。 */
  onMessage?(listener: (message: TestPlayMessage) => void): void;
}

/** NDJSON ストリーミングエンドポイント（application/x-ndjson）の 1 行分のデータ。通常は event を返し、途中で失敗した場合は error を返して終了する。 */
export type StreamLine = { event: unknown } | { error: string; status: number };
/** プロジェクトプラグインのストリーミング API が返す 1 行分のデータ（StreamLine と同一形式）。 */
export type PluginStreamLine = StreamLine;
/**
 * デスクトップ版 Studio で開発サーバーの再起動と Studio の再読み込みをアプリ本体に要求するナビゲーションパス。
 * Studio がこのパスへ遷移しようとするとアプリ側で遷移をフックして再起動を行う（?file=&line= を付与すると再起動後に該当行を開く）。
 * デスクトップ版（?desktop=1）でのみ使用する。
 */
export const STUDIO_RESTART = `${STUDIO_PAGE}/restart`;

/**
 * デスクトップ版 Studio でアプリの表示言語切り替えを要求するナビゲーションパス（?lang=ja|en）。
 * Studio が未保存の変更を保存してからこのパスへ遷移すると、アプリ側で遷移をフックしてメニューと言語設定を更新し、?lang= 付きで Studio を開き直す。
 */
export const STUDIO_LANGUAGE = `${STUDIO_PAGE}/language`;
/** Studio が英語表示のときに開発サーバーへのリクエストに付与するヘッダー（値は "en"）。エラーレスポンス（{ error }）を英語で返すために使う（server/errors-en.ts）。 */
export const STUDIO_LANGUAGE_HEADER = "x-liminalia-lang";

/** Liminalia 公式ドキュメントサイト（ガイド・コマンドリファレンス）のベース URL。Studio およびデスクトップ版アプリのヘルプリンク生成に使用する。 */
export const SITE_URL = "https://liminalia.skyta.dev";

/** 公式ドキュメントサイト内のページ URL を返す（path は "/guide/" のように先頭・末尾とも "/" 付きで指定。英語の場合は /en 配下）。 */
export function siteUrl(path: string, language = "ja"): string {
  return `${SITE_URL}${language === "en" ? "/en" : ""}${path}`;
}

/** 指定したコマンドのリファレンスページ URL を返す（組み込みコマンドと標準コマンドのみ対象）。 */
export function referenceUrl(name: string, language = "ja"): string {
  return siteUrl(`/reference/${name}/`, language);
}
/**
 * クライアント画面（ブラウザタブやアプリウィンドウ）ごとの識別 ID を開発サーバーへ伝えるリクエストヘッダー。
 * 開発サーバーはファイル変更イベント（file-changed など）の by にこの ID を添えて全クライアントへ配信し、
 * 複数ウィンドウで同じプロジェクトを開いている場合に書き込み元ウィンドウが自身の変更通知をスキップできるようにする。
 */
export const STUDIO_WINDOW_HEADER = "x-liminalia-window";

/**
 * デスクトップ版 Studio で、ヘッダーバーの「テストプレイ」「書き出す」から専用ウィンドウの起動をアプリ本体に要求するナビゲーションパス。
 * Studio がこのパスへ遷移しようとするとアプリ側で遷移をフックしてウィンドウを開く（ブラウザ版の lim studio では使用しない）。
 * 「ここからテストプレイ」では STUDIO_PLAY にクエリ（?from=&start=）を付与し、アプリ側でそのまま `/?play=1&...` に引き継ぐ。
 */
export const STUDIO_PLAY = `${STUDIO_PAGE}/play`;
export const STUDIO_EXPORT = `${STUDIO_PAGE}/export`;

/**
 * 「ここからテストプレイ」用の一時セーブデータを格納する localStorage キー。
 * Studio が指定行開始用のセーブデータ（PlayFrom）をこのキーに保存してプレイヤーを `/?play=1&from=<id>` で開き、
 * プレイヤー側は id が一致するデータのみを読み込む（開発サーバー実行時のみ。packages/web の studio-play-from.ts と共通）。
 * 読み込めない場合（別ブラウザで開いた場合など）は、併記された ?start=（対象シーン）から変数を初期値にして開始する。
 */
export const PLAY_FROM_KEY = "liminalia.studio.playFrom";

export interface PlayFrom {
  id: string;
  /** 指定行から開始するためのセーブデータ（その行を実行する直前の背景、立ち絵、BGM、変数の状態）。 */
  save: SaveData;
  file: string;
  line: number;
}

/**
 * 開発サーバー外部（VS Code 拡張機能など）で生成した一時セーブデータをブラウザのプレイヤーへ受け渡すエンドポイント。
 * 1. POST STUDIO_API + PLAY_FROM_ROUTE に PlayFromOffer を送ると { id } を返す。
 * 2. ブラウザで GET STUDIO_API + PLAY_FROM_ROUTE?id=<id>&start=<シーン> を開くと、レスポンスページが localStorage の PLAY_FROM_KEY にセーブを書き込み、
 *    `/?play=1&from=<id>&start=<シーン>` へリダイレクトする（Studio の「ここからテストプレイ」と同じ動作）。
 * id が存在しない場合（開発サーバー再起動後など）は `/?start=<シーン>&skip=<skip>` へフォールバックする。
 */
export const PLAY_FROM_ROUTE = "/play-from";

export type PlayFromOffer = Omit<PlayFrom, "id">;

// ---- GET /project ----

export interface ProjectInfo {
  id: string;
  title: string;
  /** 「はじめから」実行時の開始位置（ファイル名、または ファイル名#ラベル名）。 */
  entry: string;
  screen: { width: number; height: number };
  files: FileInfo[];
  speakers: string[];
  /**
   * 原文の言語コード（liminalia.json の languages の先頭要素。未指定時は省略＝日本語）。
   * ブロックモードで台詞行を追加する際の書式切り替えに使用する（英語なら `話者 ""`、それ以外は `話者「」`）。
   */
  language?: string;
  cast: Cast;
  /** 組み込み・標準・プラグインの全コマンド仕様（入力補完、構文チェック、ブロック UI の表示に使用）。 */
  commands: CommandSpec[];
  /** コマンドの提供元マップ（コマンド名 → 組み込みは "core"、標準は "std"、プラグインはプラグイン名）。ブロック追加メニューのカテゴリ分けに使用する。 */
  commandSources: Record<string, string>;
  /** シナリオ内の @define マクロの仕様一覧（コマンド既定値の設定欄で選択可能にするために使用。旧サーバーでは省略）。 */
  macros?: CommandSpec[];
  /** アセットファイル一覧（入力補完、ブロックフォームの候補表示、編集中リアルタイムのアセット欠落チェックに使用）。 */
  assets: AssetIndex;
  /**
   * .lim ファイルが外部スクリプトからのインポート（lim import）で生成・管理されているプロジェクトかどうか。
   * true の場合、直接編集しても次回インポート時に上書きされるため、Studio は閲覧中心のモードになり保存前に警告を表示する。
   */
  importManaged: boolean;
  /** @script コマンドの使用を許可するか（liminalia.json の allowScript）。 */
  allowScript?: boolean;
  /** 立ち絵の登場順による自動配置ルール（liminalia.json の autoLayout を解決した結果。未設定時は省略）。現在行の立ち位置計算に使用する。 */
  autoLayout?: AutoLayoutRules;
  /** 約物チェックの設定（liminalia.json の check.punctuation。省略時は全項目有効）。 */
  punctuation?: PunctuationConfig;
  /** 診断コードごとの重要度オーバーライド（liminalia.json の check.severity。"off" は非表示。未設定時は省略）。 */
  severity?: Record<string, "error" | "warning" | "info" | "off">;
  /** フォーマット時のインデント設定（liminalia.json の fmt.indent。未設定時は省略されインデントを変更しない）。 */
  formatIndent?: number | "tab";
  /** false の場合、フォーマット時に式内部の空白を整形しない（liminalia.json の fmt.expressions。未設定時は省略）。 */
  formatExpressions?: false;
  /** 対応言語一覧（liminalia.json の languages。先頭が原文の言語、未設定時は省略＝日本語）。 */
  languages?: string[];
  /** プラグイン（標準コマンドを含む）がスキーマを宣言したプロジェクトデータ定義一覧（「プラグイン」タブの自動フォーム生成用。旧サーバーでは省略）。 */
  data?: { plugin: string; decl: DataDeclaration }[];
  /** 読み込みに失敗してスキップされたプラグイン一覧（ヘッダーバーに警告表示。プロジェクト外の任意フォルダが存在しないだけのケースは除外）。 */
  pluginErrors?: { spec: string; message: string }[];
  /** 未信頼プロジェクトのため制限モード（プラグイン未読み込み）で開いている場合に true（@liminalia/project の trust.ts）。 */
  restricted?: true;
  /** 機能の構成（minimal は基本機能のみ、専門機能はプラグインで有効化）。 */
  featureProfile?: "minimal" | "full";
  /** 導入済みプラグイン（liminalia.enables）が有効化している機能トークン一覧。 */
  enabledFeatures?: string[];
}

/**
 * アセットフォルダ名 → フォルダ内のファイル相対パス配列（"/" 区切り、名前順）。
 * 標準フォルダ（ASSET_FOLDERS）とコマンド仕様で参照先に指定されたフォルダをキーに持つ（フォルダが存在しない場合は空配列）。
 * "." で始まる隠しファイル・隠しフォルダは除外する。
 */
export type AssetIndex = Record<string, string[]>;

export const ASSET_FOLDERS = ["backgrounds", "characters", "images", "bgm", "se", "video"] as const;

export interface FileInfo {
  file: string;
  lines: number;
  hash: string;
  /** ファイル内のラベル一覧（目次表示に使用）。 */
  labels: { name: string; line: number }[];
  /** シナリオ内の場面マーカー一覧（ゲーム本編の実行には影響しないエディタ用区切り）。 */
  markers?: import("./scene-markers.ts").SceneMarker[];
  /** このシナリオファイル内の話者ごとの台詞数（話者名補完の優先順ソートに使用）。 */
  speakerCounts?: Record<string, number>;
  /** ファイルのトップレベルで宣言された @define マクロ一覧（定義ジャンプや @use 先マクロの補完に使用。旧サーバーでは省略）。 */
  defines?: { name: string; line: number }[];
  /** 下書きファイルかどうか（先頭コメントに `// lim: draft` がある場合に true。ビルド出力、全ルートテスト、網羅率計測から除外される）。 */
  draft?: true;
}

// ---- GET /file?file=… ----

export interface FileText {
  file: string;
  text: string;
  /** ファイル内容の SHA-256 ハッシュ（16 進文字列の先頭 16 文字）。保存時に baseHash として送信する。 */
  hash: string;
}

// ---- PUT /file ----

export interface WriteRequest {
  file: string;
  text: string;
  /** 編集開始時点のコンテンツハッシュ。ディスク上の内容と異なる場合は書き込まず 409 を返す。新規作成時は null。 */
  baseHash: string | null;
  /** false の場合、書き込み後のプロジェクト全体チェックを省略する（一括置換で連続書き込みし、最後に一度だけ POST /check を呼ぶ場合など）。既定値は true。 */
  check?: boolean;
}

/** PUT /file 成功時（200）のレスポンス。 */
export interface WriteResult {
  file: string;
  hash: string;
  /** 書き込み後のプロジェクト全体チェック結果のうち、このファイルに該当する診断一覧。 */
  diagnostics: Diagnostic[];
  /** 上書き前の内容を保存した履歴エントリの ID（GET /history で参照可能）。内容に変更がなかった場合は null。 */
  history: string | null;
  /** 書き込み後のプロジェクト全体チェック結果（POST /check と同一形式。保存直後の再チェックを省くために返す。check: false 指定時は省略）。 */
  check?: CheckResult;
}

/** PUT /file 競合時（409）のレスポンス。クライアントはこの current と編集開始時の base・編集中テキストで 3-way マージを行い、新しい hash を baseHash にして再送する。 */
export interface WriteConflict {
  file: string;
  current: FileText;
}

// ---- POST /search（プロジェクト全体検索。検索ロジックは ./search.ts） ----

export interface SearchOptions {
  query: string;
  /** 正規表現検索を有効にするか（JavaScript の RegExp 構文）。 */
  regex?: boolean;
  /** 本文（台詞・地の文）のみを検索対象にするか（コマンド行、コメント、ラベル、インライン構文を除外）。 */
  body?: boolean;
  /** ひらがなとカタカナを同一視して検索するか。 */
  kana?: boolean;
  /** 大文字・小文字を区別するか（既定値は false）。 */
  caseSensitive?: boolean;
  /** 検索対象の絞り込み（シナリオ名、または "/" で終わるフォルダプレフィックス。省略時は全ファイル）。 */
  scope?: string;
  /** 指定した話者の台詞行のみに絞り込む（@if や @define ブロック内も含む。省略時は全行）。 */
  speaker?: string;
  /**
   * パック（packs/<フォルダ>/scenario）内のシナリオも検索対象に含めるか。
   * 一致したファイルは `packs/<フォルダ>/scenario/<シナリオ名>` として返り、pack にパックのフォルダパスが入る。
   * Studio はパック内シナリオの編集エンドポイントを持たないため、エディタでは開かず一括置換でも読み取り専用としてスキップする。
   */
  packs?: boolean;
}

export interface SearchRequest extends SearchOptions {
  /** 現在エディタで開いている未保存ファイルの内容（指定された場合、そのファイルはディスク上の内容ではなくこのテキストを検索する）。 */
  open?: { file: string; text: string };
}

/** 行内の一致箇所。groups は正規表現のキャプチャグループ文字列（置換時の $1 展開などに使用）。 */
export interface SearchSpan {
  at: number;
  length: number;
  groups?: string[];
}

export interface SearchLine {
  line: number;
  text: string;
  spans: SearchSpan[];
}

/** 一致箇所を含むファイル（名前順）。hash は検索対象テキストのハッシュ（置換書き込み時の baseHash に使用）。 */
export interface SearchFile {
  file: string;
  hash: string;
  lines: SearchLine[];
  /** パック内シナリオの場合、そのパックフォルダパス（`packs/<フォルダ>`）。file は `packs/<フォルダ>/scenario/<シナリオ名>` になる。 */
  pack?: string;
}

export interface SearchResult {
  files: SearchFile[];
  /** 一致した総件数。 */
  count: number;
  /** 一致行数または処理時間の上限に達して検索を途中で打ち切った場合に true。 */
  truncated: boolean;
}

// ---- GET /history?file=… / GET /history/item?file=…&id=… ----
// /history は HistoryEntry[]（新しい順。直近は細かく古い履歴ほど間引いてファイルあたり最大 50 件保持。server/versions.ts）、/history/item は指定バージョンの FileText を返す。


export interface HistoryEntry {
  id: string;
  /** ISO 8601。 */
  time: string;
  bytes: number;
}

// ---- POST /check ----

/** 静的チェックの結果（シナリオ実行は伴わず、アセット欠落チェックを含む）。 */
export interface CheckResult {
  /** ISO 8601。 */
  at: string;
  diagnostics: CheckedDiagnostic[];
  /** カテゴリ別の診断件数（Studio のチェック画面のサマリー表示に使用）。 */
  counts: Record<CheckCategory, number>;
}

/**
 * チェック結果のカテゴリ。
 * - syntax: 構文エラー
 * - command: コマンド名およびパラメータの誤り
 * - cast: キャスト、立ち絵セット、差分、立ち位置（cast.json のスキーマ検証を含む）
 * - target: ジャンプ先のファイルやラベルの未定義
 * - asset: アセットファイルの欠落
 * - plugin: プラグインが追加するプロジェクト固有のルール違反
 */
export type CheckCategory = "syntax" | "command" | "cast" | "target" | "asset" | "plugin";

export const CHECK_CATEGORIES: readonly CheckCategory[] = ["syntax", "command", "cast", "target", "asset", "plugin"];

/** カテゴリ情報付きの診断データ。 */
export interface CheckedDiagnostic extends Diagnostic {
  category: CheckCategory;
}

// ---- POST /coverage ----
// リクエストボディは省略可。{ runs: N } を渡すとエントリポイントおよび各ファイル単独実行の最大試行回数を変更できる（既定値 8）。

/** ヘッドレス実行によるルート網羅チェックの結果。 */
export interface CoverageResult {
  at: string;
  /** プロジェクトの開始位置（entry）から探索実行した際のファイル別網羅結果。 */
  files: CoverageFileResult[];
  diagnostics: Diagnostic[];
  /** プロジェクトの開始位置からのルート探索結果サマリー（旧バージョンのファイル別単独チェック結果には存在しない）。 */
  route?: { entry: string; runs: number; complete: boolean };
  /** 各ファイルを初期状態から単独実行した補助チェック結果。 */
  fileCheck?: { files: CoverageFileResult[]; diagnostics: Diagnostic[]; incompleteFiles: number };
  /** 計測実行時点の各シナリオファイルのハッシュ（計測後にシナリオが編集されたかの判定に使用）。 */
  hashes?: Record<string, string>;
  /** 計測を実行したエンジンのバージョン（バージョン記録導入前の結果では未定義）。 */
  engine?: string;
  /** 計測実行時点のシナリオ以外の入力要素（liminalia.json、cast.json、プロジェクトデータ、プラグインコマンド）の合成ハッシュ。 */
  inputs?: string;
  /**
   * GET /coverage 取得時に付与される、結果が最新でなくなっている理由。
   * - "engine": エンジンのバージョンが異なる（または不明）
   * - "settings": 実行後に設定やデータ（inputs 対象）が変更された
   * - "scope": 旧形式のファイル別単独チェック結果
   * Studio 上では参考用の古い結果として表示する。
   */
  outdated?: "engine" | "settings" | "scope";
}

export interface CoverageFileResult {
  file: string;
  lines: number;
  reached: number;
  unreached: number[];
}

/**
 * POST /coverage/stream が NDJSON（StreamLine の event）で順次返す進捗情報。1 試行ごとに progress、完了時に done を返す。
 * 最終結果は .liminalia/coverage.json に保存され、GET /coverage で取得できる（未実行時は null、エンジンや設定が変わっていれば outdated が付与される）。
 */
export interface CoverageProgress {
  phase: "route" | "files";
  done: number;
  total: number;
  file: string;
}

export type CoverageEvent = ({ kind: "progress" } & CoverageProgress) | { kind: "done"; result: CoverageResult };

// ---- GET /map（フローチャート） ----

/** シナリオから構築した分岐フローチャート（@liminalia/lang の buildStoryMap）。 */
export type { MapEdge, MapNode, StoryMap } from "@liminalia/lang";

export { afterGame, afterSave, lineAssigned, lineChoices, lineSave, type AfterState, type LineState, type Origin, type RouteStep, type StageMarks, type StageTrack, type Sweep, type SweepReach } from "./protocol/sweep.ts";

// ---- POST /import（再インポート） ----

/**
 * インポート管理プロジェクト（ProjectInfo.importManaged）で、インポート元（TyranoScript の .ks など）から再変換を実行する（lim import 相当）。
 * 更新された .lim ファイルはファイル監視経由で file-changed 等のイベントとして通知される。インポート管理でないプロジェクトでは 400 を返す。
 */
// ---- GET / PUT /data（プロジェクトデータ。プラグイン UI からの読み書き用） ----

/**
 * プロジェクトデータファイル（paths.data からの相対パス、拡張子 .json 付き。例: "items.json", "maps/town.json"）。
 * text は生の JSON 文字列（クライアント側で JSON.parse する）。hash は読み取り時点のコンテンツハッシュで、更新時に baseHash として渡す。
 */
export interface DataText {
  name: string;
  text: string;
  hash: string;
}

/** PUT /data のリクエスト。baseHash は読み取り時の hash（新規ファイルは null）。text は有効な JSON 文字列のみ受け付ける。 */
export interface DataWriteRequest {
  name: string;
  text: string;
  baseHash: string | null;
}

/** PUT /data のレスポンス。競合時（409）は ok: false となり、current にディスク上の最新内容が入る。 */
export type DataWriteResult = { ok: true; name: string; hash: string } | { ok: false; current: DataText };

// ---- GET / PUT /studio-state（Studio 用メタデータ） ----

/**
 * StudioState のうち、プロジェクトとあわせてチーム共有するキー一覧（.liminalia/shared.json に保存し、Git 管理対象として共同制作者やスマホ版にも同期する）。
 * これ以外のキーは個人のローカル状態として .liminalia/studio.json に保存する（Git 管理外）。
 */
export const STUDIO_SHARED_KEYS = ["sceneMarks", "castNotes", "faces", "heads", "mapPositions", "aiInstructions", "aiReferences", "aiReferencesOff", "aiRecipes"] as const;

/**
 * Studio 専用のプロジェクト単位メタデータ（STUDIO_SHARED_KEYS は .liminalia/shared.json、それ以外は .liminalia/studio.json に保存）。
 * ゲーム本体のビルド出力や .lim / cast.json / liminalia.json には書き込まれない。PUT はオブジェクト全体を置換する。
 */
export interface StudioState {
  /** キャスト名 → 立ち絵からの顔切り出し範囲（未設定時は FACE_CROP を使用）。 */
  faces?: Record<string, FaceCrop>;
  /** 立ち絵画像のパス（characters からの相対パス）→ 確認済みの頭部測定点（「頭の大きさを揃える」機能で使用）。 */
  heads?: Record<string, HeadMark>;
  /** フローチャートのノード ID（MapNode.id）→ 手動配置した座標（ズーム 100% 基準の px）。 */
  mapPositions?: Record<string, { x: number; y: number }>;
  /** レビューコメント投稿時の表示名（未設定時は Git の user.name を使用）。 */
  reviewer?: string;
  /** 前回最後に開いていたシナリオファイルと行番号（次回起動時の復元用）。 */
  lastOpen?: { file: string; line: number };
  /** パーツパネルの「お気に入り」登録一覧（挿入する行リストと表示名）。プロジェクト単位で保持する。 */
  favorites?: StudioFavorite[];
  /** シナリオファイル名 → ブックマーク一覧（行番号、一覧表示用の行テキスト、編集後の位置追従用ハッシュ）。 */
  bookmarks?: Record<string, StudioBookmark[]>;
  /**
   * AI 機能を無効化したフラグ（無効時のみ記録し、未設定時は有効）。個人のローカル設定のみ（STUDIO_SHARED_KEYS 対象外）。
   * 無効にすると「AI」タブ、右ペインの AI 欄、「AI に相談」メニュー、AI 関連通知をすべて非表示にする（client/model/agent-mode.ts）。
   */
  ai?: { enabled: false };
  /**
   * プロジェクト共通の AI 指示（システムプロンプトへの前置き。相談時は常に付与し、タスク依頼時はローカル設定 aiInstructionsInTasks が有効な場合のみ付与）。
   * 共同制作者と共有される（最大 AI_INSTRUCTIONS_MAX 文字）。旧公式プラグイン「AI 相談」の設定にはなかった項目。
   */
  aiInstructions?: string;
  /**
   * AI 相談のコンテキストに添付する参照資料のパス一覧（プロジェクトルートからの相対ファイル／フォルダパス。共同制作者と共有）。
   * 未設定時は資料を添付しない。空配列は移行処理や設定で明示的に「資料なし」とした状態を表す（動作は未設定と同じ）。
   * 隠しフォルダ、プロジェクト外パス、絶対パスは指定不可（最大 AI_REFERENCES_MAX 件）。
   */
  aiReferences?: string[];
  /**
   * AI 相談で最後に使用したエージェントとオプション選択値（オプション ID → 値、AgentOption）。個人のローカル設定のみ（共有対象外）。
   * 次回相談開始時の初期値および旧公式プラグイン「AI 相談」からの設定移行先として使用する。
   */
  aiConsult?: { agent: string; options?: Record<string, string> };
  /**
   * 参照資料（aiReferences）のうち一時的に無効化（チェック解除）しているパス一覧（共同制作者と共有）。
   * aiReferences に存在しないパスは読み込み時に除外される。
   */
  aiReferencesOff?: string[];
  /** 保存済みの AI 依頼レシピ一覧（プロンプト、種別、対象範囲、承認モード、使用エージェントに名前を付けて保存したもの。共同制作者と共有）。 */
  aiRecipes?: AiRecipe[];
  /**
   * プロジェクト共通の AI 指示（aiInstructions）をタスク依頼（作業コピーでの編集・実行）の前置きにも含めるフラグ（有効時のみ true）。
   * 共同制作者が Git 経由で追加した指示文が、ファイル書き込みやコマンド実行権限を持つエージェントへ無断で渡るのを防ぐため、個人のローカル設定のみとする。
   * なお AI 相談にはこの設定にかかわらず常に付与される。
   */
  aiInstructionsInTasks?: true;
  /** エージェント別のコマンド承認ルール一覧（origin: "agent"）。他者の環境でコマンド自動許可として悪用されないようローカル設定のみとする（最大 AI_RULES_MAX 件）。 */
  aiApprovalRules?: ApprovalRule[];
  /**
   * エージェント別のデフォルト選択設定（エージェント ID → 設定、ローカル設定のみ）。
   * pick はタスク依頼時の初期選択対象にすることを表し、options はモデル・推論強度・承認モードなどの選択値を保持する。
   */
  aiAgents?: Record<string, AiAgentPref>;
  /** タスク依頼時のデフォルト承認モード（"ask": 毎回確認、"all": すべて自動承認、未設定: ファイル編集のみ自動承認）。エージェント別設定がない場合に使用する（ローカル設定のみ）。 */
  aiApprovalDefault?: "ask" | "all";
  /** 無効化した AI 通知種別（OFF にした項目のみ false を記録し、未設定は通知 ON。ローカル設定のみ）。 */
  aiNotify?: { approval?: false; done?: false; failed?: false };
  /**
   * レビューコメントから作成した AI タスク依頼の紐付け（タスク ID → 対象コメント情報）。タスク履歴と同様ローカル設定のみに保持し reviews/ には書き込まない。
   * resolve は「案の反映時にコメントを解決済みにする」指定、resolved は解決処理が完了済みであることを示すフラグ。
   */
  aiCommentAsks?: Record<string, AiCommentAsk>;
  /**
   * アセット、キャラクター、画面パーツを対象にした AI タスク依頼のメタデータ（タスク ID → 対象ラベル情報。ローカル設定のみ）。
   * シナリオ行を対象としない依頼について、会話ヘッダーやタスク一覧の対象タグ表示に使用する。
   */
  aiThingAsks?: Record<string, AiThingAsk>;
  /**
   * AI スレッド一覧の整理状態（スレッド ID → ピン留め・スヌーズ・解決済み・未読・アーカイブ・カスタムタイトル。ローカル設定のみ）。
   */
  aiThreadMeta?: Record<string, AiThreadMeta>;
  /** 目標文字数（台詞、地の文、選択肢テキストの合計文字数）。 */
  textGoal?: number;
  /** 日付（YYYY-MM-DD）→ [当日初回計測時の文字数, 当日最終計測時の文字数]（日次執筆進捗の記録。client/model/text-progress.ts）。 */
  textDaily?: Record<string, [number, number]>;
  /** 保存されたブレークポイント一覧（行番号と行テキストのハッシュで位置を追跡。client/model/breakpoints.ts）。 */
  breakpoints?: StoredBreakpoint[];
  /** キャラクター ID → Studio 上のキャラクターメモ（設定や声優メモなど。ゲーム本編には含まれない）。 */
  castNotes?: Record<string, string>;
  /** チェック画面の「TODO コメント」で検出対象とするキーワード一覧（未設定時は TODO, FIXME, XXX。client/model/todos.ts）。 */
  todoWords?: string[];
  /**
   * シーン ID（フローチャートと同じ `ファイル#ラベル`、ファイル先頭シーンは `ファイル`）→ タグ・色・進捗ステータス（client/model/scene-marks.ts）。
   * フローチャートのカード表示、シーン一覧のマーカー、絞り込み、コマンドパレット（⌘K）で使用する（ゲーム本編には含まれない）。
   */
  sceneMarks?: Record<string, SceneMark>;
  /**
   * AI 定期実行ジョブの設定一覧（スケジュール、実行内容、通知方法。チェック画面の「定期実行」で管理）。個人のローカル設定のみ（共有対象外）。
   * 実行結果および非表示にした指摘は、StudioState の全体上書きと競合しないよう開発サーバー管理の .liminalia/routine-runs.json に分離している。
   */
  aiRoutines?: AiRoutine[];
}

/** シーンの進捗ステータス（draft: 下書き / review: 要確認 / done: 完了）。 */
export const SCENE_STATUSES = ["draft", "review", "done"] as const;
export type SceneStatus = (typeof SCENE_STATUSES)[number];
/** シーンのラベル色（Studio 上のカラー名。Radix Colors の red, amber, grass, blue, violet, pink, mauve に対応）。 */
export const SCENE_COLORS = ["red", "yellow", "green", "blue", "purple", "pink", "gray"] as const;
export type SceneColor = (typeof SCENE_COLORS)[number];

/** シーンに付与するメタデータ（全項目省略可。すべて空のエントリは保存しない）。 */
export interface SceneMark {
  status?: SceneStatus;
  color?: SceneColor;
  tags?: string[];
}

/** キャラクターメモ（castNotes）の最大文字数。 */
export const CAST_NOTE_MAX = 20_000;

/** プロジェクト共通の AI 指示（aiInstructions）の最大文字数。 */
export const AI_INSTRUCTIONS_MAX = 8000;
/** 参照資料（aiReferences）の最大登録件数と、1 パスあたりの最大文字数。 */
export const AI_REFERENCES_MAX = 50;
export const AI_REFERENCE_MAX = 200;

/** 保存済み AI レシピの最大件数、レシピ名・プロンプトの最大文字数、1 レシピあたりの最大エージェント数。 */
export const AI_RECIPES_MAX = 50;
export const AI_RECIPE_NAME_MAX = 60;
export const AI_RECIPE_PROMPT_MAX = 4000;
export const AI_RECIPE_AGENTS_MAX = 6;
/** エージェント別承認ルールの最大件数と、エージェント別デフォルト設定の最大件数。 */
export const AI_RULES_MAX = 50;
export const AI_AGENT_PREFS_MAX = 20;
/** 1 つのエージェントに対して追加登録できる並列比較用バリアント設定の最大件数。 */
export const AI_AGENT_VARIANTS_MAX = 5;

/**
 * 参照資料（プロジェクトルートからの相対パス）の種別とサイズ情報（設定画面「資料と指示」の一覧表示用）。
 * フォルダの場合は配下ファイル数と合計サイズを集計する。プロジェクト外を指すパスや存在しないパスは "missing" となる。
 */
export interface ReferenceInfo {
  path: string;
  kind: "file" | "dir" | "missing";
  /** ファイルサイズ（バイト）。フォルダの場合は走査した配下ファイルの合計バイト数。 */
  size: number;
  /** フォルダ内で走査したファイル数。 */
  count?: number;
  /** ファイル数上限に達して走査を途中で打ち切った場合に true。 */
  more?: true;
}

/** レビューコメントから作成した AI タスク依頼の紐付け情報（aiCommentAsks の値）。ids は対象コメントスレッド（reviews/）の ID 配列。 */
export interface AiCommentAsk {
  ids: string[];
  resolve?: true;
  resolved?: true;
}

/** アセット、キャラクター、画面パーツを対象にした AI タスク依頼の対象情報（aiThingAsks の値）。 */
export interface AiThingAsk {
  kind: "asset" | "character" | "part";
  /** タグに表示するラベル文字列（アセット名、キャラクター名、画面名＋パーツ名）。 */
  label: string;
  /** キャラクター ID（タグに顔アイコンを表示するため、kind === "character" のときのみ設定）。 */
  face?: string;
  /** アセット画像のパス（"種別/パス" 形式。画像アセットのときのみサムネイル表示用に設定）。 */
  image?: string;
}

/** AI スレッド一覧のローカル整理状態（aiThreadMeta の値）。 */
export interface AiThreadMeta {
  /** 一覧の先頭にピン留めするフラグ。 */
  pinned?: true;
  /** 手動で「解決済み」にした時刻（ISO 8601）。これより新しい更新が入ると自動解除される。 */
  settledAt?: string;
  /** 本来「解決済み」扱いのスレッドを手動で「進行中」へ戻したフラグ。 */
  reopened?: true;
  /** 未読マークのフラグ（結果到着時や手動操作で付与され、スレッドを開くと自動解除される）。 */
  unread?: true;
  /** ユーザーが変更したカスタムタイトル（未設定時は自動タイトルを使用）。 */
  title?: string;
}

/** 保存済みの AI 依頼レシピ（aiRecipes の要素）。 */
export interface AiRecipe {
  /** レシピ ID（英数字、`_`、`-` で最大 64 文字）。 */
  id: string;
  name: string;
  /** 依頼プロンプト（入力欄にセットされるテキスト）。 */
  prompt: string;
  kind: "consult" | "task";
  /** 対象範囲（selection: 選択行 / scene: カーソル位置のシーン / project: プロジェクト全体）。 */
  target: "selection" | "scene" | "project";
  /** 承認モード（"": デフォルト / "ask": 毎回確認 / "all": すべて自動承認。kind === "task" のときのみ有効）。 */
  approval?: "" | "ask" | "all";
  /** 実行するエージェントとオプション選択値の一覧（未指定時は呼び出し時点の選択状態を使用）。 */
  agents?: { id: string; options?: Record<string, string> }[];
}

/** エージェント別のデフォルト選択設定（aiAgents の値）。 */
export interface AiAgentPref {
  pick?: true;
  options?: Record<string, string>;
  /** 基本設定（options）に加えて同一エージェントで並列比較する追加設定一覧（最大 5 件。設定数分のドラフト案が生成される）。 */
  variants?: Record<string, string>[];
}

/** メッセージウィンドウのテキストあふれ計測用ページデータ（ランタイムの NvlPart と同一構造）。 */
export interface MeasurePage {
  speaker: string | null;
  label?: string;
  parts: ({ text: string; ruby: string | null; style: { bold: boolean; italic: boolean; color: string | null; perChar: number | null; size: number | null; mark: string | null; emphasis?: boolean } } | { br: true })[];
}

/** 保存されたブレークポイント。text は前後空白を除いた行テキスト、hash はそのハッシュ、cond は停止条件式（省略時は無条件で停止）。 */
export interface StoredBreakpoint {
  file: string;
  line: number;
  text: string;
  hash: string;
  cond?: string;
}

export interface StudioFavorite {
  label: string;
  lines: string[];
}

/** ブックマーク情報。text は一覧表示用の行テキスト（前後空白を除き最大 80 文字）、hash は行全体のハッシュ（外部編集後の行位置追従に使用。client/model/bookmarks.ts）。 */
export interface StudioBookmark {
  line: number;
  text: string;
  hash?: string;
}

/** お気に入り登録の最大件数（メタデータ肥大化防止用。ブックマークも 1 ファイルあたりこの件数を上限とする）。 */
export const FAVORITES_MAX = 200;

/** 立ち絵からの顔切り出し設定。x, y は立ち絵画像内の中心位置（CSS background-position の %）、size は顔枠幅に対する画像の拡大率（%）。 */
export interface FaceCrop {
  x: number;
  y: number;
  size: number;
}

/** 顔切り出し位置が未設定の立ち絵に対するデフォルト値（上部中央を 200% で表示）。 */
export const FACE_CROP: FaceCrop = { x: 50, y: 6, size: 200 };

// ---- POST /asset（アセットのアップロード） ----

/**
 * POST /asset?kind=characters&path=chara/a.png[&overwrite=1] のレスポンス（リクエストボディはファイルバイナリそのもの）。
 * kind は paths.assets 配下のアセットフォルダ名（backgrounds, characters, images, bgm, se, video など）。
 * 同名ファイルが既に存在し overwrite 指定がない場合は 409（{ ok: false, exists: true }）を返す。
 */
export type AssetUploadResult = { ok: true; kind: string; path: string; undo?: string } | { ok: false; exists: true };

/**
 * 不足アセット手配リストの 1 行（POST /assets/requests、GET /assets/requests.csv）。
 * - kind: "asset"（未配置アセット）、"variant"（未配置の立ち絵差分。name は差分名、既定以外の立ち絵セットなら "セット名/差分名"）、"voice"（未収録ボイス）
 * - file, line: 初出箇所のシナリオ名と行番号（キャスト定義由来なら "cast.json"）
 */
export interface AssetRequest {
  kind: "asset" | "variant" | "voice";
  folder: string;
  name: string;
  who?: string;
  file: string;
  line: number;
  /** 初出箇所の行テキスト（cast.json 由来の場合は空文字）。 */
  text: string;
  count: number;
}

/** POST /assets/requests の出力結果（書き出した CSV ファイルのプロジェクト相対パスと出力行数）。 */
export interface AssetRequestsResult {
  path: string;
  count: number;
}

/** POST /assets/samples の実行結果（コピーしたサンプルアセットと、同名ファイルが存在してスキップしたアセットの一覧。いずれも "種別/パス" 形式）。 */
export interface SampleAssetsResult {
  added: string[];
  skipped: string[];
  /** プロジェクト直下に生成したサンプルアセット説明ファイル名（日本語は "素材について.txt"、英語プロジェクトは "SAMPLE-ASSETS.txt"）。 */
  note?: string;
}

// ---- アセット管理（GET /assets/list, GET /assets/usage, POST /assets/rename, /assets/trash, /assets/restore, /assets/folder） ----
// /assets/restore は削除済みアイテムの復元エンドポイントで、アセットのほかシナリオファイルやテーマの復元にも使用する。

/** アセットフォルダ内のファイル・サブフォルダ一覧。files は相対パス（"/" 区切り、名前順）、dirs はサブフォルダ一覧（空フォルダを含む）。 */
export interface AssetFolderListing {
  /** 監視中の素材一覧全体の変更番号。未指定なら前回の一覧に依存する解析結果は再利用しない。 */
  revision?: number;
  kind: string;
  /** width, height は画像サイズ（ファイル先頭ヘッダーから取得できた場合のみ）。mtime は更新時刻（ミリ秒整数、サムネイルのキャッシュバスティング用）。 */
  files: { path: string; bytes: number; mtime?: number; width?: number; height?: number }[];
  dirs: string[];
}

/** アセットの参照箇所（シナリオ行、キャスト差分定義、liminalia.json の extra 等のプロジェクト設定）。 */
/** in: "text" は構文解析では特定できず文字列としてのみ一致した箇所（where はシナリオ名またはプロジェクトルートからの相対パス）。 */
export type AssetUse = { in: "script"; file: string; line: number } | { in: "cast"; who: string } | { in: "config"; where: string } | { in: "text"; where: string; line: number; scenario: boolean };

/** "種別/パス" → 参照箇所リストのマップ。 */
export type AssetUsage = Record<string, AssetUse[]>;

/** アセットファイルまたはフォルダのリネーム要求。参照しているシナリオ行やキャスト定義などもあわせて更新する。 */
export interface AssetRenameRequest {
  kind: string;
  from: string;
  to: string;
}

export interface AssetRenameResult {
  /** 移動されたファイルの新しいパス一覧。 */
  moved: string[];
  /** 参照パスを更新したプロジェクトデータファイル一覧（data/ 配下のファイル名。プラグインがスキーマ宣言したもの）。 */
  data?: string[];
  /** 参照パスを更新したシナリオファイル一覧。 */
  files: string[];
  /** cast.json を更新したかどうか。 */
  cast: boolean;
  /** 自動更新できなかった参照箇所一覧（式内の動的文字列など、手動修正が必要な箇所）。 */
  left: AssetUse[];
  /** 更新した liminalia.json 内のプロパティパス一覧（ui, extra, items などのアセット参照）。 */
  config?: string[];
  /** 更新したプロジェクト CSS ファイル一覧（プロジェクトルートからの相対パス。url() および @import を更新）。 */
  css?: string[];
  /** ⌘Z で元に戻すための Undo ジャーナル ID（POST /undo/apply で使用）。 */
  undo?: string;
}

/** アセット差し替えの結果（POST /assets/replace。画像・音声圧縮後の保存でファイル名や拡張子が変わった際の参照更新結果も含む）。 */
export interface AssetReplaceResult {
  kind: string;
  from: string;
  to: string;
  bytes: number;
  width?: number;
  height?: number;
  /** 参照パスを更新したシナリオファイル一覧。 */
  files: string[];
  /** cast.json を更新したかどうか。 */
  cast: boolean;
  /** 自動更新できなかった参照箇所一覧。 */
  left: AssetUse[];
  /** 更新した liminalia.json 内のプロパティパス一覧。 */
  config?: string[];
  /** 参照パスを更新したプロジェクトデータファイル一覧。 */
  data?: string[];
  /** 更新したプロジェクト CSS ファイル一覧。 */
  css?: string[];
  /** ⌘Z で元に戻すための Undo ジャーナル ID（POST /undo/apply で使用）。 */
  undo?: string;
}

/** アセットを trash（.liminalia/trash/<id>/）へ移動するリクエスト（POST /assets/restore で復元可能）。 */
export interface AssetTrashRequest {
  kind: string;
  path: string;
}

/** 現在の UI 設定をテーマとして保存した結果（POST /ui/theme/save）。同名のプロジェクトテーマが既に存在する場合、上書き指定がなければ保存せず { ok: false, exists: <既存ID> } を返す。 */
export type ThemeSaveResult = { ok: true; id: string } | { ok: false; exists: string };

export interface AssetTrashResult {
  id: string;
  /** 移動したファイルの元のパス一覧。 */
  moved: string[];
  /** ⌘Z で元に戻すための Undo ジャーナル ID（POST /undo/apply。アセット削除時のみ）。 */
  undo?: string;
}

/**
 * 削除済みアイテム 1 件の情報（GET /trash）。
 * kind はアセット種別名のほか、シナリオファイルでは "@scenario"（path は "名前.lim"）、
 * テーマでは "@themes"（path はテーマ ID、name はテーマ名）が入る。folder はフォルダ単位で削除した場合に true。
 */
export interface TrashItem {
  kind: string;
  path: string;
  folder?: true;
  name?: string;
}

/** 削除履歴の 1 操作分のエントリ（POST /assets/restore で id 単位で一括復元する）。items は先頭 20 件までのプレビュー、total は総件数。 */
export interface TrashEntry {
  id: string;
  /** 削除した日時（ISO 8601）。 */
  time: string;
  items: TrashItem[];
  total: number;
}

/** 複数アセットファイルをまとめて trash へ移動するリクエスト（POST /assets/trash-many。同一 id に格納されるため一括復元可能。ファイルのみ対象）。 */
export interface AssetTrashManyRequest {
  items: AssetTrashRequest[];
}

// ---- ボイス割り当て一覧（GET /voices） ----

/** ボイス割り当て対象の台詞行（lim voice-script と同一規則で解決）。exists は音声ファイルの存在有無、pendingAuto は @voice-auto 対象話者で番号未固定の状態を表す。 */
export interface VoiceRow extends VoiceScriptRow {
  exists: boolean;
  pendingAuto: boolean;
  /** 読み取り時点の台詞行テキスト（書き込み前に行内容が変化していないか確認するために保持）。 */
  source: string;
  /** 読み取り時点の直前の @voice 行テキスト（存在しない場合は null）。 */
  voiceSource: string | null;
}

/** ボイス割り当て一覧と、集計時点の各シナリオファイルのハッシュ（書き込み前の競合確認用）。 */
export interface VoiceList {
  rows: VoiceRow[];
  hashes: Record<string, string>;
}

// ---- シナリオファイル操作（POST /files/create, /files/duplicate, /files/rename, /files/trash） ----
// create は { file, text? }、duplicate と rename は { from, to }、trash は { file } → AssetTrashResult（復元は POST /assets/restore）。

export interface ScenarioRenameResult {
  /** ジャンプ先指定を更新した他シナリオファイル一覧。 */
  files: string[];
  /** 参照を更新したプロジェクトデータファイル一覧（data/ 配下のファイル名。プラグインがスキーマ宣言したもの）。 */
  data?: string[];
  /** エントリポイントのファイルだったため liminalia.json の entry を更新したか（開発サーバー再起動後に反映）。 */
  entry: boolean;
  /** 更新した liminalia.json 内のプロパティパス一覧（"entry", "chapters.ch1.files", "extra.replay.<id>" など）。 */
  config?: string[];
  /** liminalia.json 内で自動更新できなかった箇所（リネーム後の名前にマッチしなくなる章定義のワイルドカードなど、手動修正が必要な項目）。 */
  left?: string[];
  /** 参照を更新したシナリオテスト（tests/*.limtest）の結果。 */
  tests?: TestRenameResult;
}

/** リネームに伴って更新したシナリオテスト（tests/*.limtest）の結果。 */
export interface TestRenameResult {
  /** 更新したテストファイル一覧（プロジェクトルートからの相対パス、例: "tests/start.limtest"）。 */
  files: string[];
  /** 自動更新できなかった行一覧（式中の `#ラベル` のみのジャンプ先など、手動修正が必要な箇所。file はプロジェクトルートからの相対パス）。 */
  left: { file: string; line: number }[];
}

/** マクロ（@define）リネームの結果（lim rename macro）。 */
export interface MacroRenameResult {
  /** @define 定義および呼び出し箇所を更新したシナリオファイル一覧。 */
  files: string[];
  /** 更新した総行数。 */
  lines: number;
  /** liminalia.json の commandDefaults のキーを更新したかどうか。 */
  config: boolean;
}

// ---- シーン（ラベル）のリネーム（POST /labels/rename） ----

/** 自動更新できなかったラベル参照箇所とその理由（client/model/label-rename.ts の LeftReason に対応）。 */
export interface LabelLeftRef {
  file: string;
  line: number;
  reason: "expr" | "script" | "plugin" | "conflict" | "ambiguous" | "macro" | "test" | "chapter";
  /** liminalia.json 内の参照の場合はそのプロパティパス（line は 0）。シナリオテスト（reason === "test"）の場合は行番号文字列。 */
  config?: string;
}

export interface LabelRenameResult {
  /** 更新したシナリオファイル一覧（lines にはラベル定義行を含む更新総行数が入る）。 */
  files: string[];
  /** 参照を更新したプロジェクトデータファイル一覧（data/ 配下のファイル名。プラグインがスキーマ宣言したもの）。 */
  data?: string[];
  lines: number;
  /** 更新した liminalia.json 内のプロパティパス一覧（"entry", "extra.replay.<id>" など）。 */
  config: string[];
  /** 開始位置（entry）またはロード直後フック（afterLoad）を更新したか（ゲーム側への反映には再起動が必要）。 */
  entry: boolean;
  /** 翻訳キーを更新した言語コード一覧。 */
  translations: string[];
  /** 自動更新できなかった参照箇所一覧（手動修正が必要）。 */
  left: LabelLeftRef[];
  /** 更新したシナリオテストの結果。 */
  tests?: TestRenameResult;
}

/** POST /scenes/move のリクエスト（シーンの別ファイルへの移動・ファイル分割）。 */
export interface SceneMoveRequest {
  file: string;
  /** 移動対象のシーン（ファイル内で連続して並んでいるラベル名配列）。 */
  labels: string[];
  /** 移動先のシナリオファイル名（存在しない場合は新規作成）。 */
  to: string;
}

export interface SceneMoveResult extends LabelRenameResult {
  /** 移動先ファイルを新規作成したかどうか。 */
  created: boolean;
  /** 実行フローを維持するために自動挿入した行一覧（`@jump`, `@stop`, `@use`）。 */
  joins: { file: string; line: number; text: string }[];
}

// ---- 変数管理（GET /variables, POST /variables/set, POST /variables/rename） ----

/** 1 つの変数の定義・参照情報（シナリオ内で使用されている変数および初期値が設定されている変数）。 */
export interface VariableInfo {
  /** スコープ付き変数パス（例: "game.x"）。 */
  path: string;
  scope: "game" | "system" | "temp";
  /** 初期値（liminalia.json の variables 設定値。未設定時は省略）。 */
  initial?: Value;
  /** 代入箇所（writes）と参照箇所（reads）のファイル・行番号一覧。 */
  writes: { file: string; line: number }[];
  reads: { file: string; line: number }[];
}

/** POST /variables/set は { path, value }（value: null で初期値削除、null 自体を初期値にする場合は keep: true を付与）。POST /variables/rename は { from, to } → { files }。 */

// ---- プロジェクト設定（GET /settings, POST /settings） ----

/** Studio の「プロジェクト」設定タブ（基本設定・ビルド出力設定）で編集対象とする liminalia.json のトップレベルキー一覧。 */
export const SETTINGS_KEYS = ["id", "title", "version", "author", "screen", "entry", "titleScreen", "afterLoad", "allowScript", "saves", "paths", "import", "check", "fmt", "build"] as const;
export type ProjectSettings = Partial<Pick<ProjectConfig, (typeof SETTINGS_KEYS)[number]>>;

/** 設定保存の結果。restart は開発サーバー再起動が必要な項目が起動時点から変更されている場合に true（ビルド時のみ参照される項目は除く）。 */
export interface SettingsResult {
  restart: boolean;
}

/**
 * liminalia.json の部分セクション（ui, extra, 基本・ビルド設定）または翻訳ファイルの読み取り結果。hash は保存時に baseHash として渡す。
 * シナリオ保存と同様に、読み取り後に外部で対象箇所が変更されていた場合は 409 で最新内容を返し、クライアント側でマージして再保存する。
 */
export interface PartRead<T> {
  value: T;
  /** 対象データのハッシュ（liminalia.json のセクションは JSON 文字列化後のハッシュ、翻訳はファイル内容のハッシュ。翻訳ファイル未作成時は null）。 */
  hash: string | null;
}

/** 部分更新の結果。成功時（200）は { ok: true, hash }、競合時（409）は { ok: false, current }（最新内容）。 */
export type PartWrite<T> = { ok: true; hash: string | null } | { ok: false; current: PartRead<T> };

// ---- 設定・翻訳ファイル全体の読み書きと履歴（GET / PUT /part-file, GET /part-file/history, GET /part-file/history/item） ----

/**
 * Undo（⌘Z やトーストの「元に戻す」）および変更履歴パネルが扱う設定系ファイルの識別子。
 * "@config" は liminalia.json、"@lang/<言語>" は翻訳ファイルを指し、変更前のスナップショットは .liminalia/history/ 配下に保持される。
 */
export type PartFileName = "@config" | `@lang/${string}`;

/** PUT /part-file のリクエスト。baseHash は読み取り時の FileText.hash（未作成の翻訳ファイルは空文字列のハッシュ）。翻訳に空文字列を渡すとファイルを削除する。 */
export interface PartFileWriteRequest {
  part: PartFileName;
  text: string;
  baseHash: string;
}

/**
 * PUT /part-file の結果。
 * - 200: { ok: true, hash, restart }（restart は開発サーバー再起動が必要な設定項目が起動時から変わっている場合に true）
 * - 409: { ok: false, current }（読み取り後に外部で変更された場合の最新内容）
 */
export type PartFileWrite = { ok: true; hash: string; restart: boolean } | { ok: false; current: FileText };

// ---- おまけ設定（GET / POST /extra）、翻訳（GET /i18n, GET / PUT /i18n/file, POST /i18n/languages）、プラグイン（GET / POST /plugins） ----

export interface TranslationStatus {
  /** 対応言語一覧（liminalia.json の languages。先頭が原文の言語）。 */
  languages: string[];
  /**
   * 原文以外の各言語における翻訳対象項目（シナリオ本文、選択肢、話者名、設定テキスト）の総数と翻訳済み件数。exists は翻訳ファイルの存在有無。
   * ui はシステム画面の UI 文言の総数と翻訳済み件数（日本語・英語以外の言語のみ）。
   */
  status: Record<string, { total: number; translated: number; exists: boolean; ui?: { total: number; translated: number } }>;
  /** languages 配列のハッシュ（POST /i18n/languages の baseHash に使用）。 */
  hash: string;
}

export interface TranslationView {
  /** 現在のシナリオに同期させた翻訳データ（新規行は空訳で追加し、未使用になった訳は引き継ぎまたは保持した結果。updateTranslation）。 */
  file: TranslationFile;
  /** 翻訳キー → シナリオ上の対応位置のマップ。 */
  where: Record<string, { file: string; line: number }>;
  /** ディスク上の翻訳ファイルと差異があるか（シナリオに合わせて再構成された状態。編集して保存するとこの構成で書き込まれる）。 */
  outdated: boolean;
  /** ディスク上の翻訳ファイルのハッシュ（ファイル未作成時は null）。PUT /i18n/file の baseHash に使用する。 */
  hash: string | null;
}

export interface PluginInfo {
  /** liminalia.json の plugins 配列に記述された指定文字列。 */
  spec: string;
  name: string;
  version: string;
  description: string;
  /** プラグインが提供するエントリポイント一覧（commands, web, import, studio, studio-server など）。 */
  entries: string[];
  /** プラグインが追加するカスタムコマンド名一覧。 */
  commands: string[];
  /** 現在の開発サーバーに読み込み済みかどうか（追加直後は false、サーバー再起動後に読み込まれる）。 */
  loaded: boolean;
  /** プロジェクトフォルダ内に配置されたローカルプラグインかどうか（true なら名前・説明の編集やフォルダ表示が可能。npm パッケージ等は false）。 */
  local: boolean;
  error?: string;
}

/** GET /plugins のレスポンス。hash は liminalia.json の plugins 配列のハッシュ（POST /plugins の baseHash に使用）。 */
export interface PluginList {
  plugins: PluginInfo[];
  hash: string;
}

/** 新規作成するローカルプラグインに含めるエントリポイント種別（commands は常に作成される）。 */
export type PluginPart = "commands" | "web" | "studio";

/** 新規作成するローカルプラグインのテンプレート種別（basic: 最小構成のコマンド、minigame: 途中セーブ・巻き戻し・自動テスト対応の操作画面）。 */
export type PluginTemplate = "basic" | "minigame";

// ---- 公式プラグインカタログ（GET /plugins/catalog, POST /plugins/install） ----

// 公式プラグインをインストールするとプロジェクトの plugins/<id> にコピーされ、liminalia.json の plugins に ./plugins/<id> が追加される（再起動後に有効化）。
/** 公式プラグインの分類（検索・絞り込みに使用）。 */
export type PluginCategory = "effects" | "gameplay" | "studio" | "import" | "publishing" | "ai" | "motion";

/** 公式プラグインの適用範囲。project はビルド後のゲーム本体にも含まれるプラグイン、tool は制作環境（Studio / CLI）専用プラグイン。 */
export type PluginScope = "project" | "tool";

export interface CatalogPluginInfo {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  /** カタログ上の最新公開バージョン。 */
  version: string;
  /** 提供するエントリポイント一覧（commands, web, import, studio, studio-server, cli, build）。 */
  entries: string[];
  /** 用途の分類（省略時は未分類）。 */
  category?: PluginCategory;
  /** 適用範囲（project: ゲーム本編向け / tool: 制作環境向け）。 */
  scope?: PluginScope;
  /** 検索用のキーワード。 */
  tags?: string[];
  /** 提供するコマンド名（@command や lim command など）。 */
  commands?: string[];
  /** プロジェクトの plugins/<id> に導入済みのバージョン（未導入時は null）。 */
  installed: string | null;
  /** liminalia.json の plugins に ./plugins/<id> があるか。 */
  added: boolean;
  /** 導入済みバージョンより新しい公開バージョンがある場合に true。 */
  update: boolean;
  /** インストール不可の理由（エンジンの更新が必要、plugins/<id> に別プラグインが存在するなど）。 */
  error?: string;
  /** この環境ではインストールできない。 */
  unavailable?: true;
}

/** 公式プラグインのインストール結果。 */
export interface CatalogInstallResult {
  spec: string;
  version: string;
}

// ---- キャラクター名・話者名のリネーム（POST /cast/rename） ----

/**
 * キャスト ID または話者名のリネーム要求。
 * - kind === "cast": キャスト ID（cast.json のキーおよびシナリオコマンドのキャスト型パラメータ）を変更
 * - kind === "speaker": 台詞の話者名（cast.json の speakers / speaker およびシナリオ台詞行の先頭話者名）を変更
 */
export interface CastRenameRequest {
  kind: "cast" | "speaker";
  from: string;
  to: string;
  /** キャスト ID（kind === "cast"）変更時に、同名の表示話者名もあわせて to に変更するか（1 つの操作としてまとめて ⌘Z で Undo 可能）。 */
  speakerToo?: boolean;
}

/**
 * キャラクターの参照状況集計。
 * - cast: キャスト ID → 参照しているシナリオ行一覧
 * - speakers: 話者名 → 台詞行数
 * - variants: キャスト ID → 立ち絵セット名 → 差分名 → 使用回数（@chara 等での指定回数。立ち絵セット省略時は既定セットに該当差分があれば既定セット、なければ該当差分を持つ最初のセットに計上）
 */
export interface CastUsage {
  cast: Record<string, { file: string; line: number }[]>;
  speakers: Record<string, number>;
  variants?: Record<string, Record<string, Record<string, number>>>;
  variantUses?: Record<string, Record<string, Record<string, { file: string; line: number; preview?: string }[]>>>;
}

/**
 * マクロの呼び出し箇所（GET /macro/uses?name=）。
 * kind は呼び出し形式（行頭の @名前、@with 名前、本文中のインライン {@名前}）、text は前後空白を除いた行テキスト。ファイル名順・行番号順。
 */
export interface MacroUse {
  file: string;
  line: number;
  kind: "command" | "with" | "inline";
  text: string;
}

/** 指定話者の台詞 1 件（GET /cast/lines、キャラクター画面の「台詞」一覧用）。text はルビの親文字のみを残したプレーンテキスト。 */
export interface SpeakerLine {
  file: string;
  line: number;
  speaker: string;
  text: string;
}

export interface CastRenameResult {
  /** 更新したシナリオファイル一覧。 */
  files: string[];
  /** 参照を更新したプロジェクトデータファイル一覧（data/ 配下のファイル名。プラグインがスキーマ宣言したもの）。 */
  data?: string[];
  /** 更新した総行数。 */
  lines: number;
  /** 更新したシナリオテストの結果（話者名変更に伴う expect text の更新）。 */
  tests?: TestRenameResult;
  /** ⌘Z で元に戻すための Undo ジャーナル ID（POST /undo/apply で使用）。 */
  undo?: string;
}

// ---- ファイル操作の Undo / Redo ジャーナル（server/file-undo.ts） ----

/**
 * ファイル移動・一括書き換え操作（テーマ適用、アセット追加・リネーム・削除、キャスト名変更）の Undo ジャーナル状態（GET /undo/state?id=...）。
 * - "applied": 操作適用済みの状態
 * - "undone": 元に戻した状態
 * - "changed": 操作後に対象ファイルが外部等で変更され Undo/Redo 不可
 * - "gone": 履歴が存在しない（開発サーバー再起動後や保持期限切れ）
 */
export type UndoJournalState = "applied" | "undone" | "changed" | "gone";

/** POST /undo/apply（{ id, to }）の結果。to: "undone" で Undo、"applied" で Redo を実行する。現在の状態が前提と異なる場合は { ok: false, state } を返す。 */
export type UndoJournalApply = { ok: true } | { ok: false; state: UndoJournalState };

/** ファイル操作系 Undo ジャーナルを Studio の編集 Undo スタック（edit-undo.ts の UndoStep.file）に積む際の仮想ファイル名プレフィックス。 */
export const UNDO_JOURNAL_PREFIX = "@files/";

// ---- POST /reload ----

/**
 * 外部変更されたプロジェクトの再読み込み結果。シナリオ、キャスト、アセットは開発サーバーを再起動せず即座に再読み込みできる。
 * プロジェクト設定（liminalia.json）やコマンドプラグインのコードが変更されていた場合は、再起動が必要なため { ok: false, restart } を返す。
 */
export type ReloadResult = { ok: true; project: ProjectInfo } | { ok: false; restart: "config" | "plugins" };

export interface ImportResult {
  /** 未対応タグ、要手修正箇所、構文・コマンドチェックエラーがすべて 0 件で、本文が完全一致したかどうか。 */
  ok: boolean;
  files: number;
  /** 変換元の .ks と本文が一字一句一致したファイル数。 */
  matched: number;
  /** 汎用形式で出力された未対応タグの件数。 */
  unmapped: number;
  /** 手動修正が必要な箇所、再パース時の構文エラー、コマンドチェックエラーの一覧（最大先頭 100 件）。 */
  problems: string[];
  /** インポートレポート全文の出力先ファイルパス。 */
  reportPath: string;
}

// ---- レビューコメント（GET / POST /reviews） ----

/**
 * シナリオ行に紐付くレビューコメントのスレッド。プロジェクトの reviews/<id>.json に 1 スレッド 1 ファイルで保存する
 * （Git で共有でき、複数人が別スレッドを追加してもコンフリクトしない。ゲームのビルド出力には含まれない）。
 * 対象位置は行番号・前後空白を除いた行テキスト・行ハッシュで保持し、行移動時はハッシュ一致で追跡、行書き換え時は類似行を探索する（model/reviews.ts）。
 */
export interface ReviewThread {
  id: string;
  /** シナリオ名（拡張子 .lim なし）。 */
  file: string;
  /** コメント作成時（または再アンカー時）の行番号（1 始まり）。 */
  line: number;
  /** 対象行のテキスト（前後空白を除いた文字列）と、そのハッシュ（@liminalia/lang の textHash）。 */
  text: string;
  hash: string;
  /** 複数行範囲に付与した場合の終端行情報（line, text, hash の仕様は開始行と同一）。 */
  end?: { line: number; text: string; hash: string };
  /** プレビュー画面上で付与したコメントの座標および対象 UI 要素情報（エディタ行に直接付けたコメントや旧形式ファイルでは未定義）。 */
  stage?: ReviewStageMark;
  /**
   * コメントの作成経路。"test-play" はテストプレイウィンドウ（ゲーム側オリジン）から送信されたコメントを表す。
   * ゲーム内スクリプトからも同形式のメッセージを送信可能なため、コメント一覧や AI 対象選択欄で「テストプレイで追加」と明示する（Studio 直接作成時は未定義）。
   */
  via?: "test-play";
  resolved: boolean;
  resolvedBy?: string;
  resolvedAt?: string;
  comments: ReviewComment[];
}

/** プレビュー上でドラッグ選択した矩形領域（画面サイズに対する 0〜1 の相対座標）。 */
export interface ReviewStageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** プレビュー上でドラッグ指定した矢印の終点座標（始点 x, y からの移動・向き指示、0〜1 の相対座標）。 */
export interface ReviewStageArrow {
  toX: number;
  toY: number;
}

/** プレビュー上で選択した要素を生成したコマンドの位置（現在表示中の行とは別の定義元行をたどるために保持）。 */
export interface ReviewStageSource {
  file: string;
  line: number;
}

/**
 * プレビュー画面上で付与したコメントの位置・要素情報。x, y はプレビュー画面内の相対座標（0〜1、左上原点）。
 * box はドラッグ選択した矩形範囲、arrow は移動や向きを示す矢印の終点（ピン単体の場合はどちらも省略）。
 * element はその位置にあった要素の種別（メッセージウィンドウ、名前欄、顔グラフィック、背景、立ち絵、選択肢、メニュー、画像、UI パーツ）と識別名。
 * sourceAt はその要素を表示したコマンドのファイル名と行番号。
 */
export interface ReviewStageMark {
  x: number;
  y: number;
  box?: ReviewStageBox;
  arrow?: ReviewStageArrow;
  element?: { kind: PickDetailKind; name?: string };
  sourceAt?: ReviewStageSource;
}

export interface ReviewComment {
  id: string;
  /** 投稿者名（StudioState.reviewer、未設定時は Git の user.name）。 */
  author: string;
  /** ISO 8601。 */
  time: string;
  body: string;
  /** 最終編集日時（ISO 8601。未編集の場合は省略）。 */
  edited?: string;
  /** テスト配布ビルドのフィードバックからインポートされたコメントのメタデータ（build は送信元ビルドのバージョン・エディション）。 */
  feedback?: { build?: string; recording?: true };
  /** 添付スクリーンショットのファイルパス（reviews/ からの相対パス。GET /reviews/shot?path= で取得）。 */
  image?: string;
}

/** POST /reviews/import の結果。skipped はスキップされた項目とその理由（format: 形式不正 / project: 別プロジェクト / file: 存在しないシナリオ / duplicate: インポート済み）。 */
export interface FeedbackImportResult {
  imported: number;
  skipped: { name: string; reason: "format" | "project" | "file" | "duplicate" }[];
  list: ReviewList;
}

export interface ReviewList {
  /** スレッド一覧（作成日時の古い順）。 */
  threads: ReviewThread[];
  /** 現在の Studio でコメント投稿時に使われる投稿者名（未設定時は空文字列）。 */
  author: string;
}

/** POST /reviews のリクエストペイロード（レスポンスは更新後の ReviewList）。 */
export type ReviewAction =
  /** end は複数行範囲にコメントを付ける場合の終端行番号と行テキスト。 */
  | {
      kind: "create";
      file: string;
      line: number;
      text: string;
      body: string;
      end?: { line: number; text: string };
      /** プレビュー画面上で付けた場合の画面内座標と対象要素。 */
      stage?: ReviewStageMark;
      /**
       * テストプレイウィンドウから送信されたコメントの通知 ID（TEST_PLAY_COMMENT_ID 形式）。
       * スレッド ID が testPlayThreadId(id) に固定され、同一 ID のスレッドが既に存在する場合は重複書き込みせず 409 を返す
       * （複数タブやスマホが同時接続していても 1 度だけ保存される）。保存されたスレッドには via: "test-play" が付与される。
       */
      testPlay?: string;
    }
  | { kind: "reply"; id: string; body: string }
  | { kind: "resolve"; id: string; resolved: boolean }
  /** コメントを削除する（スレッド内のコメントが 0 件になった場合はスレッド自体も削除）。 */
  | { kind: "delete"; id: string; comment: string }
  /** 投稿済みの自分のコメント本文を編集する。 */
  | { kind: "edit"; id: string; comment: string; body: string }
  /** シナリオ編集で行が変わったスレッドを現在の行位置へ再アンカーする（範囲コメントの場合は end も更新）。 */
  | { kind: "anchor"; id: string; line: number; text: string; end?: { line: number; text: string } };

// ---- AI エージェント連携（STUDIO_API/agents/...、server/agents.ts） ----

/** AI タスクの実行レコード（@liminalia/agents が管理。型定義は ./agent-types.ts）。 */
export type AgentTaskView = import("./agent-types.ts").TaskRecord;
export type AgentCatalogView = (import("./agent-types.ts").AgentDefinition & { found: string | null })[];

// ---- 開発サーバーからクライアントへのプッシュイベント（STUDIO_EVENT） ----

export type StudioEvent =
  /**
   * ディスク上のシナリオファイルが変更された通知（外部エディタ、AI、再インポート、Studio からの保存）。
   * Studio 経由の書き込み時は by に書き込み元ウィンドウの ID（STUDIO_WINDOW_HEADER）が入り、書き込み元は自身の通知を読み飛ばす。
   */
  | { type: "file-changed"; file: string; hash: string; by?: string }
  | { type: "file-added"; file: string; by?: string }
  | { type: "file-removed"; file: string; by?: string }
  /** cast.json が変更された。 */
  | { type: "cast-changed" }
  /** liminalia.json の変数初期値が変更された。 */
  | { type: "variables-changed" }
  /** liminalia.json（変数初期値以外）、翻訳ファイル、またはボイス番号ロックが変更された（再チェックを実行する）。 */
  | { type: "config-changed" }
  /** アセットフォルダ内のファイルが追加・削除・更新された。 */
  | { type: "assets-changed"; paths?: string[] }
  /**
   * チェック対象となる画面関連ファイル（プロジェクト CSS と @import 先、url() 参照先、画面テンプレート HTML、画面スクリプト JS）が変更された
   * （外部編集・Studio 内保存の両方を含む。再チェックと「ゲームの画面」タブの再読み込みを行う）。
   */
  | { type: "screens-changed" }
  /** プロジェクトデータ（paths.data 配下の .json）が変更された。Studio からの保存時は by に書き込み元ウィンドウ ID が入る。 */
  | { type: "data-changed"; name: string; by?: string }
  /** レビューコメント（reviews/）が変更された（Studio からの保存および Git 経由の更新を含む）。 */
  | { type: "reviews-changed" }
  /** Studio の共有メタデータ（.liminalia/shared.json）が変更された（Git 経由で取り込んだ共同制作者の変更を含む）。 */
  | { type: "studio-state-changed" }
  /** AI タスクの状態が更新された（@liminalia/agents の TaskRecord。クライアント側で同一 id のレコードを差し替える）。 */
  | { type: "agent-task"; task: AgentTaskView };

// ---- Web プレイヤー（プレビュー iframe / ポップアップ）との postMessage 通信 ----

/** プレビュー内でのみ適用する未保存の編集中シナリオテキスト。 */
export interface StageDraft { file: string; text: string }
export interface StageSequence { file: string; through: number; hold: number }

/**
 * Studio → プレイヤー（`/?play=1` で Studio 内に並列表示したドラフト比較用プレイヤー）への操作メッセージ。
 * 複数案のプレイヤーを同じ操作で同期進行させる。Studio オリジンの親ウィンドウからのメッセージのみ受け付ける。
 */
export type PlayMessage =
  /**
   * 1 ステップ進める。メッセージクリック待ちなら次ページへ進め、選択肢表示中なら choose と完全一致（なければ部分一致）する選択肢を選ぶ。
   * 該当する選択肢がない場合は自動選択せずユーザーの選択を待つ。
   */
  { type: "liminalia:play-step"; choose?: string };

/** Studio → プレビュー用プレイヤー（`/?studio=1` で起動したもの）への制御メッセージ。 */
export type StageMessage =
  /** 指定したセーブ状態から開始し、対象ページを表示した時点（クリック待ち状態）で停止する。 */
  | { type: "liminalia:stage-show"; save: SaveData; draft?: StageDraft; sequence?: StageSequence; /** 元シナリオのバージョン識別子（同一バージョンであればプレビュー側のシナリオキャッシュを再利用できる）。 */ source?: string }
  /**
   * テキストを表示せず、コマンド行実行直後のステージ状態（背景・立ち絵など）だけを描画する。
   * シナリオ実行エンジンは進めず、進行中の再生を停止したうえで描画層の復元（ロード時と同じ restore およびプラグインの restorers）のみを行う（メッセージ欄は空）。
   */
  | { type: "liminalia:stage-still"; stage: StageState; next?: SaveData; draft?: StageDraft; /** 元シナリオのバージョン識別子（still 状態からクリックで再生を進めた際のキャッシュ判定に使用）。 */ source?: string }
  | { type: "liminalia:stage-cast"; cast: Cast }
  | { type: "liminalia:stage-images"; paths?: string[] }
  /**
   * プレビューを一時停止する。現在の画面表示を保ったまま音声（BGM / SE / 動画）と進行中の演出（アニメーション、文字送り、オート、待機）を停止し、
   * プレビューへの入力も無効化する。一時停止中、Studio は stage-show / stage-still を送信しない。
   */
  | { type: "liminalia:stage-pause" }
  /** 一時停止中のプレビューを再開する（Studio はこの直後に現在のカーソル行の状態を再送する）。 */
  | { type: "liminalia:stage-resume" }
  /** プレビューの音声ミュートを切り替える（再生自体は止めず消音のみ。プレビュー再読み込み後も維持される）。 */
  | { type: "liminalia:stage-mute"; muted: boolean }
  /** 編集ウィンドウが背面の間だけ、埋め込みプレビューのクリック待ち表示の反復描画を休止する。 */
  | { type: "liminalia:stage-idle"; idle: boolean }
  /**
   * 全ファイルのブレークポイント一覧を設定する。プレビュー上でプレイ進行中に対象行のコマンド実行直前に到達すると一時停止し、
   * stage-break を返す。stage-resume でそのコマンドから実行を再開する。
   */
  | { type: "liminalia:stage-breakpoints"; points: { file: string; line: number; /** 停止条件の式（評価結果が truthy のとき、または構文・評価エラー時に停止する）。 */ cond?: string }[] }
  /** ブレークポイント停止中に現在のコマンドを 1 つ実行し、次のコマンド直前で再び停止する（ステップ実行。停止中でなければ何もしない）。 */
  | { type: "liminalia:stage-step" }
  /** 指定したページ群のテキストがメッセージウィンドウからあふれるかを現在の画面サイズ・UI 設定・テーマで計測する（結果は stage-measured で返す）。 */
  | { type: "liminalia:stage-measure"; id: number; pages: MeasurePage[] }
  /**
   * プレビュー内で動作中のランタイム変数（game. / temp. / system.）の値を書き換える（シナリオファイルや設定の初期値は変更しない）。
   * ブレークポイントや一時停止中にも適用でき、再開後は変更後の値で進行する（stage-show / stage-still で再構築すると元に戻る）。応答として stage-var-set を返す。
   */
  | { type: "liminalia:stage-set-var"; path: string; value: Value }
  /** 別ウィンドウプレビューのコンテンツ領域を指定サイズに変更する（ポップアップウィンドウ側が自身で resizeTo を実行）。 */
  | { type: "liminalia:stage-resize"; width: number; height: number }
  /** 別ウィンドウプレビューへコメント機能の状態（未解決件数、現在行のピン一覧、AI 機能の有無、要素種別ラベル）を同期する。 */
  | {
      type: "liminalia:stage-comment-state";
      open: number;
      ai: boolean;
      line: { file: string; line: number } | null;
      pins: { id: string; n: number; x: number; y: number; box?: ReviewStageBox; arrow?: ReviewStageArrow }[];
      labels?: Partial<Record<PickDetailKind, string>>;
    }
  /** Studio の「コメント」ボタンから別ウィンドウプレビューのコメントモード ON/OFF を切り替える。 */
  | { type: "liminalia:stage-comment-mode"; active: boolean }
  /** 別ウィンドウプレビューから送信されたコメントの保存結果を返す。 */
  | { type: "liminalia:stage-comment-ack"; id: string; ok: boolean; error?: string }
  /** Studio の @camera オーバーレイから、カメラ変形の一時リセット（等倍表示）・ライブ反映・試写再生を制御する。 */
  | {
      type: "liminalia:stage-camera-preview";
      mode: "neutral" | "live" | "play" | "clear";
      camera?: StageState["camera"];
      from?: StageState["camera"];
      durationMs?: number;
      ease?: string;
      yoyo?: boolean;
      restore?: "neutral" | "live";
    };

/**
 * プレビュー用プレイヤー → Studio への応答メッセージ。
 * stage-shown の at は表示を開始したページ（または選択肢）のシナリオ位置。到達前にシナリオが終了した場合は null（カスタム画面が位置を通知しないまま待機上限に達した場合はランタイムの現在位置）。
 * `?studio=1` で動作中のプレイヤーは、ユーザーがプレビュー画面をクリックするまでフォーカスを奪わない。
 */
export type StageReply =
  | { type: "liminalia:stage-ready" }
  | { type: "liminalia:stage-shown"; draftSource?: string; at: { file: string; line: number } | null; system?: Record<string, Value> }
  /** stage-still によるステージ描画が完了した。 */
  | { type: "liminalia:stage-still-shown" }
  /** stage-measure によるテキストあふれ計測結果（pages と同じ並び順）。 */
  | { type: "liminalia:stage-measured"; id: number; results: { overflow: boolean; lines: number; fits: number }[] }
  /** stage-pause / stage-resume / stage-mute 適用後の現在の一時停止・ミュート状態。 */
  | { type: "liminalia:stage-controlled"; paused: boolean; muted: boolean }
  /**
   * プレビュー内でのプレイ操作（クリック、オート、スキップ、選択肢選択）によって次のページまたは選択肢の表示に進んだ通知。
   * Studio が stage-show で要求した最初のページ（stage-shown で応答）や stage-still 表示時には送信されない。エディタカーソルの追従に使用する。
   * played はそのページ到達時点のランタイム状態（追従先の行インスペクタやルート表示に使用。ランタイム非稼働時は null）。
   */
  | { type: "liminalia:stage-progress"; at: { file: string; line: number }; played: StagePlayed | null }
  /** ブレークポイント行のコマンド実行直前で停止した通知（stage-resume で再開）。played は停止時点のランタイム状態。 */
  | { type: "liminalia:stage-break"; at: { file: string; line: number }; played: StagePlayed | null }
  /** stage-set-var の適用結果。at はプレビューが現在表示中の行、played は更新後のランタイム状態。代入失敗時（ランタイム非稼働や不正パス）は error に理由が入る。 */
  | { type: "liminalia:stage-var-set"; path: string; value: Value; at: { file: string; line: number } | null; played: StagePlayed | null; error?: string }
  /** 別ウィンドウプレビュー内で入力されたコメントを Studio へ送信する（保存、スクリーンショット撮影、AI 欄への連携は Studio 側が実行）。 */
  | { type: "liminalia:stage-comment-submit"; id: string; body: string; shot: boolean; ai: boolean; stage: ReviewStageMark }
  /** 別ウィンドウプレビュー側でコメントモードの ON/OFF が切り替えられた通知。 */
  | { type: "liminalia:stage-comment-mode"; active: boolean };

/**
 * プレビュー上でプレイを進めて到達したページ（または選択肢）時点のランタイム状態。
 * 変数の代入元（assigned）と選択履歴（choices）は最後の stage-show 以降の差分のみを保持し、Studio 側で開始行の状態にマージして表示する。
 */
export interface StagePlayed {
  /** そのページ（または選択肢）から再開するためのセーブデータ（LineState.save と同じタイミング。ステージ状態は save.stage、ゲーム変数は save.game）。 */
  save: SaveData;
  temp: Record<string, Value>;
  /**
   * 開始ページ以降に代入された変数パス（例: "game.trust"）→ 最終代入箇所のマップ（後から代入されたものほど後ろに並ぶ）。
   * カスタム画面がランタイムに SystemEnv.onAssign を渡していない場合は空オブジェクト。
   */
  assigned: Record<string, Origin>;
  /** 開始ページ以降に選択した選択肢の履歴（選択順。option は表示された選択肢内のインデックス）。 */
  choices: RouteStep[];
  /** ランタイムが保持している system スコープ変数のマップ。 */
  system?: Record<string, Value>;
}

/**
 * UI 設定プレビュー（プレイヤーの `?ui-preview=`）が Studio へ返す設定反映チェック（@liminalia/web の ui-probe.ts）において、
 * プラグインによる差し替え対象となり得る画面・要素の識別子（WebPlugin の title, splash, screens の各フック、およびクリック待ちアイコン glyph）。
 */
export type Replaceable =
  | "title"
  | "splash"
  | "config"
  | "saveload"
  | "backlog"
  | "menuBar"
  | "menu"
  | "confirm"
  | "ending"
  | "extra"
  | "flowchart"
  | "indicator"
  | "archive"
  | "toast"
  | "choice"
  | "name"
  | "dialog"
  | "help"
  | "items"
  | "glyph";

export interface UiReport {
  type: "liminalia:ui-report";
  /** プラグインによって差し替えられている画面・要素 → プラグイン名のマップ。 */
  replaced: Partial<Record<Replaceable, string>>;
  /** 反映確認を実施した UI 設定項目パス一覧（例: "text.size"。プレビュー上に該当 DOM 要素が存在しない項目は含まれない）。 */
  probed: string[];
  /** 確認した項目のうち、値を変更しても視覚的な変化がなかった項目パス一覧（カスタム CSS 等で上書きされている項目）。 */
  ignored: string[];
}

// ---- システム画面プレビュー（標準画面をダミーデータで表示する ?ui-preview=screen、@liminalia/web の screen-preview/） ----

/** 画面プレビューのサンプルデータ状態（filled: 通常データあり / empty: 空状態 / long: 長文テキスト・長い名前）。 */
export type ScreenSampleState = "filled" | "empty" | "long";

/**
 * 標準システム画面のメタデータ（GET STUDIO_API/screens。@liminalia/web の system/screen-catalog.ts と screen-preview/samples.ts に対応）。
 * エディタパッケージは Web 描画層に直接依存しないため、開発サーバー起動時に setScreenTable で注入される。
 * texts / theme / classes / vars / replace は画面カスタマイズの各レイヤー（docs/screens.md）に対応する。
 */
export interface ScreenInfo {
  id: string;
  name: { ja: string; en: string };
  /** 画面を提供するパッケージ（"web": 標準システム画面 / "std": 標準コマンドプラグイン）。 */
  owner: "web" | "std";
  /** 単体プレビューで表示可能かどうか（表示不可の場合は why に理由が入る）。 */
  opens: boolean;
  /** "filled" 以外に切り替え可能なサンプルデータ状態の一覧。 */
  states: Exclude<ScreenSampleState, "filled">[];
  why?: { ja: string; en: string };
  texts: readonly string[];
  theme: readonly string[];
  classes: readonly string[];
  vars: readonly string[];
  systemVars?: boolean;
  /** システム画面共通の CSS カスタムプロパティ名一覧（systemVars が有効な画面のみ。CSS エディタの入力補完に使用）。 */
  systemVarNames?: readonly string[];
  replace: readonly string[];
  /** 画面内の選択可能な UI パーツ一覧。詳細度の高い子要素から順に並ぶ（クリック要素から closest で探索し最初に一致したものを採用するため）。 */
  parts: readonly ScreenPartInfo[];
}

/** 画面内の個別 UI パーツ定義（@liminalia/web の system/screen-catalog.ts の ScreenPart に対応）。 */
export interface ScreenPartInfo {
  name: { ja: string; en: string };
  /** UI パーツに対応する CSS セレクタ。 */
  selector: string;
  /** このパーツの見た目を制御するテーマ設定項目（ui 設定内のパスと対応する CSS カスタムプロパティ名。空配列ならテーマ設定からは変更不可）。 */
  values: readonly { path: string; var?: string }[];
}

/**
 * システム画面プレビュー（`?ui-preview=screen`）から Studio へ送信される表示状態レポート。再表示のたびに "loading" から順に通知される。
 * 自動スクリーンショット撮影ツールからも `window.__liminaliaScreenPreview` および `<html>` の `data-lm-screen-preview` 属性（"ready" | "failed"）で同じ状態を参照できる。
 */
export interface ScreenPreviewReport {
  layout?: ScreenLayoutIssue[];
  type: "liminalia:screen-preview";
  /** 画面 ID（ScreenInfo.id）。 */
  screen: string;
  state: ScreenSampleState;
  /** 表示状態（loading: 読み込み中 / ready: 表示完了 / failed: 表示失敗、理由は problems に格納）。 */
  status: "loading" | "ready" | "failed";
  /** プラグインが差し替えた全画面のマップ（画面 ID → プラグイン名）。 */
  replaced: Record<string, string>;
  /** 画面を開けなかった理由およびページ内で発生した未捕捉例外メッセージ一覧。 */
  problems: string[];
  /** プレビューページのインスタンスごとに変化する識別子（リロード前後を Studio が判別するために使用）。 */
  page?: string;
}

/**
 * Studio からシステム画面プレビューへ送るライブプレビュー更新メッセージ。
 * screen-draft はスライダー操作中などの未保存プレビュー用で、渡された ui 設定を即時反映する（保存時は開発サーバーの変更イベント経由で再読み込みされる）。選択中テーマはその上に重ねて適用される。
 * - css: パーツ編集パネルの未保存 CSS ルール文字列（プロジェクト CSS の末尾に追加適用。空文字列で解除、省略時は現状維持）
 * - cssFile: CSS エディタで編集中の未保存ファイル内容（file は ui.css 上のパス、url() はプレビュー用 URL に解決済み。未登録ファイルなら末尾に追加、null で解除、省略時は現状維持）
 * - template: テンプレートエディタで編集中の未保存 HTML（screen は ui.templates のキー。その画面のテンプレートとして差し替えて画面を再描画。null で解除、省略時は現状維持）
 */
export type ScreenPreviewMessage = { type: "liminalia:screen-draft"; ui: UiConfig; css?: string; cssFile?: { file: string; css: string } | null; template?: { screen: string; html: string } | null };

// ---- 画面テンプレートのカスタマイズ（「ゲームの画面」タブのテンプレート欄、docs/design/screen-templates.md） ----

/** 対象画面を上書きしているプラグイン情報（複数ある場合は後に登録されたプラグインが優先。テーマ同梱フックの場合は theme にテーマ名が入る）。 */
export interface ScreenOverride {
  plugin: string;
  /** 画面を差し替えているフック名（"screens.confirm", "system" など）。 */
  hook: string;
  theme?: string;
}

/** 画面のテンプレート HTML とスクリプト JS の登録・ファイル状態（GET /screens/files）。 */
export interface ScreenFiles {
  screen: string;
  /** ui.templates に有効なパスとして登録されているかどうか。 */
  registered: boolean;
  /** ui.templates に記述されているが無効な設定値（.html 以外の拡張子やプロジェクト外のパスなど。問題なければ null）。 */
  misregistered: string | null;
  template: { file: string; text: string | null };
  script: { file: string; text: string | null };
  /** テンプレートファイルの絶対パス（デスクトップ版 Studio でフォルダを開く操作に使用）。 */
  path: string;
  overriddenBy: ScreenOverride | null;
}

/** 標準画面テンプレートをプロジェクトへコピーした結果（POST /screens/copy）。 */
export interface ScreenCopyResult {
  file: string;
  parts: string[];
  registered: boolean;
  undo?: string;
}

/** 画面テンプレートを標準状態に戻した結果（POST /screens/reset）。moved は退避のためにリネームして残したファイル一覧。 */
export interface ScreenResetResult {
  unregistered: boolean;
  moved: { from: string; to: string }[];
  undo?: string;
}

/** コピー元の標準テンプレートのバージョンから現在のエンジン標準テンプレートまでの変更内容（@liminalia/project/screen-copy の StandardChange と同一構造）。 */
export type ScreenStandardChange = { from: number | undefined; now: number; diff: string } | { from: number | undefined; now: number; missingOriginal: true };

/** 標準テンプレートとの差分情報（GET /screens/diff、lim screens diff と同一内容）。 */
export interface ScreenDiffInfo {
  screen: string;
  file: string;
  parts: { part: string; version: number | undefined; standardVersion: number | undefined; authorDiff: string; standardChange: ScreenStandardChange | null }[];
}

// ---- レイアウト編集（UI プレビュー ?ui-preview=page|choice&layout=1、@liminalia/web の layout-probe.ts） ----

/** 矩形（px）。 */
export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** プレビュー上でドラッグ配置可能な要素種別。hudButton と hudText は常駐 UI（@hud-button / @hud-text コマンド行のパラメータを更新）。 */
export type LayoutKind = "message" | "name" | "face" | "choices" | "menuBar" | "sprite" | "hudButton" | "hudText";

/** 立ち絵のレイアウト編集用メタデータ（cast.json 内の該当差分の frame 立ち位置を更新するために使用）。 */
export interface LayoutSprite {
  who: string;
  appearance: string;
  variant: string;
  /** 立ち位置名（left, center, right など）。 */
  at: string;
  /** 差分に枠（frame）設定があるか（未設定の場合は画像の元サイズで画面下部中央に配置される）。 */
  framed: boolean;
  /** 画像の元サイズ（frame を新規作成する際の基準サイズに使用）。 */
  natural: { width: number; height: number };
  /** 立ち位置指定で配置されているか（auto 配置や @chara の x, y 直接指定の立ち絵は frame を変更しても移動しないため false）。 */
  movable: boolean;
}

/**
 * プレビュー上の個別レイアウト編集対象。rect はプレビュー iframe ビューポート内の矩形座標（px）。
 * values は現在の設定値（px）:
 * - UI 要素は UI 座標系（message: x, y, width, height / name: x, y / face: x, y, width, height / choices: y, width / menuBar: x, y）
 * - 立ち絵・常駐 UI はステージ座標系（sprite: 枠左上の x, y / hudButton: x, y, width, height / hudText: x, y）
 */
export interface LayoutItem {
  id: string;
  kind: LayoutKind;
  rect: LayoutRect;
  values: Record<string, number>;
  sprite?: LayoutSprite;
  /** 常駐 UI 要素の識別名（@hud-button / @hud-text の name パラメータ）。 */
  hud?: string;
}

/** プレビューから Studio へ通知される現在のレイアウト情報。stage はページ内のステージ矩形（px）、screen はゲームの論理画面サイズ、uiScale は UI レイヤーの拡大率。 */
export interface LayoutReport {
  type: "liminalia:layout-report";
  stage: LayoutRect;
  screen: { width: number; height: number };
  uiScale: number;
  items: LayoutItem[];
}

/**
 * Studio からレイアウト編集用プレビューへのメッセージ。
 * - layout-probe: 現在のレイアウト計測結果（LayoutReport）の送信を要求する
 * - layout-draft: ドラッグ中の未保存プレビュー反映（ui は UI 設定の即時適用、sprites はステージ座標 px での立ち絵オフセット、hud は "button:<名前>" / "text:<名前>" の一時座標・サイズ適用。空の sprites でオフセット解除）
 */
export type LayoutMessage =
  | { type: "liminalia:layout-probe" }
  | { type: "liminalia:layout-draft"; ui?: UiConfig; sprites?: Record<string, { dx: number; dy: number }>; hud?: Record<string, Partial<LayoutRect>> };

/** 文字数統計と表記ゆれ候補の集計レポート（GET /stats、lim stats と同一の集計結果）。 */
export interface TextReport {
  stats: TextStats;
  variants: VariantGroup[];
  /** 無視リストに登録済みの表記ゆれグループ（liminalia.json の stats.variants.ignore。POST /stats/unignore で解除可能）。 */
  ignored: string[];
  /** パック（packs/<フォルダ>/scenario）内のシナリオ名一覧（`packs/<フォルダ>/scenario/<シナリオ名>`）。Studio では編集できないため参照位置の表示のみ行う。 */
  packFiles?: string[];
}

// ---- スクリーンショット撮影（POST /shot）とパフォーマンス計測（POST /profile） ----

/**
 * ヘッドレスブラウザ（Chromium）が見つからない場合の HTTP ステータスコード（POST /shot, POST /profile）。
 * Studio はこのステータスを受け取ると Chromium の導入手順を表示する（デスクトップ版 Studio は内蔵 Electron を使用するため発生しない）。
 */
export const CHROMIUM_MISSING_STATUS = 424;

/**
 * POST /shot のリクエスト。プレビューに直近で送信した表示状態（stage-show のセーブまたは stage-still のステージ状態）を、
 * プロジェクトの論理画面サイズ（liminalia.json の screen）で開いたヘッドレスプレイヤーで再現して撮影し、
 * `exports/shots/<ファイル>-<行>.png` に保存する（同名ファイルがある場合は -2, -3... の連番を付与）。
 */
export interface ShotRequest {
  /** 出力ファイル名に使用するシナリオ名と行番号。 */
  file: string;
  line: number;
  /** プレイヤーに再現させる表示メッセージ（stage-show または stage-still）。 */
  show: Extract<StageMessage, { type: "liminalia:stage-show" | "liminalia:stage-still" }>;
  /** プレビューに適用中の未保存キャスト定義（キャラクター画面での編集中プレビュー用。省略時は cast.json を使用）。 */
  cast?: Cast;
}

export interface ShotResult {
  /** 保存された画像ファイルのパス（プロジェクトルートからの "/" 区切り相対パス）。 */
  path: string;
  width: number;
  height: number;
}

/** POST /profile のリクエスト（lim profile と同等のパフォーマンス計測）。 */
export interface ProfileRequest {
  /** 計測開始位置（`ファイル[#ラベル]`。省略時は liminalia.json の entry）。 */
  target?: string;
  /** 自動進行して計測するページ数（1〜200、既定値 30）。 */
  pages?: number;
}

/** 1 ページごとのパフォーマンス計測サンプル。 */
export interface ProfileSample {
  page: number;
  /** 計測時点のシナリオ位置（"ファイル:行"）。 */
  at: string;
  fps: number | null;
  memory: number | null;
  dom: number;
  /** そのページ到達までに読み込まれたリソース総数（画像、音声、動画、フォント、その他の合計）。 */
  resources: number;
  longFrames: number;
}

export type ProfileResourceKind = "image" | "audio" | "video" | "font" | "other";

/** パフォーマンス計測レポート（lim profile の出力ファイル `計測.json` / `--lang en` 時の `profile.json` と同一形式）。 */
export interface ProfileReport {
  target: string;
  pages: number;
  samples: ProfileSample[];
  summary: {
    fps: { average: number | null; min: number | null };
    frames: { count: number; long: number; longest: number };
    longTasks: { count: number; total: number } | null;
    memory: { start: number | null; end: number | null; max: number | null; limit: number | null };
    dom: { max: number };
    resources: Record<ProfileResourceKind, { count: number; bytes: number }>;
    slowest: { name: string; kind: ProfileResourceKind; ms: number; bytes: number }[];
  };
}

/**
 * 画面プレビューやビジュアルリグレッションテストで検出されたレイアウト上の問題（画面外への飛び出し、クリッピング、要素同士の重なり）。
 * （※ POST /profile が NDJSON ストリームで返す進捗・完了イベントは末尾の ProfileEvent を参照。クライアントが接続を切断した場合はファイル出力せずブラウザを閉じて計測を中断する）
 */
export type ScreenLayoutIssue = { kind: "outside" | "clipped"; label: string } | { kind: "overlap"; label: string; other: string };

/** ビジュアルリグレッションテスト（POST /regress、保存先は lim regress と共通の .liminalia/regress）の結果。ratio は差分ピクセルの割合（0〜1）。 */
export interface RegressResult {
  /** 撮影した総シーン数。 */
  scenes: number;
  /** ベースライン画像から変化があったシーン一覧（差分率の大きい順。file は diff / current / baseline 画像のファイル名）。 */
  changed: { scene: string; file: string; ratio: number }[];
  /** ベースライン画像が未作成だったため新規ベースラインとして保存したシーン一覧。 */
  added: string[];
  failed: { scene: string; error: string }[];
  layout?: { scene: string; issues: ScreenLayoutIssue[] }[];
  /** 現在の描画結果でベースライン画像を上書き更新したかどうか（更新モード時は比較を行わない）。 */
  updated: boolean;
}

/** POST /regress が NDJSON ストリームで順次返す進捗・完了イベント。 */
export type RegressEvent = { type: "progress"; done: number; total: number; scene: string } | { type: "done"; result: RegressResult };

/** POST /voice-lock の実行結果（lim voice-lock と同等）。speakers が空配列の場合は固定対象のボイスが存在しない。 */
export interface VoiceLockResult {
  /** 書き出したロックファイルのプロジェクトルートからの相対パス。 */
  path: string;
  speakers: string[];
  total: number;
  kept: number;
  captured: number;
  carried: number;
  added: number;
  /** 分岐ルートによって番号が変動した台詞および他台詞と同一番号が重複割り当てされた台詞の一覧（収録済み音声との整合確認用）。パック内シナリオの場合は pack に `packs/<フォルダ>`、file にパック内 scenario からのシナリオ名が入る。 */
  varied: { file: string; line: number; speaker: string; n: number; pack?: string }[];
  /** シナリオを含むパックが多数ある場合に組み合わせ爆発を避けてスキップしたパック組み合わせ数（@liminalia/lang の skippedPlaySets）。 */
  skippedSets: number;
}

export type ProfileEvent =
  | { type: "progress"; page: number; pages: number; at: string }
  | { type: "done"; report: ProfileReport; folder: string; file?: string };
