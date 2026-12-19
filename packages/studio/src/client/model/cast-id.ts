import { chooseProjectId } from "@liminalia/project/project-id";
import { castNameProblem } from "./name-rename.ts";

/**
 * キャラクター新規追加時に、表示名からキャラクター ID（`cast.json` のキー、`@chara` や立ち絵フォルダ名に使用）を自動生成する。
 * かな・英数字はローマ字へ変換し（`@liminalia/project` の `chooseProjectId`、例: 「アカリ」→ `akari`）、
 * 漢字等でローマ字化できない場合は表示名をそのまま ID とする（日本語 ID も有効）。既存の `taken` と重複する場合は `_2`, `_3` を付与する。
 */
export function castIdFor(name: string, taken: ReadonlySet<string>): string | null {
  const display = name.trim();
  if (display === "" || castNameProblem(display)) return null;
  const base = chooseProjectId([display])?.id ?? display;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
  return id;
}
