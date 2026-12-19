import { describe, expect, it } from "vitest";
import { claudeCodeArgs, commandSearchPath, devinMcpConfigPath, findCommand, mergeClaudeDesktop, mergeCodexToml, mergeDevinMcp, SHELL_PATH_MARK, shellPathFrom, type McpLaunch } from "../src/shared/assistants.ts";

const launch: McpLaunch = { command: "/Applications/Liminalia Studio.app/Contents/MacOS/Liminalia Studio", args: ["/app/src/engine/entry.mjs", "mcp", "--root", "/Users/me/Liminalia"], env: { ELECTRON_RUN_AS_NODE: "1" } };

describe("AI のアシスタントにつなぐ", () => {
  it("Claude Desktop の設定は、ほかのサーバーと項目を残して liminalia だけ置き換える", () => {
    const before = JSON.stringify({ globalShortcut: "x", mcpServers: { other: { command: "a" }, liminalia: { command: "old" } } });
    const after = JSON.parse(mergeClaudeDesktop(before, launch)) as { globalShortcut: string; mcpServers: Record<string, unknown> };
    expect(after.globalShortcut).toBe("x");
    expect(after.mcpServers.other).toEqual({ command: "a" });
    expect(after.mcpServers.liminalia).toEqual(launch);
    expect(JSON.parse(mergeClaudeDesktop(null, launch))).toEqual({ mcpServers: { liminalia: launch } });
    expect(() => mergeClaudeDesktop("[1]", launch)).toThrow();
  });

  it("Codex の設定は、liminalia の節だけ書き直し、ほかの節はそのまま残す（二度登録しても一つ）", () => {
    const before = ['model = "gpt"', "", "[mcp_servers.other]", 'command = "a"', "", "[mcp_servers.liminalia]", 'command = "old"', "", "[mcp_servers.liminalia.env]", 'X = "1"', "", "[profiles.x]", 'model = "y"', ""].join("\n");
    const once = mergeCodexToml(before, launch);
    expect(mergeCodexToml(once, launch)).toBe(once);
    expect(once).toContain('[mcp_servers.other]\ncommand = "a"');
    expect(once).toContain('[profiles.x]\nmodel = "y"');
    expect(once).not.toContain('"old"');
    expect(once).not.toContain('X = "1"');
    expect(once.endsWith(`[mcp_servers.liminalia]\ncommand = ${JSON.stringify(launch.command)}\nargs = ["/app/src/engine/entry.mjs", "mcp", "--root", "/Users/me/Liminalia"]\n\n[mcp_servers.liminalia.env]\nELECTRON_RUN_AS_NODE = "1"\n`)).toBe(true);
    expect(mergeCodexToml(null, launch).startsWith("[mcp_servers.liminalia]")).toBe(true);
  });

  it("Claude Code は claude mcp add-json でユーザーの範囲に登録する", () => {
    const args = claudeCodeArgs(launch);
    expect(args.slice(0, 5)).toEqual(["mcp", "add-json", "--scope", "user", "liminalia"]);
    expect(JSON.parse(args[5]!)).toEqual({ type: "stdio", ...launch });
  });

  it("Devin の設定は、ほかのサーバーと項目を残して liminalia だけ置き換える", () => {
    const before = JSON.stringify({ mcpServers: { other: { command: "a" }, liminalia: { command: "old" } } });
    const after = JSON.parse(mergeDevinMcp(before, launch)) as { mcpServers: Record<string, unknown> };
    expect(after.mcpServers.other).toEqual({ command: "a" });
    expect(after.mcpServers.liminalia).toEqual(launch);
    expect(JSON.parse(mergeDevinMcp(null, launch))).toEqual({ mcpServers: { liminalia: launch } });
    expect(() => mergeDevinMcp("[1]", launch)).toThrow(/mcp_config\.json/);
    expect(devinMcpConfigPath({ env: {}, home: "/Users/me", platform: "darwin" })).toBe("/Users/me/.config/devin/mcp_config.json");
    expect(devinMcpConfigPath({ env: { APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, home: "C:\\Users\\me", platform: "win32" })).toBe("C:\\Users\\me\\AppData\\Roaming\\devin\\mcp_config.json");
  });
});

describe("AI のアシスタントの claude コマンドを探す", () => {
  it("ログインシェルの PATH、アプリの PATH、よく入る場所の順に並べ、同じものは一つにする", () => {
    const path = commandSearchPath({ env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }, home: "/Users/me", platform: "darwin", shellPath: "/Users/me/.nvm/versions/node/v22/bin:/usr/bin" });
    const dirs = path.split(":");
    expect(dirs[0]).toBe("/Users/me/.nvm/versions/node/v22/bin");
    expect(dirs).toContain("/Users/me/.local/bin");
    expect(dirs).toContain("/opt/homebrew/bin");
    expect(dirs.filter((d) => d === "/usr/bin")).toHaveLength(1);
    const win = commandSearchPath({ env: { Path: "C:\\Windows", APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, home: "C:\\Users\\me", platform: "win32" });
    expect(win.split(";")).toEqual(expect.arrayContaining(["C:\\Windows", "C:\\Users\\me\\AppData\\Roaming\\npm", "C:\\Users\\me\\.local\\bin"]));
  });

  it("PATH から探し、Windows は .exe と .cmd も見る", () => {
    const files = new Set(["/Users/me/.local/bin/claude", "C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd"]);
    expect(findCommand("claude", "/usr/bin:/Users/me/.local/bin", "darwin", (f) => files.has(f))).toBe("/Users/me/.local/bin/claude");
    expect(findCommand("claude", "/usr/bin", "darwin", (f) => files.has(f))).toBeNull();
    expect(findCommand("claude", "C:\\Windows;C:\\Users\\me\\AppData\\Roaming\\npm", "win32", (f) => files.has(f))).toBe("C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd");
  });

  it("ログインシェルの出力から、印のあとの PATH だけを取る", () => {
    expect(shellPathFrom(`Last login: today\n${SHELL_PATH_MARK}/a:/b\n`)).toBe("/a:/b");
    expect(shellPathFrom("no mark")).toBeNull();
  });
});
