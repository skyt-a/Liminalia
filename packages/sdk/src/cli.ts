/**
 * CLI サブコマンドおよび MCP ツールをプラグインから追加するための API 定義（@liminalia/sdk/cli）。
 * プラグインの package.json の exports に "./cli" を設定すると、lim の拡張サブコマンドや MCP ツールとして登録できる。
 * ビルドされるゲーム本体にはバンドルされない。
 */

export interface CliFlagSpec {
  /** オプションフラグ名（先頭の -- を除く）。 */
  name: string;
  /** オプションの説明（日本語）。 */
  doc: string;
  /** オプションの説明（英語）。 */
  docEn?: string;
  /** 値を取らない真偽値フラグか。 */
  boolean?: boolean;
}

export interface CliCommandContext {
  /** プロジェクトルートのパス（プロジェクト不要のコマンドでは null）。 */
  projectDir: string | null;
  /** メッセージの出力言語。 */
  lang: "ja" | "en";
  /** 位置引数一覧。 */
  positional: readonly string[];
  /** 指定されたオプションフラグ（名前 → 文字列値または true）。 */
  flags: ReadonlyMap<string, string | true>;
}

export interface CliCommandDefinition {
  /** サブコマンド名（`lim <name>`、英小文字・数字・ハイフン）。 */
  name: string;
  /** コマンドの 1 行要約（日本語）。 */
  summary: string;
  /** コマンドの 1 行要約（英語）。 */
  summaryEn?: string;
  /** 使用方法の書式例（例: `lim psd [プロジェクト] <ファイル.psd> <キャラクター>`）。 */
  usage?: readonly string[];
  /** 受け付けるオプションフラグの仕様一覧。 */
  flags?: readonly CliFlagSpec[];
  /** 実行にプロジェクトディレクトリを必要とするか（既定 true）。 */
  requiresProject?: boolean;
  /** コマンドの実行処理。終了コード（0 が正常終了）または void を返す。 */
  run(ctx: CliCommandContext): Promise<number | void> | number | void;
}

export interface McpToolDefinition {
  /** MCP ツール名（スネークケース）。 */
  name: string;
  /** ツールの説明（日本語）。 */
  description: string;
  /** ツールの説明（英語）。 */
  descriptionEn?: string;
  /** 入力引数の JSON Schema（type: "object"）。 */
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: readonly string[];
  };
  /** ツールの実行処理。テキストまたは画像のコンテンツ配列を返す。 */
  run(args: Record<string, unknown>, ctx: { projectDir: string }): Promise<{
    content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
    isError?: boolean;
  }>;
}

export interface CliPlugin {
  /** プラグイン名（英小文字、数字、ハイフン）。 */
  name: string;
  /** このプラグインが有効化する組み込み CLI コマンド名一覧（旧構成からの移行用）。 */
  enables?: readonly string[];
  /** 追加する CLI サブコマンド一覧。 */
  commands?: readonly CliCommandDefinition[];
  /** 追加する MCP ツール一覧。 */
  mcpTools?: readonly McpToolDefinition[];
}

/** CLI / MCP プラグインを定義する型ヘルパー関数。 */
export function defineCliPlugin(plugin: CliPlugin): CliPlugin {
  return plugin;
}
