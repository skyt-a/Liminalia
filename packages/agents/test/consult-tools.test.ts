import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startConsult } from "../src/consult.ts";
import type { AgentDefinition } from "../src/types.ts";

/** 相談セッション（読み取り専用）に渡した MCP ツールのうち、許可リストに含まれるツールのみ実行を許可することをモック Claude Code で検証するテスト。 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fakeClaude(script: string): AgentDefinition {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-consult-tools-"));
  dirs.push(dir);
  const file = join(dir, "fake.mjs");
  writeFileSync(file, script);
  return { id: "local:claude-tools", name: "Claude", protocol: "claude", command: process.execPath, args: [file], source: "local" };
}

/** プロンプト受信時に 2 つのツールの実行許可を要求し、その応答結果と CLI 起動引数を JSON 文字列で返すモックスクリプト。 */
const ASKS_TOOLS = `
  import { createInterface } from "node:readline";
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  const answers = [];
  let asked = 0;
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.type === "control_request" && m.request.subtype === "initialize") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
    if (m.type === "user") {
      send({ type: "control_request", request_id: "t1", request: { subtype: "can_use_tool", tool_name: "mcp__reader_memo__memo_add", input: { text: "手がかり" } } });
      send({ type: "control_request", request_id: "t2", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "cat /etc/passwd" } } });
      return;
    }
    if (m.type === "control_response") {
      answers.push([m.response.request_id, m.response.response.behavior, m.response.response.updatedInput ?? null]);
      if (++asked < 2) return;
      const i = process.argv.indexOf("--allowedTools");
      send({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: JSON.stringify({ answers, allowed: process.argv[i + 1], tools: process.argv[process.argv.indexOf("--tools") + 1], mcp: process.argv.includes("--mcp-config") }) }] } });
      send({ type: "result", subtype: "success", result: "done" });
    }
  });
`;

describe("相談に渡す MCP の道具", () => {
  it("許した道具だけを中身のまま通し、ほかの道具（組み込みの道具も）は断る", async () => {
    const session = await startConsult(fakeClaude(ASKS_TOOLS), { instructions: "x", env: process.env, mcp: { name: "reader_memo", command: process.execPath, args: ["memo-mcp.mjs", "memo.json"], env: {}, tools: ["memo_add"] } });
    try {
      expect(session.tools).toBe(true);
      const r = await session.ask("読んで");
      expect(r.reason).toBe("done");
      const out = JSON.parse(r.text) as { answers: [string, string, unknown][]; allowed: string; tools: string; mcp: boolean };
      expect(out.answers).toEqual([
        ["t1", "allow", { text: "手がかり" }],
        ["t2", "deny", null],
      ]);
      expect(out.allowed).toBe("mcp__reader_memo__memo_add");
      // 組み込みツール（--tools）は空のまま無効化されていることを確認する
      expect(out.tools).toBe("");
      expect(out.mcp).toBe(true);
    } finally {
      await session.close();
    }
  });

  it("MCP を渡さない相談は、今までどおりどの道具も断り、道具を渡せたとは言わない", async () => {
    const session = await startConsult(fakeClaude(ASKS_TOOLS), { instructions: "x", env: process.env });
    try {
      expect(session.tools).toBe(false);
      const out = JSON.parse((await session.ask("読んで")).text) as { answers: [string, string, unknown][]; mcp: boolean };
      expect(out.answers.map((a) => a[1])).toEqual(["deny", "deny"]);
      expect(out.mcp).toBe(false);
    } finally {
      await session.close();
    }
  });

  it("結果に誤りの印（is_error）が付いていたら、答えの文があっても失敗として返す", async () => {
    const session = await startConsult(
      fakeClaude(`
        import { createInterface } from "node:readline";
        const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
        createInterface({ input: process.stdin }).on("line", (line) => {
          const m = JSON.parse(line);
          if (m.type === "control_request" && m.request.subtype === "initialize") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
          if (m.type === "user") {
            send({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "Failed to authenticate" }] } });
            send({ type: "result", subtype: "success", is_error: true, result: "Failed to authenticate: OAuth session expired" });
          }
        });
      `),
      { instructions: "x", env: process.env },
    );
    try {
      const r = await session.ask("読んで");
      expect(r).toMatchObject({ reason: "failed", error: "Failed to authenticate: OAuth session expired" });
    } finally {
      await session.close();
    }
  });

  it("ACP の相談で call_mcp_tool（kind: execute）形式の許した MCP 道具だけを通し、別サーバーやコマンドは断る", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-consult-acp-"));
    dirs.push(dir);
    const plan = join(dir, "plan.json");
    writeFileSync(
      plan,
      JSON.stringify([
        [
          { name: "search", kind: "execute", title: "MCP Tool search_memory", rawInput: { ServerName: "character_memory", ToolName: "search_memory", Arguments: { query: "特別公開" } } },
          { name: "other", kind: "execute", title: "MCP Tool search_memory", rawInput: { ServerName: "other_mcp", ToolName: "search_memory", Arguments: { query: "特別公開" } } },
          { name: "cmd", kind: "execute", title: "MCP Tool search_memory", rawInput: { command: "ls", ServerName: "character_memory", ToolName: "search_memory" } },
        ],
      ]),
    );
    const def: AgentDefinition = {
      id: "local:acp-tools",
      name: "Antigravity",
      protocol: "acp",
      command: process.execPath,
      args: [resolve(import.meta.dirname, "fixtures/fake-acp-approvals.mjs"), plan],
      source: "local",
    };
    const session = await startConsult(def, {
      instructions: "x",
      env: process.env,
      mcp: { name: "character_memory", command: process.execPath, args: ["memory-mcp.mjs", "memory.json"], env: {}, tools: ["search_memory", "read_memory"] },
    });
    try {
      expect(session.tools).toBe(true);
      const r = await session.ask("聞いて");
      expect(r.reason).toBe("done");
      expect(r.text).toBe("answers=search:ok,other:no,cmd:no");
    } finally {
      await session.close();
    }
  });
});
