import type { VideoScene } from "./video-scenes.ts";
import type { GuideId } from "./export-guide.ts";
import type { ReleaseInfo } from "./release.ts";

/**
 * エクスポート・動画書き出し画面（dist/pages/export.html）とメインプロセス間の IPC インターフェース定義（preload-export が `window.liminaliaExport` に公開）。
 */

export type ExportTargetId = "browser" | "mac" | "windows" | "linux" | "android" | "ios";

export interface ExportTarget {
  id: ExportTargetId;
  /** 現在のホスト環境でこのターゲットをエクスポート可能かどうか（不可の場合は note に理由が入る）。 */
  available: boolean;
  note?: string;
}

export interface ExportState {
  title: string;
  entry: string;
  /** プロジェクトのビルド出力先ディレクトリ（既定はプロジェクト内の `dist`）。 */
  outDir: string;
  /** 出力先ディレクトリが既に存在するか（未作成時は「出力先を開く」ボタンを非表示にする）。 */
  outDirExists: boolean;
  targets: ExportTarget[];
  /** 現在エクスポート系ジョブが実行中かどうか（ウィンドウ再表示時の状態復元用）。 */
  running: boolean;
  /** これまでに蓄積された進捗ログ行（ウィンドウ再表示時の復元用。ビルドプロセスが出力した日本語テキスト）。 */
  log: string[];
  /** 出力実行ファイル名の決定に使用するプロジェクト識別情報（liminalia.json の id, title, build.executableName）。 */
  names: { id: string; title: string; build?: { executableName?: string } };
  /** 実行中のホスト OS（出力先パスやファイルマネージャー表記の切り替えに使用）。 */
  host: "windows" | "mac" | "linux";
  /** 選択可能なエディション名一覧（liminalia.json の build.variants のキー。体験版・製品版など、未定義時は空配列）。 */
  editions: string[];
  /** Steam 連携設定（liminalia.json の build.steam。既定 App ID、バリアント別 App ID、プラグイン導入状態）。 */
  steam?: { appId: number; variants: Record<string, number>; integration: boolean; installed: boolean };
  /** エクスポートに関連する保護・セーブ設定（画面上で確認でき、クリックで Studio の該当設定欄へジャンプ可能）。 */
  settings: { encrypt: boolean; savesLocation?: "user" | "portable"; savesProtect: boolean };
  /** 配布アーカイブ形式の出力設定（liminalia.json の build.mac.zip, build.mac.dmg, build.browser.zip。lim build と共通）。 */
  packaging: Record<PackagingId, boolean>;
  /** バージョン番号、アイコン、コード署名の設定状態（クリックで Studio の該当設定欄へジャンプ可能）。 */
  release: ReleaseInfo;
}

/** 配布アーカイブ形式オプションの識別子（macOS 版 zip / dmg、ブラウザ版 zip）。 */
export type PackagingId = "macZip" | "macDmg" | "browserZip";

/** 実行ジョブ種別（export: 通常ビルド / patch: 差分パッチ生成 / playtest: ブラウザ版の自動通しプレイ検証 / video: 動画書き出し）。 */
export type ExportJobKind = "export" | "patch" | "playtest" | "video";

export type ExportEvent = { type: "line"; text: string } | { type: "done"; ok: boolean; outputs: string[]; message?: string; kind: ExportJobKind };

export interface VideoRequest {
  start: string;
  out: string;
  split: "none" | "file" | "chapter";
  pages: number;
  readMs: number;
  auto: boolean;
  audio: boolean;
  until: string;
  endFile: string;
  range: "pages" | "file" | "label" | "all";
  showLine: boolean;
  avoidBadEndings: boolean;
  mode: "new" | "resume" | "redo";
  redo: number;
  choose: string;
}

export interface ExportApi {
  state(): Promise<ExportState>;
  /**
   * エクスポートを開始する。
   * - steam: Steam バリアント名（build.steam.variants のキー）または "off"（省略時は既定の App ID）
   * - edition: エディション名（build.variants のキー、`lim build --variant` 相当。省略時は標準ビルド）
   * - feedback: テスト配布用のフィードバック送信 UI を組み込むか（`lim build --feedback` 相当）
   */
  start(targets: ExportTargetId[], steam?: string, edition?: string, feedback?: boolean): Promise<void>;
  installSteam(): Promise<boolean>;
  cancel(): Promise<void>;
  recordVideo(options: VideoRequest): Promise<void>;
  videoScenes(): Promise<VideoScene[]>;
  /** 出力実行ファイル名（build.executableName）を liminalia.json に保存する（無効な名前の場合はエラー理由文字列を返す）。 */
  setName(name: string): Promise<string | null>;
  /** 配布アーカイブ形式の選択状態を liminalia.json（build.mac.zip 等）に保存する。 */
  setPackaging(id: PackagingId, on: boolean): Promise<void>;
  /**
   * 過去のビルド出力（フォルダまたは zip）をダイアログで選択し、差分アップデート用パッチを生成する（`lim patch` 相当。キャンセル時は何もしない）。
   * force: true の場合はエンジン本体や liminalia.json が変化していてもシナリオ・アセットのみのパッチを強制生成する。
   */
  patch(force?: boolean): Promise<void>;
  /** Studio ウィンドウ側でプロジェクト設定の指定項目を開く（path は SETTING_PATHS のいずれか）。 */
  openSetting(path: string): Promise<void>;
  /** 指定した出力成果物を Finder / エクスプローラーで表示する（出力先ルート自体の場合はフォルダを開く）。 */
  reveal(path: string): Promise<void>;
  /**
   * 出力されたブラウザ版ディレクトリ（index.html を含むフォルダ）をローカル専用の HTTP サーバー（127.0.0.1）で一時配信し、
   * OS の既定ブラウザで開く（失敗時は理由メッセージを返す。配信サーバーはエクスポート画面を閉じると停止する）。
   */
  openInBrowser(path: string): Promise<string | null>;
  /** 出力されたブラウザ版を非表示ウィンドウで「はじめから」自動進行させて検証する（`lim playtest` 相当。進捗と結果は onEvent で通知）。 */
  playtest(path: string): Promise<void>;
  /** 公開・配布手順ガイド（export-guide.ts の GUIDE_PAGES）を OS の既定ブラウザで開く。 */
  openGuide(id: GuideId): Promise<void>;
  onEvent(listener: (e: ExportEvent) => void): void;
  /** Studio 側の配色テーマ設定（auto / light / dark）の変更通知を受け取る。 */
  onTheme(listener: (theme: string) => void): void;
}

export const EXPORT_CHANNELS = ["state", "start", "installSteam", "cancel", "reveal", "setName", "setPackaging", "patch", "openSetting", "openInBrowser", "playtest", "openGuide", "recordVideo", "videoScenes"] as const;
export const EXPORT_EVENT = "export:event";
export const EXPORT_THEME = "export:theme";

/** エクスポート画面から Studio の設定画面へ直接ジャンプ可能な設定項目パス一覧。 */
export const SETTING_PATHS = ["build.encrypt", "saves.location", "saves.protect", "version", "build.icon", "build.mac.signIdentity", "build.windows.sign.pfx"] as const;
