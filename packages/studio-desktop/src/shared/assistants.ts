import { tr } from "./i18n.ts";

/**
 * 外部 AI アシスタント（Claude Desktop, Claude Code, Codex, Devin）の設定ファイルに内蔵 MCP サーバー（lim mcp）を登録するための構成生成ロジック。
 * ファイル I/O やダイアログ表示は main/assistants.ts が担当し、このモジュールは単体テスト可能な純粋文字列変換のみを扱う。
 */

/** MCP サーバーのプロセス起動定義（アプリの実行バイナリを ELECTRON_RUN_AS_NODE=1 で起動し、エンジンの mcp ジョブを実行する）。 */
export interface McpLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** アシスタント側の設定ファイルに登録する MCP サーバー識別名。 */
export const MCP_NAME = "liminalia";

function mergeMcpServersJson(current: string | null, launch: McpLaunch, nameJa: string, nameEn: string, fileName: string): string {
  let config: Record<string, unknown> = {};
  if (current && current.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(current);
    } catch {
      // JSON.parse の生エラー文言はそのまま出さず、対象設定ファイル名付きの分かりやすい構文エラーメッセージに変換する
      throw new Error(tr(`${nameJa} の設定ファイル（${fileName}）を読み込めませんでした。書式にエラーがある可能性があります。`, `Could not read ${nameEn}'s settings file (${fileName}). It may have a syntax error.`));
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(tr(`${nameJa} の設定ファイル（${fileName}）の形式が正しくありません。{ と } で囲まれた形式か確認してください。`, `${nameEn}'s settings file (${fileName}) isn't in a valid { } format.`));
    }
    config = parsed as Record<string, unknown>;
  }
  const servers = (config.mcpServers && typeof config.mcpServers === "object" ? config.mcpServers : {}) as Record<string, unknown>;
  return `${JSON.stringify({ ...config, mcpServers: { ...servers, [MCP_NAME]: launch } }, null, 2)}\n`;
}

/** Claude Desktop の claude_desktop_config.json に MCP 設定をマージする（同名エントリは上書きし、他の既存設定は保持する）。 */
export function mergeClaudeDesktop(current: string | null, launch: McpLaunch): string {
  return mergeMcpServersJson(current, launch, "Claude Desktop", "Claude Desktop", "claude_desktop_config.json");
}

/** Devin（Devin Desktop / Devin CLI）の mcp_config.json に MCP 設定をマージする（同名エントリは上書きし、他の既存設定は保持する）。 */
export function mergeDevinMcp(current: string | null, launch: McpLaunch): string {
  return mergeMcpServersJson(current, launch, "Devin", "Devin", "mcp_config.json");
}

/** Devin のユーザー設定ファイル（mcp_config.json）の標準パスを返す。 */
export function devinMcpConfigPath(o: { env: Record<string, string | undefined>; home: string; platform: NodeJS.Platform }): string {
  if (o.platform === "win32") {
    const appData = o.env.APPDATA ?? `${o.home}\\AppData\\Roaming`;
    return `${appData.replace(/[\\/]+$/, "")}\\devin\\mcp_config.json`;
  }
  return `${o.home.replace(/\/+$/, "")}/.config/devin/mcp_config.json`;
}

const tomlString = (s: string) => JSON.stringify(s);

/**
 * Codex の `~/.codex/config.toml` に MCP 設定をマージする。
 * `[mcp_servers.liminalia]` および `[mcp_servers.liminalia.env]` セクションのみを置換し、他のセクションは元のテキストのまま保持する（外部 TOML パーサーを使わずセクションヘッダー単位で処理）。
 */
export function mergeCodexToml(current: string | null, launch: McpLaunch): string {
  const lines = (current ?? "").replace(/\r\n/g, "\n").split("\n");
  const ours = new RegExp(`^\\s*\\[\\s*mcp_servers\\.${MCP_NAME}(\\.env)?\\s*\\]\\s*$`);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (/^\s*\[/.test(line)) skipping = ours.test(line);
    if (!skipping) kept.push(line);
  }
  while (kept.length > 0 && kept[kept.length - 1]!.trim() === "") kept.pop();
  const section = [
    `[mcp_servers.${MCP_NAME}]`,
    `command = ${tomlString(launch.command)}`,
    `args = [${launch.args.map(tomlString).join(", ")}]`,
    "",
    `[mcp_servers.${MCP_NAME}.env]`,
    ...Object.entries(launch.env).map(([k, v]) => `${k} = ${tomlString(v)}`),
  ];
  return `${[...kept, ...(kept.length ? [""] : []), ...section].join("\n")}\n`;
}

/** Claude Code への登録コマンド引数（`claude mcp add-json`）を生成する（どのディレクトリからも利用できるよう `--scope user` で登録）。 */
export function claudeCodeArgs(launch: McpLaunch): string[] {
  return ["mcp", "add-json", "--scope", "user", MCP_NAME, JSON.stringify({ type: "stdio", ...launch })];
}

/**
 * 外部 CLI コマンドを検索するための PATH 文字列を構築する。
 * Dock やスタートメニューから起動した GUI アプリは PATH が最小限（macOS では `/usr/bin:/bin:/usr/sbin:/sbin`）しかなく、ターミナルで導入した `claude` や `node` が見つからないため、
 * ログインシェルの PATH、プロセスの PATH、および一般的なインストール先ディレクトリを重複なしで連結する。
 */
export function commandSearchPath(o: { env: Record<string, string | undefined>; home: string; platform: NodeJS.Platform; shellPath?: string | null }): string {
  const windows = o.platform === "win32";
  const sep = windows ? ";" : ":";
  const join = (...parts: string[]) => parts.join(windows ? "\\" : "/");
  const common = windows
    ? [join(o.env.APPDATA ?? join(o.home, "AppData", "Roaming"), "npm"), join(o.home, ".local", "bin"), join(o.env.LOCALAPPDATA ?? join(o.home, "AppData", "Local"), "Programs", "claude")]
    : [join(o.home, ".local", "bin"), join(o.home, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin", join(o.home, ".npm-global", "bin"), join(o.home, ".volta", "bin"), join(o.home, ".bun", "bin"), "/usr/bin", "/bin"];
  const all = [...(o.shellPath ?? "").split(sep), ...(o.env.PATH ?? o.env.Path ?? "").split(sep), ...common].map((d) => d.trim()).filter(Boolean);
  return [...new Set(all)].join(sep);
}

/** 指定した PATH 文字列から実行ファイルを検索してフルパスを返す（Windows では .exe / .cmd / .bat を検査。見つからなければ null）。 */
export function findCommand(name: string, path: string, platform: NodeJS.Platform, exists: (file: string) => boolean): string | null {
  const windows = platform === "win32";
  const names = windows ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  for (const dir of path.split(windows ? ";" : ":")) {
    if (!dir) continue;
    for (const n of names) {
      const file = `${dir.replace(/[\\/]+$/, "")}${windows ? "\\" : "/"}${n}`;
      if (exists(file)) return file;
    }
  }
  return null;
}

/** ログインシェルから PATH を抽出する際の区切りマーカー（.zshrc 等の起動時出力が先行してもマーカー直後の行だけを取り出せるようにする）。 */
export const SHELL_PATH_MARK = "__LIMINALIA_PATH__";

/** ログインシェルの標準出力からマーカー以降の PATH 文字列を抽出する（マーカーが見つからない場合は null）。 */
export function shellPathFrom(output: string): string | null {
  const at = output.lastIndexOf(SHELL_PATH_MARK);
  if (at < 0) return null;
  const value = output.slice(at + SHELL_PATH_MARK.length).split(/\r?\n/)[0]!.trim();
  return value === "" ? null : value;
}
