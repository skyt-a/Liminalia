import type { AgentAlert } from "./agent-alerts.ts";

/**
 * Studio 設定の「通知」でオフにされた AI 通知種別（承認待ち・完了・失敗）のフィルタリング判定（UI 非依存モデル）。
 * 無効化した種別のみ `.liminalia/studio.json` の `aiNotify` に `false` として保持する。
 */

/** AI 通知のカテゴリ種別。 */
export type AlertKind = "approval" | "done" | "failed";

/** 通知を無効化した種別マップ（オフにした種別のみ `false`）。 */
export type NotifyOff = Partial<Record<AlertKind, false>>;

/** `AgentAlert` から通知種別を判定する（複数案グループの完了は、全案失敗なら `"failed"`、1案でも完了していれば `"done"`）。 */
export function alertKind(a: AgentAlert): AlertKind {
  if (a.kind === "approval") return "approval";
  return a.tasks.every((t) => t.status === "failed") ? "failed" : "done";
}

/** 指定通知がユーザー設定で有効（オフにされていない）か判定する。 */
export const alertWanted = (a: AgentAlert, off: NotifyOff): boolean => off[alertKind(a)] !== false;
