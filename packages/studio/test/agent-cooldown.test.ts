import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadProject } from "@liminalia/project";
import { agentsApi, type AgentsApi } from "../src/server/agents.ts";

const fixture = resolve(import.meta.dirname, "../../agents/test/fixtures/fake-provider-stop.mjs");
const template = resolve(import.meta.dirname, "../../../templates/default");
let root: string;
let agents: AgentsApi;

function open(name: string) {
  const dir = join(root, name);
  cpSync(template, dir, { recursive: true });
  vi.stubEnv("LIMINALIA_AGENT_STORE", join(root, "store", name));
  return agentsApi(loadProject(dir), async () => { throw new Error("unused"); }, () => undefined);
}
function register(mode: string) {
  return agents.addLocal({ name: mode, protocol: "acp", command: process.execPath, args: [fixture, mode, join(root, mode)] }).id;
}
const calls = (mode: string) => readFileSync(join(root, mode), "utf8").trim().split("\n");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "liminalia-agent-cooldown-"));
  agents = open("one");
});
afterEach(async () => {
  await agents.close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("同時の再確認は一度だけ実行し、項目取得時の利用制限を再確認、相談、別プロジェクトでも尊重する", async () => {
  const id = register("probe");
  const results = await Promise.all([agents.probe(id), agents.probe(id, true), agents.probe(id, true)]);
  expect(JSON.stringify(results)).not.toContain("hidden");
  await agents.probe(id, true);
  await expect(agents.openConsult(id, { instructions: "" })).rejects.toThrow(/あと 7\d{3} 秒/);
  await agents.close();
  agents = open("two");
  await agents.probe(id, true);
  await expect(agents.openConsult(id, { instructions: "" })).rejects.toThrow(/レート制限/);
  expect(calls("probe")).toEqual(["initialize", "session/new"]);
});

it("JSON の代わりに届いた拒否は次のターンを止め、通常の相談本文は判定しない", async () => {
  const session = await agents.openConsult(register("text"), { instructions: "" });
  try {
    expect(await session.ask("test", { expectJson: true })).toMatchObject({ reason: "failed", error: expect.stringContaining("レート制限") });
    await expect(session.ask("again")).rejects.toThrow(/レート制限/);
    expect(calls("text")).toEqual(["initialize", "session/new", "session/prompt"]);
  } finally {
    await session.close();
  }
  const story = await agents.openConsult(register("story"), { instructions: "" });
  try {
    expect((await story.ask("test")).reason).toBe("done");
    expect((await story.ask("again")).reason).toBe("done");
  } finally {
    await story.close();
  }
});

it("設定での再確認やプロジェクト再起動で規約拒否を解除せず、再開操作自体は通信しない", async () => {
  const id = register("policy");
  await agents.probe(id);
  const [pause] = agents.pausedAgents();
  expect(pause).toMatchObject({ id, kind: "subscription" });
  await agents.close();
  agents = open("after");
  await agents.probe(id, true);
  await expect(agents.openConsult(id, { instructions: "" })).rejects.toThrow(/エージェント.*再開/);
  expect(agents.resumeAgent(id, "wrong")).toBe(false);
  expect(agents.resumeAgent(id, pause!.revision)).toBe(true);
  expect(agents.pausedAgents()).toEqual([]);
  await expect(agents.openConsult(id, { instructions: "" })).rejects.toThrow(/保護のためあと/);
  expect(calls("policy")).toEqual(["initialize", "session/new"]);
});
