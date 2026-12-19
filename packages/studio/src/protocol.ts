/** 移動先（@liminalia/editor/protocol）からの再エクスポート。VS Code 拡張機能と共有するため公開パッケージ（packages/editor）へ集約している。 */
export * from "@liminalia/editor/protocol";
export { PLAYTEST_KNOWLEDGE_MAX } from "@liminalia/editor/playtest-types";
export * from "./model-thumbnail.ts";
// スマホ接続時の AI エンドポイント許可リストおよび承認・反映・差分のポリシー定義（開発サーバーのゲート・ハンドラ・スマホ UI で共有）
export * from "./phone-agents.ts";

/** 手動再開待ちのエージェント情報。生のエラー文字列やアカウント情報は含めない。 */
export type PausedAgent = import("@liminalia/agents").AgentPause & { id: string; name: string };

/** AI 案の「ここからテストプレイ」（POST STUDIO_API/agents/play）のレスポンス型。 */
export interface AgentPlayResult {
  /** 一時保存された再開用セーブ ID（途中開始できない行だった場合は null となり、start から開始する）。 */
  from: string | null;
  /** セーブから開始できない場合の開始位置（`ファイル` または `ファイル#ラベル`）。 */
  start: string;
  /** 実際の開始ファイルと行番号（行指定で開始できない場合は line が null）。 */
  file: string;
  line: number | null;
}

export type ImportReportKind = "tyrano" | "renpy" | "ink" | "yarn" | "twine";

/** インポートレポート（GET STUDIO_API/import-report）の要約情報。 */
export interface ImportReportSummary {
  /** プロジェクトルートからの相対パス（import-report.md、renpy-import-report.md など）。 */
  file: string;
  /** インポート元のスクリプト形式。 */
  kind: ImportReportKind;
  /** 手動対応が必要な要確認項目の総数。 */
  count: number;
  /** AI 依頼プロンプトに添付する先頭の未対応項目リスト。 */
  items: string[];
}

/** 現在のプロジェクトの作業コピー。bytes はファイルサイズの合計。 */
export type AgentStorage = import("@liminalia/agents").WorkStorage;
