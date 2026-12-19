import { describe, expect, it } from "vitest";
import type { AgentTaskView } from "../src/protocol.ts";
import { agentWatch, approvalSummary } from "../src/client/model/agent-alerts.ts";
import { S } from "../src/client/strings.ts";

function task(id: string, status: AgentTaskView["status"], extra: Partial<AgentTaskView> = {}): AgentTaskView {
  return {
    id,
    prompt: "雨のシーンを直して",
    group: "g1",
    agent: { id: "a", name: "Alpha", protocol: "acp" },
    capabilities: null,
    status,
    workcopy: null,
    created: "2026-11-28T00:00:00Z",
    updated: "2026-11-28T00:00:00Z",
    events: [],
    changes: [],
    gate: null,
    ...extra,
  };
}

const approval = (id: string) => ({ type: "approval" as const, id, title: `ask ${id}`, options: [] });

describe("AI の仕事の知らせ", () => {
  it("同じ状態のあいだは何度届いても拾わない", () => {
    const w = agentWatch();
    expect(w.next(task("t1", "preparing"))).toEqual([]);
    expect(w.next(task("t1", "running"))).toEqual([]);
    expect(w.next(task("t1", "running"))).toEqual([]);
  });

  it("新しい承認を一度だけ拾い、答えると数えなくなる", () => {
    const w = agentWatch();
    w.next(task("t1", "running"));
    const asked = task("t1", "waiting", { events: [approval("p1")] });
    expect(w.next(asked).map((a) => a.kind)).toEqual(["approval"]);
    expect(w.next(asked)).toEqual([]);
    expect(w.waiting()).toBe(1);
    // 既に承認待ち状態のタスクで 2 件目の承認リクエストが追加された場合も通知を検出することを確認
    expect(w.next(task("t1", "waiting", { events: [approval("p1"), approval("p2")] })).map((a) => a.kind === "approval" && a.approval)).toEqual(["p2"]);
    w.next(task("t1", "running", { events: [approval("p1"), approval("p2"), { type: "approval-resolved", id: "p1", choice: "allow" }, { type: "approval-resolved", id: "p2", choice: "allow" }] }));
    expect(w.waiting()).toBe(0);
  });

  it("動いていた仕事が確認待ちか失敗になったら拾う（取り込み、捨てる、止めるは拾わない）", () => {
    const w = agentWatch();
    w.next(task("t1", "running"));
    expect(w.next(task("t1", "ready")).map((a) => a.kind)).toEqual(["done"]);
    expect(w.next(task("t1", "adopted"))).toEqual([]);
    w.next(task("t2", "running", { group: "g2" }));
    expect(w.next(task("t2", "failed", { group: "g2" })).map((a) => a.kind)).toEqual(["done"]);
    w.next(task("t3", "running", { group: "g3" }));
    expect(w.next(task("t3", "cancelled", { group: "g3" }))).toEqual([]);
  });

  it("並べた組は、どれも動いていなくなったときに一度にまとめる", () => {
    const w = agentWatch();
    w.next(task("a", "running", { slot: 0 }));
    w.next(task("b", "running", { slot: 1 }));
    expect(w.next(task("b", "ready", { slot: 1 }))).toEqual([]);
    const out = w.next(task("a", "failed", { slot: 0 }));
    expect(out).toHaveLength(1);
    expect(out[0]!.kind === "done" && out[0]!.tasks.map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("覚えた仕事（開いたときに読んだもの）は、終わっていても拾わない", () => {
    const w = agentWatch();
    w.seed([task("t1", "ready"), task("t2", "waiting", { events: [approval("p1")], group: "g2" })]);
    expect(w.next(task("t1", "ready"))).toEqual([]);
    expect(w.next(task("t2", "waiting", { events: [approval("p1")], group: "g2" }))).toEqual([]);
    expect(w.waiting()).toBe(1);
  });

  it("読み直しは、覚えている仕事を古い状態で書き換えない", () => {
    const w = agentWatch();
    w.next(task("t1", "running"));
    w.next(task("t1", "ready"));
    w.seed([task("t1", "running")]);
    expect(w.next(task("t1", "ready"))).toEqual([]);
  });

  it("続けて頼んで、また終わったら拾う", () => {
    const w = agentWatch();
    w.seed([task("t1", "ready")]);
    w.next(task("t1", "running"));
    expect(w.next(task("t1", "ready")).map((a) => a.kind)).toEqual(["done"]);
  });
});

// 承認リクエスト通知に付与される対象パスの要約表示テスト
describe("承認の知らせに添える中身", () => {
  const read = (id: string, path: string) => ({ type: "approval" as const, id, title: "読む", kind: "read" as const, paths: [path], options: [] });
  it("同じ種類の答えていない承認を数え、一件なら中身を一つ添える", () => {
    const t = task("t1", "waiting", { workcopy: { kind: "copy", path: "/w" }, events: [read("a1", "/w/assets/a.png"), read("a2", "/w/assets/b.png"), read("a3", "/w/assets/c.png"), { type: "approval", id: "c1", title: "動かす", kind: "command", command: "lim check --json", options: [] }] });
    const s = approvalSummary(t, "a3")!;
    expect(s).toEqual({ kind: "read", count: 3, subject: "assets/c.png" });
    expect(S.agents.approvalAlert(S.agents.approvalKinds[s.kind]!, s.count, s.subject)).toBe("素材の読み取り 3 件");
    const c = approvalSummary(t, "c1")!;
    expect(S.agents.approvalAlert(S.agents.approvalKinds[c.kind]!, c.count, c.subject)).toBe("コマンド実行 lim check --json");
    expect(approvalSummary(t, "none")).toBeNull();
  });
});

it("再接続時に既に削除された承認待ちと完了通知を持ち越さない", () => {
  const watch = agentWatch();
  watch.seed([task("a", "running"), task("b", "waiting", { events: [approval("p")] })]);
  expect(watch.waiting()).toBe(1);
  expect(watch.next(task("a", "ready"))).toEqual([]);
  watch.seed([], true);
  expect(watch.waiting()).toBe(0);
  expect(watch.next(task("b", "running"))).toEqual([]);
  expect(watch.next(task("b", "ready"))).toMatchObject([{ kind: "done", tasks: [{ id: "b" }] }]);
});
