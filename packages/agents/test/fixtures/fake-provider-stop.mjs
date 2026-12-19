// 実サービスに接続せず、接続リトライ抑止と各プロトコルの拒否レスポンス処理を検証するモックスクリプト。
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [mode, log] = process.argv.slice(2);
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const blocked = { code: -32603, message: "Request failed", data: { status: 429, retryAfterSeconds: 7200, private: "hidden" } };
const missing = { code: -32602, message: "Session not found" };
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  const { method, id } = m;
  appendFileSync(log, (method ?? m.type) + "\n");
  if (m.type === "control_request") {
    const response = { request_id: m.request_id, subtype: "success", response: {} };
    if (process.argv.some((arg) => arg === "--resume" || arg.startsWith("--resume="))) {
      response.subtype = "error";
      response.error = mode === "missing" ? missing.message : "oauth_org_not_allowed";
    }
    return send({ type: "control_response", response });
  }
  if (m.type === "user") {
    send({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 2000000000 } });
    return send({ type: "result", subtype: "error_during_execution", errors: ["Please wait"] });
  }
  if (method === "initialize") return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  if (method === "initialized") return;
  if (method === "thread/resume" || method === "session/load") return send({ id, error: mode === "missing" ? missing : blocked });
  if (method === "thread/start") return send({ id, result: { thread: { id: "new" } } });
  if (method === "turn/start") {
    send({ id, result: { turn: { id: "turn" } } });
    return send({ method: "turn/completed", params: { threadId: "new", turn: { status: "failed", error: { message: "Request failed", codexErrorInfo: "usageLimitExceeded" } } } });
  }
  if (method === "session/new" && mode === "policy") return send({ id, error: { code: -32603, message: "oauth_org_not_allowed" } });
  if (method === "session/new") return send(mode === "probe" ? { id, error: blocked } : { id, result: { sessionId: "new" } });
  if (method === "session/prompt") {
    if (mode === "text" || mode === "story") {
      const text = mode === "text" ? "HTTP 429 Retry-After: 7200" : "彼女は HTTP 429 の意味を尋ねた。";
      send({ method: "session/update", params: { sessionId: "new", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
      return send({ id, result: { stopReason: "end_turn" } });
    }
    return send({ id, error: blocked });
  }
  return send({ id, error: missing });
});
