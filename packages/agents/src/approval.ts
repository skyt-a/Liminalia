import { APPROVAL_OPTION_ID, type AgentOption, type ApprovalLevel } from "./types.ts";

export { APPROVAL_OPTION_ID };

/**
 * 承認レベルの設定項目（全プロトコル共通）。エージェント側のネイティブ設定で制御できる部分はそれを使い
 * （Claude の --permission-mode、Codex の approvalPolicy）、制御できない部分は TaskManager の autoAnswer で自動応答する。
 */
export const APPROVAL_OPTION: AgentOption = {
  id: APPROVAL_OPTION_ID,
  name: "承認",
  category: "permission",
  current: "",
  choices: [
    { value: "", name: "編集を自動許可", description: "作業コピー内のファイル編集は自動許可し、コマンド実行などは確認します" },
    { value: "ask", name: "毎回確認", description: "ファイル編集とコマンド実行を毎回確認します" },
    { value: "all", name: "すべて自動許可", description: "すべて自動許可します（作業コピー外へのアクセスやネットワークコマンドも確認しません）" },
  ],
};

/** 選択された承認レベルを返す。 */
export function approvalLevel(options: Record<string, string> | undefined): ApprovalLevel {
  const v = options?.[APPROVAL_OPTION_ID];
  return v === "ask" || v === "all" ? v : "";
}
