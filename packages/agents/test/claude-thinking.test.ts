import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startClaude } from "../src/adapters/claude.ts";
import { startConsult } from "../src/consult.ts";
import type { AgentDefinition, AgentEvent } from "../src/types.ts";

/** Claude Code の thinking_delta ストリーミング（重複発行の防止）および相談モードでの思考テキスト配信を検証するテスト。 */

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fakeClaude(script: string): AgentDefinition {
  const dir = tempDir("liminalia-claude-think-");
  const file = join(dir, "fake.mjs");
  writeFileSync(file, script);
  return { id: "local:claude-think", name: "Claude", protocol: "claude", command: process.execPath, args: [file], source: "local" };
}

describe("Claude Code の思考ストリーミング", () => {
  it("--include-partial-messages の thinking_delta を逐次流し、確定時の assistant で二重に出さない", async () => {
    const def = fakeClaude(`
      import { createInterface } from "node:readline";
      const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
      const hasPartial = process.argv.includes("--include-partial-messages");
      createInterface({ input: process.stdin }).on("line", (line) => {
        const m = JSON.parse(line);
        if (m.type === "control_request" && m.request.subtype === "initialize") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
        if (m.type === "user") {
          send({ type: "stream_event", event: { type: "message_start" } });
          send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "まず確認、" } } });
          send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "次に修正。" } } });
          send({ type: "assistant", message: { id: "m1", content: [{ type: "thinking", thinking: "まず確認、次に修正。" }, { type: "text", text: "partial=" + hasPartial }] } });
          send({ type: "result", subtype: "success", result: "done" });
        }
      });
    `);
    const events: AgentEvent[] = [];
    const cwd = tempDir("liminalia-claude-cwd-");
    const session = await startClaude(def, { cwd, instructions: "test", env: process.env, onEvent: (e) => events.push(e) });
    try {
      await session.prompt("直して");
    } finally {
      await session.close();
    }
    const thoughts = events.filter((e) => e.type === "thought").map((e) => e.text);
    expect(thoughts).toEqual(["まず確認、", "次に修正。"]);
    const messages = events.filter((e) => e.type === "message").map((e) => e.text);
    expect(messages).toEqual(["partial=true"]);
  });

  it("thinking_delta が来なかったときは確定時の assistant の thinking をそのまま出す", async () => {
    const def = fakeClaude(`
      import { createInterface } from "node:readline";
      const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        const m = JSON.parse(line);
        if (m.type === "control_request" && m.request.subtype === "initialize") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
        if (m.type === "user") {
          send({ type: "assistant", message: { id: "m1", content: [{ type: "thinking", thinking: "一括の思考" }, { type: "text", text: "回答" }] } });
          send({ type: "result", subtype: "success", result: "done" });
        }
      });
    `);
    const thoughts: string[] = [];
    const session = await startConsult(def, { instructions: "test", env: process.env });
    try {
      const r = await session.ask("質問", { onThought: (delta) => thoughts.push(delta) });
      expect(r.text).toBe("回答");
    } finally {
      await session.close();
    }
    expect(thoughts).toEqual(["一括の思考"]);
  });

  it("相談では、文の字が流れているあいだ onProgress を呼ぶ（文の字は出来事にしないが、止まっていないかを見られる）", async () => {
    const def = fakeClaude(`
      import { createInterface } from "node:readline";
      const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        const m = JSON.parse(line);
        if (m.type === "control_request" && m.request.subtype === "initialize") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
        if (m.type === "user") {
          send({ type: "stream_event", event: { type: "message_start" } });
          send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "回" } } });
          send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "答" } } });
          send({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "回答" }] } });
          send({ type: "result", subtype: "success", result: "done" });
        }
      });
    `);
    let progress = 0;
    const session = await startConsult(def, { instructions: "test", env: process.env });
    try {
      const r = await session.ask("質問", { onProgress: () => progress++ });
      expect(r.text).toBe("回答");
    } finally {
      await session.close();
    }
    // ストリーミングイベント 3 回 + 確定メッセージ 1 回
    expect(progress).toBe(4);
  });

  it("プロセスが終わったあとの頼みは、待たずに失敗で返す", async () => {
    const def = fakeClaude(`
      import { createInterface } from "node:readline";
      const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        const m = JSON.parse(line);
        if (m.type === "control_request" && m.request.subtype === "initialize") return send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
        if (m.type === "user") {
          send({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "一つ目" }] } });
          send({ type: "result", subtype: "success", result: "done" });
          // 答えたあとで終わる
          setTimeout(() => process.exit(0), 20);
        }
      });
    `);
    const session = await startConsult(def, { instructions: "test", env: process.env });
    try {
      expect((await session.ask("一つ目")).reason).toBe("done");
      await new Promise((done) => setTimeout(done, 300));
      const t0 = Date.now();
      const r = await session.ask("二つ目");
      expect(r.reason).toBe("failed");
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally {
      await session.close();
    }
  });
});
