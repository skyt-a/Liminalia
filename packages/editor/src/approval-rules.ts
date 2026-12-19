import type { ApprovalKind, ApprovalLevel, ApprovalRisk, ApprovalRule } from "./agent-types.ts";

/**
 * エージェント操作の承認ルール定義と自動承認判定（Studio フロントエンドと開発サーバーの双方で使用）。
 * 承認リクエストの一時 ID はセッション再接続で重複するため使用せず、操作種別（kind）と正規化キー（key）で照合する。
 *
 * 判定の優先順（decideApproval）:
 * 1. 承認レベルが「すべて自動許可（all）」なら無条件で許可
 * 2. 固定ルール: 作業コピー外へのアクセスおよびネットワーク通信は常に確認を求める（どのルールでも自動許可しない）
 * 3. 依頼単位の一時ルール（「この依頼の間は許可」で記憶したもの）
 * 4. エージェント別の永続ルール（設定画面の権限と承認）
 * 5. デフォルト: 作業コピー内の読み取り、プロジェクト MCP の読み取り専用ツール、作業コピー内の読み取り専用コマンド（ls, cat, grep など）は自動許可。
 *    作業コピー内と判定できた編集は承認レベル設定に従い、書き込み先を特定できない編集やその他の操作は確認を求める
 */

/** エージェントに登録するプロジェクト用 MCP サーバー（lim mcp）のサーバー名。 */
export const PROJECT_MCP_SERVER = "liminalia";

/**
 * プロジェクト用 MCP サーバーの読み取り専用ツール一覧（packages/cli/src/commands/mcp*.ts から抽出。ファイル書き込み・アセット複製・外部通信を行わないもの）。
 * ビルド・録画・テストプレイ（build, record_video, playtest）、シナリオ編集（write_scenario, edit_scenario など）、
 * Studio 起動、プラグイン追加、アセットインポートは含めず確認対象とする。
 */
export const PROJECT_MCP_READ_TOOLS: readonly string[] = [
  "list_projects",
  "list_files",
  "read_scenario",
  "check_text",
  "scenario_guide",
  "check",
  "trace",
  "scene_context",
  "screenshot",
  "command_reference",
  "query",
  "read_settings",
  "list_variables",
  "search",
  "story_map",
  "coverage",
  "text_stats",
  "read_cast",
  "list_macros",
  "line_state",
  "read_translation",
  "run_tests",
  "reach",
  "read_playtest_log",
  "read_crash_report",
  "list_screens",
  "screen_shot",
  "read_screen_files",
  "diff_screen",
];

/**
 * コマンドのリスク判定理由（ApprovalRisk.reasons）に付与されるマーカー。作業コピー内の読み取り専用コマンド（ls, cat, grep など、書き込みや別コマンド実行を伴わないもの）を表し、
 * ファイル読み取りと同様にデフォルトで自動許可する（packages/agents/src/risk.ts で付与）。
 */
export const READ_ONLY_REASON = "read-only";

/** 作業コピー内と判定できた読み取り・編集操作の照合キー。 */
export const WORKCOPY_KEY = "workcopy";
/** アクセス先を特定できなかった読み取り・編集操作の照合キー（デフォルトで確認を求める）。 */
export const UNKNOWN_KEY = "unknown";

/**
 * ツール名をルール照合用キーに正規化する。プロジェクト MCP のツールはプロトコル別の表記揺れ（`mcp__liminalia__check`, `mcp_liminalia_check`,
 * `liminalia.check`, `liminalia: check`, `liminalia/check`）をすべて `liminalia.check` に統一する。他サーバーのツールも
 * `mcp__<server>__<tool>` や `<server>: <tool>` 形式であれば `<server>.<tool>` に揃える（単一アンダースコア区切りはサーバー名とツール名の境界が一意に定まらないためプロジェクト MCP のみ分割）。
 * それ以外は前後空白を除去して小文字化する。
 */
export function normalizeToolName(name: string): string {
  const s = name.trim().toLowerCase().slice(0, 200);
  let m = /^mcp__([\w-]+?)__([\w-]+)$/.exec(s);
  if (m) return `${m[1]}.${m[2]}`;
  m = new RegExp(`^mcp_${PROJECT_MCP_SERVER}_([\\w-]+)$`).exec(s);
  if (m) return `${PROJECT_MCP_SERVER}.${m[1]}`;
  m = /^([\w-]+)\s*(?:\.|:|\/)\s*([\w-]+)$/.exec(s);
  if (m) return `${m[1]}.${m[2]}`;
  return s;
}

/** 正規化キーがプロジェクト MCP のツールであればツール名部分を返し、それ以外は null を返す。 */
export function projectMcpTool(key: string): string | null {
  return key.startsWith(`${PROJECT_MCP_SERVER}.`) ? key.slice(PROJECT_MCP_SERVER.length + 1) : null;
}

/** 正規化キー（normalizeToolName の結果）がプロジェクト MCP の読み取り専用ツールに完全一致するか判定する。 */
export function isProjectMcpRead(key: string): boolean {
  const tool = projectMcpTool(key);
  return tool !== null && PROJECT_MCP_READ_TOOLS.includes(tool);
}

/** ルール保存時に記録する対象範囲の表示ラベルを生成する（Studio 画面側ではローカライズ文言で表示）。 */
export function ruleLabel(kind: ApprovalKind, key: string): string {
  if (key === WORKCOPY_KEY) return kind === "read" ? "作業コピーの中の読み取り" : kind === "edit" ? "作業コピーの中のファイルの編集" : "作業コピーの中のコマンド";
  if (key === UNKNOWN_KEY) return kind === "read" ? "読み取り" : kind === "edit" ? "ファイルの編集" : key;
  return key;
}

/**
 * 設定画面のルール一覧に表示するためのデフォルトルールおよび固定ルールを生成する（実際の判定ロジックは decideApproval が担う）。
 * ファイル編集の扱いは承認レベルに従い（デフォルトは自動許可、「毎回確認（ask）」は確認要求）、固定ルールは変更不可とする。
 */
export function defaultRules(level: ApprovalLevel): ApprovalRule[] {
  const rule = (id: string, kind: ApprovalKind, key: string, label: string, action: "allow" | "ask", origin: "default" | "fixed"): ApprovalRule => ({ id, kind, key, label, action, origin, created: "" });
  return [
    rule("default-read", "read", WORKCOPY_KEY, ruleLabel("read", WORKCOPY_KEY), "allow", "default"),
    rule("default-mcp-read", "read", `${PROJECT_MCP_SERVER}.*`, "プロジェクトの MCP の読み取り", "allow", "default"),
    rule("default-edit", "edit", WORKCOPY_KEY, ruleLabel("edit", WORKCOPY_KEY), level === "ask" ? "ask" : "allow", "default"),
    rule("default-command-read", "command", READ_ONLY_REASON, "作業コピーの中の読み取りだけのコマンド", level === "ask" ? "ask" : "allow", "default"),
    rule("default-command", "command", WORKCOPY_KEY, ruleLabel("command", WORKCOPY_KEY), "ask", "default"),
    rule("fixed-outside", "command", "outside", "作業コピーの外に出る操作", "ask", "fixed"),
    rule("fixed-network", "command", "network", "ネットワークに出る操作", "ask", "fixed"),
  ];
}

/** 承認判定の対象情報（正規化後の操作種別、照合キー配列、リスク判定）。複合コマンド（a && b など）では複数のキーを持つ。 */
export interface ApprovalSubject {
  kind: ApprovalKind;
  /** ルール照合用キー配列。コマンド置換を含むなど静的解析できない場合は空配列となり、どのルールにも一致しない。 */
  keys: readonly string[];
  risk: ApprovalRisk;
}

/** ルールによる自動許可を禁止する固定リスク（作業コピー外アクセスまたはネットワーク通信）か判定する。 */
export const fixedRisk = (risk: ApprovalRisk | undefined): boolean => risk?.level === "outside" || risk?.level === "network";

/**
 * ルール一覧と操作対象を照合する。全キーに対して同一種別の allow ルールが揃っていれば "allow"、1 つでも ask ルールに一致すれば "ask"、
 * いずれでも決まらなければ null を返す。複合コマンドでは全セグメントが許可ルールに一致した場合のみ自動許可する（先頭コマンドの一致だけで後続の不明コマンドを通さないため）。
 */
export function matchRules(rules: readonly ApprovalRule[], kind: ApprovalKind, keys: readonly string[]): "allow" | "ask" | null {
  if (keys.length === 0) return null;
  let all = true;
  for (const key of keys) {
    const hit = rules.filter((r) => r.kind === kind && r.key === key);
    if (hit.some((r) => r.action === "ask")) return "ask";
    if (!hit.some((r) => r.action === "allow")) all = false;
  }
  return all ? "allow" : null;
}

/** 承認判定の結果。by はどの段階で判定されたかを表し、ログ記録や画面上のバッジ表示に使用する。 */
export interface ApprovalDecision {
  action: "allow" | "ask";
  by: "level" | "fixed" | "request" | "agent" | "default";
}

/** 操作を自動許可（allow）するかユーザーに確認（ask）するかを判定する（優先順はファイル冒頭のコメントを参照）。 */
export function decideApproval(s: ApprovalSubject, o: { level: ApprovalLevel; request?: readonly ApprovalRule[]; agent?: readonly ApprovalRule[] }): ApprovalDecision {
  if (o.level === "all") return { action: "allow", by: "level" };
  if (fixedRisk(s.risk)) return { action: "ask", by: "fixed" };
  const request = matchRules(o.request ?? [], s.kind, s.keys);
  if (request) return { action: request, by: "request" };
  const agent = matchRules(o.agent ?? [], s.kind, s.keys);
  if (agent) return { action: agent, by: "agent" };
  // デフォルト: 作業コピー内の読み取り（プロジェクト MCP の読み取り専用ツールを含む）は自動許可
  if (s.kind === "read") return { action: s.risk.level === "inside" ? "allow" : "ask", by: "default" };
  // 作業コピー内の読み取り専用コマンド（ls, cat, grep など）も自動許可（ただし承認レベルが "ask" の場合はコマンドも確認する）
  if (s.kind === "command" && o.level !== "ask" && s.risk.level === "inside" && s.risk.reasons.includes(READ_ONLY_REASON)) return { action: "allow", by: "default" };
  // 作業コピー内と判定できた編集は承認レベルに従い、書き込み先を特定できない編集は確認を求める
  // （Claude Code の acceptEdits や Codex の workspace-write では作業コピー内編集の承認要求自体が発生しないため、要求が来た時点で外部書き込みの可能性がある）
  if (s.kind === "edit") return { action: o.level !== "ask" && s.risk.level === "inside" ? "allow" : "ask", by: "default" };
  return { action: "ask", by: "default" };
}

/** ルールとして記憶可能か判定する（作業コピー外・ネットワーク通信の固定リスクや、照合キーを抽出できない操作は記憶不可）。 */
export const rememberable = (s: Pick<ApprovalSubject, "keys" | "risk">): boolean => !fixedRisk(s.risk) && s.keys.length > 0;
