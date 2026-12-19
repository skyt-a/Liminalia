import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadProject } from "@liminalia/project";
import type { ViteDevServer } from "vite";
import { LAN_PROXY_HEADER, STUDIO_API } from "../src/protocol.ts";
import { LocalAiAccess } from "../src/server/ai-local.ts";
import { studioServer } from "../src/server/index.ts";
import { cleanRoutines, newRoutine } from "../src/model/ai-routines.ts";
import { AiNotice, sendsToAgent } from "../src/client/model/ai-notice.ts";
import { Api } from "../src/client/api.ts";
import type { AiRoutine } from "@liminalia/editor/routine-types";

describe("端末での AI 自動実行の許可", () => {
  let dir: string;
  let root: string;
  let store: string;
  let access: LocalAiAccess;
  const routine: AiRoutine = { ...newRoutine("check", "確認"), run: ["aiReview"], schedule: { kind: "open" }, agent: { id: "mock" } };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "studio-access-"));
    root = join(dir, "game");
    mkdirSync(root);
    store = join(dir, "local", "agents");
    access = new LocalAiAccess(root, store);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("作品や許可ファイルをコピーしても、他の作品、同じ場所に置き直した作品では自動送信しない", () => {
    expect(access.informed()).toBe(false);
    expect(() => access.allow(routine, "")).toThrow();
    access.acknowledge();
    expect(access.allowed(routine, "")).toBe(false);
    access.allow(routine, "");
    expect(new LocalAiAccess(root, store).allowed(routine, "")).toBe(true);
    const other = join(dir, "other");
    cpSync(root, other, { recursive: true });
    expect(new LocalAiAccess(other, store).allowed(routine, "")).toBe(false);
    renameSync(root, join(dir, "old-game"));
    renameSync(other, root);
    expect(access.allowed(routine, "")).toBe(false);
  });

  it("設定や指示が変わった場合と記録が壊れた場合は許可を引き継がない", () => {
    access.acknowledge();
    access.allow(routine, "test instruction");
    for (const patch of [{ agent: { id: "other" } }, { agent: { id: "mock", options: { model: "other" } } }, { schedule: { kind: "save" as const, minutes: 5 } }, { enabled: false }]) {
      expect(access.allowed({ ...routine, ...patch }, "test instruction")).toBe(false);
    }
    expect(access.allowed(routine, "modified")).toBe(false);
    expect(readdirSync(root)).toHaveLength(0);
    const area = join(store, "automatic-reviews");
    const file = join(area, readdirSync(area)[0]!);
    expect(readFileSync(file, "utf8")).toMatch(/^[a-f0-9]{64}$/);
    writeFileSync(file, "broken");
    expect(access.allowed(routine, "test instruction")).toBe(false);
    access.allow(routine, "");
    access.revoke(routine.id);
    expect(access.allowed(routine, "")).toBe(false);
    expect(access.informed()).toBe(true);
  });

  it("明示的に有効にした AI の予定だけを実行対象にする", () => {
    for (const enabled of [undefined, null, 1, "true", false]) {
      expect(cleanRoutines([{ ...routine, enabled }])?.[0]?.enabled).toBe(false);
    }
    expect(cleanRoutines([routine])?.[0]?.enabled).toBe(true);
  });
});

describe("初めて AI に送信するときの案内", () => {
  afterEach(() => vi.restoreAllMocks());
  it("同時に送るときは一度だけ案内し、取り消したら次回も確認する", async () => {
    const notice = new AiNotice();
    const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await Promise.all([notice.ensure(confirm), notice.ensure(confirm)])).toEqual([false, false]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await notice.ensure(confirm)).toBe(true);
    expect(await notice.ensure(confirm)).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(2);
  });
  it("送信を取り消すと相談、編集、計画とその続きのリクエストを出さない", async () => {
    const api = new Api();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
    vi.spyOn(api, "confirmAiUse").mockResolvedValue(false);
    await expect(api.startAgents("test", ["mock"])).rejects.toMatchObject({ status: 0 });
    await expect(api.agentTask("t", "follow-up", { text: "test" })).rejects.toMatchObject({ status: 0 });
    await expect(api.startPlan({ prompt: "test", agent: "mock" })).rejects.toMatchObject({ status: 0 });
    await expect(api.startPlanJobs("p")).rejects.toMatchObject({ status: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("AI への送信と、読み取りや中止などの操作を区別する", () => {
    for (const path of ["tasks", "consult", "plan", "plan/retry", "character-knowledge", "lore-harvest/run", "playtests/start", "playtests/chat", "playtests/evaluate", "playtests/resume", "playtests/unpause"]) {
      expect(sendsToAgent("POST", "/agents/" + path, {})).toBe(true);
      expect(sendsToAgent("GET", "/agents/" + path, {})).toBe(false);
    }
    for (const action of ["adopt", "discard", "cancel", "remove"]) expect(sendsToAgent("POST", "/agents/task", { action })).toBe(false);
    for (const path of ["routines/run", "playtests/cancel", "playtests/pause", "plan/stop", "adopt/undo", "notice"]) expect(sendsToAgent("POST", "/agents/" + path, {})).toBe(false);
  });
});

describe("定期実行の承認 API と aiInstructions 保護", () => {
  const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
  let dir: string;
  let storeDir: string;
  let prevStore: string | undefined;
  let http: Server;
  let base: string;
  let closeHook: (() => Promise<void>) | undefined;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "studio-approval-http-"));
    storeDir = mkdtempSync(join(tmpdir(), "studio-approval-store-"));
    prevStore = process.env.LIMINALIA_AGENT_STORE;
    process.env.LIMINALIA_AGENT_STORE = join(storeDir, "agents");
    cpSync(TEMPLATE, dir, { recursive: true });
    type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
    let middleware: Middleware | null = null;
    const fake = {
      middlewares: { use: (fn: Middleware) => { middleware = fn; } },
      watcher: { add: () => undefined, on: () => undefined },
      ws: { send: () => undefined },
      httpServer: { once: (_ev: string, fn: () => Promise<void>) => { closeHook = fn; } },
      transformIndexHtml: async (_u: string, html: string) => html,
    } as unknown as ViteDevServer;
    const plugin = studioServer(loadProject(dir), dir);
    (plugin.configureServer as (s: ViteDevServer) => void)(fake);
    http = createServer((req, res) => middleware!(req, res, () => { res.statusCode = 404; res.end(); }));
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}${STUDIO_API}`;
  });

  afterEach(async () => {
    await closeHook?.();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    if (prevStore === undefined) delete process.env.LIMINALIA_AGENT_STORE;
    else process.env.LIMINALIA_AGENT_STORE = prevStore;
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it("確認画面を開いたあとに aiInstructions が変わっていた場合、古い指示での承認リクエストを 409 で拒否する", async () => {
    const routine: AiRoutine = { ...newRoutine("check", "確認"), run: ["aiReview"], schedule: { kind: "open" }, agent: { id: "mock" } };
    const req = (path: string, method: string, body?: unknown, headers?: Record<string, string>) =>
      fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    expect((await req("/agents/notice", "POST", { acknowledged: true })).status).toBe(200);
    expect((await req("/studio-state", "PUT", { state: { aiRoutines: [routine], aiInstructions: "初期の指示" } })).status).toBe(200);

    // ユーザーが確認した時点（初期の指示）のあとに aiInstructions が書き換わる
    expect((await req("/studio-state", "PUT", { state: { aiRoutines: [routine], aiInstructions: "別の指示" } })).status).toBe(200);

    // 古い指示（または未指定）での承認は 409 で拒否されること
    const stale = await req("/agents/routines/approval", "POST", { routine, allow: true, instructions: "初期の指示" });
    expect(stale.status).toBe(409);
    const omitted = await req("/agents/routines/approval", "POST", { routine, allow: true });
    expect(omitted.status).toBe(409);
    expect(((await (await req("/agents/routines", "GET")).json()) as { approvedReviews?: string[] }).approvedReviews).toEqual([]);

    // 最新の指示と一致すれば承認できる
    const ok = await req("/agents/routines/approval", "POST", { routine, allow: true, instructions: "別の指示" });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { approvedReviews?: string[] }).approvedReviews).toEqual([routine.id]);
  });

  it("スマホ中継（LAN_PROXY_HEADER）からの PUT /studio-state では aiInstructions と ai 設定を変更できない", async () => {
    const put = (state: unknown, headers?: Record<string, string>) =>
      fetch(`${base}/studio-state`, { method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ state }) });
    expect((await put({ aiInstructions: "PC側の指示", ai: { enabled: false } })).status).toBe(200);
    const remoteRes = await put({ aiInstructions: "スマホから改ざん", ai: { enabled: true } }, { [LAN_PROXY_HEADER]: "1" });
    expect(remoteRes.status).toBe(200);
    const saved = (await remoteRes.json()) as { aiInstructions?: string; ai?: { enabled?: boolean } };
    expect(saved.aiInstructions).toBe("PC側の指示");
    expect(saved.ai).toEqual({ enabled: false });
  });
});
