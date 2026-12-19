import spawn from "cross-spawn";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { app, dialog } from "electron";
import { claudeCodeArgs, commandSearchPath, devinMcpConfigPath, findCommand, mergeClaudeDesktop, mergeCodexToml, mergeDevinMcp, SHELL_PATH_MARK, shellPathFrom, type McpLaunch } from "../shared/assistants.ts";
import { tr } from "../shared/i18n.ts";
import { ask } from "./dialogs.ts";
import { log } from "./log.ts";
import { paths } from "./paths.ts";

/** 内蔵 MCP サーバーの起動設定を生成する（アプリの実行バイナリを ELECTRON_RUN_AS_NODE=1 で起動し、エンジンの mcp ジョブを実行）。 */
function launch(root: string): McpLaunch {
  // 公式プラグインカタログの場所を環境変数で明示する（外部アシスタントから直接起動される際はメインプロセス経由の環境変数がないため）。
  // また開発起動時は Electron にパッケージディレクトリを渡して起動できるよう LIMINALIA_STUDIO_APP_DIR も記録し、MCP の open_studio から開けるようにする
  return {
    command: process.execPath,
    args: [paths.engineEntry, "mcp", "--root", root],
    env: { ELECTRON_RUN_AS_NODE: "1", ...(app.isPackaged ? {} : { LIMINALIA_STUDIO_APP_PATH: app.getAppPath() }) },
  };
}

function claudeDesktopConfig(): string {
  return process.platform === "win32" ? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Claude", "claude_desktop_config.json") : join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json");
}

/** アシスタント設定ファイルを更新する（既存ファイルがある場合は同階層に .bak バックアップを残す）。 */
function rewrite(file: string, merge: (current: string | null) => string): void {
  const current = existsSync(file) ? readFileSync(file, "utf8") : null;
  const next = merge(current);
  mkdirSync(dirname(file), { recursive: true });
  if (current !== null) writeFileSync(`${file}.bak`, current);
  writeFileSync(file, next);
}

/** ログインシェルの PATH 環境変数を取得する（macOS / Linux 用、取得失敗時は null）。ターミナルで導入した CLI ツールを検出するために使用する。 */
export function loginShellPath(): Promise<string | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  return new Promise((done) =>
    execFile(shell, ["-ilc", `printf '${SHELL_PATH_MARK}%s\\n' "$PATH"`], { timeout: 5000 }, (_e, stdout) => done(shellPathFrom(String(stdout ?? "")))),
  );
}

/**
 * 外部 CLI コマンドを検索して実行する。Dock 等から起動した GUI アプリの PATH は最小限に限られるため、
 * ログインシェルの PATH と一般的なインストール先を検索パスに加え、node 等のランタイムも同じ PATH から解決できるよう env に渡して起動する。
 */
async function run(command: string, args: string[]): Promise<{ ok: boolean; out: string; missing?: string }> {
  const path = commandSearchPath({ env: process.env, home: homedir(), platform: process.platform, shellPath: await loginShellPath() });
  const found = findCommand(command, path, process.platform, existsSync);
  if (!found) return { ok: false, out: "", missing: path };
  const env = { ...process.env, PATH: path };
  log("アプリ", `${found} を動かします（AI のアシスタントにつなぐ）`);
  return new Promise((done) => {
    const child = spawn(found, args, { env, timeout: 30_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const append = (text: string) => { out = (out + text).slice(-64 * 1024); };
    child.stdout!.setEncoding("utf8").on("data", append);
    child.stderr!.setEncoding("utf8").on("data", append);
    child.once("error", (e) => done({ ok: false, out: e.message }));
    child.once("close", (code) => done({ ok: code === 0, out: out.trim() }));
  });
}

/**
 * ヘルプメニュー「AI のアシスタントにつなぐ…」のハンドラ。
 * AI にアクセスを許可するプロジェクト親フォルダをユーザーに選択してもらい、選択されたアシスタントの設定ファイルに内蔵 MCP サーバーを登録したうえで再起動を案内する。
 */
export async function connectAssistant(): Promise<void> {
  const which = await ask({
    type: "question",
    title: tr("AI アシスタントと連携", "Connect an AI assistant"),
    detail: tr(
      "Claude、Codex、Devin から、このアプリのプロジェクト作成、シナリオ執筆、構文チェック、スクリーンショット確認、書き出しを行えるようにします（AI ツール連携機能の MCP を登録します）。\n連携するアシスタントを選択してください。",
      "Let Claude, Codex, or Devin create projects, write scripts, check, take screenshots and export with this app (registers the MCP AI tool integration).\nChoose the assistant to connect.",
    ),
    buttons: ["Claude Desktop", "Claude Code", "Codex", "Devin", tr("キャンセル", "Cancel")],
  });
  if (which === 4) return;
  const picked = await dialog.showOpenDialog({
    title: tr("AI がプロジェクトを作成、編集してよいフォルダ", "Folder where the AI may create and edit projects"),
    defaultPath: join(app.getPath("documents"), "Liminalia"),
    properties: ["openDirectory", "createDirectory"],
    buttonLabel: tr("このフォルダにする", "Use This Folder"),
  });
  const root = picked.filePaths[0];
  if (picked.canceled || !root) return;
  mkdirSync(root, { recursive: true });
  const l = launch(root);
  let done: string;
  try {
    if (which === 0) {
      const file = claudeDesktopConfig();
      rewrite(file, (c) => mergeClaudeDesktop(c, l));
      log("アプリ", `Claude Desktop の設定（${file}）に登録しました`);
      done = tr("Claude Desktop の設定に登録しました。Claude Desktop を終了して起動し直すと使えます。", "Registered in Claude Desktop's settings. Quit and reopen Claude Desktop to use it.");
    } else if (which === 1) {
      const r = await run("claude", claudeCodeArgs(l));
      if (r.missing !== undefined) {
        log("アプリ", `claude コマンドが見つかりません。探した場所: ${r.missing}`);
        throw new Error(tr("Claude Code が見つかりませんでした。Claude Code をインストールしてから、もう一度お試しください。", "Claude Code wasn't found. Install Claude Code, then try again."));
      }
      if (!r.ok) {
        log("アプリ", `claude コマンドで登録できませんでした: ${r.out}`);
        throw new Error(tr("Claude Code への登録に失敗しました。詳しくはメニューの「ヘルプ → ログを開く」で確認してください。", "Could not register with Claude Code. Check Help → Open Log for details."));
      }
      done = tr("Claude Code に登録しました（どのフォルダからでも使えます）。Claude Code を起動し直すと使えます。", "Registered in Claude Code (available from any folder). Restart Claude Code to use it.");
    } else if (which === 2) {
      const file = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml");
      rewrite(file, (c) => mergeCodexToml(c, l));
      log("アプリ", `Codex の設定（${file}）に登録しました`);
      done = tr("Codex の設定に登録しました。Codex を起動し直すと使えます。", "Registered in Codex's settings. Restart Codex to use it.");
    } else {
      const file = devinMcpConfigPath({ env: process.env, home: homedir(), platform: process.platform });
      rewrite(file, (c) => mergeDevinMcp(c, l));
      log("アプリ", `Devin の設定（${file}）に登録しました`);
      done = tr("Devin の設定に登録しました。Devin を起動し直すと使えます。", "Registered in Devin's settings. Restart Devin to use it.");
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log("アプリ", `AI アシスタントと連携できませんでした: ${message}`);
    await ask({ type: "error", title: tr("連携できませんでした", "Could not connect"), detail: message, buttons: [tr("閉じる", "Close")] });
    return;
  }
  log("アプリ", `AI アシスタントと連携しました: ${done}`);
  await ask({
    title: tr("連携しました", "Connected"),
    detail: `${done}\n\n${tr(`プロジェクトの保存先: ${root}\n「ノベルゲームを作って」のように頼むと、ここにプロジェクトを作成します。`, `Projects folder: ${root}\nAsk something like "make a visual novel" and it creates the project here.`)}`,
    buttons: [tr("閉じる", "Close")],
  });
}
