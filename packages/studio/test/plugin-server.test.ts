import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import type { ViteDevServer } from "vite";
import { LAN_PROXY_HEADER, STUDIO_PLUGIN_HEADER, STUDIO_PLUGIN_API } from "../src/protocol.ts";
import { STUDIO_PLUGIN_API_VERSION } from "../src/plugin-version.ts";
import { studioServer } from "../src/server/index.ts";
import { pluginServer } from "../src/client/plugin-server.ts";

/**
 * プロジェクトプラグインのサーバーサイドエントリ（"./studio-server"）およびクライアント側 ctx.server / ctx.stream の連携テスト。
 * テンプレートのコピーにサーバープラグインを配置し、軽量モック Vite 環境（ssrLoadModule の代わりに動的 import を使用）上で検証する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const SERVER_PLUGIN = resolve(import.meta.dirname, "../src/server-plugin.ts");
let dir: string;
let http: Server;
let origin: string;
let closeBundle: () => Promise<void>;
const sent: { data: unknown }[] = [];
const realFetch = globalThis.fetch;

/** 検証用サーバープラグインのソースコード。呼び出し履歴やクリーンアップ回数を globalThis.__probe に記録する。 */
const PLUGIN = `
import { defineStudioServerPlugin, StudioServerError } from ${JSON.stringify(SERVER_PLUGIN)};
const probe = (globalThis.__probe ??= { aborted: 0, closed: 0, disposed: 0 });
export default defineStudioServerPlugin({
  name: "probe",
  routes: {
    "GET /hello": (req) => ({ hello: req.query.get("who") ?? "world" }),
    "POST /echo": async (req) => ({ got: await req.json() }),
    "POST /nothing": () => undefined,
    "GET /bad": () => { throw new StudioServerError(400, "だめです"); },
    "GET /teapot": () => { throw Object.assign(new Error("お茶です"), { status: 418 }); },
    "GET /state": (req, ctx) => ({ dir: ctx.stateDir() }),
    "POST /count": async function* (req) {
      const { to } = await req.json();
      for (let i = 1; i <= to; i++) yield { i };
    },
    "GET /fail": async function* () {
      yield { i: 1 };
      throw new StudioServerError(409, "途中で失敗");
    },
    "GET /forever": async function* (req) {
      req.signal.addEventListener("abort", () => probe.aborted++);
      try {
        for (let i = 0; ; i++) {
          yield { i };
          await new Promise((r) => setTimeout(r, 5));
        }
      } finally {
        probe.closed++;
      }
    },
    "POST /write": async (req, ctx) => {
      const { file, text, base } = await req.json();
      const read = ctx.readScript(file);
      return ctx.writeScript(file, text, base === "read" ? (read?.hash ?? null) : base);
    },
    "GET /commands": (req, ctx) => ctx.commands().filter((c) => ["quake", "particles"].includes(c.name)).map((c) => ({ name: c.name, keywords: c.keywords ?? [] })),
    "POST /check": async (req, ctx) => {
      const { file, text } = await req.json();
      return ctx.check(file, text).map((d) => [d.severity, d.code, d.file, d.line]);
    },
    "POST /data": async (req, ctx) => ctx.writeData("probe.json", JSON.stringify(await req.json()), ctx.readData("probe.json")?.hash ?? null),
    "GET /project": (req, ctx) => ({
      version: ctx.apiVersion,
      cast: Object.keys(ctx.cast()),
      speakers: ctx.speakers(),
      bg: ctx.assets().backgrounds,
      scripts: ctx.scripts(),
      kinds: ctx.parse("start").body.slice(0, 40).map((s) => s.kind),
      draft: ctx.parse("start", "アカリ「やあ」\\n@quake\\n").body.map((s) => [s.kind, s.speaker ?? s.name ?? null]),
      missing: ctx.parse("nowhere"),
    }),
    "GET /ai-list": async (_req, ctx) => ({ agents: ctx.agents ? await ctx.agents.list() : [] }),
    "POST /ai-consult": async (_req, ctx) => {
      if (!ctx.agents) throw new StudioServerError(503, "no agents");
      const s = await ctx.agents.consult("claude", { instructions: "test" });
      await s.close();
      return { ok: true };
    },
  },
  dispose() { probe.disposed++; },
});
`;

const probe = () => (globalThis as unknown as { __probe: { aborted: number; closed: number; disposed: number } }).__probe;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-studio-plugin-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  const plugin = join(dir, "plugins", "probe");
  mkdirSync(join(plugin, "src"), { recursive: true });
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "probe", type: "module", exports: { "./studio-server": "./src/studio-server.ts" } }));
  writeFileSync(join(plugin, "src", "studio-server.ts"), PLUGIN);
  const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, plugins: ["./plugins/probe"] }));

  type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
  let middleware: Middleware | null = null;
  const fake = {
    watcher: { add: () => {}, on: () => {} },
    middlewares: { use: (fn: Middleware) => (middleware = fn) },
    ws: { send: (m: { data: unknown }) => sent.push(m) },
    ssrLoadModule: (entry: string) => import(entry),
    transformIndexHtml: async (_url: string, html: string) => html,
    config: { logger: { info: () => {}, error: () => {} } },
  };
  const studio = studioServer(loadProject(dir), dir);
  (studio.configureServer as (s: ViteDevServer) => void)(fake as unknown as ViteDevServer);
  closeBundle = studio.closeBundle as () => Promise<void>;
  http = createServer((req, res) =>
    middleware!(req, res, () => {
      res.statusCode = 404;
      res.end();
    }),
  );
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  // クライアント側の pluginServer は同一オリジン相対パスで fetch するため、テスト中は起動したローカル HTTP サーバーへ転送する
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => realFetch(typeof input === "string" && input.startsWith("/") ? `${origin}${input}` : input, init)) as typeof fetch;
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  await new Promise((r) => http.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const ctx = () => pluginServer("probe");

describe("プラグインの開発サーバー側の口", () => {
  it("値を返す口は JSON、本文を送れば POST、何も返さなければ undefined", async () => {
    expect(await ctx().server("/hello?who=ソウ")).toEqual({ hello: "ソウ" });
    expect(await ctx().server("/echo", { body: { a: 1 } })).toEqual({ got: { a: 1 } });
    expect(await ctx().server("/nothing", { method: "POST" })).toBeUndefined();
  });

  it("口が投げた StudioServerError の状態とメッセージを、画面の側で status を持つ Error として受け取る", async () => {
    await expect(ctx().server("/bad")).rejects.toMatchObject({ status: 400, message: "だめです" });
    await expect(ctx().server("/teapot")).rejects.toMatchObject({ status: 418, message: "お茶です" });
    await expect(ctx().server("/nosuch")).rejects.toMatchObject({ status: 404 });
    await expect(pluginServer("other").server("/hello")).rejects.toMatchObject({ status: 404 });
  });

  it("見出しの無い要求（ほかのページの <img> など）は受けない", async () => {
    const res = await realFetch(`${origin}${STUDIO_PLUGIN_API}/probe/hello`);
    expect(res.status).toBe(403);
  });

  it("流す口は出したものを一つずつ渡し、途中の失敗はそこで投げる", async () => {
    const got: unknown[] = [];
    for await (const ev of ctx().stream("/count", { body: { to: 3 } })) got.push(ev);
    expect(got).toEqual([{ i: 1 }, { i: 2 }, { i: 3 }]);

    const partial: unknown[] = [];
    await expect(
      (async () => {
        for await (const ev of ctx().stream("/fail")) partial.push(ev);
      })(),
    ).rejects.toMatchObject({ status: 409, message: "途中で失敗" });
    expect(partial).toEqual([{ i: 1 }]);
  });

  it("画面がループを抜けると、口の側の signal が止まり、イテレーターが閉じられる", async () => {
    for await (const ev of ctx().stream<{ i: number }>("/forever")) if (ev.i >= 2) break;
    await expect.poll(() => probe().closed).toBe(1);
    expect(probe().aborted).toBe(1);
  });

  it("signal で止めても同じ", async () => {
    const abort = new AbortController();
    const got: number[] = [];
    for await (const ev of ctx().stream<{ i: number }>("/forever", { signal: abort.signal })) {
      got.push(ev.i);
      if (ev.i === 1) abort.abort();
    }
    expect(got.at(-1)).toBeLessThanOrEqual(2);
    await expect.poll(() => probe().closed).toBe(2);
  });

  it("台本を書くと履歴に残して画面に知らせ、ほかで書き換えられていたら書かずに今の中身を返す", async () => {
    sent.length = 0;
    const ok = await ctx().server<{ ok: boolean; hash: string }>("/write", { body: { file: "epilogue", text: "書き換えた。\n", base: "read" } });
    expect(ok.ok).toBe(true);
    expect(readFileSync(join(dir, "scenario", "epilogue.lim"), "utf8")).toBe("書き換えた。\n");
    expect(sent.map((m) => m.data)).toEqual([{ type: "file-changed", file: "epilogue", hash: ok.hash }]);

    const stale = await ctx().server<{ ok: boolean; current: { text: string } }>("/write", { body: { file: "epilogue", text: "上書き\n", base: "0000" } });
    expect(stale).toMatchObject({ ok: false, current: { text: "書き換えた。\n" } });

    sent.length = 0;
    await ctx().server("/write", { body: { file: "fresh", text: "新しい。\n", base: null } });
    expect(sent.map((m) => m.data)).toEqual([{ type: "file-added", file: "fresh" }]);
  });

  it("データを書くと画面に知らせ、覚え書きのフォルダはプラグインごと", async () => {
    sent.length = 0;
    await ctx().server("/data", { body: { a: 1 } });
    expect(sent.map((m) => m.data)).toEqual([{ type: "data-changed", name: "probe.json" }]);
    const { dir: state } = await ctx().server<{ dir: string }>("/state");
    expect(state).toBe(join(dir, ".liminalia", "plugins", "probe"));
    expect(existsSync(state)).toBe(true);
  });

  it("命令の仕様を、組み込みの命令のやりたいことの言葉つきで渡す", async () => {
    const commands = (await ctx().server("/commands")) as { name: string; keywords: string[] }[];
    expect(commands.find((c) => c.name === "quake")?.keywords).toContain("揺らす");
    expect(commands.find((c) => c.name === "particles")?.keywords).toContain("雪");
  });

  it("書かずに台本を検査し、そのファイルの診断だけを返す（ラベル・素材もほかと合わせて見る）", async () => {
    expect(await ctx().server("/check", { body: { file: "start", text: "@quake time=300ms\n" } })).toEqual([]);
    const got = (await ctx().server("/check", { body: { file: "start", text: "@quake tim=1s\n@jump nowhere#x\n@bg missing.png\n" } })) as [string, string, string, number][];
    expect(got.every(([, , file]) => file === "start")).toBe(true);
    expect(got.map(([sev, , , line]) => [sev, line])).toEqual(expect.arrayContaining([["error", 1], ["error", 2], ["error", 3]]));
    expect(readFileSync(join(dir, "scenario", "start.lim"), "utf8")).not.toContain("tim=1s");
  });

  it("口の版・キャスト・話者・素材・台本の一覧と、解析した台本を渡す（自前で読み分けなくてよい）", async () => {
    const got = (await ctx().server("/project")) as { version: number; cast: string[]; speakers: string[]; bg: string[]; scripts: string[]; kinds: string[]; draft: [string, string | null][]; missing: null };
    expect(got.version).toBe(STUDIO_PLUGIN_API_VERSION);
    expect(got.cast).toEqual(expect.arrayContaining(["アカリ", "ソウ"]));
    expect(got.speakers).toEqual(expect.arrayContaining(["アカリ", "ソウ", "ラジオ"]));
    expect(got.bg).toEqual(expect.arrayContaining(["hill_dusk.webp"]));
    expect(got.scripts).toContain("start");
    expect(got.kinds.length).toBeGreaterThan(0);
    expect(got.draft).toEqual([["say", "アカリ"], ["command", "quake"]]);
    expect(got.missing).toBeNull();
  });

  it("LAN・外出先中継（LAN_PROXY_HEADER）からはプラグイン経由の AI 相談（ctx.agents.consult）と一覧取得を遮断する", async () => {
    const headers = {
      Origin: origin,
      [STUDIO_PLUGIN_HEADER]: "1",
      [LAN_PROXY_HEADER]: "1",
    };
    // AI 以外のプラグイン API は中継経由でもそのまま使える
    const hello = await realFetch(`${origin}${STUDIO_PLUGIN_API}/probe/hello?who=phone`, { headers });
    expect(hello.status).toBe(200);
    expect(await hello.json()).toEqual({ hello: "phone" });

    // AI エージェント一覧は空になり、consult の起動は 403 で遮断される
    const list = await realFetch(`${origin}${STUDIO_PLUGIN_API}/probe/ai-list`, { headers });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ agents: [] });

    const consult = await realFetch(`${origin}${STUDIO_PLUGIN_API}/probe/ai-consult`, { method: "POST", headers });
    expect(consult.status).toBe(403);
    expect(((await consult.json()) as { error: string }).error).toContain("PC");
  });

  it("開発サーバーを閉じると dispose を呼ぶ", async () => {
    await closeBundle();
    expect(probe().disposed).toBe(1);
  });
});
