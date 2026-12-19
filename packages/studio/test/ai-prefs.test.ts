import { describe, expect, it } from "vitest";
import type { StudioState } from "../src/protocol.ts";
import { APPROVAL_EDITS, prefsOf, startOptions, startPicks, withApprovalDefault } from "../src/client/model/ai-prefs.ts";

/** Studio 設定から新規依頼コンポーザーの初期状態（デフォルト選択エージェントとバリアント設定、初期承認レベル、通知オフ設定、参照資料）を導出するテスト。 */
describe("prefsOf", () => {
  it("何も決めていなければ空", () => {
    expect(prefsOf({} as StudioState)).toEqual({ agents: {}, notifyOff: {}, references: [] });
  });

  it("制作画面のデータから、エージェントの選び、承認の段階、知らせない種類を拾う", () => {
    const state = {
      aiAgents: { claude: { pick: true, options: { model: "opus" } }, codex: { options: { approvals: "ask" } } },
      aiApprovalDefault: "ask",
      aiNotify: { done: false },
      aiReferences: ["docs/a.md", "docs/b.md"],
      aiReferencesOff: ["docs/b.md"],
    } as StudioState;
    expect(prefsOf(state)).toEqual({
      agents: { claude: { pick: true, options: { model: "opus" } }, codex: { options: { approvals: "ask" } } },
      approval: "ask",
      notifyOff: { done: false },
      // オフ（送信対象外）に設定された参照資料は除外される
      references: ["docs/a.md"],
    });
  });
});

describe("startPicks", () => {
  const prefs = prefsOf({ aiAgents: { claude: { pick: true, options: { model: "opus" } }, codex: { pick: true }, gone: { pick: true }, aider: { options: { model: "x" } } } } as StudioState);
  const known = (id: string) => id !== "gone";

  it("最初から選ぶ印のあるエージェントを、設定つきで選ぶ", () => {
    expect(startPicks(prefs, known)).toEqual({ claude: [{ model: "opus" }], codex: [{}] });
  });

  it("別の設定を持つエージェントは、設定の数だけ選ぶ（最初の設定のあとに、別の設定が続く）", () => {
    const p = prefsOf({ aiAgents: { claude: { pick: true, options: { model: "opus" }, variants: [{ model: "sonnet" }, { effort: "high" }] }, codex: { pick: true, variants: [{ approvals: "ask" }] } } } as StudioState);
    expect(startPicks(p, known)).toEqual({ claude: [{ model: "opus" }, { model: "sonnet" }, { effort: "high" }], codex: [{}, { approvals: "ask" }] });
    // 未選択だったエージェントを新たに1つ選択した際は、先頭の基本オプションのみが適用される
    expect(startOptions(p, "claude")).toEqual({ model: "opus" });
  });

  it("入っていないエージェントは選ばない", () => {
    expect(Object.keys(startPicks(prefs, known))).not.toContain("gone");
  });

  it("印のあるものが無ければ空", () => {
    expect(startPicks(prefsOf({} as StudioState), known)).toEqual({});
  });
});

describe("startOptions", () => {
  it("新しく選んだエージェントの、初めの設定（決めていなければ空）", () => {
    const prefs = prefsOf({ aiAgents: { claude: { options: { model: "opus", effort: "high" } } } } as StudioState);
    expect(startOptions(prefs, "claude")).toEqual({ model: "opus", effort: "high" });
    expect(startOptions(prefs, "codex")).toEqual({});
  });

  it("返した値を直しても、元の設定は変わらない", () => {
    const prefs = prefsOf({ aiAgents: { claude: { options: { model: "opus" } } } } as StudioState);
    startOptions(prefs, "claude").model = "haiku";
    expect(startOptions(prefs, "claude")).toEqual({ model: "opus" });
  });
});

describe("withApprovalDefault", () => {
  it("承認の段階を決めていない設定には、プロジェクトの初めの段階を添える（名前だけのものも）", () => {
    expect(withApprovalDefault(["claude", { id: "codex", options: { model: "gpt" } }], "ask")).toEqual([
      { id: "claude", options: { approvals: "ask" } },
      { id: "codex", options: { model: "gpt", approvals: "ask" } },
    ]);
  });

  it("その設定が段階を決めていれば、そのまま", () => {
    expect(withApprovalDefault([{ id: "claude", options: { approvals: "all" } }], "ask")).toEqual([{ id: "claude", options: { approvals: "all" } }]);
  });

  it("プロジェクトの初めの段階が無ければ、何も足さない（名前だけのものも、そのまま）", () => {
    const list = ["claude", { id: "codex", options: { model: "gpt" } }];
    expect(withApprovalDefault(list, undefined)).toEqual(list);
  });

  it("「編集は任せる」をはっきり選んだ設定は、プロジェクトの初めの段階に従わず、エージェントには空（既定）で渡る", () => {
    expect(withApprovalDefault([{ id: "claude", options: { approvals: APPROVAL_EDITS, model: "opus" } }, { id: "codex", options: { approvals: APPROVAL_EDITS } }], "all")).toEqual([
      { id: "claude", options: { model: "opus" } },
      "codex",
    ]);
  });

  it("初めの段階を決めていなくても、「編集は任せる」の印はエージェントへ渡さない", () => {
    expect(withApprovalDefault([{ id: "claude", options: { approvals: APPROVAL_EDITS } }], undefined)).toEqual(["claude"]);
  });
});
