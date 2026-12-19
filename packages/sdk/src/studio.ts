import { forwardClass, forwardFunction } from "./host.ts";
import type * as Plugin from "@liminalia/studio/plugin";

/**
 * Studio フロントエンド拡張プラグイン（プラグインの "./studio" エントリ）向け API 定義。
 * 定義ヘルパーと型を公開し、UI コンポーネントやユーティリティ（スプリッタ、データ編集ドキュメント、アセット入力欄、確認ダイアログ）は Studio 側の実装へ転送する。
 */

/** Studio プラグイン API の現行バージョン。 */
export const STUDIO_PLUGIN_API_VERSION = 7;

/** Studio フロントエンドプラグインを定義する型ヘルパー関数。 */
export function defineStudioPlugin(plugin: Plugin.StudioPlugin): Plugin.StudioPlugin {
  return plugin;
}

/** ペイン境界をドラッグして幅を変更するリサイズハンドルを生成する（Studio のサイドバー・右ペインと共通。API v5 以降、mount 外で呼ぶ場合は ctx も渡す）。 */
export const splitter = forwardFunction<typeof Plugin.splitter>("studio", "splitter");
/** Studio プラグイン API v4 以前と互換の `new Splitter(options)` クラス。 */
export const Splitter = forwardClass<typeof Plugin.Splitter>("studio", "Splitter");
/** プロジェクトデータを単一ドキュメントとして編集・管理するヘルパー（自動保存、外部変更とのマージ、Undo / Redo に対応）。 */
export const dataDocument = forwardFunction<typeof Plugin.dataDocument>("studio", "dataDocument");
export const mergeJson = forwardFunction<typeof Plugin.mergeJson>("studio", "mergeJson");
/** アセット選択用の入力コンポーネントを生成する（プロジェクト内アセットの補完候補と画像サムネイルプレビュー付き）。 */
export const assetField = forwardFunction<typeof Plugin.assetField>("studio", "assetField");
/** 確認ダイアログ（OK / キャンセル）を表示する。 */
export const askConfirm = forwardFunction<typeof Plugin.askConfirm>("studio", "askConfirm");
/** テキスト入力ダイアログを表示する。 */
export const askText = forwardFunction<typeof Plugin.askText>("studio", "askText");

export type {
  AssetField,
  AssetFieldOptions,
  AssetSuggestion,
  AssetSuggestRequest,
  DataChangeSource,
  DataDocument,
  DataDocumentOptions,
  ScriptApplyResult,
  ScriptEdit,
  ScriptPosition,
  SplitterHandle,
  SplitterOptions,
  StudioAssetAction,
  StudioAssetRef,
  StudioCommand,
  StudioContext,
  StudioPane,
  StudioPlugin,
  StudioProject,
  StudioScript,
  StudioServerInit,
  StudioView,
  StudioViewInstance,
} from "@liminalia/studio/plugin";
