export const EXPORT_PLAYER = "export-player";
/** この閾値以上の大規模エクスポートでは、メモリ上に Blob を作らず showSaveFilePicker で選択したファイルへ直接ストリーム出力する。 */
export const LARGE_EXPORT_BYTES = 256 * 1024 * 1024;
export const EXPORT_PAYLOAD_BYTES_HEADER = "X-Liminalia-Export-Payload-Bytes";
/**
 * エクスポート用 ZIP のファイル名を生成する。
 * ブラウザ版が出力するのは Web 用 ZIP のみとし、Windows / macOS 向け実行ファイルはデスクトップ版 Studio（または lim build）で出力する
 * （同意済みプラグインが Studio と同一オリジンで動作するため、ブラウザ版から実行ファイルを配布すると差し替えリスクが生じるため）。
 */
export function exportZipFilename(projectId: string): string {
  return `${projectId.replace(/[^A-Za-z0-9_-]/g, "_")}.zip`;
}

/** Service Worker とフロントエンド画面間の通信エンドポイント・チャネル・イベント名。 */
export const MOBILE_API = "/__mobile";
export const HOT_CHANNEL = "liminalia-hot";
export const SAVE_PROBLEM_EVENT = "liminalia:mobile-save-problem";
/** Service Worker 再起動により同意済みプラグインのメモリ上バンドルが失われた際、Studio 画面へ再バンドルを要求するイベント名。 */
export const PLUGINS_NEEDED_EVENT = "liminalia:mobile-plugins-needed";
export const PLUGINS_CHANGED_EVENT = "liminalia:mobile-plugins-changed";
export interface LoadedPlugins {
  folderSession: string;
  stamp: string | null;
  active: boolean;
  css: boolean;
}
export interface SaveProblem { kind: "quota" | "device" | "folder"; message: string; }
export interface SessionInfo { sample: boolean; folder: string | null; waitingFolder: string | null; skippedPlugins: string[]; }

export interface PluginEntries {
  /** プロジェクトの liminalia.json に記述されたプラグイン指定子。 */
  spec: string;
  /** プロジェクトルートからの各エントリファイルの相対パス。 */
  commands: string | null;
  web: string | null;
  studio: string | null;
}

/** バンドル時に実際に読んだプロジェクト内のパスと SHA-256。拡張子解決で存在しなかった候補は null。 */
export type PluginInput = [path: string, sha256: string | null];

export interface PluginsInfo {
  folderSession: string;
  /** プロジェクトフォルダ内に存在するプラグイン一覧。 */
  plugins: PluginEntries[];
  /** プロジェクトフォルダ外を参照しているためブラウザ版では読み込めないプラグイン指定子一覧。 */
  outside: string[];
  /** プラグインコードの実行に対するユーザーの同意状態（未回答時は null）。 */
  consent: boolean | null;
  /** フォルダを開いた回・エントリ設定・確認済みの版を結び付ける印。 */
  stamp: string;
  /** 現在の stamp に対応するバンドルが Service Worker 上に保持されているか。 */
  built: boolean;
}

export interface PluginBundle {
  stamp: string;
  inputs: PluginInput[];
  /** Service Worker 内で実行するコマンドプラグイン（クラシックスクリプト形式、__LIM_PLUGINS__ にエントリパス → モジュールを登録）。 */
  commands: string;
  /** Web プレイヤー上で実行するコマンドおよび描画プラグイン（ES モジュール形式）。 */
  web: string;
  /** Studio 画面に追加する拡張 UI プラグイン（ES モジュール形式）。 */
  studio: string;
  css: string;
}

/** 入口の確認画面で組み立てた版にだけ同意する。未回答の画面に古い版の実行許可を返さない。 */
export type PluginDecision =
  | { stamp: string; allow: false }
  | { stamp: string; allow: true; bundle: PluginBundle; distribution: WebExportBundle | null };

/** 配布用ゲームのエクスポートに含めるプラグイン構成（Studio 専用エントリは含まない）。 */
export interface WebExportPlan {
  folderSession: string;
  stamp: string;
  plugins: PluginEntries[];
  projectId: string;
  assetBytes: number;
}

export interface WebExportGuidance {
  encrypted: boolean;
  outsidePlugins: string[];
  folderSession: string;
}

export interface WebExportBundle {
  stamp: string;
  inputs: PluginInput[];
  commands: string;
  web: string;
  css: string;
}

/** 配布用プレイヤーとプラグインバンドル間で共有するランタイムモジュール一覧。 */
export const EXPORT_COMMAND_MODULES = [
  "@liminalia/lang", "@liminalia/runtime", "@liminalia/sdk", "@liminalia/sdk/std", "@liminalia/std/commands",
] as const;
export const EXPORT_PLUGIN_MODULES = [...EXPORT_COMMAND_MODULES, "@liminalia/sdk/web", "@liminalia/std/web", "@liminalia/web"] as const;
