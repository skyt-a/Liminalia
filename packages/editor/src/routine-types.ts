/**
 * AI・自動チェックの定期実行（docs/design/ai-mode.md 第 10 章 2、第 4.7 章）の型定義。
 * スケジュール・実行項目・通知設定（.liminalia/studio.json の aiRoutines、ローカル専用）と、
 * 実行履歴（.liminalia/routine-runs.json、開発サーバーが管理、ローカル専用）を Studio と開発サーバー間で共有する
 * （バリデーション関数および次回実行時刻の計算は packages/studio/src/model/ai-routines.ts に配置）。
 *
 * スケジューラは Studio を開いている間のみクライアント側で動作し、開発サーバーは実行リクエストの処理と多重実行の排他制御のみを担当する。
 * AI レビューは読み取り専用でプロジェクトファイルを直接書き換えず、検出された指摘から作成するタスク依頼を通じてユーザーが反映を判断する。
 */

/**
 * 定期実行のチェック種別。
 * - routeTest: 全ルートテスト（開始位置から自動で複数ルートを実行して問題を検出）
 * - check: 静的構文・アセットチェック
 * - unreached: 未到達行の検出（全ルートテストで通過しなかった行）
 * - aiReview: AI レビュー（表記ゆれや設定矛盾の検出、読み取り専用）
 */
export const ROUTINE_KINDS = ["routeTest", "check", "unreached", "aiReview"] as const;
export type RoutineKind = (typeof ROUTINE_KINDS)[number];

/**
 * 実行スケジュール。time はローカル時刻の "HH:MM"（24 時間表記）、day は曜日（0 = 日曜）。
 * save はシナリオ保存から minutes 分後に実行（連続保存時は最後の保存からの経過時間）、open は Studio 起動時に実行する。
 */
export type RoutineSchedule =
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; day: number; time: string }
  | { kind: "save"; minutes: number }
  | { kind: "open" };

export const ROUTINE_SCHEDULE_KINDS = ["daily", "weekdays", "weekly", "save", "open"] as const;

/** 定期実行ジョブの定義（studio.json の aiRoutines の要素）。 */
export interface AiRoutine {
  /** ジョブ ID（英数字、`_`、`-` で最大 64 文字）。 */
  id: string;
  name: string;
  enabled: boolean;
  schedule: RoutineSchedule;
  /** 実行するチェック種別の配列（1 件以上、UI 上の表示順）。 */
  run: RoutineKind[];
  /** AI レビュー（aiReview）で使用するエージェントとオプション選択値（aiReview を含む場合は必須）。 */
  agent?: { id: string; options?: Record<string, string> };
  /** 完了通知の条件（found: 指摘が見つかったときに通知 / clean: 指摘が 0 件でも通知）。 */
  notify: { found: boolean; clean: boolean };
}

/** 登録可能な定期実行ジョブの最大件数と、ジョブ名の最大文字数。 */
export const ROUTINES_MAX = 20;
export const ROUTINE_NAME_MAX = 60;

/** 指摘の種別。error / warning は静的チェックおよび全ルートテストの診断、contradiction / variant は AI レビューの指摘を表す。 */
export const FINDING_KINDS = ["error", "warning", "unreached", "contradiction", "variant"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

/** 定期実行で検出された個別の指摘項目。 */
export interface RoutineFinding {
  /** 非表示（無視）状態の永続化キー（種別・ファイル名・内容から算出され、行番号がずれても同一性を維持する）。 */
  id: string;
  kind: FindingKind;
  /** シナリオ名（拡張子 .lim なし）。プロジェクト全体に対する指摘の場合は null。 */
  file: string | null;
  line: number | null;
  /** 同一内容の指摘が他箇所にもある場合の追加件数（例: 「25 行ほか 2 件」の 2）。 */
  more: number;
  message: string;
  detail?: string;
  /** 実行時点の対象行テキスト（UI 上で話者名と台詞に分割して引用表示するために使用）。 */
  quote?: string;
}

export const RUN_TRIGGERS = ["manual", "schedule", "save", "open"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

/** 一部のチェックをスキップした理由コード（UI 側でメッセージに変換。agent: 利用可能なエージェントがない / failed: 実行失敗 / unreadable: 応答のパース失敗）。 */
export type SkipReason = "approval" | "agent" | "failed" | "unreadable";

/** 定期実行 1 回分の実行履歴レコード。 */
export interface RoutineRun {
  id: string;
  routine: string;
  /** 実行時点のジョブ名（後からジョブ名を変更しても履歴上の表示名を維持するため保持）。 */
  name: string;
  at: string;
  /** 実行所要時間（ミリ秒）。 */
  ms: number;
  trigger: RunTrigger;
  /** 実行ステータス（ok: 全項目完了 / partial: 一部のみ完了し残りは skipped に理由を記録 / failed: 実行失敗し error に理由を記録）。 */
  status: "ok" | "partial" | "failed";
  error?: string;
  ran: RoutineKind[];
  /** 今回 AI に渡していないファイルと行範囲。 */
  omitted?: string[];
  skipped: { kind: RoutineKind; reason: SkipReason }[];
  findings: RoutineFinding[];
}

/** GET /agents/routines のレスポンス。 */
export interface RoutinesState {
  /** 制作に使う端末で自動送信を許可した予定。作品には書かない。 */
  approvedReviews?: string[];
  /** 実行履歴一覧（新しい順、ジョブごとに最大 ROUTINE_RUNS_KEEP 件）。 */
  runs: RoutineRun[];
  /** 非表示（無視）に設定された指摘 ID（RoutineFinding.id）の一覧。 */
  ignored: string[];
  /** ジョブ ID ごとの最終実行開始時刻とトリガー種別（running には現在実行中のジョブ情報、未実行時は null）。 */
  last: Record<string, { at: string; trigger: RunTrigger }>;
  running: { routine: string; at: string } | null;
}

/** ジョブごとに保持する実行履歴の最大件数と、非表示指摘 ID の最大保持件数。 */
export const ROUTINE_RUNS_KEEP = 30;
export const ROUTINE_IGNORED_MAX = 500;
