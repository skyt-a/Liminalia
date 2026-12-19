import { describe, expect, it } from "vitest";
import { PLAN_JOBS_MAX } from "@liminalia/editor/agent-types";
import { blockedJobs, cleanJobs, clampParallel, nextJobs, overlappingJobs, parsePlanAnswer, planAnswerJson, sceneRanges, scopeRanges, scopesOverlap, type JobState } from "@liminalia/editor/plan";

/** 分割実行プランのロジック検証（UI 非依存の担当範囲・重複判定・実行順序・親エージェント応答のパース）。 */

const TEXT = ["前置き", "# start", "s1", "s2", "# help", "h1", "# night", "n1", "n2", "n3"].join("\n");
const known = (file: string) => (file === "start" ? ["start", "help", "night"] : null);

describe("担当", () => {
  it("シーンの範囲は、見出しの行から次の見出しの前まで。最初の見出しより前はどのシーンにも入れない", () => {
    expect(sceneRanges(TEXT)).toEqual([{ label: "start", from: 2, to: 4 }, { label: "help", from: 5, to: 6 }, { label: "night", from: 7, to: 10 }]);
    expect(sceneRanges("見出しなし")).toEqual([]);
  });

  it("担当の行の範囲: シーンごと（つながっていれば一つに）、ファイル全体は全行、無いシーンがあれば決められない", () => {
    expect(scopeRanges(TEXT, { file: "start", scenes: ["help", "night"] })).toEqual([[5, 10]]);
    expect(scopeRanges(TEXT, { file: "start", scenes: ["night", "start"] })).toEqual([[2, 4], [7, 10]]);
    expect(scopeRanges(TEXT, { file: "start" })).toEqual([[1, 10]]);
    expect(scopeRanges(TEXT, { file: "start", scenes: [] })).toEqual([[1, 10]]);
    expect(scopeRanges(TEXT, { file: "start", scenes: ["nothing"] })).toBeNull();
  });

  it("担当の重なり: 同じファイルで、同じシーンを持つか、どちらかがファイル全体", () => {
    expect(scopesOverlap({ file: "start", scenes: ["a"] }, { file: "start", scenes: ["b"] })).toBe(false);
    expect(scopesOverlap({ file: "start", scenes: ["a", "b"] }, { file: "start", scenes: ["b"] })).toBe(true);
    expect(scopesOverlap({ file: "start" }, { file: "start", scenes: ["b"] })).toBe(true);
    expect(scopesOverlap({ file: "start" }, { file: "epilogue" })).toBe(false);
    expect(overlappingJobs([{ scope: { file: "a", scenes: ["x"] } }, { scope: { file: "a", scenes: ["y"] } }, { scope: { file: "a", scenes: ["x"] } }])).toEqual([[0, 2]]);
  });
});

describe("動かす順", () => {
  const jobs = (after: number[][]) => after.map((a) => ({ after: a }));
  it("待っている仕事を、先の仕事が終わっていて、同時に動かす数に空きがあるだけ、番号の順に始める", () => {
    const st = (...s: JobState[]) => s;
    expect(nextJobs(jobs([[], [], [], [0, 1]]), st("waiting", "waiting", "waiting", "waiting"), 2)).toEqual([0, 1]);
    expect(nextJobs(jobs([[], [], [], [0, 1]]), st("running", "waiting", "waiting", "waiting"), 2)).toEqual([1]);
    expect(nextJobs(jobs([[], [], [], [0, 1]]), st("ready", "adopted", "running", "waiting"), 3)).toEqual([3]);
    // 依存する先行ジョブが実行中の間は後続ジョブを開始しない
    expect(nextJobs(jobs([[], [], [], [0, 1]]), st("ready", "running", "waiting", "waiting"), 4)).toEqual([2]);
    expect(nextJobs(jobs([[]]), st("running"), 1)).toEqual([]);
  });

  it("先の仕事が失敗したか止まったら、その仕事と、それに頼る仕事は始めない", () => {
    const j = jobs([[], [0], [1], []]);
    expect(blockedJobs(j, ["failed", "waiting", "waiting", "waiting"])).toEqual([1, 2]);
    expect(nextJobs(j, ["failed", "waiting", "waiting", "waiting"], 3)).toEqual([3]);
    expect(blockedJobs(j, ["cancelled", "waiting", "waiting", "waiting"])).toEqual([1, 2]);
    expect(blockedJobs(j, ["ready", "waiting", "waiting", "waiting"])).toEqual([]);
  });

  it("同時に動かす数は 1 から上限まで", () => {
    expect([0, 1, 3.9, 6, 7, Number.NaN, "3", undefined].map(clampParallel)).toEqual([1, 1, 3, 6, 6, 3, 3, 3]);
  });
});

describe("親の答えと一覧の整え", () => {
  const job = (more: Record<string, unknown> = {}) => ({ title: "名前", scope: { file: "start", scenes: ["help"] }, prompt: "直してください", ...more });

  it("答えの文から JSON を取り出す（囲みがあれば囲みの中、なければ最初の { から最後の } まで）。読めなければ null", () => {
    expect(planAnswerJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(planAnswerJson('分けました。\n{"a":2}\n以上です')).toEqual({ a: 2 });
    expect(planAnswerJson("JSON がありません")).toBeNull();
    expect(planAnswerJson("{壊れた")).toBeNull();
  });

  it("実在するファイルとシーンの仕事だけを残す。実在しないシーンは外し、一つも残らない仕事とファイルの無い仕事は捨てる", () => {
    const r = cleanJobs([job(), job({ scope: { file: "none", scenes: ["help"] } }), job({ scope: { file: "start", scenes: ["nothing"] } }), job({ scope: { file: "start", scenes: ["help", "nothing", "night"] } }), job({ scope: { file: "start" } })], known);
    expect(r.jobs.map((j) => j.scope)).toEqual([{ file: "start", scenes: ["help"] }, { file: "start", scenes: ["help", "night"] }, { file: "start" }]);
    expect(r.dropped).toBe(2);
  });

  it("長さと数を区切り、形の違う項目は捨てる。先の仕事の番号は、自分より前の実在の仕事だけで、捨てた仕事の分は付け直す", () => {
    const long = "あ".repeat(5000);
    const r = cleanJobs(
      [job({ title: long, prompt: long }), "文字", job({ scope: { file: "none" } }), job({ after: [0, 1, 2, 3, "x", -1, 0] }), job({ after: [3, 1] }), { title: "", scope: { file: "start" }, prompt: "x" }, job({ agent: { id: "claude", options: { approvals: "all", bad: 3 } } })],
      known,
    );
    expect(r.jobs).toHaveLength(4);
    expect(r.jobs[0]!.title.length).toBe(80);
    expect(r.jobs[0]!.prompt.length).toBe(2000);
    // 除外されたジョブへの依存は外し、残ったジョブのインデックスに振り直す（元の 3 番は 1 番になり、元の 4 番の依存先 3 は 1 に更新される）。自身以降を指す不正な番号も除外する
    expect(r.jobs.map((j) => j.after)).toEqual([undefined, [0], [1], undefined]);
    expect(r.jobs[3]!.agent).toEqual({ id: "claude", options: { approvals: "all" } });
    expect(cleanJobs(Array.from({ length: 30 }, () => job()), known).jobs).toHaveLength(PLAN_JOBS_MAX);
    expect(cleanJobs("文字", known)).toEqual({ jobs: [], dropped: 0 });
  });

  it("子の記録の id は、引き継ぐと言ったときだけ残す", () => {
    expect(cleanJobs([job({ task: "t1" })], known).jobs[0]!.task).toBeUndefined();
    expect(cleanJobs([job({ task: "t1" })], known, true).jobs[0]!.task).toBe("t1");
  });

  it("親の答え: 仕事が一つも残らない答えと、形の違う答えは読めない", () => {
    expect(parsePlanAnswer(`\`\`\`json\n${JSON.stringify({ jobs: [job()] })}\n\`\`\``, known)?.jobs).toHaveLength(1);
    expect(parsePlanAnswer(JSON.stringify({ jobs: [job({ scope: { file: "none" } })] }), known)).toBeNull();
    expect(parsePlanAnswer(JSON.stringify({ jobs: "no" }), known)).toBeNull();
    expect(parsePlanAnswer("計画はありません", known)).toBeNull();
  });
});
