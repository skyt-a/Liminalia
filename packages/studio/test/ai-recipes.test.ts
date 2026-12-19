import { describe, expect, it } from "vitest";
import { AI_RECIPES_MAX, type AiRecipe } from "../src/protocol.ts";
import { agentsOfPicks, approvalOfPicks, canAddRecipe, picksOfRecipe, recipeId, recipeName } from "../src/client/model/ai-recipes.ts";

/** 保存済み依頼テンプレート（AiRecipe）のモデル変換・バリデーションロジックの単体テスト。 */
const recipe = (over: Partial<AiRecipe> = {}): AiRecipe => ({ id: "r1", name: "口調", prompt: "そろえてください", kind: "task", target: "selection", ...over });

describe("保存した依頼", () => {
  it("新しい id は、英数字で、取っているものと重ならない", () => {
    const a = recipeId([], 1_000_000, () => 0.5);
    expect(a).toMatch(/^[\w-]{1,64}$/);
    const b = recipeId([a], 1_000_000, () => 0.5);
    expect(b).not.toBe(a);
    expect(b).toMatch(/^[\w-]{1,64}$/);
  });

  it("名前の初めの案は、本文の最初の空でない行の頭から。長ければ省き、空なら代わりの名前", () => {
    expect(recipeName("\n  ユイカの口調をそろえる\n二行目", "新しい依頼")).toBe("ユイカの口調をそろえる");
    expect(recipeName("あ".repeat(40), "新しい依頼")).toBe(`${"あ".repeat(24)}…`);
    expect(recipeName("  \n ", "新しい依頼")).toBe("新しい依頼");
  });

  it("入力欄の選びと、保存した依頼のエージェントの並びは、行き来できる（同じエージェントの別の設定を残す）", () => {
    const picks = { claude: [{ model: "opus", effort: "" }, { model: "sonnet" }], codex: [{}] };
    const agents = agentsOfPicks(picks);
    expect(agents).toEqual([{ id: "claude", options: { model: "opus" } }, { id: "claude", options: { model: "sonnet" } }, { id: "codex" }]);
    expect(picksOfRecipe(recipe({ agents }))).toEqual({ claude: [{ model: "opus" }, { model: "sonnet" }], codex: [{}] });
  });

  it("エージェントが無ければ、選びは null（いま選んでいるものを使う）", () => {
    expect(picksOfRecipe(recipe())).toBeNull();
    expect(picksOfRecipe(recipe({ agents: [] }))).toBeNull();
  });

  it("承認の設定は、依頼のときだけ各設定に添え、設定に承認があればそちらを使う", () => {
    expect(picksOfRecipe(recipe({ approval: "ask", agents: [{ id: "claude" }] }))).toEqual({ claude: [{ approvals: "ask" }] });
    expect(picksOfRecipe(recipe({ approval: "ask", agents: [{ id: "claude", options: { approvals: "all" } }] }))).toEqual({ claude: [{ approvals: "all" }] });
    expect(picksOfRecipe(recipe({ kind: "consult", approval: "ask", agents: [{ id: "claude" }] }))).toEqual({ claude: [{}] });
  });

  it("承認の段階は、エージェントの設定ではなく、依頼の承認の設定に持つ（「編集は任せる」を選んだことは空で残る）", () => {
    expect(agentsOfPicks({ claude: [{ model: "opus", approvals: "ask" }] })).toEqual([{ id: "claude", options: { model: "opus" } }]);
    expect(approvalOfPicks({ claude: [{ approvals: "ask" }] })).toBe("ask");
    expect(approvalOfPicks({ claude: [{}], codex: [{ approvals: "all" }] })).toBe("all");
    expect(approvalOfPicks({ claude: [{ approvals: "edits" }] })).toBe("");
    expect(approvalOfPicks({ claude: [{ model: "opus" }] })).toBeUndefined();
  });

  it("承認の設定が空（編集は任せる）の依頼は、入力欄では「編集は任せる」を選んだことにする（プロジェクトの初めの段階に負けない）", () => {
    expect(picksOfRecipe(recipe({ approval: "", agents: [{ id: "claude" }] }))).toEqual({ claude: [{ approvals: "edits" }] });
  });

  it("上限に届くまで追加できる", () => {
    expect(canAddRecipe(AI_RECIPES_MAX - 1)).toBe(true);
    expect(canAddRecipe(AI_RECIPES_MAX)).toBe(false);
  });
});
