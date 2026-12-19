import { describe, expect, it } from "vitest";
import type { AgentTaskView } from "../src/protocol.ts";
import type { AgentAlert } from "../src/client/model/agent-alerts.ts";
import { alertKind, alertWanted } from "../src/client/model/agent-notify.ts";

/** Studio 設定の「通知」トグルで無効化された通知種別のフィルタリング単体テスト。 */
const task = (status: AgentTaskView["status"]): AgentTaskView => ({ id: status, status }) as AgentTaskView;
const approval: AgentAlert = { kind: "approval", task: task("waiting"), approval: "a1", title: "許可" };
const done = (...statuses: AgentTaskView["status"][]): AgentAlert => ({ kind: "done", group: "g", tasks: statuses.map(task) });

describe("知らせの種類", () => {
  it("承認、完了、失敗に分ける（終わった組は、案がどれも失敗なら失敗。一つでも確認できる案があれば完了）", () => {
    expect(alertKind(approval)).toBe("approval");
    expect(alertKind(done("ready"))).toBe("done");
    expect(alertKind(done("failed"))).toBe("failed");
    expect(alertKind(done("failed", "failed"))).toBe("failed");
    expect(alertKind(done("failed", "ready"))).toBe("done");
  });
});

describe("知らせるか", () => {
  it("何も切っていなければ、すべて知らせる", () => {
    for (const a of [approval, done("ready"), done("failed")]) expect(alertWanted(a, {})).toBe(true);
  });

  it("切った種類だけ知らせない", () => {
    expect(alertWanted(approval, { approval: false })).toBe(false);
    expect(alertWanted(done("ready"), { approval: false })).toBe(true);
    expect(alertWanted(done("ready"), { done: false })).toBe(false);
    expect(alertWanted(done("failed"), { done: false })).toBe(true);
    expect(alertWanted(done("failed"), { failed: false })).toBe(false);
  });
});
