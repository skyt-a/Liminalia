import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STUDIO_API } from "@liminalia/studio/protocol";
import type { TaskRecord } from "@liminalia/editor/agent-types";

/**
 * Studio の AI エージェント API のうち、差分ハンク単位の部分反映（picks と stamp）、ログイン状態の判定（GET /agents/options の login）、
 * プロンプト前置きの全文取得（GET /agents/preface）を、lim studio の開発サーバーとモックエージェントで検証する。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");
const FAKE = resolve(import.meta.dirname, "../../agents/test/fixtures");
const FILE = "scenario/start.lim";

describe("差分のまとまりの反映、ログイン、前置きの口", { timeout: 180_000 }, () => {
  let work: string;
  let root: string;
  let server: ChildProcess;
  let studio: string;
  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "liminalia-studio-agents-c-"));
    root = join(work, "game");
    cpSync(TEMPLATE, root, { recursive: true });
    // プロジェクト共有の AI 指示（shared.json）とモックエージェント設定を用意する
    mkdirSync(join(root, ".liminalia"), { recursive: true });
    writeFileSync(join(root, ".liminalia", "shared.json"), JSON.stringify({ aiInstructions: "地の文は常体で書く。" }));
    writeFileSync(
      join(work, "agents.json"),
      JSON.stringify({
        agents: [
          { id: "local:fake", name: "Fake", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp.mjs")] },
          { id: "local:noauth", name: "NoAuth", protocol: "acp", command: process.execPath, args: [join(FAKE, "fake-acp-noauth.mjs")] },
        ],
      }),
    );
    server = spawn(process.execPath, [LIM, "studio", root, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LIMINALIA_AGENT_STORE: join(work, "store"), LIMINALIA_BACKGROUND: "1" } });
    studio = await new Promise<string>((done, fail) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const s = /Studio: (\S+)/.exec(out);
        if (s) done(new URL(s[1]!).origin);
      });
      server.on("exit", (code) => fail(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
  }, 120_000);
  afterAll(() => {
    server?.kill();
    rmSync(work, { recursive: true, force: true });
  });

  const call = async (path: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> }> => {
    const r = await fetch(`${studio}${STUDIO_API}${path}`, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", Origin: studio }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, data: (await r.json()) as Record<string, unknown> };
  };
  const api = async <T>(path: string, body?: unknown): Promise<T> => {
    const r = await call(path, body);
    if (r.status !== 200) throw new Error(`${path}: ${String(r.data.error)}`);
    return r.data as T;
  };

  it("GET /agents/options は項目と、ログインの見立てを返す（session/new が認証で断られたら required）", async () => {
    const no = await api<{ options: { id: string }[]; login: string }>("/agents/options?id=local:noauth");
    expect(no.login).toBe("required");
    expect(no.options.map((o) => o.id)).toEqual(["approvals"]);
    const fake = await api<{ options: { id: string }[]; login: string }>("/agents/options?id=local:fake&refresh=1");
    expect(fake.login).toBe("unknown");
    expect(await api("/agents/options?id=no-such-agent")).toEqual({ options: [], login: "unknown" });
  });

  it("GET /agents/preface は相談と依頼の前置きの全文を返し、依頼には切り替えが入のときだけ指示を添える", async () => {
    const consult = await api<{ text: string }>("/agents/preface?kind=consult");
    expect(consult.text).toContain("地の文は常体で書く。");
    expect((await api<{ text: string }>("/agents/preface?kind=task")).text).not.toContain("地の文は常体で書く。");
    writeFileSync(join(root, ".liminalia", "studio.json"), JSON.stringify({ aiInstructionsInTasks: true }));
    const task = await api<{ text: string }>("/agents/preface?kind=task");
    expect(task.text).toContain("地の文は常体で書く。");
    expect(task.text).not.toContain(work);
    const bad = await call("/agents/preface?kind=other");
    expect(bad.status).toBe(400);
  });

  it("まとまりを選んで反映する。古い stamp は断り、残りはあとで同じ案から反映できる", async () => {
    const { tasks } = await api<{ tasks: TaskRecord[] }>("/agents/tasks", { prompt: "お願いします", agents: [{ id: "local:fake", options: { approvals: "all" } }] });
    const id = tasks[0]!.id;
    const get = async () => (await api<{ tasks: TaskRecord[] }>("/agents")).tasks.find((x) => x.id === id)!;
    let t = await get();
    for (let i = 0; i < 600 && t.status !== "ready"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      t = await get();
    }
    expect(t.status).toBe("ready");
    // aiInstructionsInTasks を有効化した後のため依頼の前置きに AI 指示が含まれる（モックエージェントは前置きを返さないためタスク記録からは検証しない）
    // 作業コピーのシナリオに対し、離れた 2 箇所を変更して複数ハンクを作る
    const base = readFileSync(join(root, FILE), "utf8");
    const lines = base.split("\n");
    lines[20] = `${lines[20]}（一つ目の直し）`;
    lines[120] = `${lines[120]}（二つ目の直し）`;
    writeFileSync(join(t.workcopy!.path, FILE), lines.join("\n"));
    expect((await call(`/agents/diff?id=${id}&path=${FILE}`)).status).toBe(409);
    await api("/agents/task", { id, action: "recheck" });
    t = await get();
    expect(t.status).toBe("ready");
    const diff = await api<{ base: string; theirs: string; taken?: string }>(`/agents/diff?id=${id}&path=${FILE}`);
    expect(diff.taken).toBeUndefined();

    const stale = await call("/agents/task", { id, action: "adopt", picks: { [FILE]: [0] }, stamp: "2000-01-01T00:00:00.000Z" });
    expect(stale.status).toBe(409);
    expect(readFileSync(join(root, FILE), "utf8")).toBe(base);
    const badPicks = await call("/agents/task", { id, action: "adopt", picks: [0], stamp: t.updated });
    expect(badPicks.status).toBe(400);

    const one = await api<{ task: TaskRecord }>("/agents/task", { id, action: "adopt", picks: { [FILE]: [0] }, stamp: t.updated });
    expect(one.task.status).toBe("ready");
    expect(one.task.adopted?.partial).toEqual([FILE]);
    const now = readFileSync(join(root, FILE), "utf8");
    expect(now).toContain("（一つ目の直し）");
    expect(now).not.toContain("（二つ目の直し）");
    // 残りのハンクは、部分反映済みの内容（taken）と作業コピーとの差分として返る
    const rest = await api<{ taken?: string }>(`/agents/diff?id=${id}&path=${FILE}`);
    expect(rest.taken).toBe(now);

    const two = await api<{ task: TaskRecord }>("/agents/task", { id, action: "adopt", picks: { [FILE]: [0] }, stamp: one.task.updated });
    expect(two.task.status).toBe("adopted");
    expect(two.task.adopted?.partial).toBeUndefined();
    const done = readFileSync(join(root, FILE), "utf8");
    expect(done).toContain("（二つ目の直し）");
    expect(done.split("（一つ目の直し）")).toHaveLength(2);
  });
});
