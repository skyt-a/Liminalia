import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { CLIENT_VERSION, startClaude, startConsult, type AgentDefinition } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "liminalia-session-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const def = (name: string): AgentDefinition => ({
  id: "claude", name: "Claude", protocol: "claude", command: process.execPath, source: "built-in",
  args: [join(import.meta.dirname, "fixtures/fake-claude-session.mjs"), join(root, name), name],
});
const calls = (name: string) => readFileSync(join(root, name), "utf8").trim().split("\n").map((line) => JSON.parse(line));

it("SDK の会話では追加依頼と中止ができ、利用枠の照会を行わない", async () => {
  const session = await startClaude(def("task"), {
    cwd: root, env: process.env, instructions: "test", onEvent: () => undefined,
    options: { model: "sonnet", effort: "high" }, resumeSessionId: "session-1",
  });
  try {
    expect((await session.prompt("first")).reason).toBe("done");
    expect(session.providerSessionId).toBe("session-1");
    expect((await session.prompt("again")).reason).toBe("done");
    const turn = session.prompt("hold");
    await expect.poll(() => calls("task").length).toBe(4);
    await session.cancel();
    expect((await turn).reason).toBe("cancelled");
    expect((await session.prompt("after")).reason).toBe("done");
    expect(calls("task")[0]).toMatchObject({ sdk: "0.3.346", app: "liminalia-studio/" + CLIENT_VERSION });
    const args = calls("task")[0].args.join(" ");
    expect(args).toMatch(/--resume[ =]session-1/);
    expect(args).toMatch(/--model[ =]sonnet/);
    expect(args).toMatch(/--effort[ =]high/);
    expect(calls("task").map((c) => c.subtype)).toEqual(["initialize", "user", "user", "user", "interrupt", "user"]);
  } finally {
    await session.close();
  }
  const consult = await startConsult(def("consult"), { instructions: "", env: process.env });
  try {
    expect(await consult.ask("hello")).toMatchObject({ text: "ok", reason: "done" });
  } finally {
    await consult.close();
    expect(calls("consult").map((c) => c.subtype)).toEqual(["initialize", "user"]);
  }
});
