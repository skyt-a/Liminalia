import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import type { ApprovalRule } from "@liminalia/editor/agent-types";
import { AI_AGENT_PREFS_MAX, AI_AGENT_VARIANTS_MAX, AI_RECIPE_NAME_MAX, AI_RECIPE_PROMPT_MAX, AI_RECIPES_MAX, AI_RULES_MAX, STUDIO_SHARED_KEYS, type AiRecipe } from "../src/protocol.ts";
import { cleanAgentPrefs, cleanNotify, cleanRecipes, cleanRules, consultSettings } from "../src/model/ai-settings.ts";
import { readStudioState, STUDIO_SHARED_FILE, STUDIO_STATE_FILE, writeStudioState } from "../src/server/studio-state.ts";

/**
 * AI 関連設定の保存先分離とサニタイズのテスト（docs/design/ai-mode.md 第12章）。
 * - チーム共有設定（.liminalia/shared.json）: 保存済み依頼レシピ、参照資料リスト（Git 経由で共有されるため型・長さを厳格に検証して読み込む）
 * - ローカル個人設定（.liminalia/studio.json）: プロジェクト指示の自動添付フラグ、参照資料の個別オフ設定、エージェント別承認ルールと初期選択、通知設定
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-ai-settings-"));
  cpSync(TEMPLATE, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const recipe = (over: Partial<AiRecipe> = {}): AiRecipe => ({ id: "r1", name: "口調をそろえる", prompt: "選んだ範囲の台詞をそろえてください。", kind: "task", target: "selection", ...over });
const rule = (over: Partial<ApprovalRule> = {}): ApprovalRule => ({ id: "u1", kind: "command", key: "lim check", label: "lim check", action: "allow", origin: "agent", agent: "claude", created: "2026-11-29T00:00:00.000Z", ...over });

describe("保存した依頼", () => {
  it("整った依頼はそのまま残し、種類と対象の既定を補う", () => {
    expect(cleanRecipes([recipe()])).toEqual([recipe()]);
    expect(cleanRecipes([{ id: "r2", name: "名前", prompt: "本文" }])).toEqual([{ id: "r2", name: "名前", prompt: "本文", kind: "task", target: "selection" }]);
    expect(cleanRecipes([recipe({ kind: "consult", target: "scene" })])).toEqual([recipe({ kind: "consult", target: "scene" })]);
  });

  it("並びでなければ undefined、空の並びは空のまま", () => {
    expect(cleanRecipes(undefined)).toBeUndefined();
    expect(cleanRecipes("x")).toBeUndefined();
    expect(cleanRecipes({})).toBeUndefined();
    expect(cleanRecipes([])).toEqual([]);
  });

  it("名前と本文が文字でない、空のものと、id の形が合わないもの、同じ id の二つ目は外す", () => {
    const list = cleanRecipes([recipe(), recipe({ id: "r1", name: "同じ id" }), recipe({ id: "a b" }), recipe({ id: "r3", name: "  " }), recipe({ id: "r4", prompt: "" }), { id: "r5", name: 3, prompt: "x" }, null, "x", recipe({ id: "r6", name: "  前後の空白  " })]);
    expect(list?.map((r) => r.id)).toEqual(["r1", "r6"]);
    expect(list?.[1]?.name).toBe("前後の空白");
  });

  it("長さと数を区切る", () => {
    const long = cleanRecipes([recipe({ name: "あ".repeat(AI_RECIPE_NAME_MAX + 5), prompt: "い".repeat(AI_RECIPE_PROMPT_MAX + 5) })]);
    expect(long?.[0]?.name).toHaveLength(AI_RECIPE_NAME_MAX);
    expect(long?.[0]?.prompt).toHaveLength(AI_RECIPE_PROMPT_MAX);
    const many = cleanRecipes(Array.from({ length: AI_RECIPES_MAX + 10 }, (_, i) => recipe({ id: `r${i}` })));
    expect(many).toHaveLength(AI_RECIPES_MAX);
  });

  it("種類と対象と承認が知らない値なら、既定にするか、外す", () => {
    const list = cleanRecipes([{ ...recipe(), kind: "x", target: "y", approval: "z" }, recipe({ id: "r2", approval: "all" }), recipe({ id: "r3", approval: "ask", kind: "consult" })]);
    expect(list?.[0]).toEqual({ id: "r1", name: "口調をそろえる", prompt: "選んだ範囲の台詞をそろえてください。", kind: "task", target: "selection" });
    expect(list?.[1]?.approval).toBe("all");
    // approval 設定は編集依頼（task）レシピの場合のみ保持し、相談レシピからは除去する
    expect(list?.[2]?.approval).toBeUndefined();
    // 空文字列（"" = ファイル編集のみ自動許可）は明示的な設定値としてそのまま保持する
    expect(cleanRecipes([recipe({ approval: "" })])?.[0]?.approval).toBe("");
  });

  it("エージェントは数を区切り、項目は名前も値も文字のものだけ残す", () => {
    const agents = [{ id: "claude", options: { model: "opus", effort: "", n: 3 } }, { id: "" }, { id: "codex" }, "x", { id: "claude", options: { model: "opus" } }, { id: "claude", options: { model: "sonnet" } }, ...Array.from({ length: 10 }, (_, i) => ({ id: `a${i}` }))];
    const list = cleanRecipes([{ ...recipe(), agents }]);
    expect(list?.[0]?.agents?.[0]).toEqual({ id: "claude", options: { model: "opus" } });
    // 同一エージェントでもオプションが異なれば別エントリとして残し、完全同一の設定の重複は除外したうえで件数上限で切り詰める
    expect(list?.[0]?.agents?.map((a) => `${a.id}:${a.options?.model ?? ""}`)).toEqual(["claude:opus", "codex:", "claude:sonnet", "a0:", "a1:", "a2:"]);
    // 空のエージェント配列は undefined に正規化する
    expect(cleanRecipes([recipe({ agents: [] })])?.[0]?.agents).toBeUndefined();
  });
});

describe("承認の規則（手元だけ）", () => {
  it("origin が agent の、形の合う規則だけを残す", () => {
    const list = cleanRules([rule(), rule({ id: "u2", origin: "request" }), rule({ id: "u3", origin: "default" }), rule({ id: "u4", kind: "x" as ApprovalRule["kind"] }), rule({ id: "u5", action: "x" as ApprovalRule["action"] }), rule({ id: "u6", agent: "" }), rule({ id: "bad id" }), rule({ id: "u7", key: "" }), null, "x"]);
    expect(list?.map((r) => r.id)).toEqual(["u1"]);
  });

  it("同じ id は一つにし、長さと数を区切る", () => {
    expect(cleanRules([rule(), rule({ label: "二つ目" })])).toHaveLength(1);
    const long = cleanRules([rule({ key: "あ".repeat(300), label: "い".repeat(300) })]);
    expect(long?.[0]?.key.length).toBeLessThanOrEqual(200);
    expect(long?.[0]?.label.length).toBeLessThanOrEqual(120);
    expect(cleanRules(Array.from({ length: AI_RULES_MAX + 5 }, (_, i) => rule({ id: `u${i}` })))).toHaveLength(AI_RULES_MAX);
  });

  it("並びでなければ undefined", () => {
    expect(cleanRules(undefined)).toBeUndefined();
    expect(cleanRules({})).toBeUndefined();
  });
});

describe("エージェントごとの初めの選びと、知らせ", () => {
  it("pick は真のときだけ、項目は文字の組だけを残し、何も決めていないエージェントは持たない", () => {
    expect(cleanAgentPrefs({ claude: { pick: true, options: { model: "opus", approvals: "ask" } }, codex: { pick: false }, gemini: {}, "": { pick: true }, x: 3 })).toEqual({ claude: { pick: true, options: { model: "opus", approvals: "ask" } } });
    // バリアント配列は非オブジェクト要素を除外して最大5件に制限する（空オブジェクトも既定設定1件として扱い、variants のみ持つエージェントも保持する）
    expect(cleanAgentPrefs({ claude: { pick: true, options: { model: "opus" }, variants: [{ model: "sonnet" }, {}, { effort: "high", x: 3 }, "x"] } })).toEqual({ claude: { pick: true, options: { model: "opus" }, variants: [{ model: "sonnet" }, {}, { effort: "high" }] } });
    expect(cleanAgentPrefs({ claude: { variants: [{ model: "sonnet" }] } })).toEqual({ claude: { variants: [{ model: "sonnet" }] } });
    expect(cleanAgentPrefs({ claude: { pick: true, variants: Array.from({ length: 9 }, (_, i) => ({ model: `m${i}` })) } })?.claude?.variants).toHaveLength(AI_AGENT_VARIANTS_MAX);
    expect(cleanAgentPrefs({ claude: { variants: [{}] } })).toEqual({ claude: { variants: [{}] } });
    expect(cleanAgentPrefs({ claude: { variants: [] } })).toBeUndefined();
    expect(cleanAgentPrefs({ a: { options: { model: "", effort: 3 } } })).toBeUndefined();
    expect(cleanAgentPrefs([])).toBeUndefined();
    const many = Object.fromEntries(Array.from({ length: AI_AGENT_PREFS_MAX + 5 }, (_, i) => [`a${i}`, { pick: true }]));
    expect(Object.keys(cleanAgentPrefs(many) ?? {})).toHaveLength(AI_AGENT_PREFS_MAX);
  });

  it("知らせは、切ったものだけを false で残す", () => {
    expect(cleanNotify({ approval: false, done: true, failed: false, x: false })).toEqual({ approval: false, failed: false });
    expect(cleanNotify({ approval: true })).toBeUndefined();
    expect(cleanNotify(null)).toBeUndefined();
  });
});

describe("置き場（共有と手元だけ）", () => {
  it("保存した依頼と渡さない資料は共有し、前置きの印、規則、初めの選び、知らせは手元だけにする", () => {
    expect(STUDIO_SHARED_KEYS).toEqual(expect.arrayContaining(["aiRecipes", "aiReferencesOff"]));
    for (const key of ["aiInstructionsInTasks", "aiApprovalRules", "aiAgents", "aiNotify", "aiApprovalDefault"]) expect(STUDIO_SHARED_KEYS as readonly string[]).not.toContain(key);
    const project = loadProject(dir);
    const shared = { aiReferences: ["docs/a.md", "docs/b.md"], aiReferencesOff: ["docs/b.md"], aiRecipes: [recipe()] };
    const personal = { aiInstructionsInTasks: true as const, aiApprovalRules: [rule()], aiAgents: { claude: { pick: true as const, options: { model: "opus" } } }, aiNotify: { done: false as const }, aiApprovalDefault: "ask" as const };
    writeStudioState(project, { ...shared, ...personal });
    expect(readJson(join(dir, STUDIO_SHARED_FILE))).toEqual(shared);
    expect(readJson(join(dir, STUDIO_STATE_FILE))).toEqual(personal);
    expect(readStudioState(project)).toEqual({ ...shared, ...personal });
  });

  it("既定のとき（切、空、何も決めていない）は何も書かない", () => {
    const project = loadProject(dir);
    writeStudioState(project, { aiInstructionsInTasks: false as unknown as true, aiApprovalRules: [], aiAgents: {}, aiNotify: {}, aiRecipes: [], aiApprovalDefault: "" as unknown as "ask" });
    expect(existsSync(join(dir, STUDIO_STATE_FILE)) ? readJson(join(dir, STUDIO_STATE_FILE)) : {}).toEqual({});
    expect(existsSync(join(dir, STUDIO_SHARED_FILE)) ? readJson(join(dir, STUDIO_SHARED_FILE)) : {}).toEqual({});
  });

  it("渡さない資料は、資料の一覧にないパスを読むときに外す", () => {
    const project = loadProject(dir);
    writeStudioState(project, { aiReferences: ["docs/a.md"], aiReferencesOff: ["docs/a.md", "docs/gone.md", "../x"] });
    expect(readStudioState(project).aiReferencesOff).toEqual(["docs/a.md"]);
    // 共有側の aiReferences 一覧が存在しない場合は、ローカルの aiReferencesOff も保持しない
    writeStudioState(project, { aiReferencesOff: ["docs/a.md"] });
    expect(readStudioState(project).aiReferencesOff).toBeUndefined();
  });

  it("書き直しても、互いのものを消さない", () => {
    const project = loadProject(dir);
    writeStudioState(project, { ai: { enabled: false }, aiConsult: { agent: "claude" }, aiInstructionsInTasks: true, aiRecipes: [recipe()] });
    expect(readStudioState(project)).toEqual({ ai: { enabled: false }, aiConsult: { agent: "claude" }, aiInstructionsInTasks: true, aiRecipes: [recipe()] });
    writeStudioState(project, { aiRecipes: [recipe()] });
    expect(readStudioState(project)).toEqual({ aiRecipes: [recipe()] });
  });
});

describe("相談に渡す設定", () => {
  it("プロジェクトの指示と、渡す正本の資料（渡さない印のついた資料は除く）", () => {
    expect(consultSettings({})).toEqual({ instructions: "", references: [] });
    expect(consultSettings({ aiInstructions: "台詞は短く。", aiReferences: ["docs/a.md", "docs/b.md"] })).toEqual({ instructions: "台詞は短く。", references: ["docs/a.md", "docs/b.md"] });
    expect(consultSettings({ aiReferences: ["docs/a.md", "docs/b.md"], aiReferencesOff: ["docs/a.md"] }).references).toEqual(["docs/b.md"]);
    expect(consultSettings({ aiReferences: ["docs/a.md"], aiReferencesOff: ["docs/a.md"] }).references).toEqual([]);
  });
});
