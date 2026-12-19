import { acpProbe } from "./adapters/acp.ts";
import { CLAUDE_OPTIONS } from "./adapters/claude.ts";
import { codexProbe } from "./adapters/codex.ts";
import { APPROVAL_OPTION, APPROVAL_OPTION_ID } from "./approval.ts";
import type { AgentProbe } from "./login.ts";
import type { AgentDefinition, AgentOption } from "./types.ts";

/** エージェントが提供する設定オプション一覧（モデル、推論の深さ、動作モード等）をプロトコルごとに取得する。汎用 CLI は空配列を返す。 */
export async function agentOptions(def: AgentDefinition, env: Record<string, string | undefined>, cwd: string): Promise<AgentOption[]> {
  return (await agentProbe(def, env, cwd)).options;
}

/**
 * 設定オプション一覧とログイン状態（login.ts）を取得する。承認対応プロトコルでは承認レベル設定（APPROVAL_OPTION）を末尾に追加する。
 * reached はエージェントから情報を取得できたかを表す（Claude Code と CLI はプローブ不要の固定定義のため常に true）。
 */
export async function agentProbe(def: AgentDefinition, env: Record<string, string | undefined>, cwd: string): Promise<AgentProbe> {
  if (def.protocol === "claude") return { options: [...CLAUDE_OPTIONS, APPROVAL_OPTION], login: "unknown", reached: true };
  if (def.protocol === "codex") {
    const p = await codexProbe(def.command, env, cwd);
    return { ...p, options: [...p.options, APPROVAL_OPTION] };
  }
  if (def.protocol === "acp") {
    const p = await acpProbe(def, env, cwd);
    return { ...p, options: p.options.some((o) => o.id === APPROVAL_OPTION_ID) ? p.options : [...p.options, APPROVAL_OPTION] };
  }
  // 汎用 CLI は承認フローを持たない（作業コピー上でコマンドを実行するのみ）
  return { options: [], login: "unknown", reached: true };
}
