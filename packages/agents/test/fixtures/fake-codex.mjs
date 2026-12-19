// テスト用モック Codex App Server（jsonrpc フィールド省略形式）。
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let cwd = "";
let config = null;
const waiting = new Map();
let nextId = 500;
createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { userAgent: "fake-codex/0.1" } });
  if (m.method === "initialized") return;
  if (m.method === "thread/start") { cwd = m.params.cwd; config = m.params.config ?? null; return send({ id: m.id, result: { thread: { id: "th1" } } }); }
  if (m.method === "turn/interrupt") return send({ id: m.id, result: {} });
  if (m.method === "turn/start") {
    send({ id: m.id, result: { turn: { id: "tu1", status: "inProgress", items: [] } } });
    send({ method: "turn/started", params: { threadId: "th1", turn: { id: "tu1" } } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th1", turnId: "tu1", itemId: "m1", delta: `config=${config ? Object.keys(config).join(",") : "none"} ` } });
    // プロジェクト MCP ツール（check）の実行確認リクエスト（Liminalia 側で自動承認される）
    const eid = nextId++;
    send({ id: eid, method: "mcpServer/elicitation/request", params: { threadId: "th1", turnId: "tu1", serverName: "liminalia", mode: "form", _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "check" }, message: "", requestedSchema: {} } });
    const er = await new Promise((res) => waiting.set(eid, res));
    send({ method: "item/agentMessage/delta", params: { threadId: "th1", turnId: "tu1", itemId: "m1", delta: `mcp-call=${er.action} ` } });
    const id = nextId++;
    send({ id, method: "item/fileChange/requestApproval", params: { threadId: "th1", turnId: "tu1", itemId: "f1", startedAtMs: 0 } });
    const r = await new Promise((res) => waiting.set(id, res));
    if (r.decision === "accept") appendFileSync(join(cwd, "scenario/start.lim"), "\nCodex が足した行。\n");
    send({ method: "item/completed", params: { threadId: "th1", turnId: "tu1", item: { type: "fileChange", id: "f1", changes: [{ path: "scenario/start.lim" }], status: "completed" } } });
    return send({ method: "turn/completed", params: { threadId: "th1", turn: { id: "tu1", status: "completed", error: null } } });
  }
  if (m.id !== undefined && waiting.has(m.id)) { waiting.get(m.id)(m.result); waiting.delete(m.id); }
});
