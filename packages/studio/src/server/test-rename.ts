import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { renameInScenarioTests, type ScenarioTestRename } from "@liminalia/lang";
import { projectTestFiles } from "@liminalia/project";
import type { TestRenameResult } from "../protocol.ts";
import type { Remember } from "./undo.ts";
import { writeAtomic } from "./versions.ts";
import { textStep } from "./file-undo.ts";
import type { StudioWorkspace } from "./workspace.ts";

/**
 * 一括リネーム時にシナリオテストファイル（`tests/*.limtest`）内の参照も追従更新する（`@liminalia/lang` の `renameInScenarioTests`）。
 * `from`・`expect reach` のターゲット位置、`set`・`expect` 式内の変数や `visits`/`read` ジャンプ先、および話者名を比較する `expect text` を更新する。
 * 変更内容は `remember` に記録して途中失敗時にロールバック可能とし、変更も未解決行もなければ `undefined` を返す。
 */
export function renameInTests(ws: StudioWorkspace, change: ScenarioTestRename, remember: Remember): TestRenameResult | undefined {
  const files: string[] = [];
  const left: TestRenameResult["left"] = [];
  for (const path of projectTestFiles(ws.project.root)) {
    const name = relative(ws.project.root, path).split(sep).join("/");
    const before = readFileSync(path, "utf8");
    const r = renameInScenarioTests(before, change);
    left.push(...r.left.map((line) => ({ file: name, line })));
    if (r.text === before) continue;
    writeAtomic(path, r.text);
    const step = textStep(name, path, before, r.text);
    remember(name, () => writeAtomic(path, before), step);
    files.push(name);
  }
  return files.length > 0 || left.length > 0 ? { files, left } : undefined;
}
