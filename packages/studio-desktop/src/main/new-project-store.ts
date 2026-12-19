import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AI_STATE_FILE, lastAiAnswer, newProjectMemory, studioStateForAi } from "../shared/new-project-ai.ts";
import { readJsonFile, writeTextFile } from "./store.ts";

/**
 * 新規プロジェクト作成時の「AI を使う」設定および前回保存先のファイル読み書きモジュール（docs/design/ai-mode.md 第 18 章）。
 * Electron API に依存せず単体テスト可能に保ち（test/new-project-ai.test.ts）、シリアライズ規則自体は shared/new-project-ai.ts に委譲する。
 */

/** 前回選択された「AI を使う」の値を読み取る（次回作成時の初期値。new-project.json が未作成・破損・旧形式の場合は true）。 */
export function rememberedAi(file: string): boolean {
  return lastAiAnswer(readJsonFile(file));
}

/** プロジェクト作成完了後に、次回用の親ディレクトリ（parent）と「AI を使う」の選択値（ai）を new-project.json に保存する（既存の他プロパティは維持）。 */
export function rememberNewProject(file: string, parent: string, ai: boolean): void {
  writeTextFile(file, `${JSON.stringify(newProjectMemory(readJsonFile(file), { parent, ai }))}\n`);
}

/**
 * 新規作成したプロジェクトのローカル設定（.liminalia/studio.json）に「AI を使う」の初期状態を書き込む。
 * ai: true の場合は何も書き込まない（ファイル・ディレクトリも作成しない）。ai: false の場合のみ ai.enabled: false を記録し、既存項目があれば保持する。
 * 書き込み失敗時は例外を投げ、呼び出し側でログ記録のうえプロジェクト起動自体は続行する。
 */
export function writeAiChoice(root: string, ai: boolean): void {
  const file = join(root, AI_STATE_FILE);
  const text = studioStateForAi(existsSync(file) ? readFileSync(file, "utf8") : undefined, ai);
  if (text !== null) writeTextFile(file, text);
}
