import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import type { AgentDefinition } from "./types.ts";

/**
 * 利用可能なエージェント定義のカタログ。以下の 3 系統を統合する:
 * - 組み込み定義: 専用アダプタを持つエージェント（Claude Code, Codex App Server）および主要なローカル ACP コマンド
 * - ACP Registry（https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json）: npx / uvx 経由で起動できるエージェント
 * - ユーザー定義: 設定ファイルで追加されたローカル ACP コマンドまたは汎用 CLI
 * インストール有無は PATH 検索のみで判定し、プロセス起動による確認は行わない（意図しないログイン画面の起動を防ぐため）。
 */

export const ACP_REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

/** 組み込みエージェント定義（専用アダプタ対応エージェントおよび主要な ACP コマンド）。 */
export const BUILT_IN_AGENTS: readonly AgentDefinition[] = [
  { id: "claude", name: "Claude Agent", protocol: "claude", command: "claude", args: [], source: "built-in", description: "Claude Code（公式 Agent SDK で接続）" },
  { id: "codex", name: "Codex", protocol: "codex", command: "codex", args: ["app-server"], source: "built-in", description: "Codex App Server（作者のログインのまま）" },
  { id: "acp:antigravity", name: "Antigravity", protocol: "acp", command: "agy", args: ["acp"], source: "built-in", description: "Google Antigravity（agy acp。作者のログインのまま）" },
  { id: "acp:devin", name: "Devin", protocol: "acp", command: "devin", args: ["acp"], source: "built-in", description: "Devin CLI（devin acp。作者のログインのまま）" },
  { id: "acp:gemini", name: "Gemini CLI", protocol: "acp", command: "gemini", args: ["--acp"], source: "built-in" },
  { id: "acp:qwen-code", name: "Qwen Code", protocol: "acp", command: "qwen", args: ["--acp"], source: "built-in" },
  { id: "acp:opencode", name: "OpenCode", protocol: "acp", command: "opencode", args: ["acp"], source: "built-in" },
  { id: "acp:github-copilot-cli", name: "GitHub Copilot", protocol: "acp", command: "copilot", args: ["--acp"], source: "built-in" },
  { id: "acp:goose", name: "goose", protocol: "acp", command: "goose", args: ["acp"], source: "built-in" },
  { id: "acp:kiro", name: "Kiro CLI", protocol: "acp", command: "kiro-cli", args: ["acp"], source: "built-in" },
  { id: "acp:kilo", name: "Kilo", protocol: "acp", command: "kilo", args: ["acp"], source: "built-in" },
  { id: "acp:cursor", name: "Cursor", protocol: "acp", command: "cursor-agent", args: ["acp"], source: "built-in" },
  { id: "acp:auggie", name: "Auggie CLI", protocol: "acp", command: "auggie", args: ["--acp"], source: "built-in" },
  { id: "acp:claude-agent-acp", name: "Claude Agent（ACP）", protocol: "acp", command: "claude-agent-acp", args: [], source: "built-in" },
  { id: "acp:codex-acp", name: "Codex（ACP）", protocol: "acp", command: "codex-acp", args: [], source: "built-in" },
  { id: "cli:aider", name: "Aider", protocol: "cli", command: "aider", args: ["--yes-always", "--message"], prompt: "argv", source: "built-in" },
];

/** ACP Registry JSON の 1 エントリ（利用するフィールドのみ定義）。 */
interface RegistryAgent {
  id: string;
  name: string;
  version?: string;
  description?: string;
  website?: string;
  repository?: string;
  distribution?: { npx?: { package: string; args?: string[]; env?: Record<string, string> }; uvx?: { package: string; args?: string[]; env?: Record<string, string> }; binary?: unknown };
}

/**
 * ACP Registry の JSON から npx / uvx で起動可能なエントリを AgentDefinition に変換する
 * （バイナリアーカイブのダウンロード・展開が必要なものは対象外とし、ローカル導入済みの場合は組み込み定義またはユーザー定義として扱う）。
 */
export function registryAgents(json: unknown): AgentDefinition[] {
  const list = (json && typeof json === "object" && Array.isArray((json as { agents?: unknown }).agents) ? (json as { agents: RegistryAgent[] }).agents : []) as RegistryAgent[];
  const out: AgentDefinition[] = [];
  for (const a of list) {
    if (!a || typeof a.id !== "string" || !/^[\w.-]+$/.test(a.id)) continue;
    const npx = a.distribution?.npx;
    const uvx = a.distribution?.uvx;
    const run = npx ? { command: "npx", args: ["-y", npx.package, ...(npx.args ?? [])], env: npx.env } : uvx ? { command: "uvx", args: [uvx.package, ...(uvx.args ?? [])], env: uvx.env } : null;
    if (!run || !/^[@\w./=:-]+$/.test((npx ?? uvx)!.package)) continue;
    out.push({
      id: `registry:${a.id}`,
      name: a.name,
      protocol: "acp",
      command: run.command,
      args: run.args,
      ...(run.env ? { env: run.env } : {}),
      source: "registry",
      ...(a.description ? { description: a.description } : {}),
      ...(a.website || a.repository ? { homepage: a.website ?? a.repository } : {}),
    });
  }
  return out;
}

/** PATH 環境変数から実行ファイルを検索する（Windows では .exe, .cmd, .bat も対象）。 */
export function findOnPath(command: string, path: string, platform: NodeJS.Platform = process.platform, exists: (f: string) => boolean = existsSync): string | null {
  if (isAbsolute(command)) return exists(command) ? command : null;
  const names = platform === "win32" ? [`${command}.exe`, `${command}.cmd`, `${command}.bat`, command] : [command];
  for (const dir of path.split(platform === "win32" ? ";" : delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const file = join(dir, n);
      if (exists(file)) return file;
    }
  }
  return null;
}

export interface CatalogEntry extends AgentDefinition {
  /** ローカルの PATH 上で見つかった実行ファイルのフルパス（未検出または Registry エントリの場合は null）。 */
  found: string | null;
}

/** エージェントカタログを構築する（組み込み → ユーザー定義 → Registry の順。同一 ID は先勝ち）。 */
export function buildCatalog(o: { path: string; local?: readonly AgentDefinition[]; registry?: readonly AgentDefinition[]; platform?: NodeJS.Platform; exists?: (f: string) => boolean }): CatalogEntry[] {
  const seen = new Set<string>();
  const out: CatalogEntry[] = [];
  // 同名の組み込み定義・ユーザー定義が存在する場合、Registry 版は重複表示しない（「Codex」と「Codex (npx)」が並ばないようにする）
  const names = new Set([...BUILT_IN_AGENTS, ...(o.local ?? [])].map((d) => normalName(d.name)));
  for (const def of [...BUILT_IN_AGENTS, ...(o.local ?? []), ...(o.registry ?? []).filter((d) => !names.has(normalName(d.name)))]) {
    if (seen.has(def.id)) continue;
    seen.add(def.id);
    // Registry エントリは実行時に npx / uvx で取得して起動するため、npx 自体が存在してもローカル導入済み（found）とは扱わない
    out.push({ ...def, found: def.source === "registry" ? null : findOnPath(def.command, o.path, o.platform, o.exists) });
  }
  return out;
}

/** 重複判定用にエージェント名を正規化する（小文字化し、括弧書きの注記・空白・末尾の agent/cli/code を除去）。 */
function normalName(name: string): string {
  return name.toLowerCase().replace(/[（(][^）)]*[）)]/g, "").replace(/\s+/g, "").replace(/(agent|cli|code)$/, "");
}


/** 設定ファイルから読み込んだユーザー定義エージェントをバリデーションして返す（不正な場合は null）。 */
export function localAgent(raw: unknown): AgentDefinition | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const protocol = r.protocol === "cli" ? "cli" : r.protocol === "acp" ? "acp" : null;
  if (!protocol || typeof r.name !== "string" || typeof r.command !== "string" || r.command.trim() === "") return null;
  const args = Array.isArray(r.args) ? r.args.filter((a): a is string => typeof a === "string") : [];
  const id = typeof r.id === "string" && /^[\w.:-]+$/.test(r.id) ? r.id : `local:${r.name.replace(/[^\w-]+/g, "-").toLowerCase()}`;
  return { id, name: r.name, protocol, command: r.command.trim(), args, ...(protocol === "cli" ? { prompt: r.prompt === "stdin" ? "stdin" : "argv" } : {}), source: "local" };
}
