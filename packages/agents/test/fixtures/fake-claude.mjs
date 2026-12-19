// テスト用モック Claude Code（stream-json プロトコル）。起動引数に `--mcp-config` が含まれるかを応答テキストに出力する。
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const hasMcp = process.argv.includes("--mcp-config");
let pending = null;
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request" && m.request.subtype === "initialize") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
  if (m.type === "control_request" && m.request.subtype === "interrupt") { send({ type: "control_response", response: { subtype: "success", request_id: m.request_id } }); return send({ type: "result", subtype: "error_during_execution", result: "" }); }
  if (m.type === "user") {
    send({ type: "system", subtype: "init", model: "fake", claude_code_version: "9.9.9" });
    send({ type: "assistant", message: { id: "a1", content: [{ type: "text", text: `mcp=${hasMcp}` }, { type: "tool_use", id: "u1", name: "Edit", input: { file_path: join(process.cwd(), "scenario/start.lim") } }] } });
    pending = "p1";
    return send({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Edit", input: { file_path: "scenario/start.lim" } } });
  }
  if (m.type === "control_response" && m.response.request_id === pending) {
    if (m.response.response.behavior === "allow") appendFileSync(join(process.cwd(), "scenario/start.lim"), "\nClaude が足した行。\n");
    send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u1" }] } });
    return send({ type: "result", subtype: "success", result: "done" });
  }
});
