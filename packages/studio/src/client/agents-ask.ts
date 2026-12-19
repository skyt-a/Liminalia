import type { AgentTaskView } from "../protocol.ts";
import type { About } from "./agents-draft.ts";
import type { AgentTarget } from "./agents-shared.ts";
import type { Api } from "./api.ts";
import { askTarget, diffAttachment } from "./model/agent-attach.ts";
import { diffHunks } from "./model/agent-diff.ts";
import { S } from "./strings.ts";

/** 質問コンテキストに添付する変更ファイルの最大件数（超過分は先頭から上限件数まで）。 */
const ASK_FILES_MAX = 6;

/**
 * タスクの提案内容について追加質問するためのコンテキスト情報を組み立てる（入力欄の対象チップ、質問プロンプトに添付する変更差分、対象スコープ）。
 * 読み取り専用の相談モードはタスクの作業コピーを直接参照できないため、変更されたテキストファイルごとに作業開始時点と提案内容の差分を生成してプロンプトに添付する。
 */
export async function askMaterial(api: Api, task: AgentTaskView, who: string, scenario: string): Promise<{ about: About; target: AgentTarget | null }> {
  const changed = task.changes.filter((c) => c.text && c.kind !== "deleted").slice(0, ASK_FILES_MAX);
  const files = await Promise.all(
    changed.map(async (c) => {
      const p = await api.agentDiff(task.id, c.path);
      return { path: c.path, groups: diffHunks(p.base ?? p.mine ?? "", p.theirs ?? "") };
    }),
  );
  const text = files.some((f) => f.groups.length > 0) ? diffAttachment(who, files) : null;
  return { about: { label: S.agents.askAbout.about(who), text }, target: askTarget(task.target, files, scenario) };
}
