import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadProject } from "@liminalia/project";
import type { ViteDevServer } from "vite";
import { lineAssigned, STUDIO_API, STUDIO_EVENT, STUDIO_WINDOW_HEADER, type CheckResult, type HistoryEntry, type ProjectInfo, type StageTrack, type Sweep, type WriteResult } from "../src/protocol.ts";
import { screenTemplateRules } from "@liminalia/web/screen-rules";
import { setScreenTemplateRules, studioServer } from "../src/server/index.ts";
import { Api, ApiError } from "../src/client/api.ts";
import { serverSource } from "./server-routes.ts";

/**
 * Studio 開発サーバーの HTTP API（server/index.ts）のテスト。
 * Vite 本体ではなく API ハンドラが必要とする最小限のモックサーバーを node:http 上で動かし、
 * デフォルトテンプレートを一時ディレクトリにコピーして検証する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let dir: string;
let http: Server;
let base: string;
const watchers: ((event: string, path: string) => void)[] = [];
/** 開発サーバーがファイル監視に追加したパス一覧。 */
const watched = new Set<string>();
const sent: { type: string; event: string; data: unknown }[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-studio-http-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
  let middleware: Middleware | null = null;
  const fake = {
    watcher: { add: (p: string | string[]) => [p].flat().forEach((x) => watched.add(x)), on: (_e: string, fn: (event: string, path: string) => void) => watchers.push(fn) },
    middlewares: { use: (fn: Middleware) => (middleware = fn) },
    ws: { send: (m: { type: string; event: string; data: unknown }) => sent.push(m) },
    transformIndexHtml: async (_url: string, html: string) => html,
    config: { logger: { error: () => {} } },
  };
  const plugin = studioServer(loadProject(dir), dir);
  (plugin.configureServer as (s: ViteDevServer) => void)(fake as unknown as ViteDevServer);
  http = createServer((req, res) =>
    middleware!(req, res, () => {
      res.statusCode = 404;
      res.end();
    }),
  );
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}${STUDIO_API}`;
});
afterAll(async () => {
  await new Promise((r) => http.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const get = async <T>(path: string) => {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, encoding: res.headers.get("content-encoding"), body: (await res.json()) as T };
};

it("存在しない台本や外を指す名前からフォルダを開かない", async () => {
  const send = (file: string) => fetch(`${base}/files/reveal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file }) });
  expect((await send("../outside")).status).toBe(400);
  expect((await send("not-found")).status).toBe(404);
  const asset = (kind: string, path: string) => fetch(`${base}/assets/reveal-file`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, path }) });
  expect((await asset("backgrounds", "../outside")).status).toBe(400);
  expect((await asset("backgrounds", "not-found.webp")).status).toBe(404);
});

describe("開発サーバーの口", () => {
  it("同じメソッドとパスを複数のハンドラで扱わない", () => {
    const routes = [...serverSource.matchAll(/case "([A-Z]+ \/[^"]*)":/g)].map((m) => m[1]!);
    expect(routes.filter((route, i) => routes.indexOf(route) !== i)).toEqual([]);
  });

  it("どのハンドラも扱わない API は 404 で応答する", async () => {
    expect(await get("/unknown-route")).toMatchObject({ status: 404, body: { error: "GET /unknown-route はありません" } });
  });

  it("設定抽出の口は不正な対象や承認されていない候補を断る", async () => {
    const send = (path: string, body: unknown) => fetch(`${base}/agents/lore-harvest${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect(await get("/agents/lore-harvest")).toMatchObject({ status: 200, body: { candidates: [] } });
    expect((await send("/run", { scope: { kind: "scene", file: "start", line: 0 }, agent: "test" })).status).toBe(400);
    expect((await send("/ignore", { id: "unknown", ignored: true })).status).toBe(404);
    expect((await send("/apply", { edits: [{ id: "unknown", text: "追記" }] })).status).toBe(400);
  });

  it("POST /play-from で外で組み立てたセーブを預かり、GET /play-from のページが localStorage に置いてプレイヤーへ移る", async () => {
    const save = { version: 1, position: { unit: "start", index: 2 }, note: "</script><b>" };
    const post = await fetch(`${base}/play-from`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ save, file: "start", line: 5 }) });
    const { id } = (await post.json()) as { id: string };
    expect(id).toMatch(/^[a-z0-9]+$/);
    const page = await fetch(`${base}/play-from?id=${id}&start=${encodeURIComponent("start#a")}&skip=3`);
    expect(page.headers.get("content-type")).toContain("text/html");
    const html = await page.text();
    // セーブデータ内の "</script>" でインライン script タグが途中終了しないことを確認する
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    // 返却された HTML 内の script を実行し、localStorage への保存内容とリダイレクト先 URL を検証する
    const stored = new Map<string, string>();
    let moved = "";
    new Function("localStorage", "location", html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>")))({ setItem: (k: string, v: string) => stored.set(k, v) }, { replace: (u: string) => (moved = u) });
    expect(moved).toBe(`/?play=1&from=${id}&start=start%23a`);
    expect(JSON.parse(stored.get("liminalia.studio.playFrom")!)).toEqual({ id, save, file: "start", line: 5 });
    // 未登録の ID（サーバー再起動後など）の場合は、対象シーンの先頭から指定行までスキップ再生する URL へフォールバックする
    const unknown = await (await fetch(`${base}/play-from?id=zzz&start=${encodeURIComponent("start#a")}&skip=3`)).text();
    expect(unknown).not.toContain("localStorage");
    expect(unknown).toContain('location.replace("/?start=start%23a&skip=3")');
    // リクエストボディの形式が不正な場合は 400 を返す
    expect((await fetch(`${base}/play-from`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file: "start" }) })).status).toBe(400);
  });

  it("GET /project は素材の一覧を持つ", async () => {
    const { body } = await get<ProjectInfo>("/project");
    expect(body.assets.backgrounds).toEqual(["hill_dusk.webp", "hill_morning.webp", "hill_night.webp"]);
    expect(body.assets.se).toContain("chime.wav");
  });

  it("GET /sweep/stage はファイル全体の持続の帯を返す", async () => {
    const { status, body } = await get<StageTrack>("/sweep/stage?file=start");
    expect(status).toBe(200);
    const full = await get<Sweep>("/sweep?file=start");
    expect(Object.keys(body.lines)).toEqual(Object.keys(full.body.lines));
    expect(body.hash).toBe(full.body.hash);
    expect(body.states.every((s) => Object.keys(s).sort().join() === "background,bgm,loopingSe,sprites")).toBe(true);
    expect((await get("/sweep/stage")).status).toBe(400);
  });

  it("GET /sweep は大きければ範囲を絞っても gzip で返し、行の状態は stage・game を重ねて持たない", async () => {
    const full = await get<Sweep>("/sweep?file=start");
    expect(full.encoding).toBe("gzip");
    const part = await get<Sweep>("/sweep?file=start&from=20&to=60");
    const api = new Api(base);
    expect(await api.sweep("start", { from: 20, to: 60 })).toEqual(part.body);
    expect(await api.sweep("start")).toEqual(full.body);
    expect(Object.keys(part.body.lines).map(Number).every((l) => l >= 20 && l <= 60)).toBe(true);
    // コマンド実行直後の状態（after）も指定行範囲に絞り込み、ステージ状態（stages）は参照される要素のみ返す
    expect(Object.keys(part.body.after).map(Number).every((l) => l >= 20 && l <= 60)).toBe(true);
    expect(part.body.after[44]).toBeDefined();
    expect(part.body.stages.length).toBeLessThan(full.body.stages.length);
    for (const state of Object.values(full.body.lines)) {
      expect(state).not.toHaveProperty("stage");
      expect(state).not.toHaveProperty("game");
    }
    expect(lineAssigned(full.body, full.body.lines[23]!)["game.looked"]).toEqual({ file: "start", line: 16 });
  });

  it("POST /check は診断ごとに分類を返す", async () => {
    writeFileSync(join(dir, "scenario", "broken.lim"), "@nosuch\n@bg missing.png\n@jump #nowhere\n");
    const res = await fetch(`${base}/check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const r = (await res.json()) as CheckResult;
    expect(r.diagnostics.map((d) => [d.line, d.category])).toEqual([
      [1, "command"],
      [3, "target"],
      [2, "asset"],
    ]);
    rmSync(join(dir, "scenario", "broken.lim"));
  });

  it("書いた前の版を、履歴の口で一覧と中身にして返す", async () => {
    const file = await get<{ text: string; hash: string }>("/file?file=epilogue");
    const put = await fetch(`${base}/file`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file: "epilogue", text: `${file.body.text}\n足した。\n`, baseHash: file.body.hash }) });
    const w = (await put.json()) as WriteResult;
    const list = await get<HistoryEntry[]>("/history?file=epilogue");
    expect(list.body[0]!.id).toBe(w.history);
    expect(list.body[0]!.bytes).toBe(Buffer.byteLength(file.body.text));
    const item = await get<{ text: string }>(`/history/item?file=epilogue&id=${w.history}`);
    expect(item.body.text).toBe(file.body.text);
    expect(readFileSync(join(dir, "scenario", "epilogue.lim"), "utf8")).toContain("足した。");
  });

  it("画面が書いた台本も、書いた画面の id を添えてすべての画面へ知らせる（同じ作品を二つの画面で開いたとき）", async () => {
    const file = await get<{ text: string; hash: string }>("/file?file=epilogue");
    sent.length = 0;
    const put = await fetch(`${base}/file`, { method: "PUT", headers: { "Content-Type": "application/json", [STUDIO_WINDOW_HEADER]: "window-a" }, body: JSON.stringify({ file: "epilogue", text: `${file.body.text}もう一行。\n`, baseHash: file.body.hash }) });
    const w = (await put.json()) as WriteResult;
    expect(sent.map((m) => m.data)).toEqual([{ type: "file-changed", file: "epilogue", hash: w.hash, by: "window-a" }]);
    // 同一内容の書き込みではファイル更新が発生しないため変更イベントを通知しない
    sent.length = 0;
    await fetch(`${base}/file`, { method: "PUT", headers: { "Content-Type": "application/json", [STUDIO_WINDOW_HEADER]: "window-a" }, body: JSON.stringify({ file: "epilogue", text: `${file.body.text}もう一行。\n`, baseHash: w.hash }) });
    expect(sent).toEqual([]);
    // ファイル新規作成、リネーム、ごみ箱移動の通知にもリクエスト元ウィンドウの ID（by）を付与する
    await fetch(`${base}/files/create`, { method: "POST", headers: { "Content-Type": "application/json", [STUDIO_WINDOW_HEADER]: "window-b" }, body: JSON.stringify({ file: "side" }) });
    await fetch(`${base}/files/rename`, { method: "POST", headers: { "Content-Type": "application/json", [STUDIO_WINDOW_HEADER]: "window-b" }, body: JSON.stringify({ from: "side", to: "side2" }) });
    await fetch(`${base}/files/trash`, { method: "POST", headers: { "Content-Type": "application/json", [STUDIO_WINDOW_HEADER]: "window-b" }, body: JSON.stringify({ file: "side2" }) });
    expect(sent.map((m) => m.data)).toEqual([
      { type: "file-added", file: "side", by: "window-b" },
      { type: "file-added", file: "side2", by: "window-b" },
      { type: "file-removed", file: "side", by: "window-b" },
      { type: "file-removed", file: "side2", by: "window-b" },
    ]);
    // ウィンドウ識別ヘッダーのないリクエスト（MCP ツール経由など）では by を付与しない
    sent.length = 0;
    const now = await get<{ text: string; hash: string }>("/file?file=epilogue");
    await fetch(`${base}/file`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file: "epilogue", text: file.body.text, baseHash: now.body.hash }) });
    expect(sent.map((m) => m.data)).toEqual([{ type: "file-changed", file: "epilogue", hash: file.body.hash }]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("変更通知時や再確認時にフォルダを開けなくても削除と扱わず、権限が戻れば変更を拾う", async () => {
    const folder = join(dir, "scenario");
    const path = join(folder, "epilogue.lim");
    const original = readFileSync(path, "utf8");
    const mode = statSync(folder).mode;
    sent.length = 0;
    vi.useFakeTimers();
    try {
      for (const watch of watchers) watch("change", path);
      await vi.advanceTimersByTimeAsync(0);
      chmodSync(folder, 0);
      await vi.advanceTimersByTimeAsync(200);
      for (const watch of watchers) watch("change", path);
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([]);
      chmodSync(folder, mode);
      writeFileSync(path, original + "\n追記。\n");
      await vi.advanceTimersByTimeAsync(200);
      expect(sent.map((m) => m.data)).toEqual([expect.objectContaining({ type: "file-changed", file: "epilogue" })]);
    } finally {
      vi.useRealTimers();
      chmodSync(folder, mode);
      writeFileSync(path, original);
      for (const watch of watchers) watch("change", path);
    }
  });

  it("素材のフォルダにファイルが増えたら、まとめて一度だけ知らせる", async () => {
    sent.length = 0;
    for (const name of ["a.png", "b.png"]) {
      writeFileSync(join(dir, "assets", "backgrounds", name), "");
      for (const w of watchers) w("add", join(dir, "assets", "backgrounds", name));
    }
    for (const w of watchers) w("add", join(dir, "assets", "notes.txt"));
    await new Promise((r) => setTimeout(r, 500));
    expect(sent).toEqual([{ type: "custom", event: STUDIO_EVENT, data: { type: "assets-changed", paths: ["backgrounds/a.png", "backgrounds/b.png"] } }]);
    expect((await get<ProjectInfo>("/project")).body.assets.backgrounds).toContain("b.png");
  });

  it("検査が読む作品の画面のファイル（CSS と @import の先、テンプレート、画面の JS）を見張り、外で変わったら知らせる", async () => {
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { ui?: Record<string, unknown> };
    const files = {
      css: join(dir, "ui", "screens.css"),
      imported: join(dir, "ui", "parts.css"),
      template: join(dir, "ui", "screens", "confirm", "confirm.html"),
      script: join(dir, "ui", "screens", "confirm", "confirm.js"),
    };
    mkdirSync(dirname(files.template), { recursive: true });
    writeFileSync(files.css, '@import "parts.css";\n.lm-menu { color: #fff; }\n');
    writeFileSync(files.imported, ".lm-title { color: #000; }\n");
    writeFileSync(files.template, '<div data-role="message"></div>\n');
    writeFileSync(files.script, "export default function () {}\n");
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, ui: { ...config.ui, css: ["ui/screens.css"], templates: { confirm: "ui/screens/confirm/confirm.html" } } }, null, 2));
    // 画面テンプレートの検証は、サーバー起動側が標準テンプレート規則を登録している場合に有効になる（lim studio / MCP / モバイル版共通）
    setScreenTemplateRules(screenTemplateRules());
    expect((await fetch(`${base}/check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    for (const [kind, path] of Object.entries(files)) {
      expect(watched.has(path), `${kind} を見張っていません`).toBe(true);
      sent.length = 0;
      for (const w of watchers) w("change", path);
      await new Promise((r) => setTimeout(r, 400));
      expect(sent.map((m) => m.data), `${kind} の変更を知らせません`).toEqual([{ type: "screens-changed" }]);
    }
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(config, null, 2));
  });

  it("最後に開いていたファイルと行を覚え書きに残し、形の合わないものは捨てる", async () => {
    const put = (lastOpen: unknown) => fetch(`${base}/studio-state`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state: { lastOpen } }) }).then((r) => r.json());
    expect(await put({ file: "start", line: 12 })).toEqual({ lastOpen: { file: "start", line: 12 } });
    expect(await put({ file: "start", line: 0 })).toEqual({});
    expect(await put({ file: "", line: 3 })).toEqual({});
    expect(await put({ file: "start", line: "3" })).toEqual({});
  });

  it("お気に入りを覚え書きに残し、形の合わないものは捨てる", async () => {
    const put = (favorites: unknown) => fetch(`${base}/studio-state`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state: { favorites } }) }).then((r) => r.json());
    expect(await put([{ label: "暗転", lines: ["@mask", "@mask-off"] }, { label: "空", lines: [] }, { label: 1, lines: ["a"] }, { label: "x", lines: [1] }])).toEqual({ favorites: [{ label: "暗転", lines: ["@mask", "@mask-off"] }] });
    expect(await put("a")).toEqual({});
  });

  it("文字数の目標と日ごとの字数を覚え書きに残し、形の合わないものは捨てる", async () => {
    const put = (state: unknown) => fetch(`${base}/studio-state`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state }) }).then((r) => r.json());
    expect(await put({ textGoal: 100000.5, textDaily: { "2026-11-06": [10, 20], "11/06": [1, 2], "2026-11-05": [1], "2026-11-04": [-1, 3] } })).toEqual({ textGoal: 100000, textDaily: { "2026-11-06": [10, 20] } });
    expect(await put({ textGoal: 0, textDaily: [] })).toEqual({});
  });

  it("ブックマークを覚え書きに残し、形の合わないものは捨てる", async () => {
    const put = (bookmarks: unknown) => fetch(`${base}/studio-state`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state: { bookmarks } }) }).then((r) => r.json());
    expect(await put({ start: [{ line: 3, text: "a" }, { line: 0, text: "b" }, { line: 4 }], "": [{ line: 1, text: "c" }], other: "x" })).toEqual({ bookmarks: { start: [{ line: 3, text: "a" }] } });
    expect(await put([])).toEqual({});
  });

  it("制作画面のデータは .liminalia/ にだけ書き（共有するものは shared.json）、形の合わない項目は捨てる", async () => {
    expect((await get("/studio-state")).body).toEqual({});
    const before = ["cast.json", "liminalia.json"].map((f) => readFileSync(join(dir, f), "utf8"));
    const state = { faces: { アカリ: { x: 50, y: 10, size: 220 }, ソウ: { x: "a" } }, mapPositions: { "start#night": { x: 10, y: 420 } }, other: 1 };
    const put = await fetch(`${base}/studio-state`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state }) });
    const kept = { faces: { アカリ: { x: 50, y: 10, size: 220 } }, mapPositions: { "start#night": { x: 10, y: 420 } } };
    expect(await put.json()).toEqual(kept);
    expect((await get("/studio-state")).body).toEqual(kept);
    expect(JSON.parse(readFileSync(join(dir, ".liminalia", "shared.json"), "utf8"))).toEqual(kept);
    expect(JSON.parse(readFileSync(join(dir, ".liminalia", "studio.json"), "utf8"))).toEqual({});
    expect(["cast.json", "liminalia.json"].map((f) => readFileSync(join(dir, f), "utf8"))).toEqual(before);
  });
});

describe("ごみ箱から戻す", () => {
  it("戻す先に同じ名前のシナリオがあれば ApiError（409）で失敗し、ごみ箱に残す", async () => {
    const api = new Api(base);
    const { id } = await api.trashFile("epilogue");
    await api.createFile("epilogue", "*start\n新しい方\n");
    const failed = await api.restoreAsset(id).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ApiError);
    expect((failed as ApiError).status).toBe(409);
    expect((failed as ApiError).message).toContain("@scenario/epilogue.lim");
    expect((await api.trash()).map((e) => e.id)).toContain(id);
    expect(readFileSync(join(dir, "scenario", "epilogue.lim"), "utf8")).toBe("*start\n新しい方\n");
  });
});
