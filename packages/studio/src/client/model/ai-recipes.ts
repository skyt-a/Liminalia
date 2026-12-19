import { AI_RECIPE_NAME_MAX, AI_RECIPES_MAX, type AiRecipe } from "../../protocol.ts";
import { APPROVAL_EDITS } from "./ai-prefs.ts";

/**
 * 保存済みプロンプト（「保存した依頼」`aiRecipes`）の ID 生成・初期名生成・エージェント選択状態の相互変換モデル（UI 非依存）。
 */

/** 既存 ID と重複しない新しいレシピ ID（英数字とハイフン・最大64文字）を生成する。 */
export function recipeId(taken: readonly string[], now = Date.now(), random: () => number = Math.random): string {
  for (let i = 0; i < 100; i++) {
    const id = `r${now.toString(36)}${Math.floor(random() * 36 ** 3).toString(36).padStart(3, "0")}${i > 0 ? i : ""}`;
    if (!taken.includes(id)) return id;
  }
  return `r${now.toString(36)}`;
}

/** プロンプト本文の最初の非空行からレシピ名の初期候補を切り出す（空の場合は `fallback` を返す）。 */
export function recipeName(prompt: string, fallback: string): string {
  const first = prompt.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";
  if (first === "") return fallback;
  const cut = Math.min(AI_RECIPE_NAME_MAX, 24);
  return first.length > cut ? `${first.slice(0, cut)}…` : first;
}

/** 入力欄のエージェント選択マップ（エージェント ID → オプション配列）を保存用の `AiRecipe["agents"]` 形式に変換する（承認レベルは別フィールドへ分離）。 */
export function agentsOfPicks(picks: Record<string, Record<string, string>[]>): NonNullable<AiRecipe["agents"]> {
  const out: NonNullable<AiRecipe["agents"]> = [];
  for (const [id, list] of Object.entries(picks)) {
    for (const values of list.length > 0 ? list : [{}]) {
      const options = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== "" && k !== "approvals"));
      out.push({ id, ...(Object.keys(options).length > 0 ? { options } : {}) });
    }
  }
  return out;
}

/** 入力欄のエージェント選択マップから保存用の承認レベルを取り出す（`APPROVAL_EDITS` や未設定は `undefined`）。 */
export function approvalOfPicks(picks: Record<string, Record<string, string>[]>): AiRecipe["approval"] | undefined {
  for (const list of Object.values(picks)) {
    for (const values of list) {
      const a = values.approvals;
      if (a === "ask" || a === "all") return a;
      if (a === APPROVAL_EDITS) return "";
    }
  }
  return undefined;
}

/** 保存済みレシピのエージェント定義を入力欄の選択マップ形式に復元する（依頼モードかつ承認設定がある場合は各オプションに付与）。 */
export function picksOfRecipe(r: AiRecipe): Record<string, Record<string, string>[]> | null {
  if (!r.agents || r.agents.length === 0) return null;
  const level = r.kind === "task" && r.approval !== undefined ? (r.approval === "" ? APPROVAL_EDITS : r.approval) : undefined;
  const out: Record<string, Record<string, string>[]> = {};
  for (const a of r.agents) {
    const options = { ...(a.options ?? {}) };
    if (level !== undefined && options.approvals === undefined) options.approvals = level;
    (out[a.id] ??= []).push(options);
  }
  return out;
}

/** 保存済みレシピをさらに新規追加可能か（上限件数未満か）判定する。 */
export const canAddRecipe = (count: number): boolean => count < AI_RECIPES_MAX;
