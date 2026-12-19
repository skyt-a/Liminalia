import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diffAssets, folderWriter, TaskManager, type AgentDefinition, type PlanAgent, type PlanJob, type TaskRecord, type TaskStatus } from "../src/index.ts";

/**
 * 分割実行（親エージェントによる計画作成とサブタスク振り分け）の一連のフローをモックエージェントで検証する。
 * 親の応答は引数で渡した JSON テキスト、サブタスクはモック ACP エージェント（「置換: A => B」で担当範囲の文字列を置換）で実行する。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const FIX = resolve(import.meta.dirname, "fixtures");
const node = process.execPath;

const fake = (id: string, script: string, extra: Partial<AgentDefinition> = {}): PlanAgent => ({ id, name: id, protocol: "acp", command: node, args: [join(FIX, script)], source: "local", ...extra });
const ACP = fake("acp", "fake-acp.mjs");
const BROKEN: PlanAgent = { id: "broken", name: "broken", protocol: "acp", command: "/nonexistent/liminalia-agent", args: [], source: "local" };
const DEFS = new Map<string, PlanAgent>([["acp", ACP], ["broken", BROKEN]]);
/** 毎回承認を求める設定のエージェント定義マップ（サブタスクが承認待ちで一時停止する）。 */
const ASKING = new Map<string, PlanAgent>([["acp", { ...ACP, options: { approvals: "ask" } }], ["broken", BROKEN]]);

const JOBS = (): PlanJob[] => [
  { title: "はじめの地の文", scope: { file: "start", scenes: ["start"] }, prompt: "置換: 古い天文台 => 古い天文台（直した）" },
  { title: "夜のシーン", scope: { file: "start", scenes: ["night"] }, prompt: "置換: 星の天井 => 星の天井（直した）" },
  { title: "外のシーン", scope: { file: "start", scenes: ["outside"] }, prompt: "置換: 夜の風が頬に冷たかった => 夜の風が頬に冷たかった（直した）" },
  { title: "結びの確認", scope: { file: "start", scenes: ["ending"] }, prompt: "置換: 約束です => 約束です（直した）", after: [0, 1] },
];
const asking = (jobs: PlanJob[]): PlanJob[] => jobs.map((j) => ({ ...j, agent: { id: "acp", options: { approvals: "ask" } } }));

let work: string;
let root: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-plan-"));
  root = join(work, "game");
  cpSync(TEMPLATE, root, { recursive: true });
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const startLim = () => readFileSync(join(root, "scenario", "start.lim"), "utf8");
const ok = { ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] };

function manager(gate: () => Promise<typeof ok> = async () => ok, checkPlan?: () => Promise<[]>) {
  const status = new Map<string, TaskStatus>();
  const peak = { active: 0 };
  const m = new TaskManager({
    root,
    title: "星を待つ丘",
    store: join(work, "store"),
    env: process.env,
    gate,
    ...(checkPlan ? { checkPlan } : {}),
    writer: folderWriter(root),
    changed: (t) => {
      // 同時に実行中となったサブタスクの最大並列数を記録する
      if (t.plan) return;
      status.set(t.id, t.status);
      peak.active = Math.max(peak.active, [...status.values()].filter((s) => s === "preparing" || s === "running" || s === "waiting" || s === "checking").length);
    },
  });
  return { m, peak };
}

async function until(m: TaskManager, id: string, ok: (t: TaskRecord) => boolean, ms = 30_000): Promise<TaskRecord> {
  const end = Date.now() + ms;
  for (;;) {
    const t = m.get(id)!;
    if (ok(t)) return t;
    if (Date.now() > end) throw new Error(`待ちきれません: ${t.status} ${t.plan?.phase ?? ""} ${t.error ?? ""}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

const kids = (m: TaskManager, parent: string) => m.list().filter((x) => x.id !== parent).sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));

/** 親エージェントが計画を作成し、レビュー待ち（review フェーズ）になるところまで進めるヘルパー。 */
async function planned(m: TaskManager, jobs: PlanJob[] = JOBS()): Promise<TaskRecord> {
  const t = m.plan({ prompt: "第 2 稿に向けて、全シーンの表記をそろえる", agent: ACP, planPrompt: "計画", ask: async () => `分けました。\n\`\`\`json\n${JSON.stringify({ jobs })}\n\`\`\``, defs: DEFS });
  return until(m, t.id, (x) => x.plan!.phase !== "planning");
}

describe("計画の親", () => {
  it("親が分けると確認を待ち、子は一つも始まらない（作業コピーも作らない）。作者の台本も書き換えない", async () => {
    const { m } = manager();
    const before = startLim();
    const t = await planned(m);
    expect(t.plan).toMatchObject({ phase: "review", parallel: 3 });
    expect(t.plan!.jobs.map((j) => j.title)).toEqual(["はじめの地の文", "夜のシーン", "外のシーン", "結びの確認"]);
    expect(t.status).toBe("ready");
    expect(t.workcopy).toBeNull();
    expect(m.list()).toHaveLength(1);
    expect(existsSync(join(work, "store", "work"))).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    expect(m.list()).toHaveLength(1);
    expect(startLim()).toBe(before);
    await m.closeAll();
  });

  it("親の答えが読めなければ、失敗として残す。止めると、止めたものとして残す", async () => {
    const { m } = manager();
    const bad = m.plan({ prompt: "x", agent: ACP, planPrompt: "計画", ask: async () => "分けられませんでした", defs: DEFS });
    const failed = await until(m, bad.id, (x) => x.plan!.phase === "failed");
    expect([failed.status, failed.error]).toEqual(["failed", "親のエージェントの答えから、子の仕事の一覧を読めませんでした"]);
    const slow = m.plan({ prompt: "y", agent: ACP, planPrompt: "計画", ask: (_p, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("止めた")))), defs: DEFS });
    await m.planStop(slow.id);
    const stopped = await until(m, slow.id, (x) => x.plan!.phase === "stopped");
    expect(stopped.status).toBe("cancelled");
    await m.closeAll();
  });

  it("始めるときに、担当の重なり、台本にないシーン、見つからないエージェントを断り、断ったときは子を始めない", async () => {
    const { m } = manager();
    const t = await planned(m);
    const jobs = JOBS();
    expect(() => m.planEdit(t.id, { jobs: [jobs[0], { ...jobs[1], scope: { file: "start", scenes: ["start", "night"] } }] })).not.toThrow();
    expect(() => m.planStart(t.id, DEFS)).toThrow(/担当が重なっています: 仕事 1 と 2/);
    expect(() => m.planEdit(t.id, { jobs: [{ ...jobs[0], scope: { file: "start", scenes: ["nothing"] } }] })).toThrow(/台本にない/);
    expect(() => m.planEdit(t.id, { jobs: [{ ...jobs[0], agent: { id: "ghost" } }] })).not.toThrow();
    expect(() => m.planStart(t.id, DEFS)).toThrow(/ghost/);
    expect(() => m.planEdit(t.id, { jobs: [] })).not.toThrow();
    expect(() => m.planStart(t.id, DEFS)).toThrow(/子の仕事がありません/);
    expect(m.list()).toHaveLength(1);
    expect(m.get(t.id)!.plan!.phase).toBe("review");
    // レビュー待ちの間はプロジェクトへの反映も追加依頼もできない
    expect(() => m.adopt(t.id)).toThrow(/子の仕事が終わってから/);
    await expect(m.followUp(t.id, "続けて")).rejects.toThrow(/続けて頼めません/);
    await m.closeAll();
  });
});

describe("子の動かし方", () => {
  it("同時に動かす数を守り、先の仕事を待ち、先の仕事の結果を重ねた台本から始める。終わると結果を一つの変更セットにまとめる", async () => {
    const { m, peak } = manager();
    const t = await planned(m);
    m.planEdit(t.id, { parallel: 2 });
    m.planStart(t.id, DEFS);
    const done = await until(m, t.id, (x) => x.plan!.phase === "done");
    expect(peak.active).toBe(2);
    // サブタスクのレコードは同一グループにまとまり、スレッド ID は親のグループ ID を引き継ぐ
    const list = kids(m, t.id);
    expect(list.map((k) => [k.slot, k.status])).toEqual([[0, "ready"], [1, "ready"], [2, "ready"], [3, "ready"]]);
    expect(new Set(list.map((k) => k.group))).toEqual(new Set([done.plan!.group]));
    expect(list.every((k) => k.thread === t.group)).toBe(true);
    expect(done.plan!.jobs.map((j) => j.task)).toEqual(list.map((k) => k.id));
    // サブタスクには担当範囲（対象シーンと担当外を変更しない指示）が渡される
    expect(list[1]!.target).toMatchObject({ file: "start", label: "night" });
    expect(list[1]!.prompt).toContain("担当: scenario/start.lim の #night");
    // 先行タスクに依存するサブタスクは、先行タスクの結果を反映したシナリオをベースに開始し、差分は自身の変更分のみ記録する
    const last = list[3]!;
    const lastText = readFileSync(join(last.workcopy!.path, "scenario", "start.lim"), "utf8");
    expect(lastText).toContain("古い天文台（直した）");
    expect(lastText).toContain("星の天井（直した）");
    expect(last.changes.map((c) => [c.path, c.added, c.removed])).toEqual([["scenario/start.lim", 1, 1]]);
    // マージ結果: 1つの作業コピーに4件すべての変更が統合される
    expect(done.status).toBe("ready");
    expect(done.plan!.merge).toEqual({ merged: [0, 1, 2, 3], conflicts: [], outside: [] });
    expect(done.changes.map((c) => [c.path, c.added, c.removed])).toEqual([["scenario/start.lim", 4, 4]]);
    expect(done.gate?.ok).toBe(true);
    const merged = readFileSync(join(done.workcopy!.path, "scenario", "start.lim"), "utf8");
    for (const s of ["古い天文台（直した）", "星の天井（直した）", "夜の風が頬に冷たかった（直した）", "約束です（直した）"]) expect(merged).toContain(s);
    // プロジェクト本体のシナリオは adopt するまで変更されない
    expect(startLim()).not.toContain("（直した）");
    // 親タスクを反映するとサブタスクもすべて adopted になる。ロールバック用に反映直前の状態をスナップショットとして取得しておく
    const before = m.adoptState(t.id);
    expect(before).toMatchObject({ status: "ready", taken: null });
    expect(before.children.map((c) => c.status)).toEqual(["ready", "ready", "ready", "ready"]);
    m.adopt(t.id);
    expect(startLim().match(/（直した）/g)).toHaveLength(4);
    expect(m.get(t.id)!.status).toBe("adopted");
    expect(kids(m, t.id).map((x) => x.status)).toEqual(["adopted", "adopted", "adopted", "adopted"]);
    // タスク状態を反映直前へ戻すと親子ともに ready（レビュー待ち）へ戻る（実ファイルの復元は Studio サーバー側が担当）
    const back = m.restoreAdopt(t.id, before);
    expect([back.status, back.adopted]).toEqual(["ready", undefined]);
    expect(kids(m, t.id).map((x) => x.status)).toEqual(["ready", "ready", "ready", "ready"]);
    await m.closeAll();
  });

  it("子の一つを通常の反映で先に入れたあとでも、まとめ直した結果は残りの子の変更になり、まとめて反映できる", async () => {
    const { m } = manager();
    const t = await planned(m);
    m.planStart(t.id, DEFS);
    const done = await until(m, t.id, (x) => x.plan!.phase === "done");
    // 1つ目のサブタスクだけを単体でプロジェクトへ反映する
    m.adopt(done.plan!.jobs[0]!.task!);
    expect(startLim().match(/（直した）/g)).toHaveLength(1);
    const again = await m.recheck(t.id);
    expect(again.plan!.merge!.merged).toEqual([0, 1, 2, 3]);
    // 1つ目の変更は既にプロジェクトのシナリオに入っているため、再チェック後の差分は残り3件分になる
    expect(again.changes.map((c) => [c.path, c.added, c.removed])).toEqual([["scenario/start.lim", 3, 3]]);
    m.adopt(t.id);
    expect(startLim().match(/（直した）/g)).toHaveLength(4);
    expect(m.get(t.id)!.status).toBe("adopted");
    await m.closeAll();
  });

  it("子が動いている間に作者が担当の外を変えても、その変更を残して子の結果をまとめる", async () => {
    const { m } = manager();
    const t = await planned(m);
    m.planEdit(t.id, { jobs: asking(JOBS()), parallel: 4 });
    m.planStart(t.id, ASKING);
    // 同一エージェントの同時実行上限により、計画の並列数が 4 でも先に承認待ちへ入るのは 2 件になる
    await until(m, t.id, () => kids(m, t.id).filter((x) => x.status === "waiting").length === 2);
    // ユーザーがどのサブタスクの担当範囲でもないファイル先頭のコメントを編集する
    writeFileSync(join(root, "scenario", "start.lim"), startLim().replace("// 星を待つ丘", "// 星を待つ丘（作者の追記）"));
    for (const k of kids(m, t.id)) for (const e of k.events) if (e.type === "approval") m.answer(k.id, e.id, e.options.find((o) => o.kind === "allow_once")!.id);
    // 実行枠が空いたら、残りのサブタスクの承認リクエストにも順次応答する
    const answered = new Set<string>();
    const done = await (async () => {
      for (;;) {
        const now = m.get(t.id)!;
        if (now.plan!.phase === "done") return now;
        for (const k of kids(m, t.id)) for (const e of k.events) if (e.type === "approval" && !answered.has(`${k.id}:${e.id}`)) {
          answered.add(`${k.id}:${e.id}`);
          m.answer(k.id, e.id, e.options.find((o) => o.kind === "allow_once")!.id);
        }
        await new Promise((r) => setTimeout(r, 30));
      }
    })();
    expect(done.plan!.merge!.merged).toEqual([0, 1, 2, 3]);
    const merged = readFileSync(join(done.workcopy!.path, "scenario", "start.lim"), "utf8");
    expect(merged).toContain("// 星を待つ丘（作者の追記）");
    expect(merged.match(/（直した）/g)).toHaveLength(4);
    // 反映すると、ユーザーによる追記とサブタスクの変更が両方とも残る
    m.adopt(t.id);
    const adopted = startLim();
    expect(adopted).toContain("// 星を待つ丘（作者の追記）");
    expect(adopted.match(/（直した）/g)).toHaveLength(4);
    await m.closeAll();
  });

  it("終わったあとに子へ続けて頼むと、動いている間は反映できず、終わるとまとめ直して新しい変更が入る", async () => {
    const { m } = manager();
    const t = await planned(m);
    m.planStart(t.id, DEFS);
    const done = await until(m, t.id, (x) => x.plan!.phase === "done");
    const child = done.plan!.jobs[1]!.task!;
    await m.followUp(child, "置換: 星の天井（直した） => 星の天井（もう一度直した）");
    expect(() => m.adopt(t.id)).toThrow(/動いているか、まとめ直しています/);
    // 再マージ中は統合済み作業コピーがいったんクリアされるため、再生成完了まで待機する
    const again = await until(m, t.id, (x) => !!x.workcopy && (x.plan!.merge?.merged.length ?? 0) === 4 && readFileSync(join(x.workcopy.path, "scenario", "start.lim"), "utf8").includes("もう一度直した"));
    expect(again.plan!.phase).toBe("done");
    // 再マージ完了前は古いマージ結果を反映できないため、完了後に反映する
    for (let i = 0; i < 100; i++) {
      try {
        m.adopt(t.id);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 30));
      }
    }
    expect(startLim()).toContain("星の天井（もう一度直した）");
    expect(startLim()).not.toContain("星の天井（直した）");
    await m.closeAll();
  });

  it("子を一つ捨てると、まとめ直して、その子の変更はまとめから外れる", async () => {
    const { m } = manager();
    const t = await planned(m);
    m.planStart(t.id, DEFS);
    const done = await until(m, t.id, (x) => x.plan!.phase === "done");
    await m.discard(done.plan!.jobs[2]!.task!);
    const again = await until(m, t.id, (x) => (x.plan!.merge?.merged.length ?? 0) === 3);
    expect(again.plan!.merge!.merged).toEqual([0, 1, 3]);
    expect(again.changes.map((c) => [c.path, c.added, c.removed])).toEqual([["scenario/start.lim", 3, 3]]);
    for (let i = 0; i < 100 && m.get(t.id)!.workcopy === null; i++) await new Promise((r) => setTimeout(r, 30));
    m.adopt(t.id);
    expect(startLim().match(/（直した）/g)).toHaveLength(3);
    expect(startLim()).not.toContain("夜の風が頬に冷たかった（直した）");
    await m.closeAll();
  });

  it("ぶつかってまとめに入らなかった子は、まとめて反映しても確認待ちのまま残る（子ごとに確認して反映する）", async () => {
    const { m } = manager();
    const jobs = JOBS().slice(0, 2);
    // 2つ目のサブタスクが担当範囲（夜のシーン）を越えて、1つ目のサブタスクと同じ行を変更するケース
    const t = await planned(m, [jobs[0]!, { ...jobs[1]!, prompt: "置換: 古い天文台 => 古い天文台（別の直し）" }]);
    m.planStart(t.id, DEFS);
    const done = await until(m, t.id, (x) => x.plan!.phase === "done");
    expect(done.plan!.merge!.merged).toEqual([0]);
    expect(done.plan!.merge!.conflicts).toEqual([{ path: "scenario/start.lim", job: 1 }]);
    m.adopt(t.id);
    expect(startLim()).toContain("古い天文台（直した）");
    expect(startLim()).not.toContain("別の直し");
    expect(kids(m, t.id).map((k) => k.status)).toEqual(["adopted", "ready"]);
    await m.closeAll();
  });

  it("動いている計画の親を捨てても、待っていた仕事は新しく始まらない", async () => {
    const { m } = manager();
    const t = await planned(m);
    m.planEdit(t.id, { parallel: 2, jobs: asking(JOBS()) });
    m.planStart(t.id, ASKING);
    await until(m, t.id, () => kids(m, t.id).filter((x) => x.status === "waiting").length === 2);
    await m.discard(t.id);
    await new Promise((r) => setTimeout(r, 400));
    expect(kids(m, t.id)).toHaveLength(2);
    expect(m.list().map((x) => x.status)).toEqual(Array(3).fill("discarded"));
    expect(m.get(t.id)!.plan!.phase).toBe("stopped");
    // 破棄（discard）する場合も同様に全サブタスクが停止・破棄される
    const u = await planned(m);
    m.planEdit(u.id, { parallel: 2, jobs: asking(JOBS()) });
    m.planStart(u.id, ASKING);
    await until(m, u.id, () => kids(m, u.id).filter((x) => x.status === "waiting").length === 2);
    await m.remove(u.id);
    await new Promise((r) => setTimeout(r, 400));
    expect(m.list().filter((x) => x.thread === u.group || x.id === u.id)).toEqual([]);
    await m.closeAll();
  });

  it("子が書いた素材は、まとめた作業コピーに写る（同じ素材は一つ）", async () => {
    const { m } = manager();
    const jobs = JOBS().slice(0, 3);
    const t = await planned(m, [
      { ...jobs[0]!, prompt: `${jobs[0]!.prompt}\n素材: backgrounds/cape_dawn.png` },
      { ...jobs[1]!, prompt: `${jobs[1]!.prompt}\n素材: sound/wind_soft.wav\n素材: backgrounds/cape_dawn.png` },
      jobs[2]!,
    ]);
    m.planStart(t.id, DEFS);
    const done = await until(m, t.id, (x) => x.plan!.phase === "done");
    expect(done.plan!.merge!.conflicts).toEqual([]);
    const changes = diffAssets({ path: done.workcopy!.path }, root).changes.map((c) => c.path).sort();
    expect(changes).toEqual(["backgrounds/cape_dawn.png", "sound/wind_soft.wav"]);
    await m.closeAll();
  });

  it("先の仕事が失敗したら、それに頼る仕事は始めない。ほかの子の結果はまとめる", async () => {
    const { m } = manager();
    const jobs = JOBS();
    const t = await planned(m, [{ ...jobs[0]!, agent: { id: "broken" } }, jobs[1]!, jobs[2]!, jobs[3]!]);
    m.planStart(t.id, DEFS);
    const done = await until(m, t.id, (x) => x.plan!.phase === "done");
    expect(done.plan!.jobs.map((j) => !!j.task)).toEqual([true, true, true, false]);
    expect(kids(m, t.id).map((k) => k.status)).toEqual(["failed", "ready", "ready"]);
    expect(done.plan!.merge!.merged).toEqual([1, 2]);
    expect(done.status).toBe("ready");
    expect(readFileSync(join(done.workcopy!.path, "scenario", "start.lim"), "utf8")).not.toContain("古い天文台（直した）");

    // 完了済みサブタスクの再実行はエラーにする
    await expect(m.planRetry(t.id, 1, DEFS)).rejects.toThrow(/失敗または中止したサブタスクだけ再実行できます/);

    // 失敗したサブタスク 0 のみを再実行すると、後続のサブタスク 3 も実行されて全 4 件がマージされる
    const fixedDefs = new Map<string, PlanAgent>([["acp", ACP], ["broken", fake("broken", "fake-acp.mjs")]]);
    await m.planRetry(t.id, 0, fixedDefs);
    const retried = await until(m, t.id, (x) => x.plan!.phase === "done" && x.plan!.merge?.merged.length === 4);
    expect(retried.plan!.merge!.merged).toEqual([0, 1, 2, 3]);
    const mergedLim = readFileSync(join(retried.workcopy!.path, "scenario", "start.lim"), "utf8");
    expect(mergedLim).toContain("古い天文台（直した）");
    expect(mergedLim).toContain("約束です（直した）");
    await m.closeAll();
  });

  it("全体を止めると、動いている子を止め、待っている仕事は始めない", async () => {
    const { m } = manager();
    const t = await planned(m);
    m.planEdit(t.id, { parallel: 2, jobs: asking(JOBS()) });
    m.planStart(t.id, ASKING);
    await until(m, t.id, () => kids(m, t.id).filter((x) => x.status === "waiting").length === 2);
    await m.planStop(t.id);
    await until(m, t.id, () => kids(m, t.id).every((x) => x.status !== "waiting" && x.status !== "running" && x.status !== "preparing"));
    const stopped = m.get(t.id)!;
    expect([stopped.plan!.phase, stopped.status]).toEqual(["stopped", "cancelled"]);
    // 待機中だった残り2件のサブタスクは起動されない
    expect(stopped.plan!.jobs.map((j) => !!j.task)).toEqual([true, true, false, false]);
    expect(kids(m, t.id)).toHaveLength(2);
    await m.closeAll();
  });

  it("動かし始めたあとは、まだ動かし始めていない仕事の追加と、同時に動かす数だけ直せる", async () => {
    const { m } = manager();
    const t = await planned(m);
    m.planEdit(t.id, { parallel: 1, jobs: asking(t.plan!.jobs) });
    m.planStart(t.id, ASKING);
    await until(m, t.id, () => kids(m, t.id).filter((x) => x.status === "waiting").length === 1);
    const started = m.get(t.id)!.plan!.jobs;
    expect(started[0]!.task).toBeTruthy();
    // 実行開始済みのサブタスクは変更・削除できないが、未実行のサブタスクは編集・追加できる
    expect(() => m.planEdit(t.id, { jobs: [{ ...started[0], title: "変えた" }, ...started.slice(1)] })).toThrow(/動かし始めた仕事は変えられません/);
    expect(() => m.planEdit(t.id, { jobs: started.slice(1) })).toThrow(/動かし始めた仕事は変えられません/);
    const added: PlanJob = { title: "ラジオのシーン", scope: { file: "start", scenes: ["radio"] }, prompt: "置換: 放送局 => 放送局（直した）" };
    m.planEdit(t.id, { jobs: [...started.slice(0, 3), { ...started[3]!, title: "結び（直した）" }, added], parallel: 2 });
    expect(m.get(t.id)!.plan).toMatchObject({ parallel: 2 });
    expect(m.get(t.id)!.plan!.jobs.map((j) => j.title)).toEqual(["はじめの地の文", "夜のシーン", "外のシーン", "結び（直した）", "ラジオのシーン"]);
    await m.planStop(t.id);
    await m.closeAll();
  });
});

describe("記録の読み直しと片付け", () => {
  it("確認を待つ計画は、立て直しても確認を待つまま。子が動いていた計画は、止まったものとして続きを動かせる。分けている途中だったものは失敗になる", async () => {
    const a = manager();
    const review = await planned(a.m);
    const running = await planned(a.m, asking(JOBS().slice(0, 2)));
    a.m.planStart(running.id, ASKING);
    await until(a.m, running.id, () => a.m.list().filter((x) => x.thread === running.group && x.status === "waiting").length === 2);
    // 計画作成途中の親タスクレコードをストレージに直接配置して再起動時の復元を検証する
    const planning = { ...structuredClone(review), id: "20260101000000-planning", group: "planning1", plan: { phase: "planning", jobs: [], parallel: 3 }, status: "running" };
    writeFileSync(join(work, "store", "tasks", `${planning.id}.json`), JSON.stringify(planning));
    const b = manager();
    expect(b.m.get(review.id)).toMatchObject({ status: "ready", plan: { phase: "review" } });
    expect(b.m.get(running.id)).toMatchObject({ status: "ready", plan: { phase: "paused" } });
    expect(b.m.get(planning.id)).toMatchObject({ status: "failed", plan: { phase: "failed" } });
    // 一時停止状態から実行を再開する
    b.m.planStart(running.id, DEFS);
    expect(b.m.get(running.id)!.plan!.phase).toMatch(/running|merging|done/);
    await a.m.closeAll();
    await b.m.closeAll();
  });

  it("形の合わない計画の記録は、計画の項目を外して普通の依頼として読む", () => {
    const rec = { id: "old", prompt: "古い依頼", group: "g1", agent: { id: "acp", name: "acp", protocol: "acp" }, capabilities: null, status: "ready", workcopy: null, created: "2026-01-01T00:00:00.000Z", updated: "2026-01-01T00:00:00.000Z", events: [], changes: [], gate: null };
    manager();
    writeFileSync(join(work, "store", "tasks", "bad.json"), JSON.stringify({ ...rec, id: "bad", plan: { phase: "weird", jobs: 3 } }));
    writeFileSync(join(work, "store", "tasks", "old.json"), JSON.stringify(rec));
    const again = manager().m;
    expect(again.get("bad")!.plan).toBeUndefined();
    expect(again.get("old")).toMatchObject({ status: "ready", prompt: "古い依頼" });
  });

  it("親を捨てると子も捨て、親を消すと、子の記録も作業コピーも、まとめの作業コピーも消える", async () => {
    const { m } = manager();
    const t = await planned(m);
    m.planStart(t.id, DEFS);
    await until(m, t.id, (x) => x.plan!.phase === "done");
    const dirs = m.list().map((x) => x.workcopy!.path);
    expect(dirs).toHaveLength(5);
    await m.discard(t.id);
    expect(m.list().map((x) => x.status)).toEqual(Array(5).fill("discarded"));
    expect(dirs.some((d) => existsSync(d))).toBe(false);
    await m.remove(t.id);
    expect(m.list()).toEqual([]);
    expect(readdirSync(join(work, "store", "tasks")).filter((f) => f.endsWith(".json"))).toEqual([]);
    await m.closeAll();
  });

  async function retryWhileClosing() {
    const { m } = manager();
    const failAgent: AgentDefinition = { id: "fail", name: "fail", protocol: "cli", command: process.execPath, args: ["-e", "process.exit(1)"], source: "local" };
    const defs = new Map<string, PlanAgent>([["acp", ACP], ["fail", failAgent]]);
    const jobs: PlanJob[] = [{ ...JOBS()[0]!, agent: { id: "fail" } }];
    const t = m.plan({ prompt: "計画", agent: ACP, planPrompt: "p", ask: async () => `\`\`\`json\n${JSON.stringify({ jobs })}\n\`\`\``, defs });
    await until(m, t.id, (x) => x.plan?.phase === "review");
    m.planStart(t.id, defs);
    await until(m, t.id, (x) => x.plan?.phase === "done");
    const failedChild = m.list().find((c) => c.group === t.plan!.group && !c.plan)!;
    // 旧子の closeSession で一時停止させるためダミーセッションを差し込む
    let releaseClose!: () => void;
    let enteredClose!: () => void;
    const closeEntered = new Promise<void>((r) => { enteredClose = r; });
    const sessions = (m as unknown as { sessions: Map<string, { close(): Promise<void> }> }).sessions;
    sessions.set(failedChild.id, {
      close: async () => {
        enteredClose();
        await new Promise<void>((r) => { releaseClose = r; });
      },
    });

    const retrying = m.planRetry(t.id, 0, defs);
    await closeEntered;
    return { m, t, failedChild, releaseClose, retrying };
  }

  it("再実行の準備中に停止しても、旧ジョブを失わず改めて再実行できる", async () => {
    const { m, t, failedChild, releaseClose, retrying } = await retryWhileClosing();
    await m.planStop(t.id);
    releaseClose();
    await retrying;
    expect(t.plan?.phase).toBe("stopped");
    expect(t.plan?.jobs[0]?.task).toBe(failedChild.id);
    expect(m.get(failedChild.id)).toBe(failedChild);
    expect(existsSync(failedChild.workcopy!.path)).toBe(true);
    const defs = new Map<string, PlanAgent>([["fail", fake("fail", "fake-acp.mjs")]]);
    await m.planRetry(t.id, 0, defs);
    await until(m, t.id, (x) => x.plan?.phase === "done");
    expect(t.status).toBe("ready");
    expect(t.plan?.jobs[0]?.task).not.toBe(failedChild.id);
    expect(m.get(failedChild.id)).toBeNull();
    await m.closeAll();
  });

  it("planRetry の旧セッション終了待機中に親を破棄した場合、親が running に復活しない", async () => {
    const { m, t, releaseClose, retrying } = await retryWhileClosing();
    await m.discard(t.id);
    releaseClose();
    await retrying;

    expect(m.get(t.id)?.status).toBe("discarded");
    expect(m.get(t.id)?.plan?.phase).not.toBe("running");
    await m.closeAll();
  });

  it("最終マージの gate 待機中に planStop した場合、マージ完了後も stopped / cancelled を維持する", async () => {
    let holdParentGate = false;
    let releaseGate!: () => void;
    let enteredGate!: () => void;
    const gateEntered = new Promise<void>((r) => { enteredGate = r; });
    const { m } = manager(async () => {
      if (holdParentGate) {
        holdParentGate = false;
        enteredGate();
        await new Promise<void>((r) => { releaseGate = r; });
      }
      return ok;
    });
    const t = await planned(m, [JOBS()[0]!]);
    m.planStart(t.id, DEFS);
    await until(m, t.id, (x) => x.plan?.phase === "done");

    holdParentGate = true;
    const rechecking = m.recheck(t.id).catch(() => undefined);
    await gateEntered;
    await m.planStop(t.id);
    expect(m.get(t.id)?.plan?.phase).toBe("stopped");
    expect(m.get(t.id)?.status).toBe("cancelled");
    releaseGate();
    await rechecking;

    expect(m.get(t.id)?.plan?.phase).toBe("stopped");
    expect(m.get(t.id)?.status).toBe("cancelled");
    await m.closeAll();
  });

  it("親タスクを adopted にした後に子タスクを破棄しても、親の status は adopted のまま変わらない", async () => {
    const { m } = manager();
    const t = await planned(m);
    m.planStart(t.id, DEFS);
    await until(m, t.id, (x) => x.plan!.phase === "done");
    m.adopt(t.id);
    expect(m.get(t.id)?.status).toBe("adopted");

    const child = m.list().find((c) => c.group === t.plan!.group && !c.plan)!;
    await m.discard(child.id);
    // 非同期再マージが走る場合は完了を待つ
    await new Promise((r) => setTimeout(r, 200));
    expect(m.get(t.id)?.status).toBe("adopted");
    await m.closeAll();
  });

  it("mergeSoon の例外経路でも planStop や discard の状態を上書きしない", async () => {
    let failCheckPlan = false;
    let rejectCheckPlan!: (e: Error) => void;
    let enteredCheckPlan!: () => void;
    const entered = new Promise<void>((r) => { enteredCheckPlan = r; });
    const { m } = manager(
      async () => ok,
      async () => {
        if (!failCheckPlan) return [];
        failCheckPlan = false;
        enteredCheckPlan();
        return new Promise<[]>((_, reject) => { rejectCheckPlan = reject; });
      },
    );
    const t = await planned(m, [JOBS()[0]!]);
    m.planStart(t.id, DEFS);
    await until(m, t.id, (x) => x.plan?.phase === "done");

    failCheckPlan = true;
    const rechecking = m.recheck(t.id).catch(() => undefined);
    await entered;
    await m.planStop(t.id);
    expect(m.get(t.id)?.plan?.phase).toBe("stopped");
    expect(m.get(t.id)?.status).toBe("cancelled");

    rejectCheckPlan(new Error("checkPlan failed"));
    await rechecking;

    expect(m.get(t.id)?.plan?.phase).toBe("stopped");
    expect(m.get(t.id)?.status).toBe("cancelled");
    expect(m.get(t.id)?.error).toBeUndefined();
    await m.closeAll();
  });
});
