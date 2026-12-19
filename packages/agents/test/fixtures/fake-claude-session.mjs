import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const [log] = process.argv.slice(2);
const now = Date.now();
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  const subtype = m.request?.subtype ?? m.type;
  appendFileSync(log, JSON.stringify({
    subtype, sdk: process.env.CLAUDE_AGENT_SDK_VERSION,
    app: process.env.CLAUDE_AGENT_SDK_CLIENT_APP, args: process.argv.slice(4),
  }) + "\n");
  const reply = (response) => send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
  if (subtype === "initialize") return reply({});
  if (subtype === "interrupt") {
    reply({});
    return send({ type: "result", subtype: "error_during_execution", is_error: true });
  }
  if (subtype === "user") {
    if (m.message.content[0].text === "hold") return;
    send({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: {
      five_hour: { utilization: 0.45, resetsAt: Math.floor((now + 3600000) / 1000) },
      seven_day: { utilization: 0.27, resetsAt: Math.floor((now + 86400000) / 1000) },
    } } });
    send({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "ok" }] } });
    return send({ type: "result", subtype: "success", session_id: "session-1", result: "ok" });
  }
});
