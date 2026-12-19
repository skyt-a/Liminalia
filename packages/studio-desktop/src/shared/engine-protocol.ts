import type { BrowserInput } from "@liminalia/studio/play-replay";
/**
 * Electron メインプロセスとエンジン側ワーカープロセス（src/engine/run.ts）間の IPC メッセージ型定義。
 *
 * エンジンプロセスは起動時のコマンドライン引数でジョブ種別を受け取る:
 *   - `serve <プロジェクトルート> <キャッシュフォルダ>`: 開発サーバーを起動し、"stop" コマンド受信で停止・終了する
 *   - `new <作成先パス> <タイトル> <id> [NewProjectOptions JSON]`: テンプレートまたはインポート元から新規プロジェクトを作成して終了する（lim new 相当）
 *   - `build <プロジェクトルート> <ターゲット配列 JSON> [steam] [edition] [feedback]`: ゲームをエクスポートして終了する（lim build 相当、完了時に "built" を送信）
 *
 * `serve` 実行中、Studio のスクリーンショット撮影やパフォーマンス計測（@liminalia/studio の server/browser.ts）はエンジン側から "page" メッセージで要求し、
 * メインプロセス側のオフスクリーン BrowserWindow（main/pages.ts）で実行して "page-reply" で応答する（アプリに別途 Chromium を同梱しないため）。
 */

/** エンジンエラーの分類コード（ユーザー向けエラー文言への変換は messages.ts の engineProblem が担当）。 */
export type EngineErrorCode =
  /** liminalia.json の JSON 構文エラー */
  | "config-broken"
  /** liminalia.json の必須フィールド欠落 */
  | "config-field"
  /** 開発サーバーの待受けポート確保失敗 */
  | "port"
  /** プロジェクトプラグインの読み込み失敗（開発サーバー自体は起動継続） */
  | "plugin"
  /** その他の開発サーバー起動失敗 */
  | "server"
  /** 新規プロジェクト作成の失敗 */
  | "create"
  | "unknown";

export interface EngineError {
  code: EngineErrorCode;
  /** エンジンが出力した生のエラーメッセージ（ログ記録および詳細表示用）。 */
  message: string;
  /** エラーが発生したプラグイン名（code === "plugin" の場合）。 */
  plugin?: string;
}

/** 他制作ツールからのインポート新規作成時の変換結果サマリー（packages/cli の createFromTyrano / createFromStory の集計値とレポートパス）。 */
export type Imported =
  | {
      kind: "tyrano";
      reportPath: string;
      /** 「はじめから」実行時のエントリシナリオ名。 */
      entry: string;
      counts: { files: number; matched: number; checked: number; issues: number; copied: number; bytes: number; kept: number };
    }
  | {
      kind: "renpy" | "ink" | "yarn" | "twine";
      reportPath: string;
      /** 「はじめから」実行時のエントリ位置（`ファイル[#ラベル]`）。 */
      entry: string;
      counts: { files: number; mapped: number; issues: number; copied: number; bytes: number; missing: number; languages: string[] };
    };

/** エンジンワーカープロセス → メインプロセス方向の通知メッセージ。 */
export type EngineMessage =
  | { type: "ready"; url: string; gameUrl: string; restricted?: boolean }
  | { type: "approval-expired" }
  | { type: "lan-sharing"; active: boolean }
  /** 新規プロジェクト作成完了通知。他エンジンからのインポート作成時は imported にレポートパスと集計値が入る。 */
  | { type: "created"; root: string; title: string; imported?: Imported }
  /** エクスポート・パッチ・録画完了通知。outputs は出力成果物の絶対パス配列、失敗時は message に理由が入る。 */
  | { type: "built"; ok: boolean; outputs: string[]; message?: string }
  | { type: "warning"; error: EngineError }
  | { type: "error"; error: EngineError }
  /** メインプロセス側のオフスクリーン BrowserWindow 操作要求（id ごとに対応する page-reply が返る）。 */
  | { type: "page"; id: number; request: PageRequest };

/**
 * オフスクリーン BrowserWindow への操作リクエスト。
 * - open: 稼働中の開発サーバーの URL を指定解像度（CSS px）で開き、ページ識別番号を返す
 * - eval: ページ内で JavaScript 式を評価し、JSON シリアライズ可能な結果値（Promise の場合は解決値）を返す
 * - shot: 現在の描画画面をキャプチャして base64 画像文字列を返す
 * - problems: オープン以降にページ内で発生したエラー（未捕捉例外、console.error、リソース読み込み失敗、レンダラ終了）の配列を返す
 */
export type PageRequest =
  | { op: "open"; url: string; width: number; height: number }
  | { op: "eval"; page: number; code: string }
  | { op: "input"; page: number; input: BrowserInput }
  | { op: "shot"; page: number; /** JPEG エンコード品質（0〜100。省略時は PNG で出力）。 */ jpeg?: number }
  | { op: "problems"; page: number }
  | { op: "close"; page: number };

/** メインプロセス → エンジンワーカープロセス方向の制御コマンド・応答メッセージ。 */
export type EngineCommand =
  | { type: "stop" }
  | { type: "page-reply"; id: number; ok: true; value: unknown }
  | { type: "page-reply"; id: number; ok: false; error: string };

/** Node.js の例外オブジェクトを EngineError に分類・変換する（エンジンプロセス側で使用）。 */
export function classifyError(e: unknown, during: "serve" | "new"): EngineError {
  const message = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: unknown } | null)?.code;
  if (during === "new") return { code: "create", message };
  if (code === "EADDRINUSE" || code === "EACCES" || code === "EADDRNOTAVAIL") return { code: "port", message };
  if (e instanceof SyntaxError && /JSON/i.test(message)) return { code: "config-broken", message };
  if (/liminalia\.json に \S+ がありません/.test(message)) return { code: "config-field", message };
  return { code: "server", message };
}
