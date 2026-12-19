import type { Cast, CommandSpec, Diagnostic, Script } from "@liminalia/lang";
import type { Project } from "@liminalia/project";
import type { AssetIndex, DataText, DataWriteResult, FileText } from "./protocol.ts";
import type { AgentOption, AgentProtocol } from "@liminalia/editor/agent-types";

/**
 * Studio プラグインの開発サーバー側（Node.js）API 定義。プラグインパッケージの exports の "./studio-server" から default export すると、
 * 開発サーバー（lim studio・lim dev・デスクトップ版）がそのルートを `STUDIO_API/plugin/<name>/…` にマウントする。ビルド後のゲーム本体には含まれない。
 * 子プロセス起動（AI CLI 連携など）やプロジェクト外のファイルアクセスなど、ブラウザ環境だけでは行えない処理に使用する。
 *
 * クライアント側（"./studio"）からは `ctx.server`・`ctx.stream` で呼び出す。name は同一プラグインの "./studio" 側の name と一致させる。
 * プラグインのルートはサーバー起動時に 1 度だけ読み込まれる（変更後はサーバーを再起動する）。
 */
export interface StudioServerPlugin {
  /** プラグイン名（英小文字・数字・ハイフン）。マウント先パス `STUDIO_API/plugin/<name>/` に使われる。 */
  name: string;
  /**
   * ルートハンドラ定義マップ。キーは `"GET /status"` のように HTTP メソッドとプラグイン名以降のパス。
   * - 通常の値を返すと JSON レスポンスとして返す（undefined なら 204 No Content）。Response インスタンスを返した場合はそのまま返す（画像・音声配信など）
   * - 非同期イテレータ（`async function*`）を返すと NDJSON ストリームとして 1 行ずつ送信する（クライアントの `ctx.stream` が順次受信する）
   * - `StudioServerError`（または `status` に 400〜599 を持つ Error）を投げると該当ステータスコードとメッセージで応答し、それ以外の例外は 500 になる
   */
  routes: Record<string, StudioRoute>;
  /** 開発サーバー終了時のクリーンアップ処理（起動した子プロセスの停止など）。 */
  dispose?(): void | Promise<void>;
}

export type StudioRoute = (req: StudioRequest, ctx: StudioServerContext) => unknown;

export interface StudioRequest {
  method: string;
  /** プラグイン名以降のリクエストパス（例: `"/status"`）。 */
  path: string;
  query: URLSearchParams;
  /** リクエストボディを JSON としてパースする（ボディが空なら null）。 */
  json<T = unknown>(): Promise<T>;
  text(): Promise<string>;
  /** クライアント切断・キャンセル時に abort されるシグナル（`ctx.stream` の break や signal abort と連動し、子プロセス停止などに使える）。 */
  signal: AbortSignal;
}

/** ルートハンドラに渡される開発サーバー側の Studio コンテキスト。 */
export interface StudioServerContext {
  /** プロジェクトルートディレクトリの絶対パス。 */
  readonly root: string;
  /** プロジェクト内の各ディレクトリパス（シナリオ・素材・データなど）。 */
  readonly paths: Project["paths"];
  /** 当該プラグイン専用の作業データ保存ディレクトリ（`.liminalia/plugins/<name>`）。会話履歴やプラグイン設定など Studio 専用のローカル状態保存に使い、未作成なら自動作成する。 */
  stateDir(): string;
  /** シナリオファイル（シナリオフォルダ内の拡張子なし相対名）を読み取る。存在しなければ null。 */
  readScript(file: string): FileText | null;
  /**
   * シナリオファイルを書き込む。baseHash は読み取り時のハッシュ（新規ファイルは null）。外部変更と競合した場合は書き込まず現在の内容を返す。
   * 書き込み成功時は Studio クライアントへ外部変更として通知される（エディタで開いていれば編集中の内容とマージされる）。
   */
  writeScript(file: string, text: string, baseHash: string | null): { ok: true; hash: string } | { ok: false; current: FileText };
  /** プロジェクトデータ（paths.data 配下の .json）を読み取る。存在しなければ null。 */
  readData(name: string): DataText | null;
  /** プロジェクトデータを書き込む（クライアントの `ctx.writeData` と同等）。書き込み成功時はクライアントの `onDataChanged` へ通知される。 */
  writeData(name: string, text: string, baseHash: string | null): DataWriteResult;
  /**
   * プロジェクトで利用可能な全コマンド仕様（組み込み・標準・プラグイン）を返す。組み込みコマンドの keywords（用途検索語）には
   * command-meta.ts の定義が付与されており、AI にコマンドを選択させる際のプロンプト構築などに利用できる。
   */
  commands(): CommandSpec[];
  /**
   * シナリオテキストをファイルに書き込まずに検証する（他ファイル・キャスト・素材との整合性を含む、`lim check` と同一ルール）。
   * file はシナリオフォルダ内の拡張子なし相対名。当該ファイルの診断結果のみを返す。
   */
  check(file: string, text: string): Diagnostic[];
  /** 開発サーバーのログへ出力する。 */
  log(message: string): void;
  /** Studio プラグイン API バージョン（STUDIO_PLUGIN_API_VERSION。未対応の古い Studio では undefined）。 */
  readonly apiVersion?: number;
  /** キャスト定義（cast.json の cast。キャラクター ID → 立ち絵セット・差分）。 */
  cast?(): Cast;
  /** 話者名一覧（cast.json の speakers と各キャストの speaker）。シナリオ内の台詞行判定に使用する。 */
  speakers?(): string[];
  /** 素材インデックス（カテゴリフォルダ → 相対パス一覧）。 */
  assets?(): AssetIndex;
  /** シナリオファイル一覧（シナリオフォルダ内の拡張子なし相対名、名前順）。 */
  scripts?(): string[];
  /**
   * シナリオをパースした AST（`@liminalia/lang` の Script。行種別・話者・コマンドと引数）を返す。text を渡すとディスク上のファイルの代わりにその文字列をパースする
   * （書き込み前の案の解析用）。ファイルが存在せず text も未指定なら null。独自パーサーを書かずに構造を参照できる。
   */
  parse?(file: string, text?: string): Script | null;
  /**
   * ユーザーが導入済みの AI エージェント（Studio の「AI」機能と同じ Claude Code・Codex・Antigravity 等の ACP エージェント）へ相談を投げるインターフェース。
   * API バージョン 6 以降で利用可能。ユーザー自身のログインセッションで動作し、認証情報には直接触れない。相談セッションではファイル書き込みを行わせず、渡したプロンプトのみで応答させる。
   * 制限モードで開いたプロジェクトおよびスマホ版では undefined。
   */
  agents?: StudioAgents;
}

/** `ctx.agents` のインターフェース（API バージョン 6 以降）。 */
export interface StudioAgents {
  /** 相談に利用可能なローカル導入済みエージェント一覧を返す（CLI 専用アダプタは除く）。 */
  list(): Promise<{ id: string; name: string; protocol: AgentProtocol }[]>;
  /** エージェントが提供する設定オプション一覧（モデル・思考深度・動作モードなど、Studio の AI 画面と共通）を返す。 */
  options(id: string): Promise<AgentOption[]>;
  /** 相談セッションを開始する（継続対話は同じセッションの ask を呼び、終了時に close する）。options には選択したオプション値を渡す。 */
  consult(id: string, o: { instructions: string; options?: Record<string, string> }): Promise<ConsultSession>;
}

/** 相談セッション（`@liminalia/agents` の ConsultSession と同型）。 */
export interface ConsultSession {
  ask(prompt: string, o?: { onDelta?(delta: string): void; onThought?(): void; signal?: AbortSignal }): Promise<{ text: string; reason: "done" | "cancelled" | "failed" | "refused" | "limit"; error?: string }>;
  close(): Promise<void>;
}

/** ルートハンドラから投げると指定 HTTP ステータスとメッセージでクライアントへ応答する（クライアント側の `ctx.server`・`ctx.stream` でも status 付き Error として投げられる）。 */
export class StudioServerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** 型推論用のヘルパー（引数をそのまま返す）。 */
export function defineStudioServerPlugin(plugin: StudioServerPlugin): StudioServerPlugin {
  return plugin;
}

// プラグイン SDK（@liminalia/sdk/studio-server）から呼ばれるサーバー側実装をホストへ登録する
import { provide as provideToSdk } from "@liminalia/sdk/host";
import { findRunningStudio as findRunningStudioForSdk } from "@liminalia/editor/running";
provideToSdk("studio-server", { StudioServerError, findRunningStudio: findRunningStudioForSdk });
