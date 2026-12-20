/**
 * AI エージェント連携の共通型・定数・ヘルパー（Studio フロントエンド / Electron / 開発サーバーで共有）。
 *
 * 設計方針（T3 Code / Orca と同様）: ユーザーが契約しているエージェントを本人の認証情報でそのまま実行し、資格情報には一切触れない。
 * 接続方式は ACP / 専用プロトコル / CLI の 3 階層とし、対応機能（AgentCapabilities）は接続後に判明したもののみ通知する。
 * Studio 画面はエージェント名ではなく対応機能に応じて UI を出し分ける。
 */

import type { TaskTargetItem } from "./agent-targets.ts";

export type { TaskTargetItem, TaskTargetKind } from "./agent-targets.ts";

/** 接続プロトコル。acp: Agent Client Protocol（stdio JSON-RPC）、codex: Codex App Server、claude: Claude Code の stream-json、cli: プロンプトを渡して終了を待つ単発実行。 */
export type AgentProtocol = "acp" | "codex" | "claude" | "cli";

/** エージェントの起動定義。 */
export interface AgentDefinition {
  /** 一意な識別子（acp:opencode, codex, claude, cli:aider など）。 */
  id: string;
  name: string;
  protocol: AgentProtocol;
  /** 起動コマンド（PATH 上のコマンド名または絶対パス）。 */
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** CLI プロトコルでのプロンプト渡し方（argv: 引数末尾に追加、stdin: 標準入力に書き込んで閉じる）。 */
  prompt?: "argv" | "stdin";
  /** 定義の由来（built-in: 組込、registry: ACP Registry、local: ユーザーが追加したローカル設定）。 */
  source: "built-in" | "registry" | "local";
  /** 一覧に表示する説明文（任意）。 */
  description?: string;
  /** 参照元 URL（ACP Registry エントリやリポジトリ URL）。 */
  homepage?: string;
}

/**
 * エージェント側の選択可能オプション（モデル、思考の深さ、実行モードなど）。エージェントから取得した項目を ACP の Session Config Options と同じ形式で保持する。
 * category は表示分類（model, model_config, mode など）、current は現在選択されている値の ID。
 */
export interface AgentOption {
  id: string;
  name: string;
  category?: string;
  current: string;
  choices: { value: string; name: string; description?: string }[];
  /** 他オプションの選択値に応じて候補が変わる条件付き選択肢（例: Codex の思考の深さはモデルに依存）。依存先の値ごとの候補と現在値。 */
  dependsOn?: { option: string; choices: Record<string, { value: string; name: string; description?: string }[]>; current: Record<string, string> };
}

/** 実行対象エージェントと選択オプション値（未指定の項目はエージェントのデフォルト値）。 */
export interface AgentPick {
  id: string;
  options?: Record<string, string>;
}

/** 接続後に確定したエージェントの対応機能。未対応の機能は Studio 画面に表示しない。 */
export interface AgentCapabilities {
  /** 応答のストリーミング表示に対応しているか。 */
  streaming: boolean;
  /** 実行途中のキャンセルに対応しているか。 */
  cancel: boolean;
  /** ファイル書き込みやコマンド実行前のユーザー承認中継に対応しているか。 */
  approvals: boolean;
  /** タスク完了後の追加指示（フォローアップ）に対応しているか。 */
  followUp: boolean;
  /** プロジェクト用 MCP サーバー（lim mcp）の接続に対応しているか。 */
  mcp: boolean;
  /** ツール実行イベント（ファイル読み書き、コマンド実行など）の通知に対応しているか。 */
  toolEvents: boolean;
  /** プロンプトに添付した画像（スクリーンショットなど）の直接入力に対応しているか（未指定または false の場合はテキスト案内のみ渡す）。 */
  images?: boolean;
}

/** 承認を求める操作の種別（ファイル編集、コマンド実行、ツール実行、読み取り）。 */
export type ApprovalKind = "edit" | "command" | "tool" | "read";

/**
 * 承認対象の操作が作業コピー外に影響するかのリスク判定（コマンドを静的解析できない場合は unknown）。
 * inside: 作業コピー内で完結すると判定できた操作 / outside: 作業コピー外のパスにアクセスする操作 / network: ネットワーク通信を伴う操作。
 */
export type ApprovalRiskLevel = "inside" | "outside" | "network" | "unknown";
export interface ApprovalRisk {
  level: ApprovalRiskLevel;
  /** リスク判定の根拠（画面表示バッジの決定に使う短い識別子または該当コマンド名）。 */
  reasons: string[];
}

/**
 * 自動承認・確認要求のルール。承認リクエストごとの一時 ID ではなく、操作種別（kind）と正規化キー（key）で照合する。
 * origin の意味:
 * - default: コード組込のデフォルトルール（設定一覧の表示用）
 * - fixed: 変更不可の固定ルール（作業コピー外アクセスやネットワーク通信）
 * - request: 「この依頼の間は許可」で記憶した一時ルール（TaskRecord.approvalRules に保持し、依頼終了で解除）
 * - agent: エージェント別の永続ルール（ローカルの .liminalia/studio.json の aiApprovalRules に保存）
 */
export interface ApprovalRule {
  id: string;
  kind: ApprovalKind;
  /** 照合キー。read / edit は "workcopy"（作業コピー内）、tool は正規化済みツール名、command は先頭コマンド＋サブコマンド（例: "lim check"）。 */
  key: string;
  /** ルール一覧に表示する対象範囲ラベル（例: "作業コピーの中", "lim check"）。 */
  label: string;
  action: "allow" | "ask";
  origin: "default" | "fixed" | "request" | "agent";
  /** origin が "agent" の場合の対象エージェント ID。 */
  agent?: string;
  created: string;
}

/** エージェントのログイン状態（確実な判定根拠がある場合のみ ok または required、不明な場合は unknown）。 */
export type LoginState = "ok" | "required" | "unknown";

/**
 * 全エージェント共通の承認レベル設定（オプション ID は APPROVAL_OPTION_ID）。
 * "": デフォルト（作業コピー内の編集は自動許可し、コマンド実行などは確認を求める） / "ask": 編集も含め毎回確認する / "all": すべて自動許可する。
 */
export type ApprovalLevel = "" | "ask" | "all";
export const APPROVAL_OPTION_ID = "approvals";

/** 添付ファイルの種別。text: 本文をプロンプトに引用、image: 画像ブロックとして送信、file: 一時ファイルパスとして渡す（タスク依頼時のみ）。 */
export type PromptAttachmentKind = "text" | "image" | "file";

/** タスク履歴に保存する添付ファイルのメタデータ（コンテンツ本体や一時ファイルパスは保持しない）。 */
export interface TaskAttachment {
  name: string;
  kind: PromptAttachmentKind;
  mimeType: string;
  bytes: number;
}

/** 作業コピー内に配置する添付ファイルの保存先ディレクトリ。アセット変更の差分検出からは除外する。 */
export const TASK_ATTACHMENTS_DIR = ".liminalia-task/attachments";

/** 1 回のプロンプト実行でエージェントに渡す添付ファイル。 */
export interface PromptAttachment extends TaskAttachment {
  /** 元ファイルの絶対パス。タスク依頼時は作業コピー内のコピー先パスを渡す。 */
  path?: string;
  /** テキスト内容（kind が "text" の場合）。 */
  text?: string;
  /** テキストが上限を超えたため先頭のみに切り詰めたか。 */
  truncated?: boolean;
  /** Base64 エンコードされた画像データ（kind が "image" の場合。path があればファイルからも読み込み可）。 */
  data?: string;
}

export type AgentEvent =
  | { type: "status"; text: string; /** フォローアップ依頼時に指定した対象一覧（未指定時は省略）。 */ targets?: TaskTargetItem[]; /** フォローアップ依頼時に追加した添付ファイル一覧。 */ attachments?: TaskAttachment[]; /** フォローアップ依頼時に切り替えたエージェント情報。 */ agent?: TaskRecord["agent"] }
  | { type: "message"; text: string; id?: string; done?: boolean }
  | { type: "thought"; text: string }
  | { type: "tool"; id: string; title: string; kind?: string; status: "pending" | "running" | "done" | "failed"; detail?: string }
  | { type: "plan"; entries: { text: string; status: string }[] }
  | {
      type: "approval";
      id: string;
      title: string;
      detail?: string;
      options: ApprovalOption[];
      /** 承認対象の操作種別（自動承認ルールとの照合に使用）。 */
      kind?: ApprovalKind;
      /** コマンド実行時の省略なしコマンド文字列全体。 */
      command?: string;
      /** コマンドや操作の説明（エージェント側から提供された場合）。 */
      description?: string;
      /** アクセス対象のパス一覧（作業コピーからの相対パスまたは絶対パス）。 */
      paths?: string[];
      /** 作業コピー外への影響リスク判定（TaskManager が付与）。 */
      risk?: ApprovalRisk;
      /** ルール照合用キー一覧（TaskManager が付与。複合コマンドは区切りごとに分割）。空配列の場合はどのルールにも一致しない。 */
      keys?: string[];
      /** ツール名（Claude Code の tool_name などアダプタ側で判明している場合。未指定時は title から推定）。 */
      tool?: string;
      /** ファイル編集提案の内容（アダプタが取得できる場合のみ。before / after は各最大 20,000 文字、差分表示は Studio 画面側で生成）。 */
      edit?: { path: string; before: string; after: string };
    }
  | { type: "approval-resolved"; id: string; choice: string }
  | { type: "turn-end"; reason: "done" | "cancelled" | "failed" | "refused" | "limit"; error?: string }
  | { type: "log"; text: string };

export interface ApprovalOption {
  id: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

/** エージェントセッション起動時のパラメータ。 */
export interface SessionStart {
  /** エージェントを実行する作業コピーのディレクトリパス。 */
  cwd: string;
  /** プロジェクト用 MCP サーバー設定（lim mcp --root <作業コピー>）。MCP 対応プロトコルのみ使用する。 */
  mcp?: { name: string; command: string; args: string[]; env: Record<string, string> };
  /** 選択されたオプション値（AgentOption.id → value）。 */
  options?: Record<string, string>;
  /** エージェントに渡すシステム指示（プロジェクト規約や編集許可範囲など）。 */
  instructions: string;
  /** プロセス起動用の環境変数（GUI アプリの短い PATH を補うためログインシェルの PATH を含める）。 */
  env: Record<string, string | undefined>;
  /** エージェントからのイベントを受け取るコールバック。 */
  onEvent(e: AgentEvent): void;
  /**
   * ストリーム受信通知コールバック（イベント化しない細かなチャンクを含め、出力が届くたびに呼ばれる）。応答停止（タイムアウト）検知に使用する。
   * イベントより細かい粒度でストリームを受信できるプロトコル（Claude Code など）のみ呼び出す。
   */
  onStream?(): void;
  /**
   * 読み取り専用モード（ファイル書き込み・コマンド実行を禁止）。Codex は read-only sandbox、Claude Code はツール無効化、
   * ACP は書き込み・実行の承認要求をすべて拒否する。「AI 相談」などテキスト応答のみを取得する用途で使用する。
   */
  readOnly?: boolean;
  /**
   * 読み取り専用モード（readOnly）でも例外的に許可する MCP ツール名の配列（サーバー名プレフィックスなし）。それ以外のツールは通常どおり拒否する。
   * AI テストプレイの読書メモ記録ツールなど、指定した MCP ツールのみを呼び出させたい場合に使用する。
   */
  readOnlyMcpTools?: readonly string[];
  /** 前回のネイティブセッションを再開する場合のセッション ID（非対応または再開失敗時は新規セッションを開始）。 */
  resumeSessionId?: string;
}

/** 起動中のエージェントセッション。 */
export interface AgentSession {
  /** プロセス終了後は、次の依頼にこのセッションを再利用しない。 */
  readonly closed?: boolean;
  readonly capabilities: AgentCapabilities;
  /** エージェント自身が通知した名称とバージョン（取得できた場合）。 */
  readonly info: { name?: string; version?: string };
  /** エージェント側のネイティブセッション ID（Claude Code の session_id、Codex の thread.id、ACP の sessionId）。 */
  readonly providerSessionId?: string | undefined;
  /** プロンプトを送信してターンを実行する。完了・キャンセル・失敗のいずれかで解決する。 */
  prompt(text: string, attachments?: readonly PromptAttachment[]): Promise<AgentEvent & { type: "turn-end" }>;
  /** 実行中のターンを中断する（capabilities.cancel 対応時のみ有効、非対応時は close で終了）。 */
  cancel(): Promise<void>;
  /** 承認リクエストに回答する（capabilities.approvals 対応時のみ）。 */
  answer(approvalId: string, optionId: string): void;
  /** セッションを終了し、子プロセスを停止する。 */
  close(): Promise<void>;
}

// ---- タスク実行・履歴 ----

export type TaskStatus = "preparing" | "running" | "waiting" | "checking" | "ready" | "failed" | "cancelled" | "adopted" | "discarded";

/** 作業コピーの作成方式（git worktree またはディレクトリコピー）。 */
export type WorkcopyKind = "worktree" | "copy";

/** 作業コピーに対して実行する検証結果（lim check / lim test / 未到達行チェック）。 */
export interface GateResult {
  ok: boolean;
  check: { errors: number; warnings: number; items: { file: string; line: number; severity: string; code: string; message: string }[] };
  tests: { files: number; passed: number; failed: number; items: { file: string; name: string; ok: boolean; message?: string }[] };
  /** 変更されたシナリオ行のうち、どのルートからも到達できない新規の未到達行。 */
  unreachable: { file: string; line: number; /** 探索上限で打ち切ったファイルか（true の場合は未到達と断定できない参考警告）。 */ maybe?: boolean }[];
  /** 検証処理自体の実行エラー（ファイル読み込み失敗など）。 */
  error?: string;
}

/** 作業コピー内で変更されたファイルの情報。 */
export interface ChangedFile {
  /** プロジェクトルートからの相対パス（/ 区切り）。 */
  path: string;
  kind: "added" | "modified" | "deleted";
  /** シナリオファイル（.lim）かどうか。シナリオは 3-way マージで取り込む。 */
  text: boolean;
  /** テキストファイルの追加行数と削除行数。 */
  added: number;
  removed: number;
}

export interface TaskRecord {
  id: string;
  /** リモート中継経由で開始された依頼か（true の場合、PC ローカルの自動承認ルールを引き継がない）。 */
  remote?: boolean;
  /** ユーザーが入力した依頼プロンプト。 */
  prompt: string;
  /** 並列比較グループの ID（同じ依頼を複数エージェントに同時実行した場合に同一値となる）。 */
  group: string;
  /** 匿名比較（マスク）モードか。依頼開始時に決定し、名前を表示するまでどのエージェントの案か伏せる。 */
  blind?: boolean;
  /** 比較グループ内の表示順（0 始まり。匿名比較時は依頼開始時にシャッフルした順序）。 */
  slot?: number;
  agent: { id: string; name: string; protocol: AgentProtocol; options?: Record<string, string>; /** Studio 画面に表示する選択オプションの要約ラベル（例: "Sonnet / high"）。 */ label?: string };
  capabilities: AgentCapabilities | null;
  status: TaskStatus;
  workcopy: { kind: WorkcopyKind; path: string } | null;
  created: string;
  updated: string;
  /**
   * 依頼対象の箇所（任意、シーン先頭や行範囲など）。複数対象（targets）がある場合は先頭の行範囲またはシーンが入る（旧形式リーダーとの後方互換用）。
   */
  target?: {
    file: string;
    line?: number;
    /** 選択行範囲の終了行。 */
    to?: number;
    label?: string;
    /** 選択行の本文テキスト（依頼時点の保存済みシナリオから取得してプロンプトに添付。ユーザーが添付をオフにした場合は省略）。 */
    text?: string;
  };
  /**
   * 依頼対象の配列（ピン留め対象が 2 件以上、または行範囲以外の対象を含む場合に使用。./agent-targets.ts 参照）。
   * 省略時は単一の target のみ（または対象なし）。旧バージョンの履歴レコードには存在しない。
   */
  targets?: TaskTargetItem[];
  /** プロジェクト外から添付したファイルのメタデータ一覧（名前、種別、MIME タイプ、サイズ）。旧バージョンの履歴には存在しない。 */
  attachments?: TaskAttachment[];
  /** 実行中に記録されたイベント一覧（上限を超えた場合は古いものから破棄）。 */
  events: AgentEvent[];
  changes: ChangedFile[];
  gate: GateResult | null;
  /** 失敗時のエラーメッセージ。 */
  error?: string;
  /**
   * 中断時に途中までの変更が残っていることを示すフラグ（status は確認待ちの ready のまま維持し、差分の確認・反映・破棄・再実行が可能）。
   * 変更がない状態で中断した場合は status が cancelled になる。フォローアップ実行時にクリアされる。
   */
  stopped?: true;
  /** 変更をプロジェクトへ反映した結果（コンフリクトしたファイル一覧など）。 */
  adopted?: AdoptResult;
  /**
   * CoW コピー非対応のファイルシステム上でシンボリックリンク共有されていたアセットのうち、タスク実行後に変更が検知されたファイル一覧。
   * エージェントが直接書き換えた場合、反映操作を待たずにプロジェクト本体のアセットが変更されている。
   */
  assetsTouched?: string[];
  /**
   * タスクの実行モード。省略時は通常の編集依頼（作業コピーを作成して編集）。
   * "consult" は読み取り専用の AI 相談（作業コピーを作らずテキスト回答のみを受け取り、workcopy は null、changes は空配列）。
   */
  stage?: "consult";
  /**
   * 会話スレッド ID。省略時は group をスレッド ID とみなす（threadOf 参照）。
   * フォローアップ相談では新しい比較グループにも前回と同じ thread が引き継がれる。
   */
  thread?: string;
  /** AI 相談の詳細情報（stage が "consult" の場合）。 */
  consult?: ConsultInfo;
  /** キャラクターの視点・記憶を引き継いだ依頼の設定（通常依頼時のみ。AI 相談では consult.character に保持）。 */
  character?: CharacterAsk;
  /** 「この依頼の間は許可」で記憶した一時承認ルール（origin: "request"、依頼終了時に解除）。空の場合は省略。 */
  approvalRules?: ApprovalRule[];
  /** ハーネス別のネイティブセッション ID と同期済みターン位置（モデル切り替え時の 2 層デルタ同期および再起動後のセッション再開に使用）。 */
  providerThreads?: Record<string, { sessionId?: string; turnCursor: number; name?: string }>;
  /**
   * 分割実行プラン（親タスクのレコードのみ保持。省略時は単発の依頼）。
   * 大きな依頼を親エージェントがサブタスク一覧に分割し、ユーザー確認後に各サブタスクを個別の作業コピーで実行する。
   * サブタスクは親と同じ thread と共通の group（plan.group）を持つ通常の TaskRecord として記録され、
   * 親の workcopy / changes / gate にはサブタスク完了のたびに再統合された作業コピーの結果が入る。
   */
  plan?: Plan;
}

// ---- 分割実行プラン（親エージェントによる分割実行: docs/design/ai-mode.md 第 10 章 1） ----

/** サブタスクの担当範囲。scenario/ 配下のシナリオ名（拡張子なし）と対象シーン（# ラベル）またはファイル全体を表す。表示用の行範囲はその時点のシナリオから再計算する。 */
export interface PlanScope {
  file: string;
  /** 担当シーン（ラベル名）の配列。省略時はファイル全体が対象。 */
  scenes?: string[];
}

export interface PlanJob {
  /** Studio 画面に表示するサブタスク名。 */
  title: string;
  scope: PlanScope;
  /** サブタスクに渡す指示プロンプト。 */
  prompt: string;
  /** サブタスクを担当するエージェント（省略時は親タスクと同じエージェント）。 */
  agent?: { id: string; options?: Record<string, string> };
  /** 先行して完了している必要があるサブタスクのインデックス配列（0 始まり）。先行サブタスクの変更を重ねたシナリオから作業コピーを開始する。 */
  after?: number[];
  /** 実行開始後に紐づけられるサブタスクの TaskRecord ID。 */
  task?: string;
}

/**
 * 分割実行プランの進行フェーズ。
 * - planning: 親エージェントがサブタスクへ分割中
 * - review: ユーザーの計画確認待ち
 * - running: サブタスク実行中（待機中のサブタスクを含む）
 * - merging: サブタスクの結果を統合中
 * - done: 全サブタスクが完了し、統合結果の確認待ちまたは反映済み
 * - paused: Studio 終了により一時停止（再開可能）
 * - stopped: ユーザーが全体を手動停止
 * - failed: 親エージェントによる分割に失敗
 */
export type PlanPhase = "planning" | "review" | "running" | "merging" | "done" | "paused" | "stopped" | "failed";

/** サブタスク統合後に確認が必要な変数・ラベル・シーン間の演出引き継ぎの不整合。 */
export type PlanIssue =
  | { kind: "variable" | "label"; file: string; line: number; name: string }
  | { kind: "stage"; file: string; line: number; name: string; before: string; after: string };

/** サブタスク結果の統合状態（再統合のたびに更新される）。 */
export interface PlanMerge {
  issues?: PlanIssue[];
  /** 統合済みのサブタスク番号（0 始まり）。 */
  merged: number[];
  /** 自動統合できずコンフリクトしたファイル一覧（ユーザーがサブタスクごとに確認して反映する）。 */
  conflicts: { path: string; job: number }[];
  /** 担当範囲外のファイルを変更したサブタスクと、その変更行数。 */
  outside: { job: number; path: string; lines: number }[];
}

export interface Plan {
  /** 親エージェントが定めた新規名称やシーン間の共通ルール。 */
  shared?: string;
  /** 実行開始時点のシナリオから抽出した共通コンテキスト情報。中断後の再開時にも引き継ぐ。 */
  context?: string;
  phase: PlanPhase;
  jobs: PlanJob[];
  /** サブタスクの最大同時実行数（1 〜 PLAN_PARALLEL_MAX）。 */
  parallel: number;
  /** 実行開始後に採番されるサブタスク群のグループ ID。 */
  group?: string;
  merge?: PlanMerge;
}

/** サブタスク数の上限と、同時実行数の上限・デフォルト値。 */
export const PLAN_JOBS_MAX = 12;
export const PLAN_PARALLEL_MAX = 6;
export const PLAN_PARALLEL_DEFAULT = 3;

export interface AdoptResult {
  written: string[];
  /** 3-way マージでコンフリクトしたため反映を見送ったファイル一覧。 */
  conflicts: string[];
  /** 作業コピー作成後にユーザー側でも編集されており、3-way マージで自動統合したファイル一覧。 */
  merged: string[];
  /** 差分ハンクを選択して一部のみ反映したファイル一覧（未反映のハンクが残っているファイル。該当なしの場合は省略）。 */
  partial?: string[];
}

// ---- AI 相談（読み取り専用。作業コピーを作らずテキストや提案を受け取る） ----

/** 定型アクションの ID 一覧（Studio 画面での表示順）。 */
export const CONSULT_ACTIONS = ["continue", "polish", "expand", "scenery", "direction", "expandMemo", "command", "consistency", "proofread"] as const;
export type ConsultActionId = (typeof CONSULT_ACTIONS)[number];

/** 追加の指示テキスト（やりたいこと）が必須となる定型アクション。 */
export const CONSULT_NEEDS_INSTRUCTION: readonly ConsultActionId[] = ["command"];

/** 提案を選択行との置換のみで反映するアクション（それ以外は選択行の直後への挿入がデフォルトで、置換も選択可能）。 */
export const CONSULT_REPLACE_ONLY: readonly ConsultActionId[] = ["polish", "expand", "expandMemo", "proofread"];

/** AI 相談の進行フェーズ（表示文言は Studio 画面側で決定し、サーバー側は識別子のみ保持する）。 */
export type ConsultPhase = "connecting" | "writing" | "reviewing" | "fixing";

/** 提案の元になった選択範囲（1 始まり・両端含む）。提案反映時に該当行が変更されていないか expect で検証する。 */
export interface ConsultSource {
  file: string;
  from: number;
  to: number;
  /** 提案生成時点での選択行のテキスト（改行結合）。 */
  expect: string;
}

export interface ConsultIssue {
  severity: "error" | "warning" | "info";
  line: number | null;
  title: string;
  detail: string;
}

export interface ConsultResult {
  /** text: テキスト回答のみ、lim: シナリオ提案あり、issues: 整合性チェックの指摘一覧。 */
  kind: "text" | "lim" | "issues";
  /** 回答・解説テキスト（Markdown 形式）。 */
  text: string;
  /** シナリオ提案コード（kind が "lim" の場合、コードブロック内の本文）。 */
  lim: string;
  issues: ConsultIssue[];
  /** 提案シナリオに対する検証警告（話者・コマンド・アセット・エンジン構文チェックで検出された項目）。 */
  warnings: { line: number | null; message: string }[];
  /** 自動校閲の実施結果。提案は原則として校閲を通してから返す（校正アクションのみ automatic: false）。changed は校閲で提案が修正されたかを表す。 */
  review: { automatic: boolean; changed: boolean } | null;
  /** 「キャラクターに聞く」の回答台詞（1 要素 1 台詞、鉤括弧や話者名なし）。kind は "text" となり、text には鉤括弧付きで並べた台詞が入る。 */
  say?: string[];
  /** 「読み合わせ」の掛け合い台詞一覧。character には読み合わせで選択したキャラクター ID が入る。 */
  dialogue?: RehearsalLine[];
}

export const REHEARSAL_CAST_MAX = 6;
export const REHEARSAL_SEPARATE_MAX = 4;

/** 読み合わせの実行モード（single: 単一 AI で全員分を一括生成、separate: キャラクターごとに個別 AI セッションで対話）。 */
export type RehearsalMode = "single" | "separate";

export interface RehearsalLine {
  character: string;
  text: string;
}

export interface RehearsalCast {
  id: string;
  speaker: string;
  /** キャラ別 AI モード（separate）でこのキャラクターを担当するエージェント（省略時は会話全体のエージェントを使用）。 */
  agent?: { id: string; name?: string; options?: Record<string, string>; label?: string };
}

/**
 * 「キャラクターに聞く」（ユーザーの質問に登場人物本人の口調・台詞で答える読み取り専用相談）。
 * プロンプトにはキャラクター定義・メモ・台詞一覧・指定地点（until）までのプレイ順ストーリーのみを渡し、選択行前後の地の文や参照資料は渡さない。
 * 質問対象の行（source）がある場合は質問文に引用して添付する。
 */
export interface CharacterAsk {
  /** キャラクター ID（cast.json 上のキー名）。 */
  id: string;
  /** シナリオ上でこのキャラクターが使用する話者名の一覧（Studio 画面が cast 定義から解決）。 */
  speakers: string[];
  /** 表示名（履歴保存・スレッドタイトル・回答者名に使用。リクエスト時は省略可で、開発サーバーが cast.json から解決する）。 */
  name?: string;
  /**
   * キャラクターが把握しているストーリー範囲の上限位置（この行の手前までのプレイ順経路を知識として渡す。省略時は台詞一覧とメモのみ）。
   * 空行・コメント・選択肢ラベル・@else・@end など実行コマンドを持たない行が指定された場合は、同一ファイル内で後続する最初の実行可能行の手前までとする。
   */
  until?: { file: string; line: number };
}

/** AI 相談の定型失敗コード（Studio 画面側で専用メッセージに変換できるもの。それ以外は TaskRecord.error をそのまま表示する）。 */
export interface ConsultFailure {
  /** unreachable は「キャラクターに聞く」の指定行（until）へ到達できるルートがシナリオ上に存在しなかったことを表す。 */
  code: "expansion" | "proofread" | "timeout" | "refused" | "unreachable";
  detail?: string;
}

export interface ConsultInfo {
  /** chat: 自由入力の相談、action: 定型アクション。 */
  mode: "chat" | "action";
  action?: ConsultActionId;
  /** 自由相談の質問テキスト（mode が "chat" の場合）。 */
  message?: string;
  /** 定型アクションに添えた追加指示（「やりたいことからコマンド」ではやりたい内容）。 */
  instruction?: string;
  /** プロンプトに添付した参照資料の件数（未添付時は省略）。 */
  references?: number;
  /**
   * 提案対象の選択行範囲。アセットや画面パーツなどシナリオ行以外を対象とする相談では省略され、
   * その場合はテキスト回答のみを受け取る（シナリオへの置換・挿入案は生成しない）。
   */
  source?: ConsultSource;
  /** 実行中の進行フェーズ。 */
  phase?: ConsultPhase;
  result?: ConsultResult;
  failure?: ConsultFailure;
  /**
   * 提案をシナリオへ反映済みであることを示すフラグと反映方式。Studio 画面が反映時に記録し、元に戻した際に解除する。
   * 挿入（insert）では元の選択行テキストが変わらず expect 比較だけでは二重挿入を防げないため、再読み込みや別ウィンドウでも再適用を抑止できるよう履歴に保持する。
   */
  applied?: "replace" | "insert";
  /** 「キャラクターに聞く」の設定（通常の相談では省略）。 */
  character?: CharacterAsk;
  /** 読み合わせに参加するキャラクターとシナリオ上の話者名の一覧。 */
  rehearsal?: RehearsalCast[];
  /** 読み合わせの実行モード（省略時は "single"）。 */
  rehearsalMode?: RehearsalMode;
}

/**
 * POST /agents/consult のリクエストボディ（選択行は 1 始まり・両端含む、thread は継続相談時のみ指定）。
 * file / from / to をすべて省略すると行範囲なしの自由相談となる（定型アクションでは行範囲が必須）。
 */
export interface ConsultRequestBody {
  mode: "chat" | "action";
  action?: ConsultActionId;
  message?: string;
  instruction?: string;
  file?: string;
  from?: number;
  to?: number;
  thread?: string;
  blind?: boolean;
  /** 選択行の前後に含めるコンテキスト行数（0 で周辺行なし、未指定時は文字数上限で切り出した広めの周辺文脈を渡す）。 */
  around?: number;
  /** 今回の相談に添付する参照資料パスの配列（空配列なら添付なし、未指定時は送信対象に設定された全参照資料を添付）。 */
  references?: string[];
  /**
   * 相談対象の配列（./agent-targets.ts 参照）。アセット・キャラクター・コメントなどの非テキスト対象や、2 箇所目以降の行範囲を渡す
   * （複数行範囲を渡す場合はトップレベルの file / from / to は送らず、テキスト回答のみとなる）。attach: true の行範囲は開発サーバーが保存済みシナリオから本文を取得して添付する。
   */
  targets?: (TaskTargetItem & { attach?: boolean })[];
  /** プロジェクト外から添付するファイルの ID 配列（POST /agents/attachments の返り値。相談ではテキストと画像のみ対応）。 */
  attachments?: string[];
  agents: (string | AgentPick)[];
  /** 「キャラクターに聞く」の設定（mode は "chat"、message が質問文。file / from / to を指定すると該当行を質問に引用する）。 */
  character?: CharacterAsk;
  /** 読み合わせ開始時の参加キャラクター ID 配列。継続時は同じ参加者リストを指定する。 */
  rehearsal?: string[];
  /** 読み合わせの実行モード（"single" または "separate"、省略時は "single"）。 */
  rehearsalMode?: RehearsalMode;
  /** キャラ別 AI モード（separate）でのキャラクター ID ごとの担当エージェント（未指定のキャラクターは agents[0] を使用）。 */
  rehearsalAgents?: Record<string, string | AgentPick>;
  /** 通信リトライ時の重複起動を防ぐクライアント要求 ID（任意）。 */
  requestId?: string;
}

/**
 * タスクの作業コピー内シナリオから生成したシーンマップと依頼開始時マップとの差分（GET /agents/map、docs/design/ai-mode.md 第 4.7 章）。
 * フローチャート上に追加シーンのカードや追加ジャンプの破線エッジを重ねて表示するために使う。シーン ID は GET /map と同じ `ファイル#ラベル` 形式（ファイル先頭はファイル名のみ）。
 */
export interface AgentDraftMap {
  /** 提案で新規追加されたシーン一覧（依頼開始時のシナリオに存在せず、作業コピー側に存在するシーン）。 */
  added: { id: string; file: string; label: string | null; line: number; text: string }[];
  /** 提案で削除されたシーン ID 一覧（依頼開始時のシナリオに存在し、作業コピー側に存在しないシーン）。 */
  removed: string[];
  /** 提案で新規追加された遷移エッジ一覧（ジャンプや選択肢など、ジャンプ先が解決できるもののみ）。 */
  edges: AgentDraftEdge[];
  /** 提案で削除された遷移エッジ一覧。 */
  cut: AgentDraftEdge[];
}

/** シーンマップ差分の遷移エッジ（選択肢遷移の場合は選択肢テキストを label に持つ）。 */
export interface AgentDraftEdge {
  from: string;
  to: string;
  kind: "next" | "jump" | "call" | "choice" | "command";
  label?: string;
}

/** タスクレコードの会話スレッド ID を返す。thread を持たない旧形式レコードでは group をスレッド ID として扱う。 */
export const threadOf = (t: Pick<TaskRecord, "thread" | "group">): string => t.thread ?? t.group;

/** フォローアップ依頼時に status イベントのテキスト先頭へ付与するプレフィックス（Studio 画面ではユーザー発話として表示する）。 */
export const FOLLOW_UP_PREFIX = "続けて頼みました: ";

/** イベント履歴からフォローアップ依頼のテキスト一覧を時系列で抽出する（イベント上限超過で古い履歴が切り詰められている場合は先頭側が欠けることがある）。 */
export const followUpsOf = (t: Pick<TaskRecord, "events">): string[] => t.events.flatMap((e) => (e.type === "status" && e.text.startsWith(FOLLOW_UP_PREFIX) ? [e.text.slice(FOLLOW_UP_PREFIX.length)] : []));

/** イベント履歴からフォローアップ依頼の詳細（テキスト、対象一覧、添付ファイル、切り替え先エージェント）を時系列で抽出する。 */
export const followUpAsksOf = (t: Pick<TaskRecord, "events">): { text: string; targets: TaskTargetItem[]; attachments: TaskAttachment[]; agent?: TaskRecord["agent"] }[] =>
  t.events.flatMap((e) => (e.type === "status" && e.text.startsWith(FOLLOW_UP_PREFIX) ? [{ text: e.text.slice(FOLLOW_UP_PREFIX.length), targets: e.targets ?? [], attachments: e.attachments ?? [], ...(e.agent ? { agent: e.agent } : {}) }] : []));

/** AI 相談のレコードかどうかを判定する型ガード（stage が "consult" かつ consult 情報が存在する）。 */
export const isConsult = (t: Pick<TaskRecord, "stage" | "consult">): t is Pick<TaskRecord, "stage" | "consult"> & { stage: "consult"; consult: ConsultInfo } => t.stage === "consult" && !!t.consult;

/** 「キャラクターに聞く」（相談または編集依頼）のレコードであれば対象キャラクター設定を返す（通常の相談・依頼では null）。 */
export const characterOf = (t: Pick<TaskRecord, "stage" | "consult" | "character">): CharacterAsk | null => (t.stage === "consult" ? (t.consult?.character ?? null) : (t.character ?? null));

/** 個人サブスクリプションの OAuth 流用が規約違反になりうるサードパーティ製ハーネスの組込 ID。 */
export const THIRD_PARTY_HARNESS_IDS: ReadonlySet<string> = new Set([
  "acp:opencode",
  "acp:kilo",
  "acp:goose",
  "cli:aider",
]);

/** サードパーティ製ハーネス（組込の外部ハーネスまたは ACP Registry 由来）か判定する。 */
export const isThirdPartyHarness = (a: Pick<AgentDefinition, "id" | "source">): boolean =>
  a.source === "registry" || THIRD_PARTY_HARNESS_IDS.has(a.id);
