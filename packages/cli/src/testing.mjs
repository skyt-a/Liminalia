/**
 * プラグイン開発者向けのテスト用エントリポイント（@liminalia/cli/testing）。
 * シナリオのパースや静的チェック、ヘッドレス実行、プラグインマニフェストの検証、インポート処理のテストに必要な実装を提供する。
 * （@liminalia/sdk は型とインターフェース定義のみのため、実体が必要なテストではこちらを読み込む。インポート時に std コマンドと ks-import も登録される。）
 */
import "@liminalia/std/commands";
import "@liminalia/ks-import";

export { check, CORE_COMMANDS, createRegistry, parse } from "@liminalia/lang";
export { HeadlessHost, Runtime } from "@liminalia/runtime";
export { checkPluginManifest, combinePlugins, runPluginChecks } from "@liminalia/plugin-host";
export { convert, resolveImportProfile } from "@liminalia/ks-import";
