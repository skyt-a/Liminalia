import { describe, expect, it } from "vitest";
import { FOLLOW_UP_PREFIX, followUpsOf, type AgentCapabilities, type ConsultInfo, type TaskRecord } from "@liminalia/editor/agent-types";
import { cleanThreadMeta } from "../src/model/ai-settings.ts";
import {
  applySettleMeta,
  approvalGroups,
  approvalInbox,
  buildThreads,
  createThreadIndex,
  caseLetter,
  characterThread,
  composerMode,
  currentCase,
  defaultCase,
  defaultThreadTitle,
  dotOf,
  effectiveSection,
  formatThreadCopy,
  inboxCount,
  interrupted,
  isFixedAsk,
  isManuallySettled,
  isPinned,
  isSettled,
  isUnread,
  matchThread,
  pendingApprovals,
  picksOf,
  pruneThreadMeta,
  sectionOf,
  sections,
  shownPath,
  statusOf,
  threadRules,
  threadTitle,
  timeLabel,
  turnCase,
  turnPrompt,
  type Thread,
} from "../src/client/model/agent-threads.ts";

/** AI タスク・相談一覧のスレッド構築・ステータス集計モデル（UI 非依存）の単体テスト。 */

const at = (d: number, h = 12, m = 0, s = 0) => new Date(2026, 10, d, h, m, s).toISOString();
const CAN: AgentCapabilities = { streaming: true, cancel: true, approvals: true, followUp: true, mcp: true, toolEvents: true };
let n = 0;
function task(over: Partial<TaskRecord> & { id?: string } = {}): TaskRecord {
  n++;
  return {
    id: `t${n}`,
    prompt: "台詞を足す",
    group: `g${n}`,
    agent: { id: "codex", name: "Codex", protocol: "codex" },
    capabilities: CAN,
    status: "ready",
    workcopy: { kind: "copy", path: "/w" },
    created: at(20, 10),
    updated: at(20, 10, 5),
    events: [],
    changes: [],
    gate: null,
    ...over,
  };
}
const change = (added: number, removed: number) => ({ path: "scenario/start.lim", kind: "modified" as const, text: true, added, removed });
const tool = (id: string) => ({ type: "tool" as const, id, title: "読む", status: "done" as const });
const consult = (over: Partial<TaskRecord> = {}, info: Partial<ConsultInfo> = {}): TaskRecord =>
  task({ stage: "consult", workcopy: null, capabilities: null, ...over, consult: { mode: "chat", source: { file: "start", from: 1, to: 2, expect: "" }, result: { kind: "text", text: "答え", lim: "", issues: [], warnings: [] }, ...info } as ConsultInfo });
const one = (tasks: TaskRecord[]): Thread => buildThreads(tasks)[0]!;
const NOW = new Date(2026, 10, 20, 14, 0, 0).getTime();

describe("依頼へのまとめ方", () => {
  it("同じ頼みの案は一つの組に、組の thread が同じなら一つの依頼に、前の版の記録は組が依頼になる", () => {
    const a = task({ group: "g1", slot: 1, created: at(20, 10, 0) });
    const b = task({ group: "g1", slot: 0, created: at(20, 10, 1) });
    const old = task({ group: "g2", created: at(20, 9) });
    const reply1 = consult({ group: "c1", created: at(20, 11) });
    const reply2 = consult({ group: "c2", thread: "c1", created: at(20, 11, 30) });
    const threads = buildThreads([a, b, old, reply1, reply2]);
    expect(threads.map((t) => t.id)).toEqual(["c1", "g1", "g2"]);
    expect(threads[1]!.turns.map((t) => t.id)).toEqual(["g1"]);
    // 同一ターン内の並列提案が依頼時のスロット順（`slot`）に並ぶことを確認
    expect(threads[1]!.turns[0]!.list.map((t) => t.slot)).toEqual([0, 1]);
    // スレッド内の各ターンが依頼時刻の古い順に並ぶことを確認
    expect(threads[0]!.turns.map((t) => t.id)).toEqual(["c1", "c2"]);
  });

  it("並びは最後に頼んだ組の時刻が新しい順。返事の断片で動きの時刻が進んでも入れ替わらない", () => {
    const x = task({ group: "x", created: at(20, 9), updated: at(20, 9, 1) });
    const y = task({ group: "y", created: at(20, 10), updated: at(20, 10, 1) });
    expect(buildThreads([x, y]).map((t) => t.id)).toEqual(["y", "x"]);
    x.updated = at(20, 13);
    expect(buildThreads([x, y]).map((t) => t.id)).toEqual(["y", "x"]);
    // フォローアップが追加されたスレッドは最新ターンの作成時刻で一覧上位へ浮上することを確認
    const follow = consult({ group: "z2", thread: "x", created: at(20, 12) });
    expect(buildThreads([x, y, follow]).map((t) => t.id)).toEqual(["x", "y"]);
  });

  it("片付けている最中の組は外す", () => {
    const a = task({ group: "g1" });
    const b = task({ group: "g2" });
    expect(buildThreads([a, b], new Set(["g1"])).map((t) => t.id)).toEqual(["g2"]);
    expect(buildThreads([a], new Set(["g1"]))).toEqual([]);
  });
});

describe("依頼の状態と区切り", () => {
  it("承認待ち、確認待ち、作業中、終わったものの順に決める", () => {
    expect(statusOf(one([task({ status: "waiting", group: "g" }), task({ status: "running", group: "g" })]))).toEqual({ kind: "waiting", cases: 2 });
    expect(statusOf(one([task({ status: "ready", changes: [change(14, 9)], group: "g" }), task({ status: "running", group: "g" })]))).toEqual({ kind: "review", cases: 1, added: 14, removed: 9 });
    expect(statusOf(one([task({ status: "running", events: [tool("a"), tool("b")] })]))).toEqual({ kind: "running", consult: false, tools: 2 });
    expect(statusOf(one([consult({ status: "running" })]))).toMatchObject({ kind: "running", consult: true });
    expect(statusOf(one([task({ status: "adopted", changes: [change(1, 0)] })]))).toEqual({ kind: "adopted" });
    // ファイル変更が 0 件の確認待ちタスクは「回答のみ（answered）」として分類されることを確認
    expect(statusOf(one([task({ status: "ready" })]))).toEqual({ kind: "answered", consult: false });
    expect(statusOf(one([consult()]))).toEqual({ kind: "answered", consult: true });
    expect(statusOf(one([task({ status: "failed" })]))).toEqual({ kind: "failed" });
    expect(statusOf(one([task({ status: "cancelled" })]))).toEqual({ kind: "cancelled" });
    expect(statusOf(one([task({ status: "discarded" })]))).toEqual({ kind: "discarded" });
  });

  it("状態は、いちばん新しい組で決める（古い組が確認待ちでも、続けて相談した先が動いていれば作業中）", () => {
    const old = consult({ group: "c1", created: at(20, 10) });
    const next = consult({ group: "c2", thread: "c1", status: "running", created: at(20, 11) });
    expect(statusOf(one([old, next])).kind).toBe("running");
  });

  it("目隠しの組の状態にも、エージェントの名前は入らない", () => {
    const blind = task({ blind: true, status: "running", agent: { id: "secret-agent", name: "Secret", protocol: "acp" } });
    expect(JSON.stringify(statusOf(one([blind])))).not.toMatch(/secret/i);
  });

  it("区切りは反映・破棄済みのみ既定で解決済み、それ以外は進行中（承認待ち先頭＋更新順）になり空の区切りは出さない", () => {
    const list = [
      task({ group: "a", status: "waiting", created: at(20, 5) }),
      task({ group: "b", status: "ready", changes: [change(1, 1)], created: at(20, 6) }),
      task({ group: "c", status: "running", created: at(20, 7) }),
      task({ group: "d", status: "adopted", created: at(20, 8) }),
      task({ group: "e", status: "failed", created: at(20, 9) }),
    ];
    const s = sections(buildThreads(list));
    expect(s.map((x) => [x.section, x.items.map((i) => i.thread.id)])).toEqual([
      ["active", ["a", "e", "c", "b"]],
      ["settled", ["d"]],
    ]);
    expect(sections(buildThreads([list[2]!])).map((x) => x.section)).toEqual(["active"]);
    expect(sectionOf({ kind: "answered", consult: true })).toBe("active");
    expect(sectionOf({ kind: "failed" })).toBe("active");
    expect(sectionOf({ kind: "adopted" })).toBe("settled");
    expect(sectionOf({ kind: "discarded" })).toBe("settled");
  });

  it("しるしの色", () => {
    expect(dotOf({ kind: "waiting", cases: 1 })).toBe("wait");
    expect(dotOf({ kind: "review", cases: 1, added: 0, removed: 0 })).toBe("ready");
    expect(dotOf({ kind: "running", consult: false, tools: 0 })).toBe("running");
    expect(dotOf({ kind: "adopted" })).toBe("ok");
    expect(dotOf({ kind: "answered", consult: true })).toBe("ok");
    expect(dotOf({ kind: "failed" })).toBe("fail");
    expect(dotOf({ kind: "cancelled" })).toBe("off");
    expect(dotOf({ kind: "discarded" })).toBe("off");
  });
});

describe("中止した、失敗したあとに変更の残った案", () => {
  it("確認待ちで、変更があり、止めたしるしか失敗の理由が残っている案。計画の親と、変更の無い案は含めない", () => {
    expect(interrupted(task({ changes: [change(1, 0)], stopped: true }))).toBe(true);
    expect(interrupted(task({ changes: [change(1, 0)], error: "エージェントが失敗しました" }))).toBe(true);
    expect(interrupted(task({ changes: [change(1, 0)] }))).toBe(false);
    // 変更ファイルがないままキャンセル・失敗したタスクは途中停止（interrupted）扱いしないことを確認
    expect(interrupted(task({ status: "cancelled" }))).toBe(false);
    expect(interrupted(task({ status: "failed", error: "x" }))).toBe(false);
    // 反映済みタスクおよび計画の親タスクは途中停止扱いしないことを確認
    expect(interrupted(task({ status: "adopted", changes: [change(1, 0)], stopped: true }))).toBe(false);
    expect(interrupted(task({ changes: [change(1, 0)], error: "x", plan: { phase: "done", jobs: [], parallel: 1, group: "g" } as unknown as NonNullable<TaskRecord["plan"]> }))).toBe(false);
  });
});

describe("一覧の右の時刻", () => {
  it("作業中と承認待ちは頼んでからの経過、確認待ちは案が終わるまでにかかった時間", () => {
    const running = one([task({ status: "running", created: at(20, 13, 58, 50) })]);
    expect(timeLabel(running, statusOf(running), NOW)).toEqual({ kind: "elapsed", ms: 70_000 });
    const waiting = one([task({ status: "waiting", created: at(20, 13, 57, 50) })]);
    expect(timeLabel(waiting, statusOf(waiting), NOW)).toEqual({ kind: "elapsed", ms: 130_000 });
    const review = one([task({ status: "ready", changes: [change(1, 0)], created: at(20, 13, 0), updated: at(20, 13, 4, 12) })]);
    expect(timeLabel(review, statusOf(review), NOW)).toEqual({ kind: "elapsed", ms: 252_000 });
  });

  it("終わったものは、今、きょうは時刻、昨日、一週間以内は曜日、それより前は月日", () => {
    const done = (updated: string) => {
      const t = one([task({ status: "adopted", created: updated, updated })]);
      return timeLabel(t, statusOf(t), NOW);
    };
    expect(done(at(20, 13, 59, 30))).toEqual({ kind: "now" });
    expect(done(at(20, 9, 5))).toEqual({ kind: "clock", hour: 9, minute: 5 });
    expect(done(at(19, 23, 59))).toEqual({ kind: "yesterday" });
    expect(done(at(17, 8))).toEqual({ kind: "weekday", day: new Date(2026, 10, 17).getDay() });
    expect(done(at(14, 8))).toEqual({ kind: "weekday", day: new Date(2026, 10, 14).getDay() });
    expect(done(at(13, 8))).toEqual({ kind: "date", month: 11, day: 13 });
  });
});

describe("題と検索", () => {
  const actions = { polish: "表現を磨く", scenery: "情景を追加" };
  const asking = (name: string) => `${name}に聞く`;
  it("キャラクターに聞くの題は、聞いた相手の名前（表示名。無ければキャラクター ID）。問いは題にしない", () => {
    const ask = consult({ prompt: "どうして天文台に？", group: "k1" }, { mode: "chat", message: "どうして天文台に？", character: { id: "sou", speakers: ["ソウ"], name: "ソウ" } });
    expect(threadTitle(one([ask]), actions, asking)).toBe("ソウに聞く");
    const bare = consult({ prompt: "好きな星は？", group: "k2" }, { mode: "chat", message: "好きな星は？", character: { id: "ソウ", speakers: ["ソウ"] } });
    expect(threadTitle(one([bare]), actions, asking)).toBe("ソウに聞く");
  });

  it("キャラクターに聞くの一覧の材料は、最後の問いの話の範囲、問いの数、最後の問いの状態", () => {
    const first = consult({ group: "k1", created: at(20, 10) }, { mode: "chat", message: "一", character: { id: "sou", speakers: ["ソウ"], name: "ソウ" } });
    const second = consult({ group: "k2", thread: "k1", created: at(20, 11), status: "running" }, { mode: "chat", message: "二", character: { id: "sou", speakers: ["ソウ"], name: "ソウ", until: { file: "start", line: 69 } } });
    expect(characterThread(one([first]))).toEqual({ id: "sou", until: null, questions: 1, state: "answered" });
    expect(characterThread(one([first, second]))).toEqual({ id: "sou", until: { file: "start", line: 69 }, questions: 2, state: "running" });
    expect(characterThread(one([first, { ...second, status: "failed" }]))?.state).toBe("failed");
    expect(characterThread(one([first, { ...second, status: "cancelled" }]))?.state).toBe("failed");
    // 通常の相談スレッドでは `characterThread` が null を返すことを確認
    expect(characterThread(one([consult({ group: "c9" })]))).toBeNull();
  });

  it("依頼の題は最初の頼み、相談の操作は画面の名前に添えた指示を足す", () => {
    expect(threadTitle(one([task({ prompt: "結びに台詞を足す" })]), actions, asking)).toBe("結びに台詞を足す");
    const op = consult({ prompt: "polish", group: "c1" }, { mode: "action", action: "polish", instruction: "短く" });
    expect(threadTitle(one([op]), actions, asking)).toBe("表現を磨く: 短く");
    const next = consult({ prompt: "どう思う？", group: "c2", thread: "c1", created: at(20, 11) }, { mode: "chat" });
    const thread = one([{ ...op, created: at(20, 10) }, next]);
    expect(threadTitle(thread, actions, asking)).toBe("表現を磨く: 短く");
    expect(turnPrompt(thread.turns[1]!, actions)).toBe("どう思う？");
  });

  it("題、対象のファイル、すべての頼みの文、エージェントの名前で探す。目隠しの間は名前で探さない", () => {
    const thread = one([task({ prompt: "結びに台詞を足す", target: { file: "start", label: "morning" }, agent: { id: "x", name: "Claude Code", protocol: "claude" } })]);
    const title = threadTitle(thread, actions, asking);
    expect(matchThread(thread, "", title, false)).toBe(true);
    expect(matchThread(thread, "  ", title, false)).toBe(true);
    expect(matchThread(thread, "台詞", title, false)).toBe(true);
    expect(matchThread(thread, "START", title, false)).toBe(true);
    expect(matchThread(thread, "claude", title, false)).toBe(true);
    expect(matchThread(thread, "claude", title, true)).toBe(false);
    expect(matchThread(thread, "ありません", title, false)).toBe(false);
  });

  it("場面の名前（# のあるなしどちらでも）、変えたファイル、失敗の理由でも探せる", () => {
    const thread = one([task({ prompt: "結びを直す", target: { file: "start", label: "morning" }, status: "failed", error: "時間切れになりました", changes: [{ ...change(1, 0), path: "scenario/epilogue.lim" }] })]);
    const title = threadTitle(thread, actions, asking);
    expect(matchThread(thread, "#morning", title, false)).toBe(true);
    expect(matchThread(thread, "morning", title, false)).toBe(true);
    expect(matchThread(thread, "epilogue", title, false)).toBe(true);
    expect(matchThread(thread, "時間切れ", title, false)).toBe(true);
    expect(matchThread(thread, "#evening", title, false)).toBe(false);
  });

  it("返事の文でも探せる（依頼の最後の返事、相談の答えと案、続けた相談の文）。古い返事の断片は探さない", () => {
    const run = task({
      prompt: "結びを直す",
      events: [
        { type: "message", text: "途中の断片です" },
        { type: "message", text: "二人が灯台の前で別れる結びにしました", done: true },
      ],
    });
    const runThread = one([run]);
    expect(matchThread(runThread, "灯台の前", threadTitle(runThread, actions, asking), false)).toBe(true);
    const ask = consult({ group: "c1" }, { mode: "chat", message: "ハルの口調はどう？", result: { kind: "lim", text: "短く言い切らせると硬くなります", lim: "ハル「行くぞ」", issues: [], warnings: [], review: null } });
    const askThread = one([ask]);
    const askTitle = threadTitle(askThread, actions, asking);
    expect(matchThread(askThread, "ハルの口調", askTitle, false)).toBe(true);
    expect(matchThread(askThread, "硬くなります", askTitle, false)).toBe(true);
    expect(matchThread(askThread, "行くぞ", askTitle, false)).toBe(true);
    expect(matchThread(askThread, "どこにもない言葉", askTitle, false)).toBe(false);
  });

  it("目隠しの間も、返事の文では探せる（誰の案かは、返事の文からは分からない）", () => {
    const thread = one([task({ group: "g", blind: true, slot: 0, events: [{ type: "message", text: "別れの結び", done: true }] })]);
    expect(matchThread(thread, "別れの結び", "題", true)).toBe(true);
  });
});

describe("選んだ案", () => {
  it("開いたときは、最後の組の承認待ち、確認待ち、作業中の順で選ぶ", () => {
    const run = task({ group: "g", status: "running", slot: 0 });
    const review = task({ group: "g", status: "ready", changes: [change(1, 0)], slot: 1 });
    const wait = task({ group: "g", status: "waiting", slot: 2 });
    expect(defaultCase(one([run, review, wait])).id).toBe(wait.id);
    expect(defaultCase(one([run, review])).id).toBe(review.id);
    expect(defaultCase(one([run, task({ group: "g", status: "adopted", slot: 1 })])).id).toBe(run.id);
    expect(defaultCase(one([task({ group: "g", status: "adopted", slot: 0 }), task({ group: "g", status: "failed", slot: 1 })])).slot).toBe(0);
  });

  it("選んだ案が片付けられていたら、既定の案に戻る", () => {
    const a = task({ group: "g", slot: 0 });
    const b = task({ group: "g", slot: 1, status: "waiting" });
    const thread = one([a, b]);
    expect(currentCase(thread, a.id).id).toBe(a.id);
    expect(currentCase(thread, "gone").id).toBe(b.id);
    expect(currentCase(thread, null).id).toBe(b.id);
  });

  it("古い組でも、選んだ案があればそれを、なければ組の既定の案を会話に出す", () => {
    const a = consult({ group: "c1", created: at(20, 10), status: "failed" });
    const b = consult({ group: "c1", created: at(20, 10, 1), status: "running" });
    const c = consult({ group: "c2", thread: "c1", created: at(20, 11) });
    const thread = one([a, b, c]);
    const [first, second] = thread.turns;
    expect(turnCase(first!, null).id).toBe(b.id);
    expect(turnCase(first!, a.id).id).toBe(a.id);
    // 別ターンの提案 ID が選択中でも、対象ターン内に該当がなければデフォルト提案が選ばれることを確認
    expect(turnCase(first!, c.id).id).toBe(b.id);
    expect(turnCase(second!, c.id).id).toBe(c.id);
  });

  it("案の記号は組の中の順", () => {
    expect([0, 1, 2].map(caseLetter)).toEqual(["A", "B", "C"]);
  });
});

describe("入力欄の働き", () => {
  it("依頼は、終わって作業コピーが残る案に、エージェントが申告したときだけ続けて頼める。ほかは、この依頼に新しい頼みを積む", async () => {
    expect(composerMode(task({ status: "ready", changes: [change(1, 0)] })).kind).toBe("follow-up");
    expect(composerMode(task({ status: "cancelled" })).kind).toBe("follow-up");
    expect(composerMode(task({ status: "ready", capabilities: { ...CAN, followUp: false } }))).toEqual({ kind: "new-turn" });
    expect(composerMode(task({ status: "ready", workcopy: null }))).toEqual({ kind: "new-turn" });
    expect(composerMode(task({ status: "ready", capabilities: null }))).toEqual({ kind: "new-turn" });
  });

  it("動いている間と承認待ちの間も、新しい頼みを積める（別の組として動く）", () => {
    for (const status of ["preparing", "running", "checking", "waiting"] as const) expect(composerMode(task({ status }))).toEqual({ kind: "new-turn" });
  });

  it("反映したもの、捨てたもの、失敗したものは、新しい頼みを積む", () => {
    for (const status of ["adopted", "discarded", "failed"] as const) expect(composerMode(task({ status }))).toEqual({ kind: "new-turn" });
  });

  it("相談は、いつも新しい頼み（質問も操作も、同じ依頼に積む）", () => {
    expect(composerMode(consult())).toEqual({ kind: "new-turn" });
    expect(composerMode(consult({ status: "failed" }))).toEqual({ kind: "new-turn" });
    expect(composerMode(consult({ status: "running" }))).toEqual({ kind: "new-turn" });
  });

  it("新しい頼みの初めの選びは、前の頼みのエージェントと設定（設定の数だけ）", () => {
    const a = task({ group: "g", agent: { id: "codex", name: "Codex", protocol: "codex", options: { model: "a" } } });
    const b = task({ group: "g", agent: { id: "codex", name: "Codex", protocol: "codex", options: { model: "b", effort: "high" } } });
    const c = task({ group: "g", agent: { id: "claude", name: "Claude", protocol: "claude" } });
    // 承認レベル未記録の旧タスク設定ではデフォルトの `approvals: "edits"` として引き継がれることを確認
    expect(picksOf(one([a, b, c]).turns[0]!)).toEqual({ codex: [{ model: "a", approvals: "edits" }, { model: "b", effort: "high", approvals: "edits" }], claude: [{ approvals: "edits" }] });
  });

  it("依頼の設定が承認の段階を持っていなければ、「編集は任せる」を選んだことにする（プロジェクトの初めの段階が変わっても、前の頼みと同じ段階で続く）", () => {
    const edits = task({ group: "g", agent: { id: "codex", name: "Codex", protocol: "codex", options: { model: "a" } } });
    const ask = task({ group: "g", agent: { id: "claude", name: "Claude", protocol: "claude", options: { approvals: "ask" } } });
    expect(picksOf(one([edits, ask]).turns[0]!)).toEqual({ codex: [{ model: "a", approvals: "edits" }], claude: [{ approvals: "ask" }] });
  });

  it("相談の設定は、承認の段階を持たない（依頼にしたとき、プロジェクトの初めの段階に従う）", () => {
    const c = consult({ agent: { id: "codex", name: "Codex", protocol: "codex", options: { model: "a" } } });
    expect(picksOf(one([c]).turns[0]!)).toEqual({ codex: [{ model: "a" }] });
  });
});

describe("続けて頼んだ分", () => {
  it("記録の出来事から、続けて頼んだ頼みの文を頼んだ順に取り出す（ほかの状態の文は拾わない）", () => {
    const t = task({
      events: [
        { type: "status", text: "作業コピーを作っています" },
        { type: "status", text: `${FOLLOW_UP_PREFIX}もう少し短く` },
        { type: "message", text: `${FOLLOW_UP_PREFIX}これは返事` },
        { type: "status", text: `${FOLLOW_UP_PREFIX}台詞を足して\n二行目` },
      ],
    });
    expect(followUpsOf(t)).toEqual(["もう少し短く", "台詞を足して\n二行目"]);
    expect(followUpsOf(task())).toEqual([]);
  });
});

describe("承認の受信箱", () => {
  const ask = (id: string, title = "素材の読み取り") => ({ type: "approval" as const, id, title, options: [{ id: "ok", name: "許可", kind: "allow_once" as const }] });
  const answered = (id: string) => ({ type: "approval-resolved" as const, id, choice: "ok" });

  it("答えを待っている求めだけを取り出す（答えたものは除く）", () => {
    const t = task({ status: "waiting", events: [ask("a1"), ask("a2"), answered("a1"), tool("x")] });
    expect(pendingApprovals(t).map((e) => e.id)).toEqual(["a2"]);
    expect(pendingApprovals(task({ events: [tool("x")] }))).toEqual([]);
  });

  // 承認応答済み判定がイベント順序に基づき、再接続後に同一 ID の承認が再送された場合も前回の応答で消されないことを確認
  it("答えたかは並びの位置で見る（つなぎ直して同じ id の求めが来ても、前の解決で消さない）", () => {
    // 前セッションの `a1` は応答済み、再接続後の新しい `a1` は未応答として残ることを確認
    const again = task({ status: "waiting", events: [ask("a1", "前"), answered("a1"), ask("a1", "後")] });
    expect(pendingApprovals(again).map((e) => e.title)).toEqual(["後"]);
    // 要求イベントより前に解決イベントがあるだけの不整合データでは未応答として扱うことを確認
    expect(pendingApprovals(task({ events: [answered("a3"), ask("a3")] })).map((e) => e.id)).toEqual(["a3"]);
    // 同一 ID の承認要求が連続した場合は最新の要求のみを残すことを確認
    expect(pendingApprovals(task({ events: [ask("a4", "古い"), ask("a4", "新しい")] })).map((e) => e.title)).toEqual(["新しい"]);
  });

  it("読み取りは同じ鍵でまとめ、ほか（外に出る読み取りを含む）は一つずつ並べる", () => {
    const read = (id: string, keys = ["workcopy"], level: "inside" | "outside" = "inside") => ({ ...ask(id), kind: "read" as const, keys, risk: { level, reasons: [] } });
    const cmd = { ...ask("c1", "lim check"), kind: "command" as const, keys: ["lim check"] };
    const groups = approvalGroups([read("r1"), cmd, read("r2"), read("r3", [], "outside"), read("r4", ["liminalia.check"])]);
    expect(groups.map((g) => g.map((a) => a.id))).toEqual([["r1", "r2"], ["c1"], ["r3"], ["r4"]]);
    expect(isFixedAsk(read("x", [], "outside"))).toBe(true);
  });

  it("依頼の規則を、同じ種類と鍵は一つにして集め、パスは作業コピーからの相対で出す", () => {
    const rule = (id: string, key: string) => ({ id, kind: "command" as const, key, label: key, action: "allow" as const, origin: "request" as const, created: "" });
    const a = task({ group: "g-r", approvalRules: [rule("r1", "lim check")] });
    const b = task({ group: "g-r2", thread: "g-r", approvalRules: [rule("r2", "lim check"), rule("r3", "lim test")] });
    const rules = threadRules(one([a, b]));
    expect(rules.map((r) => [r.task.id, r.rule.id])).toEqual([[a.id, "r1"], [b.id, "r3"]]);
    expect(shownPath("/w/assets/backgrounds/a.png", "/w")).toBe("assets/backgrounds/a.png");
    expect(shownPath("/private/w/assets/a.png", "/w")).toBe("assets/a.png");
    expect(shownPath("./scenario/start.lim", "/w")).toBe("scenario/start.lim");
    expect(shownPath("/etc/hosts", "/w")).toBe("/etc/hosts");
  });

  it("承認を待っている案を、頼んだのが古い順に、依頼をまたいで集める", () => {
    const late = task({ group: "g-late", status: "waiting", created: at(20, 11), events: [ask("l1")] });
    const early = task({ group: "g-early", status: "waiting", created: at(20, 9), events: [ask("e1"), ask("e2", "コマンドの実行")] });
    const caseB = task({ group: "g-early", slot: 1, status: "waiting", created: at(20, 9, 1), events: [ask("b1")] });
    const running = task({ group: "g-run", status: "running", created: at(20, 8), events: [ask("r1"), answered("r1")] });
    const ready = task({ group: "g-ready", status: "ready", events: [] });
    const entries = approvalInbox(buildThreads([late, early, caseB, running, ready]));
    expect(entries.map((e) => [e.thread.id, e.task.id, e.asks.length])).toEqual([
      ["g-early", early.id, 2],
      ["g-early", caseB.id, 1],
      ["g-late", late.id, 1],
    ]);
    // 承認インボックスがターン内の案順（案 A・案 B）に並び、総件数が集計されることを確認
    expect(entries.map((e) => e.index)).toEqual([0, 1, 0]);
    expect(inboxCount(entries)).toBe(4);
  });

  it("承認を待っている案が無ければ、空", () => {
    expect(approvalInbox(buildThreads([task({ status: "ready" })]))).toEqual([]);
    expect(inboxCount([])).toBe(0);
  });
});

describe("ストリーミング中の会話一覧", () => {
  it("変更した会話だけを再構築し、並べ替え、非表示、削除後も全件構築と一致する", () => {
    const index = createThreadIndex();
    const a = task({ group: "a", status: "running" });
    const b = task({ group: "b" });
    const old = index([a, b]);
    const updated = { ...a, updated: at(22), events: [tool("file")] };
    const next = index([updated, b]);
    expect(next).toEqual(buildThreads([updated, b]));
    expect(next.find((t) => t.id === "b")).toBe(old.find((t) => t.id === "b"));
    const hide = new Set(["a"]);
    expect(index([b, updated], hide)).toEqual(buildThreads([b, updated], hide));
    expect(index([updated])).toEqual(buildThreads([updated]));
    expect(index([])).toEqual([]);
  });
});

describe("スレッド整理メタデータ（Pin / Settle / Unread / Rename / Copy）", () => {
  it("Pin・Active（承認待ち先頭）・Settled の 3 棚へ正しく振り分けられる", () => {
    const tPin = task({ group: "pin", status: "adopted", created: at(20, 8), updated: at(20, 8, 5) });
    const tWait = task({ group: "wait", status: "waiting", created: at(20, 9), updated: at(20, 9, 5) });
    const tSet = task({ group: "set", status: "ready", changes: [change(3, 0)], created: at(20, 10), updated: at(20, 10, 5) });
    const tReopen = task({ group: "reopen", status: "adopted", created: at(20, 11), updated: at(20, 11, 5) });
    const tRun = task({ group: "run", status: "running", created: at(20, 12), updated: at(20, 12, 5) });
    const tConsult = consult({ group: "cns", created: at(20, 12, 30), updated: at(20, 12, 35) });
    const threads = buildThreads([tPin, tWait, tSet, tReopen, tRun, tConsult]);
    const meta = {
      pin: { pinned: true as const },
      set: { settledAt: at(20, 10, 10) },
      reopen: { reopened: true as const },
    };
    const grouped = sections(threads, meta);
    expect(grouped.map((g) => [g.section, g.items.map((x) => x.thread.id)])).toEqual([
      ["pinned", ["pin"]],
      ["active", ["wait", "cns", "run", "reopen"]],
      ["settled", ["set"]],
    ]);
  });

  it("Settle は新しい更新が入ると自動解除され、相談・失敗は明示 Settle まで進行中に残る", () => {
    const cns = one([consult({ group: "g-cns", updated: at(20, 10, 0) })]);
    const cnsSt = statusOf(cns);
    expect(isSettled(cns, cnsSt)).toBe(false);
    const settled = applySettleMeta(cns, cnsSt, true, { pinned: true }, Date.parse(at(20, 10, 5)));
    expect(settled.settledAt).toBe(at(20, 10, 5));
    expect(settled.pinned).toBeUndefined();
    expect(isManuallySettled(cns, cnsSt, settled)).toBe(true);
    expect(isSettled(cns, cnsSt, settled)).toBe(true);
    expect(effectiveSection(cns, cnsSt, settled)).toBe("settled");
    // 新しいターン・更新時刻が settledAt を超えると自動解除される
    const newer = one([consult({ group: "g-cns", updated: at(20, 10, 6) })]);
    expect(isManuallySettled(newer, statusOf(newer), settled)).toBe(false);
    expect(isSettled(newer, statusOf(newer), settled)).toBe(false);
    expect(effectiveSection(newer, statusOf(newer), settled)).toBe("active");
    // 失敗スレッドも既定は進行中に残り、明示 Settle で解決済みへ移せる
    const failed = one([task({ group: "g-fail", status: "failed", updated: at(20, 10, 30) })]);
    expect(effectiveSection(failed, statusOf(failed))).toBe("active");
    // 提案を反映（adopted）したスレッドは既定で解決済み、Unsettle すると reopened で進行中へ戻る
    const adopted = one([task({ group: "g-done", status: "adopted", updated: at(20, 11, 0) })]);
    const doneSt = statusOf(adopted);
    expect(isSettled(adopted, doneSt)).toBe(true);
    const reopened = applySettleMeta(adopted, doneSt, false, undefined, Date.parse(at(20, 11, 5)));
    expect(reopened.reopened).toBe(true);
    expect(isSettled(adopted, doneSt, reopened)).toBe(false);
    expect(effectiveSection(adopted, doneSt, reopened)).toBe("active");
    const resettled = applySettleMeta(adopted, doneSt, true, reopened, Date.parse(at(20, 11, 10)));
    expect(resettled.reopened).toBeUndefined();
    expect(resettled.settledAt).toBeUndefined();
    expect(isSettled(adopted, doneSt, resettled)).toBe(true);
  });

  it("Pin・Unread 判定と削除済みスレッドのメタデータ整理処理", () => {
    expect(isPinned({ pinned: true })).toBe(true);
    expect(isPinned({})).toBe(false);
    expect(isUnread({ unread: true })).toBe(true);
    expect(isUnread({})).toBe(false);
    const orig = { a: { pinned: true as const }, b: { unread: true as const } };
    expect(pruneThreadMeta(orig, () => true)).toBe(orig);
    expect(pruneThreadMeta(orig, (id) => id === "a")).toEqual({ a: { pinned: true } });
  });

  it("カスタムタイトルとコピー整形（title / prompt / reply / conversation / id）", () => {
    const t1 = consult({ group: "g-cp", prompt: "続きを書いて", created: at(20, 10) }, { mode: "chat", message: "続きを書いて", result: { kind: "text", text: "提案です", lim: "アカリ「おはよう」", issues: [], warnings: [], review: { automatic: false, changed: false } } });
    const t2 = task({ group: "g-cp2", thread: "g-cp", prompt: "もっと短く", created: at(20, 11), events: [{ type: "message", text: "短くしました" }] });
    const th = one([t1, t2]);
    const meta = { title: "冒頭シーンの調整" };
    expect(defaultThreadTitle(th, {}, (x) => `${x}に聞く`)).toBe("続きを書いて");
    expect(threadTitle(th, {}, (x) => `${x}に聞く`, meta)).toBe("冒頭シーンの調整");
    expect(formatThreadCopy(th, "title", {}, (x) => `${x}に聞く`, meta)).toBe("冒頭シーンの調整");
    expect(formatThreadCopy(th, "id", {}, (x) => `${x}に聞く`, meta)).toBe("g-cp");
    expect(formatThreadCopy(th, "prompt", {}, (x) => `${x}に聞く`, meta)).toBe("続きを書いて\n\nもっと短く");
    expect(formatThreadCopy(th, "reply", {}, (x) => `${x}に聞く`, meta)).toBe("短くしました");
    const md = formatThreadCopy(th, "conversation", {}, (x) => `${x}に聞く`, meta);
    expect(md).toContain("# 冒頭シーンの調整");
    expect(md).toContain("続きを書いて");
    expect(md).toContain("提案です");
    expect(md).toContain("短くしました");
  });

  it("cleanThreadMeta が不正値・旧フィールドを除外し排他制約を正規化する", () => {
    const cleaned = cleanThreadMeta({
      ok: { pinned: true, settledAt: at(20, 15), title: "  見出し  ", unread: true },
      set: { settledAt: at(20, 15), reopened: true },
      badDate: { settledAt: "bad" },
      legacy: { snoozedUntil: at(20, 15), archived: true },
      "invalid id!": { pinned: true },
      empty: {},
    });
    expect(cleaned).toEqual({
      ok: { pinned: true, unread: true, title: "見出し" },
      set: { settledAt: at(20, 15) },
    });
    expect(cleanThreadMeta({})).toBeUndefined();
  });
});
