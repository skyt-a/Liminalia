import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import { loadProject } from "@liminalia/project";
import { STUDIO_API } from "@liminalia/studio/protocol";
import { lanSharing } from "../../studio-desktop/src/engine/lan.ts";
import { register as registerHooks } from "node:module";
import { register } from "tsx/esm/api";
import { startPlayerServer } from "../src/web.ts";

// 開発サーバーの Vite 設定（packages/web/vite.config.ts）を lim 実行時と同様に tsx ローダー経由で読み込む（packages/web/test/e2e/harness.ts と同じ構成）
register();
registerHooks("../bin/hooks.mjs", import.meta.url, { data: { base: new URL("../bin/lim.mjs", import.meta.url).href } });

/**
 * LAN 共有（studio-desktop の lan.ts プロキシ）経由では、Studio とゲームでオリジンを分離した開発サーバーでも単一オリジンのまま利用できることを検証する
 * （モバイル端末は別ポートへ直接接続できないため、origin-split.ts はプロキシが付与するヘッダーを見てリダイレクトを抑止する）。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
describe("LAN 共有と、制作画面とゲームのオリジン", { timeout: 120_000 }, () => {
  let work: string;
  let server: ViteDevServer;
  let local: string;
  const lan = lanSharing(undefined, undefined, { network: async () => ({ address: "127.0.0.1", prefix: 32 }) });
  /** 退避した LIMINALIA_AGENT_STORE 環境変数（AI エージェント API 呼び出し時にローカル環境のタスク保存先を使わないよう一時ディレクトリへ切り替える）。 */
  const agentStore = process.env.LIMINALIA_AGENT_STORE;
  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "liminalia-origin-lan-"));
    process.env.LIMINALIA_AGENT_STORE = join(work, "store");
    cpSync(TEMPLATE, join(work, "game"), { recursive: true });
    const started = await startPlayerServer(loadProject(join(work, "game")), 0, true, { plugins: [lan.plugin], server: { host: "127.0.0.1" } });
    server = started.server;
    local = new URL(started.url).origin;
  }, 120_000);
  afterAll(async () => {
    await lan.close();
    await server?.close();
    if (agentStore === undefined) delete process.env.LIMINALIA_AGENT_STORE;
    else process.env.LIMINALIA_AGENT_STORE = agentStore;
    rmSync(work, { recursive: true, force: true });
  });

  it("中継を通ったスマホは、制作画面の口とゲームのページと保存の自動反映を一つのオリジンで使う", async () => {
    const started = (await (await fetch(`${local}/__lan/control?action=start`, { method: "POST", headers: { origin: local, "x-liminalia-lan": "1", "x-liminalia-trusted-network": "1" } })).json()) as { url: string };
    const base = new URL(started.url).origin;
    const cookie = (await fetch(started.url, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!;
    const phone = (path: string) => fetch(`${base}${path}`, { redirect: "manual", headers: { cookie, origin: base } });
    expect((await phone(`${STUDIO_API}/project`)).status).toBe(200);
    // ゲーム画面は LAN 共有プロキシのオリジンのまま配信する（ゲーム用ポートへリダイレクトしない）
    const page = await phone("/?studio=1&lan=1");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy") ?? "").not.toContain("sandbox");
    // AI エージェント API（ローカルコマンドを起動しうる）は、モバイル端末に対しては phone-agents.ts の許可リストにある限定エンドポイントのみ許可する
    const tasks = await phone(`${STUDIO_API}/agents/phone/tasks`);
    expect(tasks.status).toBe(200);
    expect(Object.keys((await tasks.json()) as object).sort()).toEqual(["enabled", "scenario", "tasks"]);
    expect((await phone(`${STUDIO_API}/agents`)).status).toBe(200);
    expect((await phone(`${STUDIO_API}/agents/draft?id=x&file=start`)).status).toBe(403);
    expect((await phone(`${STUDIO_API}/agents/routines`)).status).toBe(403);
    const post = (path: string, body: unknown) => fetch(`${base}${STUDIO_API}${path}`, { method: "POST", headers: { cookie, origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    // 許可された POST エンドポイントはプロキシとオリジン検査を通過する（リクエストボディ不足のためハンドラー内のバリデーションで 400 になり、ゲートでの 403 にはならない）
    expect((await post("/agents/phone/answer", {})).status).toBe(400);
    expect((await post("/agents/phone/adopt", { id: "nothing" })).status).toBe(404);
    const add = await post("/agents/local", { name: "x", protocol: "cli", command: "/bin/sh", args: [] });
    expect(add.status).toBe(403);
    expect((await post("/agents/plan", { prompt: "x", agent: "claude" })).status).toBe(403);
    expect((await post("/agents/routines/run", { id: "x", trigger: "manual" })).status).toBe(403);
    expect((await post("/agents/assets/adopt", { id: "x", items: [] })).status).toBe(403);
    // Cookie があっても別オリジン（ゲーム画面など）からのリクエストは 403 で拒否される
    expect((await fetch(`${base}${STUDIO_API}/project`, { headers: { cookie, origin: "http://127.0.0.1:1" } })).status).toBe(403);
  });
});
