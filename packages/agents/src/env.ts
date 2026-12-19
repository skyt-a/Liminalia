import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version?: unknown };

/** Codex App Server や ACP の clientInfo に設定するクライアントバージョン（package.json の実バージョンを使用）。 */
export const CLIENT_VERSION = typeof pkg.version === "string" && pkg.version.trim() !== "" ? pkg.version.trim() : "0.0.0";

/**
 * エージェントの子プロセスへ引き継がない環境変数（大文字で照合）。
 * - Electron / Node の内部実行フラグ・IPC チャネル（ELECTRON_RUN_AS_NODE が漏れると Electron 製の外部 CLI が壊れるほか、不自然な実行環境になる）
 * - 親ターミナルの Claude Code / Codex セッション識別子やファーストパーティ専用の内部フラグ（別セッション ID の混入や originator 偽装の誤検知を防ぐ）
 * - 分散トレースと Studio 自身の内部管理用パス（MCP サーバーへ渡す変数は mcp.env 側だけに限定する）
 */
export const STRIPPED_AGENT_ENV_KEYS: ReadonlySet<string> = new Set([
  // Electron / Node 内部変数
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_NO_ATTACH_CONSOLE",
  "CHROME_CRASHPAD_PIPE_NAME",
  "NODE_OPTIONS",
  "NODE_REPL_EXTERNAL_MODULE",
  "NODE_CHANNEL_FD",
  "NODE_CHANNEL_SERIALIZATION_MODE",
  "NODE_UNIQUE_ID",
  // 親 Claude Code セッション・内部ホスト管理フラグ
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
  "CLAUDE_CODE_HOST_GATEWAY_LINEAGE",
  "CLAUDE_CODE_HOST_CREDS_FILE",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_AGENT_SDK_CLIENT_APP",
  "FORCE_CODE_TERMINAL",
  // 親 Codex セッション・内部 originator 上書きフラグ
  "CODEX_THREAD_ID",
  "CODEX_SESSION_ID",
  "CODEX_TOOL_CALL_ID",
  "CODEX_VERSION",
  "CODEX_CI",
  "CODEX_PERMISSION_PROFILE",
  "CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS",
  "CODEX_PLUGIN_METRICS_OUTPUT",
  "CODEX_WINDOWS_REGISTERED_CORE",
  "CODEX_INTERNAL_ORIGINATOR_OVERRIDE",
  // 分散トレース・Liminalia Studio 内部変数
  "TRACEPARENT",
  "TRACESTATE",
  "LIMINALIA_AGENT_STORE",
  "LIMINALIA_AGENT_COOLDOWNS",
  "LIMINALIA_LIM",
  "LIMINALIA_AGENT_PATH",
  "LIMINALIA_AGENTS_OFF",
  "LIMINALIA_STUDIO_APP_PATH",
]);

/**
 * 親シェルに空文字（"" や空白のみ）で残っていると、CLI の OAuth ログインと API キー判定が混線する認証環境変数。
 * 有効な値が入っているときはそのまま残し、空文字のときだけ落とす。
 */
export const EMPTY_CREDENTIAL_ENV_KEYS: ReadonlySet<string> = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
]);

/**
 * エージェントを起動するための環境変数を作る。
 * 定義の上書きも含めて内部変数を除去する。Registry から親セッションや接続元を再指定させない。
 * 作者自身の認証設定（ANTHROPIC_API_KEY、CLAUDE_CONFIG_DIR、OPENAI_API_KEY、CODEX_HOME、GEMINI_HOME など）には触れない。
 */
export function cleanAgentEnv(
  base: Record<string, string | undefined>,
  overrides?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries({ ...base, ...overrides })) {
    if (typeof value !== "string") continue;
    const upper = key.toUpperCase();
    if (STRIPPED_AGENT_ENV_KEYS.has(upper)) continue;
    if (EMPTY_CREDENTIAL_ENV_KEYS.has(upper) && value.trim() === "") continue;
    out[key] = value;
  }
  return out;
}

/**
 * 公式 Agent SDK で Claude Code を起動するときの環境変数。
 * - 接続元は Studio 自身。Claude Code を直接起動する構造化チャットにだけ設定する
 * - ヘッドレス呼び出しごとの不要な claude.ai リモート MCP 同期と IDE 自動接続・自動インストール通信を抑止する
 */
export function claudeEnvOverrides(
  overrides?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return {
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
    CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
    ...cleanAgentEnv({}, overrides),
    CLAUDE_CODE_ENTRYPOINT: "liminalia-studio",
    CLAUDE_AGENT_SDK_CLIENT_APP: `liminalia-studio/${CLIENT_VERSION}`,
  };
}

export function claudeAgentEnv(
  base: Record<string, string | undefined>,
  overrides?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return { ...cleanAgentEnv(base, overrides), ...claudeEnvOverrides(overrides) };
}
