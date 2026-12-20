/**
 * AI テストプレイ機能（AI 読者がシナリオをプレイ順に読み進め、自ら選択肢を選び、読書中のリアクションと読後感想を記録する機能）の共通型定義。
 * 実行と保存は Studio 開発サーバー（packages/studio/src/server/playtest/）が担い、履歴はローカルの `.liminalia/playtests.json` に保存する。
 * Studio フロントエンドと開発サーバーで共有する。テストプレイ中の AI は読み取り専用で動作し、修正は指摘から作成した編集依頼の中でユーザーが行う。
 */

/** 読書中リアクションの種別（moved: 感動、funny: 笑い、surprised: 驚き、bored: 退屈、confused: 分かりにくい、odd: 違和感、guess: 予想、guessed: 答え合わせ）。 */
export const PLAYTEST_REACTIONS = ["moved", "funny", "surprised", "bored", "confused", "odd", "guess", "guessed"] as const;
export type PlaytestReactionKind = (typeof PLAYTEST_REACTIONS)[number];

/** 改善指摘として扱うリアクション種別（違和感、退屈、分かりにくい）。 */
export const PLAYTEST_FINDING_KINDS: readonly PlaytestReactionKind[] = ["odd", "bored", "confused"];

/** リアクション種別に対応する表示トーン（バッジや行マーカーの配色用。good: ポジティブ、warn: 指摘、guess: 予想・答え合わせ）。 */
export function reactionTone(kind: PlaytestReactionKind): "good" | "warn" | "guess" {
  if (kind === "guess" || kind === "guessed") return "guess";
  return PLAYTEST_FINDING_KINDS.includes(kind) ? "warn" : "good";
}

/** テストプレイで通過した 1 ページ（プレイヤーに表示される本文と開始位置のファイル・行番号）。 */
export interface PlaytestPage {
  /** 通しのページ番号（1 始まり）。 */
  n: number;
  file: string;
  line: number;
  speaker: string | null;
  /** 名前欄の表示名（`speaker` と異なる場合のみ）。 */
  name?: string;
  text: string;
  /**
   * このページ表示時点のステージ状態スナップショット番号（`GET /agents/playtests/scene` で取得し、プレイ状況のプレビュー再現に使用）。
   * スナップショット未取得のページや旧バージョンの履歴には存在しない。
   */
  scene?: number;
  /** このページのスクリーンショットを AI に送信したか（「画面を見せる」有効時）。 */
  seen?: true;
}

/** 読書中のリアクション 1 件。 */
export interface PlaytestReaction {
  /** 無視状態を記憶するための一意識別子（実行 ID・ページ番号・種別・本文から決定）。 */
  id: string;
  page: number;
  kind: PlaytestReactionKind;
  text: string;
  /** `guessed`（答え合わせ）時に、事前の予想が的中していたか。 */
  hit?: boolean;
  file: string;
  line: number;
  /** テストプレイ実行時点の対象行テキスト（後のシナリオ編集で行が変更・移動されたかの判定に使用）。 */
  source: string;
}

/** AI 読者による選択肢の選択結果 1 件。 */
export interface PlaytestChoice {
  /** 選択肢の直前に読んだページ番号（冒頭から選択肢の場合は 0）。 */
  after: number;
  file: string;
  line: number;
  options: string[];
  picked: number;
  reason: string;
  /** AI の応答から有効な選択肢を特定できなかったため、選択可能な先頭の選択肢へフォールバックしたか。 */
  fallback?: true;
  /** どの選択肢を選んでも同じ遷移先へ合流する場合の合流先（`ファイル#ラベル`、ランタイム側の静的判定）。 */
  same?: string;
  /** この選択肢画面のスクリーンショットを AI に送信したか（「画面を見せる」有効時）。 */
  seen?: true;
  /** 指定エンディングへのルート誘導で自動的に選ばれた選択肢。 */
  guided?: true;
}

/** テストプレイのモード。blind は初見プレイ（事前情報なし）、goal は指定エンディング到達。 */
export const PLAYTEST_MODES = ["blind", "goal"] as const;
export type PlaytestMode = (typeof PLAYTEST_MODES)[number];

/** 指定エンディングモードの選択肢の扱い。fixed はルート固定（鑑賞重視）、hybrid は必須分岐だけ誘導。 */
export const PLAYTEST_GOAL_STRATEGIES = ["fixed", "hybrid"] as const;
export type PlaytestGoalStrategy = (typeof PLAYTEST_GOAL_STRATEGIES)[number];

/** 初見プレイ時のバッドエンドやり直し上限の既定値と最大値。 */
export const PLAYTEST_DEFAULT_MAX_RETRIES = 3;
export const PLAYTEST_MAX_RETRIES_LIMIT = 50;

/** AI 読者へ送信した 1 ターン分の読書区間（時系列ログの区間見出し用）。 */
export interface PlaytestTurn {
  /** このターンで送信した開始ページと終了ページ（新規ページを送らなかったターンでは `from > to` となる）。 */
  from: number;
  to: number;
  /** 続きを読む意欲のスコア（0〜4、パースできなかった場合は null）。 */
  interest: number | null;
}

/**
 * セッション引き継ぎ記録（コンテキストが長くなった際、AI 自身がそこまでのあらすじと予想を要約して新規セッション冒頭へ引き継いだ内容）。
 * `after` は引き継ぎ時点で読み終えていたページ番号、`choices` はその時点までの選択肢通過数（同一ページ直後の選択肢との前後関係を表す）。
 * `feeling` / `best` / `worst` は新規セッションへの引き継ぎ用であり、UI には表示しない。
 */
export interface PlaytestHandoff {
  after: number;
  choices: number;
  summary: string;
  feeling: string;
  guesses: string[];
  best: { page: number; why: string } | null;
  worst: { page: number; why: string } | null;
}

/**
 * 到達したエンディング情報（ゲーム終了コマンドの `ending=` と `title=`）。
 * `bad` は選択肢へ巻き戻してやり直す対象（種別 `"bad"`、タイトルに `DEAD END` / `GAME OVER` を含むもの、または `liminalia.json` の `playtest.avoidEndings` に該当）。
 */
export interface PlaytestEnding {
  kind: string;
  title?: string;
  bad?: true;
}

/**
 * バッドエンド到達時のリトライ記録（選択肢時点のセーブデータをロードし、未選択の選択肢を選び直した履歴）。
 * `after` はバッドエンド到達時の既読ページ数、`choices` はその時点までの選択肢通過数、`back` は巻き戻し先の選択肢インデックス（と前回選んだ番号）、`at` は終了コマンドの位置。
 */
export interface PlaytestRetry {
  after: number;
  choices: number;
  ending: PlaytestEnding;
  at: { file: string; line: number } | null;
  back: number;
}

/** 読後感想で挙げられた印象的な箇所（良かった点・気になった点のページ位置と理由）。`source` は実行時点の行テキストで、シナリオ編集後の行追従に使用する。 */
export interface PlaytestSpot {
  page: number;
  why: string;
  file: string;
  line: number;
  source?: string;
}

export interface PlaytestFinal {
  overall: string;
  best: PlaytestSpot | null;
  worst: PlaytestSpot | null;
  recommend: number | null;
}

/** シナリオ評価のランク（S+〜D）。 */
export const PLAYTEST_GRADES = ["S+", "S", "A", "B", "C", "D"] as const;
export type PlaytestGrade = (typeof PLAYTEST_GRADES)[number];

/** シナリオ評価の 6 観点（レーダーチャートの軸）。 */
export const PLAYTEST_EVAL_AXES = ["story", "characters", "writing", "choices", "presentation", "aftertaste"] as const;
export type PlaytestEvalAxisKey = (typeof PLAYTEST_EVAL_AXES)[number];

/** 0〜100 の点数を S+〜D のランクへ換算する。 */
export function scoreToGrade(score: number): PlaytestGrade {
  if (score >= 95) return "S+";
  if (score >= 88) return "S";
  if (score >= 78) return "A";
  if (score >= 65) return "B";
  if (score >= 50) return "C";
  return "D";
}

/** 観点ごとの評価一つ。 */
export interface PlaytestEvalAxis {
  key: PlaytestEvalAxisKey;
  /** 0〜100 の点数。 */
  score: number;
  grade: PlaytestGrade;
  comment: string;
}

/** AI による多観点のシナリオ評価（S+〜D ランクとレーダーチャート）。 */
export interface PlaytestEvaluation {
  at: string;
  grade: PlaytestGrade;
  score: number;
  summary: string;
  axes: PlaytestEvalAxis[];
  strengths: string[];
  improvements: string[];
}

/** テストプレイ後の AI 読者とのチャット履歴の一言。 */
export interface PlaytestChatMessage {
  role: "user" | "assistant";
  text: string;
  at: string;
}

/** AI 読者へ送信して応答を待っている進行中ターンの情報（実行中のみ保持）。対象ページ範囲と、選択肢待ちの場合はその位置を持つ。 */
export interface PlaytestPending {
  from: number;
  to: number;
  /** このターンに含まれるページのファイル別行範囲一覧。 */
  places: { file: string; from: number; to: number }[];
  choice?: { file: string; line: number };
  /** 読後の最終感想を生成中か。 */
  final?: true;
  /** セッション引き継ぎ用のあらすじ・予想を生成中か。 */
  handoff?: true;
}

/** 「画面を見せる」モードで開始したものの、途中からテキストのみにフォールバックした理由（`shot`: スクリーンショット撮影失敗、`agent`: エージェントが画像入力非対応）。 */
export type PlaytestScreenNote = "shot" | "agent";

/**
 * テストプレイの実行ステータス。
 * - running: 実行中 / paused: 一時停止中 / done: 完走 / loop: 無限ループ検知で中止（新規行に進まず同一箇所を反復） / cancelled: 手動中止 / failed: エラー終了
 * - limit: 文字数上限による中止（上限が存在した旧バージョンの履歴レコードのみ）
 */
export type PlaytestStatus = "running" | "paused" | "done" | "loop" | "limit" | "cancelled" | "failed";

/** 読者ペルソナのプリセット種別（UI の選択チップ用。`"custom"` はユーザー自由記述）。 */
export const PLAYTEST_PERSONAS = ["casual", "new"] as const;
export type PlaytestPersonaKind = (typeof PLAYTEST_PERSONAS)[number] | "custom";

/** プリセットの読者ペルソナ説明文（AI 読者プロンプトに渡す読者像）。 */
export const PLAYTEST_PERSONA_TEXT: Record<(typeof PLAYTEST_PERSONAS)[number], string> = {
  casual: "ノベルゲームをときどき遊ぶ人",
  new: "ノベルゲームをふだん遊ばない人。長い説明や同じことの繰り返しが苦手で、話が進まないとすぐ飽きる",
};

/** AI 読者が記録した読書メモ 1 件。 */
export interface PlaytestMemo {
  id: number;
  page: number;
  text: string;
}

/** 読書メモの追加・編集・削除イベント履歴。 */
export interface PlaytestMemoEdit {
  op: "add" | "edit" | "remove";
  id: number;
  page: number;
  text?: string;
  before?: string;
}

/** テストプレイ 1 回分の全実行記録。 */
export interface PlaytestRun {
  id: string;
  /** 実行開始日時（ISO 8601 文字列）。 */
  at: string;
  /** 開始位置（`ファイル` または `ファイル#ラベル`）。`entry` はプロジェクトの初期エントリ（「はじめから」）かどうかを表す。 */
  start: string;
  entry: boolean;
  persona: string;
  personaKind: PlaytestPersonaKind;
  agent: { id: string; name: string; options?: Record<string, string>; label?: string };
  status: PlaytestStatus;
  error?: string;
  /** 1 回の AI 応答待機がタイムアウトして失敗したか（UI でタイムアウト専用メッセージを表示するために使用）。 */
  timeout?: true;
  /** 実行時間（ミリ秒、実行中は経過時間）。 */
  ms: number;
  /** 「画面を見せる」モード（ページや選択肢のスクリーンショットを AI に添付）で開始したか。 */
  screen?: true;
  /** 「画面を見せる」モードでスクリーンショット添付を除外する箇所の一覧（`ファイル`, `ファイル#ラベル`, `#ラベル`）。 */
  screenExclude?: string[];
  /**
   * 「画面を見せる」モードで開始したが途中からテキストのみに切り替わった理由（`shot`: スクリーンショット撮影失敗、`agent`: エージェントが画像入力非対応）。
   */
  screenNote?: PlaytestScreenNote;
  /** ユーザーが指定した攻略メモ（選択肢の選び方の指針。該当箇所ではメモに従い、記載のない箇所は AI 読者自身が判断して選ぶ）。 */
  guide?: string;
  /** 到達を目指す目標エンディングのシーン ID（フローチャート上のシーン名。別の結末になった場合は選択肢へ巻き戻してやり直す）。 */
  goal?: string;
  /** テストプレイのモード（`blind`: 初見プレイ / `goal`: 指定エンディング到達。省略時は `goal` の有無から判定）。 */
  mode?: PlaytestMode;
  /** 指定エンディングモードでの選択肢制御方式（`fixed`: ルート固定 / `hybrid`: 必須分岐のみ誘導、省略時は `"fixed"`）。 */
  goalStrategy?: PlaytestGoalStrategy;
  /** 初見プレイモードでのバッドエンドやり直し上限回数（0 でやり直しなし）。 */
  maxRetries?: number;
  /** 2 周目想定などで読者に与えた前提知識（前作のあらすじや真相などのスナップショット）。 */
  priorKnowledge?: string;
  /** 終了時点で読んでいたシーン（ラベル名）と後続シーン（`ファイル#ラベル`、旧バージョンの上限中止レコードで「続きから開始」に使用）。 */
  upto?: { scene: string | null; next: string | null };
  /** ループ検知で中止した際に反復していた位置（ページまたはコマンド行）。 */
  loop?: { file: string; line: number };
  pages: PlaytestPage[];
  reactions: PlaytestReaction[];
  choices: PlaytestChoice[];
  turns: PlaytestTurn[];
  /** セッション引き継ぎ履歴（時系列順。引き継ぎが発生しなかった実行や旧バージョンの履歴では省略）。 */
  handoffs?: PlaytestHandoff[];
  /** バッドエンドからのリトライ履歴（時系列順。リトライが発生しなかった実行や旧バージョンの履歴では省略）。 */
  retries?: PlaytestRetry[];
  /**
   * AI 読者が書き留めた読書メモの最新一覧（`id` は連番、`page` は記録時点の既読ページ番号）と変更ログ（`memoLog`: 追加・編集・削除の時系列履歴、`before` は変更前テキスト）。
   * メモを使用しなかった実行や旧バージョンの履歴では省略。
   */
  memo?: PlaytestMemo[];
  memoLog?: PlaytestMemoEdit[];
  /**
   * 到達したエンディング情報（終了コマンドで完走した場合のみ保持。シナリオ末尾到達や選択肢枯渇による終了時は `null`）。
   * 実行中・中止・失敗時、およびエンディング記録に対応していない旧バージョンの履歴では省略。
   */
  ending?: PlaytestEnding | null;
  pending?: PlaytestPending;
  final: PlaytestFinal | null;
  /** AI による多観点のシナリオ評価（S+〜D ランクとレーダーチャート）。 */
  evaluation?: PlaytestEvaluation | null;
  /** テストプレイ後の AI 読者とのチャット履歴。 */
  chat?: PlaytestChatMessage[];
  /** テストプレイ実行時点でのシナリオファイルごとのコンテンツハッシュ（後のシナリオ変更検知に使用）。 */
  hashes: Record<string, string>;
}

/** 一覧表示用のテストプレイ実行サマリー（各ページやリアクションの本文は含まない）。 */
export interface PlaytestSummary {
  id: string;
  at: string;
  start: string;
  entry: boolean;
  persona: string;
  personaKind: PlaytestPersonaKind;
  agent: PlaytestRun["agent"];
  status: PlaytestStatus;
  error?: string;
  timeout?: true;
  ms: number;
  upto?: PlaytestRun["upto"];
  loop?: PlaytestRun["loop"];
  /** 「画面を見せる」モードで開始した実行か（履歴一覧のバッジ表示用）。 */
  screen?: true;
  /** 「画面を見せる」モードでのスクリーンショット除外箇所（同条件での再実行時に引き継ぐ）。 */
  screenExclude?: string[];
  /** 「画面を見せる」モードから途中フォールバックした理由。 */
  screenNote?: PlaytestScreenNote;
  /** 攻略メモおよび目標エンディング（`PlaytestRun` の `guide` / `goal`、再実行時の設定引き継ぎ用）。 */
  guide?: string;
  goal?: string;
  mode?: PlaytestMode;
  goalStrategy?: PlaytestGoalStrategy;
  maxRetries?: number;
  hasPriorKnowledge?: true;
  pages: number;
  /** 無視されていない指摘リアクションの件数。 */
  findings: number;
  /** 到達したエンディング情報（終了コマンドで完走した場合のみ）。 */
  ending?: PlaytestEnding;
  /**
   * 失敗・中止・旧バージョンの上限中止後に再開可能なページ番号（最後に AI 応答が完了した次のページ）。
   * 記録された選択履歴をリプレイして早送りし、その地点から再開する（シナリオ変更後も同じ地点へ到達できるかは再開時に検証する）。
   */
  resumeFrom?: number;
  /**
   * 選択肢からの再開が可能か（終了コマンドを通らず完走した旧記録などが対象。選択履歴をリプレイし、現在のシナリオでバッドエンド扱いになれば未選択の分岐から再開する）。
   */
  resumeChoice?: true;
  /** 実行中の更新リビジョン番号（状態変化のたびにインクリメントされ、フロントエンドの不要な再取得を省くために使用）。 */
  rev?: number;
  /** 最後に通過したページの位置（ループ中止・失敗・手動中止時の到達地点表示用）。 */
  last: { file: string; line: number } | null;
}

/** テストプレイ一覧の現在状態（`GET /agents/playtests` のレスポンス）。 */
export interface PlaytestsState {
  /** 履歴を安全に書き込めない状態。未保存の結果は Studio 終了までメモリ上に残す。 */
  storageWarning?: "unreadable" | "oversize" | "conflict" | "write";
  /** 実行サマリー一覧（新しい順）。 */
  runs: PlaytestSummary[];
  /** 無視済みに設定されたリアクション ID の一覧。 */
  ignored: string[];
  /** 現在実行中のテストプレイ ID（なければ `null`）。 */
  running: string | null;
  /** プロジェクトの開始位置（`ファイル` または `ファイル#ラベル`、「はじめから」の起点。一覧取得時に付与）。 */
  entry?: string;
}

/** 単一テストプレイの詳細データと現在のシナリオとの差分情報（`GET /agents/playtests/run` のレスポンス）。 */
export interface PlaytestRunView extends PlaytestRun {
  /** テストプレイ実行後にいずれかのシナリオファイルが変更されたか。 */
  changed: boolean;
  /** 対象行の内容が変更または削除されたリアクションの ID 一覧。 */
  stale: string[];
  /** 行内容は同一のまま前後の行追加・削除で行番号のみ移動したリアクションの現在行マップ（リアクション ID → 現在の行番号）。 */
  moved: Record<string, number>;
  /** 読後感想のベスト／ワースト箇所のうち、行番号が移動したものの現在行番号。 */
  finalMoved: { best?: number; worst?: number };
  /** 実行中の更新リビジョン番号（増分取得の基準値として使用）。 */
  rev?: number;
}

/** 実行中テストプレイの増分データ（`GET /agents/playtests/run?since=...` のレスポンス）。 */
export interface PlaytestRunDelta {
  delta: true;
  id: string;
  rev: number;
  ms: number;
  status: "running" | "paused";
  screenNote?: PlaytestScreenNote;
  pending: PlaytestPending | null;
  pages: PlaytestPage[];
  /** 送信済みページのうち、後から `seen`（スクリーンショット送信済みフラグ）が付与されたページ番号一覧。 */
  seenPages?: number[];
  reactions: PlaytestReaction[];
  choices: PlaytestChoice[];
  turns: PlaytestTurn[];
  handoffs: PlaytestHandoff[];
  retries: PlaytestRetry[];
  /** メモに変更があったときだけ、現在の内容と今回増えた変更履歴を返す。 */
  memo?: PlaytestMemo[];
  memoLog?: PlaytestMemoEdit[];
}

/** `POST /agents/playtests/start` のリクエストボディ。 */
export interface PlaytestStartBody {
  /** 開始位置（`ファイル` または `ファイル#ラベル`、省略時はプロジェクトのエントリから開始）。 */
  start?: string;
  persona: string;
  personaKind?: PlaytestPersonaKind;
  agent: string | { id: string; options?: Record<string, string> };
  /** 「画面を見せる」モード（ページと選択肢のスクリーンショットを AI に送信するか、省略時は false）。 */
  screen?: boolean;
  /** 「画面を見せる」モードでスクリーンショット送信を除外する箇所（`ファイル`, `ファイル#ラベル`, `#ラベル`）。 */
  screenExclude?: string[];
  /** 攻略メモ（`PlaytestRun.guide`、省略時はなし）。 */
  guide?: string;
  /** 目標エンディングのシーン ID（`PlaytestRun.goal`、省略時は回避対象エンディング以外の任意の結末で完走扱い）。 */
  goal?: string;
  /** テストプレイのモード（blind: 初見プレイ、goal: 指定エンディング到達）。 */
  mode?: PlaytestMode;
  /** 指定エンディングモードの選択肢の扱い（fixed: ルート固定、hybrid: 必須分岐だけ誘導）。 */
  goalStrategy?: PlaytestGoalStrategy;
  /** 初見プレイモードでのバッドエンドやり直し上限回数（0〜PLAYTEST_MAX_RETRIES_LIMIT）。 */
  maxRetries?: number;
  /** 作者が指定した前提知識。シーン指定時は、その本文をサーバーで読み込む。 */
  priorKnowledge?: string;
  priorScene?: string;
}

/**
 * `POST /agents/playtests/resume` のリクエストボディ（失敗・中止・旧上限中止の実行を最後の応答完了位置の次から再開する。
 * エンディング未記録の旧完走レコードが現在バッドエンドになる場合は未選択の選択肢から再開する）。
 */
export interface PlaytestResumeBody {
  id: string;
}

/** 履歴に保持するテストプレイ実行数の上限。 */
export const PLAYTEST_RUNS_KEEP = 12;
/** 攻略メモ・前提知識の文字数上限、および無視リアクション記憶件数の上限。 */
export const PLAYTEST_GUIDE_MAX = 4000;
export const PLAYTEST_KNOWLEDGE_MAX = 16000;
export const PLAYTEST_IGNORED_MAX = 1000;
/** スクリーンショット除外箇所に指定できる最大件数。 */
export const PLAYTEST_SCREEN_EXCLUDE_MAX = 100;
