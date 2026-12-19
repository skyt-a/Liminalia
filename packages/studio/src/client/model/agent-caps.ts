import type { AgentCapabilities, AgentProtocol } from "@liminalia/editor/agent-types";

/**
 * 接続プロトコル別のエージェント既定ケイパビリティ（各アダプタ起動時の初期申告値と共通: `packages/agents/src/adapters`）。
 * Studio 設定の「エージェント」一覧で起動前の機能表示に使い、エージェント名によるハードコード分岐は行わずケイパビリティのみで UI を制御する。
 * `cli` はプロセス完了待ちのみ（承認・MCP・ツール進捗なし）、`acp` は接続後にエージェント自身が申告した値で確定する。
 */
export function capsOf(protocol: AgentProtocol): AgentCapabilities {
  if (protocol === "cli") return { streaming: true, cancel: true, approvals: false, followUp: true, mcp: false, toolEvents: false };
  return { streaming: true, cancel: true, approvals: true, followUp: true, mcp: true, toolEvents: true };
}

/** 設定画面に表示するケイパビリティバッジの並び順。 */
export const CAP_ORDER = ["streaming", "cancel", "approvals", "followUp", "mcp", "toolEvents"] as const;

/** 相談モード（読み取り専用の回答取得）に利用可能なプロトコルか判定する（`cli` は標準出力応答を構造化取得できないため不可）。 */
export const canConsult = (protocol: AgentProtocol): boolean => protocol !== "cli";

/** 設定画面「エージェント」に初期表示する登録件数を数える（導入済み・未検出の既定項目・選択済み ACP Registry 項目を含み、未選択の Registry 候補は検索時のみ表示）。 */
export function listedAgents(agents: readonly { found: unknown; source: string; id: string }[], prefs: Readonly<Record<string, { pick?: true }>>): number {
  return agents.filter((a) => a.found || a.source !== "registry" || prefs[a.id]?.pick).length;
}
