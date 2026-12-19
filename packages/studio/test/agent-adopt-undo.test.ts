import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAdopted, type AgentDefinition, type TaskRecord } from "@liminalia/agents";
import { loadProject } from "@liminalia/project";
import { ADOPT_UNDO_DAYS, ADOPT_UNDO_DIR, ADOPT_UNDO_KEEP, ADOPT_UNDO_MAX_CHARS, AdoptUndoStore, applyAdoptUndo, insideProject, type AdoptUndoEntry, type AdoptUndoHost } from "../src/server/agent-adopt-undo.ts";
import { adoptedAssets, adoptWithUndo, undoAdopt } from "../src/server/agent-adopt.ts";
import { adoptAssetChanges, assetContext } from "../src/server/agent-assets.ts";
import { agentsApi, type AgentsApi } from "../src/server/agents.ts";
import { DataStore } from "../src/server/data-store.ts";
import { listTrash } from "../src/server/manage.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

/**
 * AI 提案反映の「元に戻す」単体・統合テスト（docs/design/ai-mode.md 第 9 章）。
 * スナップショットストアの保存・クリーンアップ（`agent-adopt-undo.ts`）、反映直前の状態へのロールバック、反映後編集時の 409 競合拒否、
 * およびタスクステータスの確認待ち復帰（`agent-adopt.ts`）を実 TaskManager とモックエージェントで検証する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const FAKE = resolve(import.meta.dirname, "../../agents/test/fixtures/fake-acp.mjs");
const DEF: AgentDefinition = { id: "local:alpha", name: "Alpha", protocol: "acp", command: process.execPath, args: [FAKE], source: "local" };

describe("控えの置き場（AdoptUndoStore）", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "liminalia-adopt-undo-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const files = (text = "前") => [{ path: "scenario/start.lim", before: text, after: `${text}\n足した` }];
  const entry = (task: string, text?: string) => ({ task, files: files(text), assets: [], before: null, after: null });

  it(".liminalia/adopt-undo に、依頼ごとに新しい順で読める。書いたものが無い反映、大きすぎる反映は控えない", () => {
    let now = Date.parse("2026-11-30T00:00:00Z");
    const s = new AdoptUndoStore(root, () => now);
    const a = s.save(entry("t1", "一つ目"))!;
    // 同一ミリ秒で連続保存してもタイムスタンプが単調増加し新旧順序が確定することを確認
    const b = s.save(entry("t1", "二つ目"))!;
    now += 1000;
    const other = s.save(entry("t2"))!;
    expect(readdirSync(join(root, ADOPT_UNDO_DIR)).sort()).toEqual([`t1.${a}.json`, `t1.${b}.json`, `t2.${other}.json`].sort());
    expect(s.list("t1").map((e) => e.id)).toEqual([b, a]);
    expect(s.list("t1")[0]).toMatchObject({ task: "t1", files: files("二つ目"), assets: [], before: null, after: null });
    expect(s.list("nothing")).toEqual([]);
    expect(s.list("../x")).toEqual([]);
    expect(s.save({ task: "t1", files: [], assets: [], before: null, after: null })).toBeNull();
    expect(s.save({ task: "../x", files: files(), assets: [], before: null, after: null })).toBeNull();
    expect(s.save({ task: "t3", files: [{ path: "a", before: "x".repeat(ADOPT_UNDO_MAX_CHARS), after: "y" }], assets: [], before: null, after: null })).toBeNull();
    // 単一スナップショット削除とタスク単位の一括削除を確認
    s.remove("t1", b);
    expect(s.list("t1").map((e) => e.id)).toEqual([a]);
    s.forget("t1");
    expect(s.list("t1")).toEqual([]);
    expect(s.list("t2").map((e) => e.id)).toEqual([other]);
  });

  it("再チェックが失敗したら控えを残し、成功時も途中で追加された控えは残す", async () => {
    const s = new AdoptUndoStore(root);
    const original = s.save(entry("t1"))!;
    await expect(s.recheck("t1", async () => { throw new Error("保留"); })).rejects.toThrow("保留");
    expect(s.list("t1").map((item) => item.id)).toEqual([original]);
    await s.recheck("t1", async () => ({ status: "failed" }));
    expect(s.list("t1").map((item) => item.id)).toEqual([original]);
    const newer = await s.recheck("t1", async () => ({ status: "ready", latest: s.save(entry("t1", "新しい反映")) }));
    expect(s.list("t1").map((item) => item.id)).toEqual([newer.latest]);
  });

  it("プロジェクトの外を指すパスを持つ控え（配られたプロジェクトに入っていた控えなど）は、読まずに捨てる", () => {
    const s = new AdoptUndoStore(root);
    const good = s.save(entry("t1"))!;
    const dir = join(root, ADOPT_UNDO_DIR);
    const at = new Date().toISOString();
    const plant = (name: string, body: Record<string, unknown>) => writeFileSync(join(dir, name), JSON.stringify({ id: name.split(".")[1], task: "t1", at, files: [], assets: [], before: null, after: null, ...body }));
    plant("t1.up.json", { files: [{ path: "../outside.txt", before: "x", after: "y" }] });
    plant("t1.abs.json", { files: [{ path: "/etc/hosts", before: "x", after: "y" }] });
    plant("t1.drive.json", { files: [{ path: "C:\\x.txt", before: "x", after: "y" }] });
    plant("t1.mid.json", { files: [{ path: "scenario/../../x.lim", before: null, after: "y" }] });
    plant("t1.asset.json", { assets: [{ from: "backgrounds/a.png", to: "../../a.png", overwrote: false, size: 1, stamp: 1 }] });
    plant("t1.other.json", { task: "../t2", files: [{ path: "scenario/a.lim", before: "x", after: "y" }] });
    expect(s.list("t1").map((e) => e.id)).toEqual([good]);
    for (const p of ["scenario/start.lim", "cast.json", "ui/screens/title/index.html"]) expect(insideProject(p), p).toBe(true);
    for (const p of ["", "../x", "/x", "a//b", "a/./b", "a\\b", "C:/x", "a\0b", 1, null]) expect(insideProject(p), String(p)).toBe(false);
    // sweep 実行で不正・範囲外スナップショットが削除されることを確認
    s.sweep(true);
    expect(readdirSync(dir)).toEqual([`t1.${good}.json`]);
  });

  it("片付け: 数（新しい順に残す）と日数を超えた控え、読めない控えを消す", () => {
    let now = Date.parse("2026-11-01T00:00:00Z");
    const s = new AdoptUndoStore(root, () => now);
    const old = s.save(entry("old"))!;
    now += (ADOPT_UNDO_DAYS + 1) * 24 * 3600_000;
    const ids: string[] = [];
    for (let i = 0; i < ADOPT_UNDO_KEEP + 3; i++) {
      now += 1000;
      ids.push(s.save(entry(`t${i}`))!);
    }
    writeFileSync(join(root, ADOPT_UNDO_DIR, "broken.x.json"), "{");
    s.sweep(true);
    const left = readdirSync(join(root, ADOPT_UNDO_DIR));
    expect(left).toHaveLength(ADOPT_UNDO_KEEP);
    expect(left).not.toContain(`old.${old}.json`);
    expect(left).not.toContain("broken.x.json");
    // 件数上限超過時に古いスナップショットから順に削除されることを確認
    expect(left).not.toContain(`t0.${ids[0]}.json`);
    expect(left).toContain(`t${ADOPT_UNDO_KEEP + 2}.${ids.at(-1)}.json`);
    // サーバー再起動後の初回アクセス時にも保持日数超過分の自動クリーンアップが走ることを確認
    now += (ADOPT_UNDO_DAYS + 1) * 24 * 3600_000;
    expect(new AdoptUndoStore(root, () => now).list("t5")).toEqual([]);
    expect(readdirSync(join(root, ADOPT_UNDO_DIR))).toEqual([]);
  });
});

describe("元に戻す手順（applyAdoptUndo）", () => {
  const make = (now: Record<string, string>) => {
    const disk = new Map(Object.entries(now));
    const calls: string[] = [];
    const host: AdoptUndoHost = {
      read: (p) => disk.get(p) ?? null,
      write: (p, text) => {
        calls.push(`write ${p}`);
        disk.set(p, text);
      },
      remove: (p) => {
        calls.push(`remove ${p}`);
        disk.delete(p);
      },
      assetFile: (p) => `/nowhere/${p}`,
      canRestoreAsset: () => true,
      restoreAsset: (from) => void calls.push(`restore ${from}`),
      trashAsset: (from, to) => void calls.push(`trash ${from} ${to}`),
    };
    return { disk, calls, host };
  };
  const entry = (files: AdoptUndoEntry["files"]): AdoptUndoEntry => ({ id: "u", task: "t", at: "2026-11-30T00:00:00.000Z", files, assets: [], before: null, after: null });

  it("書いたファイルを、反映の直前の中身へ戻す（反映で足したファイルは消す）。書いた順の逆に戻す", () => {
    const { disk, calls, host } = make({ "scenario/a.lim": "A2", "cast.json": "C2", "scenario/new.lim": "N" });
    const done = applyAdoptUndo(entry([{ path: "scenario/a.lim", before: "A1", after: "A2" }, { path: "cast.json", before: "C1", after: "C2" }, { path: "scenario/new.lim", before: null, after: "N" }]), host);
    expect(Object.fromEntries(disk)).toEqual({ "scenario/a.lim": "A1", "cast.json": "C1" });
    expect(calls).toEqual(["remove scenario/new.lim", "write cast.json", "write scenario/a.lim"]);
    expect(done).toEqual({ files: ["scenario/a.lim", "cast.json", "scenario/new.lim"], assets: [] });
  });

  it("反映のあとで編集されたファイルが一つでもあれば、どのファイルも戻さずに断る（409）", () => {
    const { disk, calls, host } = make({ "scenario/a.lim": "A2", "cast.json": "作者が直した" });
    expect(() => applyAdoptUndo(entry([{ path: "scenario/a.lim", before: "A1", after: "A2" }, { path: "cast.json", before: "C1", after: "C2" }]), host)).toThrowError(expect.objectContaining({ status: 409, message: expect.stringContaining("cast.json") }));
    expect(Object.fromEntries(disk)).toEqual({ "scenario/a.lim": "A2", "cast.json": "作者が直した" });
    expect(calls).toEqual([]);
    // 反映で削除されたファイルが後から再作成されていた場合も競合として拒否することを確認
    const again = make({ "scenario/gone.lim": "作り直した" });
    expect(() => applyAdoptUndo(entry([{ path: "scenario/gone.lim", before: "G", after: null }]), again.host)).toThrowError(expect.objectContaining({ status: 409 }));
  });

  it("途中で書けなくなったら、そこまでを反映の直後へ戻してから断る", () => {
    const { disk, host } = make({ "scenario/a.lim": "A2", "scenario/b.lim": "B2" });
    const write = host.write;
    host.write = (p, text) => {
      if (p === "scenario/a.lim" && text === "A1") throw new Error("書けない");
      write(p, text);
    };
    expect(() => applyAdoptUndo(entry([{ path: "scenario/a.lim", before: "A1", after: "A2" }, { path: "scenario/b.lim", before: "B1", after: "B2" }]), host)).toThrowError(expect.objectContaining({ status: 409 }));
    expect(Object.fromEntries(disk)).toEqual({ "scenario/a.lim": "A2", "scenario/b.lim": "B2" });
  });
});

describe("反映して、元に戻す（記録の取りまとめと偽のエージェント）", () => {
  let base: string;
  let dir: string;
  let ws: StudioWorkspace;
  let data: DataStore;
  let agents: AgentsApi;
  const saved = process.env.LIMINALIA_AGENT_STORE;

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), "liminalia-adopt-"));
    dir = join(base, "game");
    cpSync(TEMPLATE, dir, { recursive: true });
    process.env.LIMINALIA_AGENT_STORE = join(base, "store");
    const project = loadProject(dir);
    ws = await StudioWorkspace.open(project);
    data = new DataStore(ws.project);
    agents = agentsApi(project, async () => ws, () => undefined);
    await agents.ready();
  });
  afterEach(async () => {
    await agents.close();
    if (saved === undefined) delete process.env.LIMINALIA_AGENT_STORE;
    else process.env.LIMINALIA_AGENT_STORE = saved;
    rmSync(base, { recursive: true, force: true });
  });

  const read = (path: string) => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : null);
  const m = () => agents.manager();
  async function ready(id: string): Promise<TaskRecord> {
    const end = Date.now() + 30_000;
    for (;;) {
      const t = m().get(id)!;
      if (t.status === "ready" || t.status === "failed") return t;
      if (Date.now() > end) throw new Error(`待ちきれません: ${t.status}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  /** モックエージェントを実行して確認待ち状態のタスクを 1 件作成する。 */
  async function task(prompt: string): Promise<TaskRecord> {
    const [t] = m().start({ prompt, agents: [DEF] });
    const done = await ready(t!.id);
    expect(done.status).toBe("ready");
    return done;
  }
  const adopt = (id: string, paths?: string[], picks?: Record<string, number[]>) => adoptWithUndo(agents, id, { record: true }, () => m().adopt(id, paths, picks));
  const undoFiles = () => (existsSync(join(dir, ADOPT_UNDO_DIR)) ? readdirSync(join(dir, ADOPT_UNDO_DIR)) : []);

  it("シナリオ、cast.json、足したシナリオを反映して、元に戻すと、反映の直前の中身へ戻り、依頼は確認待ちへ戻る。控えは .liminalia の中で、戻したら消える", async () => {
    const t = await task("足す: AI が足した台詞。");
    const before = { start: read("scenario/start.lim")!, cast: read("cast.json")! };
    // 作業コピー側に `cast.json` の変更と新規シナリオ追加を書き込み、エージェント変更を再現する
    writeFileSync(join(t.workcopy!.path, "cast.json"), `${before.cast}\n`);
    writeFileSync(join(t.workcopy!.path, "scenario", "extra.lim"), "# extra\n　足したシナリオ。\n");
    await m().recheck(t.id);
    const done = adopt(t.id);
    expect(done.result.status).toBe("adopted");
    expect(done.undo).toBeTruthy();
    expect(read("scenario/start.lim")).toContain("AI が足した台詞。");
    expect(read("cast.json")).toBe(`${before.cast}\n`);
    expect(read("scenario/extra.lim")).toContain("足したシナリオ");
    // プロジェクトの `.liminalia/adopt-undo` にスナップショットが 1 件作成されることを確認
    expect(undoFiles()).toEqual([`${t.id}.${done.undo}.json`]);
    const kept = agents.adoptUndo.list(t.id)[0]!;
    expect(kept.files.map((f) => f.path).sort()).toEqual(["cast.json", "scenario/extra.lim", "scenario/start.lim"]);
    expect(kept.files.find((f) => f.path === "scenario/start.lim")).toEqual({ path: "scenario/start.lim", before: before.start, after: read("scenario/start.lim") });
    expect(kept.files.find((f) => f.path === "scenario/extra.lim")!.before).toBeNull();
    expect(kept.before).toMatchObject({ status: "ready", taken: null, children: [] });

    const stats = await m().storage();
    expect(await m().storage("clean")).toMatchObject({ cleaned: 1, compact: 1, bytes: expect.any(Number) });
    expect((await m().storage()).bytes).toBeLessThan(stats.bytes);
    await agents.close();
    agents = agentsApi(ws.project, async () => ws, () => undefined);
    await agents.ready();
    const back = undoAdopt(agents, ws, data, t.id, done.undo);
    expect(back.files.sort()).toEqual(["cast.json", "scenario/extra.lim", "scenario/start.lim"]);
    expect(read("scenario/start.lim")).toBe(before.start);
    expect(read("cast.json")).toBe(before.cast);
    // ロールバックにより、反映で新規追加されていたシナリオはゴミ箱へ移動されることを確認
    expect(read("scenario/extra.lim")).toBeNull();
    // タスクが確認待ち（ready）に戻り、adopted 情報がクリアされて再反映可能になることを確認
    expect(back.task.status).toBe("ready");
    expect(back.task.adopted).toBeUndefined();
    expect(m().get(t.id)!.status).toBe("ready");
    expect(undoFiles()).toEqual([]);
    // 同一スナップショット ID で 2 回目のロールバックは 404 になることを確認
    expect(() => undoAdopt(agents, ws, data, t.id, done.undo)).toThrowError(expect.objectContaining({ status: 404 }));
    // ロールバック後に同じ提案をもう一度反映できることを確認
    expect(adopt(t.id).result.status).toBe("adopted");
    expect(read("scenario/start.lim")).toContain("AI が足した台詞。");
  });

  it("反映のあとで作者がファイルを編集していたら、黙って上書きせず、何も戻さずに断る（409）。控えは残る", async () => {
    const t = await task("足す: AI が足した台詞。");
    const before = read("cast.json")!;
    writeFileSync(join(t.workcopy!.path, "cast.json"), `${before}\n`);
    await m().recheck(t.id);
    const done = adopt(t.id);
    expect((await m().storage("auto")).cleaned).toBe(1);
    const adopted = read("scenario/start.lim")!;
    // 反映後にユーザーがシナリオを手動編集した場合
    writeFileSync(join(dir, "scenario", "start.lim"), `${adopted}\n　作者が足した行。\n`);
    expect(() => undoAdopt(agents, ws, data, t.id, done.undo)).toThrowError(expect.objectContaining({ status: 409, message: expect.stringContaining("scenario/start.lim") }));
    // 1 ファイルでも競合があれば `cast.json` を含む全ファイルがロールバックされないことを確認
    expect(read("scenario/start.lim")).toBe(`${adopted}\n　作者が足した行。\n`);
    expect(read("cast.json")).toBe(`${before}\n`);
    expect(m().get(t.id)!.status).toBe("adopted");
    expect(undoFiles()).toHaveLength(1);
    // 手動編集を取り消して反映直後の内容に戻せばロールバックが成功することを確認
    writeFileSync(join(dir, "scenario", "start.lim"), adopted);
    expect(undoAdopt(agents, ws, data, t.id, done.undo).task.status).toBe("ready");
    expect(read("cast.json")).toBe(before);
  });

  it("一部を反映してから残りを反映したら、新しい順にだけ戻せる。残りの反映を戻すと、一部を反映した状態へ戻る", async () => {
    // 離れた 2 箇所を変更する（2 ハンクに分かれる）提案を作成
    const t = await task("足す: 終わりに足した台詞。");
    const path = "scenario/start.lim";
    const base0 = read(path)!;
    const lines = readFileSync(join(t.workcopy!.path, path), "utf8").split("\n");
    lines.splice(2, 0, "　はじめに足した行。");
    writeFileSync(join(t.workcopy!.path, path), lines.join("\n"));
    await m().recheck(t.id);
    // 1 つ目のハンクのみを部分反映する
    const first = adopt(t.id, [path], { [path]: [0] });
    expect(first.result.status).toBe("ready");
    expect(first.result.adopted!.partial).toEqual([path]);
    const partial = read(path)!;
    expect(partial).toContain("はじめに足した行。");
    expect(partial).not.toContain("終わりに足した台詞。");
    const taken = readFileSync(join(t.workcopy!.path, ".liminalia-task", "taken.json"), "utf8");
    // 残りのハンクを反映して全体反映完了にする
    expect((await m().storage("clean")).cleaned).toBe(0);
    const second = adopt(t.id);
    expect((await m().storage("clean")).cleaned).toBe(1);
    expect(second.result.status).toBe("adopted");
    expect(read(path)).toContain("終わりに足した台詞。");
    // 最新でない古いスナップショットを先にロールバックしようとすると 409 で拒否されることを確認
    expect(() => undoAdopt(agents, ws, data, t.id, first.undo)).toThrowError(expect.objectContaining({ status: 409, message: "あとの反映を先に元に戻してください" }));
    // 最新の 2 回目の反映を戻すと、1 回目の部分反映直後の状態（ready + partial 記録）へ正確に戻ることを確認
    const back = undoAdopt(agents, ws, data, t.id, second.undo);
    expect(read(path)).toBe(partial);
    expect(back.task.status).toBe("ready");
    expect(back.task.adopted!.partial).toEqual([path]);
    expect(readFileSync(join(t.workcopy!.path, ".liminalia-task", "taken.json"), "utf8")).toBe(taken);
    // 続けて 1 回目の部分反映もロールバックすると初期状態へ戻ることを確認
    const base = undoAdopt(agents, ws, data, t.id, first.undo);
    expect(read(path)).toBe(base0);
    expect(base.task.adopted).toBeUndefined();
    expect(existsSync(join(t.workcopy!.path, ".liminalia-task", "taken.json"))).toBe(false);
  });

  it("追加で依頼した、再チェックした、破棄した依頼の控えは消える（案の中身が変わるので、戻せない）。反映のあとで依頼が進んでいたら断る", async () => {
    const t = await task("足す: AI が足した台詞。");
    const done = adopt(t.id);
    // 追加依頼・再チェック・破棄・削除時に呼ばれる `forget` でスナップショットが消去されることを確認
    agents.adoptUndo.forget(t.id);
    expect(() => undoAdopt(agents, ws, data, t.id, done.undo)).toThrowError(expect.objectContaining({ status: 404 }));
    // タスク履歴自体を削除した際にも紐づくスナップショットが自動削除されることを確認
    const other = await task("足す: 二つ目の依頼の台詞。");
    const kept = adopt(other.id);
    expect(undoFiles()).toHaveLength(1);
    await m().remove(other.id);
    expect(undoFiles()).toEqual([]);
    expect(() => undoAdopt(agents, ws, data, other.id, kept.undo)).toThrowError(expect.objectContaining({ status: 404 }));
    // 反映後にタスクステータスが変化していた場合はロールバックを拒否することを確認
    const third = await task("足す: 三つ目の依頼の台詞。");
    const adopted = adopt(third.id);
    m().get(third.id)!.status = "ready";
    expect(() => undoAdopt(agents, ws, data, third.id, adopted.undo)).toThrowError(expect.objectContaining({ status: 409, message: "反映のあとで依頼が進んだので、元に戻せません" }));
    // 作業コピー破棄済みのタスクに対するロールバックを拒否することを確認
    m().get(third.id)!.status = "adopted";
    await m().discard(third.id);
    expect(() => undoAdopt(agents, ws, data, third.id, adopted.undo)).toThrowError(expect.objectContaining({ status: 409, message: "案を破棄したので、反映を元に戻せません" }));
    // 不正なタスク ID・Undo ID 形式は 400 で拒否されることを確認
    expect(() => undoAdopt(agents, ws, data, "../x", "u")).toThrowError(expect.objectContaining({ status: 400 }));
    expect(() => undoAdopt(agents, ws, data, t.id, undefined)).toThrowError(expect.objectContaining({ status: 400 }));
  });

  it("本文だけを反映した案は保護し、素材も反映した後は整理して両方を元に戻せる", async () => {
    const path = "backgrounds/cape_dawn.png";
    const original = read("scenario/start.lim");
    const t = await task("足す: 新しい台詞。\n素材: " + path);
    const script = adopt(t.id);
    expect(script.result.status).toBe("adopted");
    expect((await m().storage("clean")).cleaned).toBe(0);
    const c = assetContext(agents, ws, data, t.id);
    const image = adoptWithUndo(agents, t.id, { record: false, assets: (r) => adoptedAssets(c.root, c.assets, r) },
      () => adoptAssetChanges(c, { id: t.id, items: [{ path }], scenario: false }));
    expect(image.result.written).toEqual([path]);
    expect((await m().storage("clean")).cleaned).toBe(1);
    expect(undoAdopt(agents, ws, data, t.id, image.undo).assets).toEqual([path]);
    expect(undoAdopt(agents, ws, data, t.id, script.undo).task.status).toBe("ready");
    expect(read("scenario/start.lim")).toBe(original);
    expect(existsSync(join(t.workcopy!.path, "assets", path))).toBe(true);
    expect(existsSync(join(dir, "assets", path))).toBe(false);
    await m().ensureFull(t.id);
    expect(m().pair(t.id, "scenario/start.lim").theirs).toContain("新しい台詞。");
    expect(adopt(t.id).result.status).toBe("adopted");
  });

  it("素材の反映を元に戻す: 足した素材はごみ箱へ入れ、上書きした素材は元の素材へ戻す。反映のあとで素材が変わっていたら断る", async () => {
    // 作業コピーで新規素材 1 件の追加と既存素材 1 件の上書き変更を行うタスクを作成
    const t = await task("素材: backgrounds/cape_dawn.png\n素材: backgrounds/hill_dusk.webp");
    const original = readFileSync(join(dir, "assets", "backgrounds", "hill_dusk.webp"));
    const c = assetContext(agents, ws, data, t.id);
    const body = { id: t.id, items: [{ path: "backgrounds/cape_dawn.png" }, { path: "backgrounds/hill_dusk.webp", conflict: "overwrite" as const }], scenario: false };
    const run = () => adoptWithUndo(agents, t.id, { record: false, assets: (r) => adoptedAssets(c.root, c.assets, r) }, () => adoptAssetChanges(c, body));
    const done = run();
    expect(done.result.written.sort()).toEqual(["backgrounds/cape_dawn.png", "backgrounds/hill_dusk.webp"]);
    expect(existsSync(join(dir, "assets", "backgrounds", "cape_dawn.png"))).toBe(true);
    expect(readFileSync(join(dir, "assets", "backgrounds", "hill_dusk.webp")).equals(original)).toBe(false);
    const kept = agents.adoptUndo.list(t.id)[0]!;
    expect(kept.files).toEqual([]);
    expect(kept.before).toBeNull();
    expect(kept.assets.map((a) => [a.to, a.overwrote])).toEqual([["backgrounds/cape_dawn.png", false], ["backgrounds/hill_dusk.webp", true]]);

    const dawn = join(dir, "assets", "backgrounds", "cape_dawn.png");

    const back = undoAdopt(agents, ws, data, t.id, done.undo);
    expect(back.assets.sort()).toEqual(["backgrounds/cape_dawn.png", "backgrounds/hill_dusk.webp"]);
    // ロールバックにより追加素材はゴミ箱へ移り、上書き素材はゴミ箱から元素材へ復元されることを確認
    expect(existsSync(dawn)).toBe(false);
    expect(listTrash(ws).some((e) => e.items.some((i) => i.kind === "backgrounds" && i.path === "cape_dawn.png"))).toBe(true);
    expect(readFileSync(join(dir, "assets", "backgrounds", "hill_dusk.webp")).equals(original)).toBe(true);
    // 作業コピー側の反映済み記録もクリアされ、再反映可能になることを確認
    expect(readAdopted(t.workcopy!.path)).toEqual({});
    const again = run();
    expect(again.result.written.sort()).toEqual(["backgrounds/cape_dawn.png", "backgrounds/hill_dusk.webp"]);
    // 反映後にプロジェクト側の素材ファイルが変更（サイズまたは更新時刻不一致）されていた場合は何も戻さず 409 で拒否することを確認
    const adopted = readFileSync(join(dir, "assets", "backgrounds", "hill_dusk.webp"));
    writeFileSync(dawn, Buffer.concat([readFileSync(dawn), Buffer.from("作者が描き足した")]));
    expect(() => undoAdopt(agents, ws, data, t.id, again.undo)).toThrowError(expect.objectContaining({ status: 409, message: expect.stringContaining("backgrounds/cape_dawn.png") }));
    expect(readFileSync(join(dir, "assets", "backgrounds", "hill_dusk.webp")).equals(adopted)).toBe(true);
    expect(existsSync(dawn)).toBe(true);
  });
});
