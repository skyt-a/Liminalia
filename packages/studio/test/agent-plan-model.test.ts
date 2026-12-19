import { describe, expect, it } from "vitest";
import type { PlanJob, PlanPhase } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../src/protocol.ts";
import { jobViews, planChildren, planCounts, planParent, planOverlaps, scenesByFile, type SceneLine } from "../src/client/model/agent-plan.ts";
import { buildThreads, dotOf, sectionOf, statusOf, timeLabel } from "../src/client/model/agent-threads.ts";

/** 計画実行のクライアント表示モデル（親子レコードのスレッド集約・サブタスク範囲表示・ステータス集計）の単体テスト。 */

const at = "2026-11-29T10:00:00.000Z";
const rec = (id: string, more: Partial<AgentTaskView> = {}): AgentTaskView => ({ id, prompt: "第 2 稿に向けて、全シーンの表記をそろえる", group: id, agent: { id: "claude", name: "Claude Code", protocol: "acp" }, capabilities: null, status: "ready", workcopy: null, created: at, updated: at, events: [], changes: [], gate: null, ...more });
const job = (title: string, scenes: string[], more: Partial<PlanJob> = {}): PlanJob => ({ title, scope: { file: "start", scenes }, prompt: "直す", ...more });
const SCENES: SceneLine[] = [{ file: "start", label: "start", from: 13, to: 41 }, { file: "start", label: "help", from: 42, to: 60 }, { file: "start", label: "night", from: 61, to: 70 }, { file: "start", label: "ending", from: 91, to: 107 }];

/** 親レコード（G0）と同一スレッドのサブタスク群（G1）からスレッドモデルを構築するヘルパー。 */
function plan(phase: PlanPhase, jobs: PlanJob[], kids: Partial<AgentTaskView>[], parent: Partial<AgentTaskView> = {}): AgentTaskView[] {
  const p = rec("p", { group: "G0", plan: { phase, jobs, parallel: 3, ...(kids.length > 0 ? { group: "G1" } : {}) }, ...parent });
  const children = kids.map((k, i) => rec(`c${i}`, { group: "G1", thread: "G0", slot: i, created: "2026-11-29T10:05:00.000Z", target: { file: "start", line: 13 + i * 30, to: 41 + i * 30 }, ...k }));
  jobs.forEach((j, i) => {
    if (children[i]) j.task = children[i]!.id;
  });
  return [p, ...children];
}

describe("計画の依頼の組み立て", () => {
  it("親は最初の組、子は親の依頼の次の組に並ぶ。子は仕事の番号の順", () => {
    const tasks = plan("running", [job("a", ["start"]), job("b", ["help"]), job("c", ["night"])], [{ status: "running" }, { status: "ready" }]).reverse();
    const threads = buildThreads(tasks);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.turns.map((t) => t.id)).toEqual(["G0", "G1"]);
    const parent = planParent(threads[0]!)!;
    expect(parent.id).toBe("p");
    expect(planChildren(threads[0]!, parent).map((c) => c.id)).toEqual(["c0", "c1"]);
    // 通常の非計画タスクでは `planParent` が null を返すことを確認
    expect(planParent(buildThreads([rec("x")])[0]!)).toBeNull();
  });

  it("仕事の見せ方: 動いている、承認待ち、確認待ち、失敗、始められない、待っている。担当の範囲は、始めた仕事は子の対象、まだの仕事は台本のシーン", () => {
    const jobs = [job("a", ["start"]), job("b", ["help"]), job("c", ["night"]), job("d", ["ending"], { after: [0, 1] }), job("e", ["ending"], { after: [2] })];
    const tasks = plan("running", jobs, [{ status: "ready", changes: [{ path: "scenario/start.lim", kind: "modified", text: true, added: 9, removed: 7 }] }, { status: "waiting" }, { status: "failed" }]);
    const parent = tasks[0]!;
    const views = jobViews(parent, tasks.slice(1), SCENES);
    expect(views.map((v) => v.state)).toEqual(["ready", "approval", "failed", "waiting", "blocked"]);
    expect(views[0]!.delta).toEqual({ added: 9, removed: 7 });
    expect(views[1]!.delta).toBeNull();
    // 未完了の先行依存サブタスク番号が `waitingFor` に算出されることを確認
    expect(views[3]!.waitingFor).toEqual([1]);
    // 起動済みサブタスクは実タスクの行範囲、未着手サブタスクは計画シーンの行範囲が表示されることを確認
    expect(views[0]!.range).toEqual([13, 41]);
    expect(views[3]!.range).toEqual([91, 107]);
    expect(planCounts(views)).toEqual({ total: 5, done: 1, ready: 1, running: 1, waiting: 1, failed: 2 });
  });

  it("まだ始めていない仕事の範囲: 複数のシーンはひとまとめにする。ファイル全体と台本にないシーンは決められない", () => {
    const tasks = plan("review", [job("a", ["start", "help"]), job("b", []), job("c", ["gone"])], []);
    expect(jobViews(tasks[0]!, [], SCENES).map((v) => v.range)).toEqual([[13, 60], null, null]);
  });

  it("担当の重なりと、台本のシーンの選び", () => {
    expect(planOverlaps([job("a", ["start"]), job("b", ["help"]), job("c", ["start", "night"])])).toEqual([[0, 2]]);
    expect([...scenesByFile(SCENES)]).toEqual([["start", ["start", "help", "night", "ending"]]]);
  });
});

describe("計画の依頼の一覧の状態", () => {
  const status = (tasks: AgentTaskView[]) => statusOf(buildThreads(tasks)[0]!);

  it("分けている間は作業中、確認を待つ間と止まった計画は要対応、子が動いている間は子 N 件中 M 件が終わった作業中", () => {
    expect(status(plan("planning", [], [], { status: "running" }))).toEqual({ kind: "plan", phase: "planning", total: 0, done: 0 });
    const review = status(plan("review", [job("a", ["start"]), job("b", ["help"])], []));
    expect(review).toEqual({ kind: "plan", phase: "review", total: 2, done: 0 });
    expect([sectionOf(review), dotOf(review)]).toEqual(["attention", "ready"]);
    const running = status(plan("running", [job("a", ["start"]), job("b", ["help"]), job("c", ["night"])], [{ status: "ready" }, { status: "running" }]));
    expect(running).toEqual({ kind: "plan", phase: "running", total: 3, done: 1 });
    expect([sectionOf(running), dotOf(running)]).toEqual(["running", "running"]);
    expect(sectionOf(status(plan("paused", [job("a", ["start"])], [{ status: "ready" }])))).toBe("attention");
  });

  it("子が承認を待っていれば承認待ち。子がすべて終わったら、まとめた結果（親）の確認待ち、反映済み、失敗、止めた", () => {
    expect(status(plan("running", [job("a", ["start"])], [{ status: "waiting" }]))).toEqual({ kind: "waiting", cases: 1 });
    const changes = [{ path: "scenario/start.lim", kind: "modified" as const, text: true as const, added: 9, removed: 7 }];
    expect(status(plan("done", [job("a", ["start"])], [{ status: "ready" }], { status: "ready", changes }))).toEqual({ kind: "review", cases: 1, added: 9, removed: 7 });
    expect(status(plan("done", [job("a", ["start"])], [{ status: "adopted" }], { status: "adopted", changes }))).toEqual({ kind: "adopted" });
    expect(status(plan("done", [job("a", ["start"])], [{ status: "failed" }], { status: "failed" }))).toEqual({ kind: "failed" });
    expect(status(plan("stopped", [job("a", ["start"])], [{ status: "cancelled" }], { status: "cancelled" }))).toEqual({ kind: "cancelled" });
    expect(status(plan("failed", [], [], { status: "failed" }))).toEqual({ kind: "failed" });
  });

  it("計画の経過の時刻は、親の組から数える（子の組ではなく）", () => {
    const tasks = plan("running", [job("a", ["start"])], [{ status: "running" }]);
    const thread = buildThreads(tasks)[0]!;
    expect(timeLabel(thread, statusOf(thread), Date.parse(at) + 125_000)).toEqual({ kind: "elapsed", ms: 125_000 });
  });
});
