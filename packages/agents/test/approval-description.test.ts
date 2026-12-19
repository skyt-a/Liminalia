import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acpDescription } from "../src/adapters/acp.ts";
import { startClaude } from "../src/adapters/claude.ts";
import { startCodex } from "../src/adapters/codex.ts";
import type { AgentEvent } from "../src/types.ts";

describe("承認リクエストのコマンド説明", () => {
  it("ACP: rawInput.description またはコマンド本体とは別の title を説明として取得する", () => {
    expect(acpDescription({ rawInput: { command: "python3 a.py", description: "表記ゆれを集計する" } }, "python3 a.py", "python3 a.py")).toBe("表記ゆれを集計する");
    expect(acpDescription({ toolCallId: "t1", rawInput: { command: "python3 a.py" } }, "python3 a.py", "シナリオの表記ゆれを集計する")).toBe("シナリオの表記ゆれを集計する");
    // コマンド本体や先頭一致、ツール名のみは説明とみなさない
    expect(acpDescription({ toolCallId: "t1", rawInput: { command: "python3 a.py" } }, "python3 a.py", "python3 a.py")).toBeUndefined();
    expect(acpDescription({ toolCallId: "t1", rawInput: { command: "python3 - <<'EOF'\nprint(1)\nEOF" } }, "python3 - <<'EOF'\nprint(1)\nEOF", "python3 - <<'EOF'")).toBeUndefined();
    expect(acpDescription({ toolCallId: "t1", rawInput: { command: "python3 a.py" } }, "python3 a.py", "Bash")).toBeUndefined();
  });

  it("Claude Code: Bash の input.description を承認イベントの description に載せる", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-claude-desc-"));
    const script = join(dir, "fake.mjs");
    writeFileSync(
      script,
      `
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request" && m.request.subtype === "initialize") {
    return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
  }
  if (m.type === "user") {
    send({
      type: "control_request",
      request_id: "r1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "python3 - <<'EOF'\\nprint(1)\\nEOF", description: "シナリオの表記ゆれを集計する" },
      },
    });
  } else if (m.type === "control_response") {
    send({ type: "result", subtype: "success", result: "done" });
  }
});
`,
    );
    try {
      let resolveApproval!: (e: Extract<AgentEvent, { type: "approval" }>) => void;
      const gotApproval = new Promise<Extract<AgentEvent, { type: "approval" }>>((r) => {
        resolveApproval = r;
      });
      const session = await startClaude(
        { id: "claude", name: "Claude", protocol: "claude", command: process.execPath, args: [script], source: "local" },
        {
          cwd: dir,
          instructions: "",
          env: process.env,
          onEvent: (e) => {
            if (e.type === "approval") resolveApproval(e);
          },
        },
      );
      const turn = session.prompt("集計して");
      const approval = await gotApproval;
      expect(approval.kind).toBe("command");
      expect(approval.command).toBe("python3 - <<'EOF'\nprint(1)\nEOF");
      expect(approval.description).toBe("シナリオの表記ゆれを集計する");
      session.answer(approval.id, "allow");
      await turn;
      await session.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Codex: requestApproval の params.reason を承認イベントの description に載せる", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-codex-desc-"));
    const script = join(dir, "fake.mjs");
    writeFileSync(
      script,
      `
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { userAgent: "fake-codex/0.1" } });
  if (m.method === "initialized") return;
  if (m.method === "thread/start") return send({ id: m.id, result: { thread: { id: "th1" } } });
  if (m.method === "turn/start") {
    send({ id: m.id, result: { turn: { id: "tu1", status: "inProgress", items: [] } } });
    send({ id: 99, method: "item/commandExecution/requestApproval", params: { threadId: "th1", turnId: "tu1", itemId: "c1", command: "python3 check.py", reason: "表記ゆれの候補を集計するため" } });
    return;
  }
  if (m.id === 99) {
    send({ method: "turn/completed", params: { turn: { id: "tu1", status: "completed", error: null } } });
  }
});
`,
    );
    try {
      let resolveApproval!: (e: Extract<AgentEvent, { type: "approval" }>) => void;
      const gotApproval = new Promise<Extract<AgentEvent, { type: "approval" }>>((r) => {
        resolveApproval = r;
      });
      const session = await startCodex(
        { id: "codex", name: "Codex", protocol: "codex", command: process.execPath, args: [script], source: "local" },
        {
          cwd: dir,
          instructions: "",
          env: process.env,
          onEvent: (e) => {
            if (e.type === "approval") resolveApproval(e);
          },
        },
      );
      const turn = session.prompt("集計して");
      const approval = await gotApproval;
      expect(approval.kind).toBe("command");
      expect(approval.command).toBe("python3 check.py");
      expect(approval.description).toBe("表記ゆれの候補を集計するため");
      session.answer(approval.id, "accept");
      await turn;
      await session.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
