import { describe, expect, it } from "vitest";
import { canConsult, CAP_ORDER, capsOf, listedAgents } from "../src/client/model/agent-caps.ts";

/** プロトコル種別ごとのデフォルト対応機能表示（設定画面「エージェント」カード用）の単体テスト。 */
describe("つなぎ方ごとの能力", () => {
  it("ACP、Codex、Claude Code は、承認、プロジェクトの MCP、ツールの記録を持ち、CLI は終わるのを待つだけ", () => {
    for (const p of ["acp", "codex", "claude"] as const) expect(CAP_ORDER.every((k) => capsOf(p)[k])).toBe(true);
    expect(capsOf("cli")).toEqual({ streaming: true, cancel: true, approvals: false, followUp: true, mcp: false, toolEvents: false });
  });

  it("相談に使えるのは、CLI 以外", () => {
    expect(canConsult("cli")).toBe(false);
    for (const p of ["acp", "codex", "claude"] as const) expect(canConsult(p)).toBe(true);
  });
});

describe("設定に札を出すエージェントの数", () => {
  const agents = [
    { id: "claude", found: "/bin/claude", source: "builtin" },
    { id: "qwen", found: null, source: "builtin" },
    { id: "zed", found: "/bin/zed", source: "local" },
    { id: "reg:a", found: null, source: "registry" },
    { id: "reg:b", found: null, source: "registry" },
  ];

  it("入っているもの、見つからないもの、最初から選ぶことにした Registry のものを数える（選んでいない Registry のものは数えない）", () => {
    expect(listedAgents(agents, {})).toBe(3);
    expect(listedAgents(agents, { "reg:a": { pick: true } })).toBe(4);
    expect(listedAgents([], {})).toBe(0);
  });
});
