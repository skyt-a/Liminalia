import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentDefinition, TaskRecord } from "@liminalia/agents";
import { loadProject } from "@liminalia/project";
import { draftMap, mapDiff } from "../src/server/agent-map.ts";
import { agentsApi, type AgentsApi } from "../src/server/agents.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

/**
 * 作業コピーのフローチャート差分（GET /agents/map、docs/design/ai-mode.md 第 4.7 章）の単体テスト。
 * 作業コピーのシナリオから構築したマップと依頼時点のベースマップを比較し、追加・削除されたシーンと遷移エッジのみが返ることを検証する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const FAKE = resolve(import.meta.dirname, "../../agents/test/fixtures/fake-acp.mjs");
const DEF: AgentDefinition = { id: "local:alpha", name: "Alpha", protocol: "acp", command: process.execPath, args: [FAKE], source: "local" };

let base: string;
let dir: string;
let ws: StudioWorkspace;
let agents: AgentsApi;
const saved = process.env.LIMINALIA_AGENT_STORE;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "liminalia-draft-map-"));
  dir = join(base, "game");
  cpSync(TEMPLATE, dir, { recursive: true });
  process.env.LIMINALIA_AGENT_STORE = join(base, "store");
  const project = loadProject(dir);
  ws = await StudioWorkspace.open(project);
  agents = agentsApi(project, async () => ws, () => undefined);
  await agents.ready();
});
afterEach(async () => {
  await agents.close();
  if (saved === undefined) delete process.env.LIMINALIA_AGENT_STORE;
  else process.env.LIMINALIA_AGENT_STORE = saved;
  rmSync(base, { recursive: true, force: true });
});

async function task(prompt = "足す: AI が足した台詞。"): Promise<TaskRecord> {
  const m = agents.manager();
  const [t] = m.start({ prompt, agents: [DEF] });
  const end = Date.now() + 30_000;
  for (;;) {
    const now = m.get(t!.id)!;
    if (now.status === "ready" || now.status === "failed") return now;
    if (Date.now() > end) throw new Error(`待ちきれません: ${now.status}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("地図の違い（mapDiff）", () => {
  it("足したシーンと移り方、消したシーンと移り方を挙げる。変わらないものは挙げない。飛び先の無い移り方は数えない", () => {
    const before = ws.storyMapOf(new Map([["a", "# one\n　一つ目。\n@jump #two\n\n# two\n　二つ目。\n\n# three\n　三つ目。\n"]]));
    const after = ws.storyMapOf(new Map([["a", "# one\n　一つ目。\n@jump #letter\n\n# two\n　二つ目。\n@jump #nowhere\n\n# letter\n　机の上に、封筒がひとつ置いてあった。\n@jump #two\n"]]));
    const d = mapDiff(before, after);
    expect(d.added).toEqual([{ id: "a#letter", file: "a", label: "letter", line: 9, text: "机の上に、封筒がひとつ置いてあった。" }]);
    expect(d.removed).toEqual(["a#three"]);
    expect(d.edges.map((e) => `${e.from}>${e.to}:${e.kind}`).sort()).toEqual(["a#letter>a#two:jump", "a#one>a#letter:jump"]);
    // 削除エッジの検出と、存在しないジャンプ先（`#nowhere`）が追加エッジから除外されることを確認
    expect(d.cut.map((e) => `${e.from}>${e.to}:${e.kind}`).sort()).toEqual(["a#one>a#two:jump", "a#two>a#three:next"]);
    // 同一マップ同士の比較では差分が空になることを確認
    expect(mapDiff(before, before)).toEqual({ added: [], removed: [], edges: [], cut: [] });
  });
});

describe("案の作業コピーの地図（draftMap）", () => {
  it("案が足したシーンと、足したジャンプ、足したシナリオのファイルのシーンを返す。今のプロジェクトのシナリオは読まない", async () => {
    const t = await task();
    const w = t.workcopy!.path;
    // 作業コピー側に新規ラベル・選択肢遷移および新規シナリオファイルを追加する
    const start = join(w, "scenario", "start.lim");
    writeFileSync(start, `${readFileSync(start, "utf8").replace("@jump epilogue", "@jump #letter")}\n# letter\n　机の上に、封筒がひとつ置いてあった。\n@jump extra\n`);
    writeFileSync(join(w, "scenario", "extra.lim"), "# aside\n　寄り道。\n@jump epilogue\n");
    // 依頼開始後にユーザーが現プロジェクトへ追加したシーンが「提案による削除」と誤判定されないことを確認（依頼時点のベースと比較）
    writeFileSync(join(dir, "scenario", "start.lim"), `${readFileSync(join(dir, "scenario", "start.lim"), "utf8")}\n# author\n　作者が足した。\n`);
    const d = draftMap(agents, ws, t.id);
    expect(d.added.map((n) => n.id).sort()).toEqual(["extra#aside", "start#letter"]);
    expect(d.added.find((n) => n.id === "start#letter")).toMatchObject({ file: "start", label: "letter", text: "机の上に、封筒がひとつ置いてあった。" });
    expect(d.removed).toEqual([]);
    const edges = d.edges.map((e) => `${e.from}>${e.to}:${e.kind}`);
    expect(edges).toEqual(expect.arrayContaining(["start#ending>start#letter:jump", "start#letter>extra#aside:jump", "extra#aside>epilogue#dawn:jump"]));
    expect(d.cut.map((e) => `${e.from}>${e.to}:${e.kind}`)).toContain("start#ending>epilogue#dawn:jump");
  });

  it("案が消したシーンを返す。変更の無い案は、違いなし", async () => {
    const t = await task();
    // シーン構造を変えない末尾 1 行追記のみのタスクではマップ差分が空になることを確認
    expect(draftMap(agents, ws, t.id)).toEqual({ added: [], removed: [], edges: [], cut: [] });
    const start = join(t.workcopy!.path, "scenario", "start.lim");
    const text = readFileSync(start, "utf8");
    const at = text.indexOf("# radio\n");
    expect(at).toBeGreaterThan(0);
    writeFileSync(start, text.slice(0, at));
    expect(draftMap(agents, ws, t.id).removed).toEqual(["start#radio"]);
  });

  it("作業コピーのシナリオのフォルダの、通常の .lim だけを読む（記号リンクの先は読まない）。要求からは、依頼の id だけを受け取る", async () => {
    const t = await task();
    const w = t.workcopy!.path;
    // 作業コピーのシナリオフォルダ内にプロジェクト外ファイルを指すシンボリックリンクを配置して除外を確認
    const outside = join(base, "outside.lim");
    writeFileSync(outside, "# secret\n　外のファイル。\n");
    symlinkSync(outside, join(w, "scenario", "linked.lim"));
    // シナリオディレクトリ外に置かれた `.lim` ファイルも読み取られないことを確認
    writeFileSync(join(w, "notes.lim"), "# notes\n　メモ。\n");
    const d = draftMap(agents, ws, t.id);
    expect(d.added).toEqual([]);
    // 不正なタスク ID は 400、存在しないタスク ID は 404 になることを確認
    expect(() => draftMap(agents, ws, "../x")).toThrowError(expect.objectContaining({ status: 400 }));
    expect(() => draftMap(agents, ws, null)).toThrowError(expect.objectContaining({ status: 400 }));
    expect(() => draftMap(agents, ws, "nothing")).toThrowError(expect.objectContaining({ status: 404 }));
    // 作業コピー破棄済みのタスクは 404 になることを確認
    await agents.manager().discard(t.id);
    expect(() => draftMap(agents, ws, t.id)).toThrowError(expect.objectContaining({ status: 404 }));
  });
});
