/**
 * ビルドターゲットやストア配信先をプラグインから追加するための API 定義（@liminalia/sdk/build）。
 * プラグインの package.json の exports に "./build" を設定すると、モバイルビルドやストア公開の拡張として認識される。
 * ビルドされるゲーム本体にはバンドルされない。
 */

export interface BuildTargetContext {
  /** プロジェクトルートのパス。 */
  projectDir: string;
  /** メッセージの出力言語。 */
  lang: "ja" | "en";
  /** CLI から渡されたオプションフラグ。 */
  flags: ReadonlyMap<string, string | true>;
}

export interface BuildTargetProvider {
  /** ビルドターゲット名（android、ios など）。 */
  target: string;
  /** ターゲットの説明（日本語）。 */
  summary: string;
  /** ターゲットの説明（英語）。 */
  summaryEn?: string;
  /** ビルド実行処理。 */
  build(ctx: BuildTargetContext): Promise<void>;
}

export interface PublishProvider {
  /** 配信先プロバイダ名（steam、itch など）。 */
  provider: string;
  /** 配信先の説明（日本語）。 */
  summary: string;
  /** 配信先の説明（英語）。 */
  summaryEn?: string;
  /** ストア公開処理。 */
  publish(ctx: BuildTargetContext): Promise<void>;
}

export interface BuildPlugin {
  /** プラグイン名（英小文字、数字、ハイフン）。 */
  name: string;
  /** このプラグインが有効化するビルド・配信機能トークン一覧。 */
  enables?: readonly string[];
  /** 追加するビルドターゲット一覧。 */
  targets?: readonly BuildTargetProvider[];
  /** 追加するストア配信プロバイダ一覧。 */
  publishers?: readonly PublishProvider[];
}

/** ビルド・配信プラグインを定義する型ヘルパー関数。 */
export function defineBuildPlugin(plugin: BuildPlugin): BuildPlugin {
  return plugin;
}
