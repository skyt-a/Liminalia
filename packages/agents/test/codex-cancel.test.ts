import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startCodex, type AgentEvent } from "../src/index.ts";

async function fake(limits = { start: 2000, idle: 2000, stop: 2000 }) {
  const cwd = mkdtempSync(join(tmpdir(), "liminalia-turn-"));
  const log = join(cwd, "interrupts");
  const events: AgentEvent[] = [];
  const session = await startCodex({
    id: "mock", name: "mock", source: "local", command: process.execPath, protocol: "codex",
    args: [join(import.meta.dirname, "fixtures/fake-codex-turns.mjs"), log],
  }, { cwd, instructions: "", env: process.env, onEvent: (event) => events.push(event) }, limits);
  return {
    session, events,
    interrupts: () => readFileSync(log, "utf8").trim().split("\n"),
    async dispose() {
      await session.close();
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

it("開始応答前の停止を予約し、通知・応答が前後しても各ターンだけを一度止める", async () => {
  const f = await fake();
  try {
    const { session } = f;
    for (const mode of ["notify-first", "reply-first", "both", "no-ack"]) {
      const result = session.prompt(mode);
      await Promise.all([session.cancel(), session.cancel()]);
      expect((await result).reason).toBe("cancelled");
    }
    expect((await session.prompt("done")).reason).toBe("done");
    await session.cancel();
    expect(f.interrupts()).toEqual(["turn-1", "turn-2", "turn-3", "turn-4"]);
    expect(f.events.filter((e) => e.type === "turn-end")).toHaveLength(5);
    expect(f.events.some((e) => e.type === "approval")).toBe(false);
  } finally {
    await f.dispose();
  }
});

it("停止要求の受理だけでは完了とせず、完了通知が来なければ接続を閉じる", async () => {
  const f = await fake({ start: 1000, idle: 1000, stop: 300 });
  try {
    const result = f.session.prompt("ack-only");
    await f.session.cancel();
    expect(await result).toMatchObject({ reason: "failed", error: expect.stringContaining("停止") });
    expect(f.session.closed).toBe(true);
    expect(f.interrupts()).toEqual(["turn-1"]);
    expect(f.events.filter((e) => e.type === "turn-end")).toHaveLength(1);
  } finally {
    await f.dispose();
  }
});

it("開始待ちと応答途絶に期限を設け、明示的な終了時も実行中の依頼を解決する", async () => {
  const f = await fake({ start: 300, idle: 100, stop: 300 });
  try {
    expect((await f.session.prompt("reply-first")).reason).toBe("failed");
    expect(f.interrupts()).toEqual(["turn-1"]);
    expect((await f.session.prompt("silent")).reason).toBe("failed");
    expect(f.session.closed).toBe(true);
  } finally {
    await f.dispose();
  }
  const other = await fake();
  try {
    const pending = other.session.prompt("silent");
    await other.session.close();
    expect((await pending).reason).toBe("cancelled");
  } finally {
    await other.dispose();
  }
});
