import type { PlanJob, PlanPhase } from "@liminalia/editor/agent-types";
import { overlappingJobs, scopeRanges } from "@liminalia/editor/plan";
import type { AgentTaskView } from "../../protocol.ts";
import type { Thread } from "./agent-threads.ts";

/**
 * 分割計画モード（親タスクとサブタスク群による並列・段階実行: `docs/design/ai-mode.md` 第10章1）の表示モデル（UI 非依存）。
 * 計画スレッドの最初のターンに親タスク（`plan` 保持）が入り、次のターンに各サブタスク（同一 `group`、`slot` が担当番号）が並ぶ。
 */

/** スレッド先頭ターンから分割計画の親タスクレコードを取得する（計画依頼でない場合は `null`）。 */
export function planParent(thread: Thread): AgentTaskView | null {
  return thread.turns[0]?.list.find((t) => t.plan) ?? null;
}

/** 分割計画に属するサブタスクレコード一覧を `slot`（担当番号）順に返す。 */
export function planChildren(thread: Thread, parent: AgentTaskView): AgentTaskView[] {
  const group = parent.plan?.group;
  if (!group) return [];
  return thread.turns.flatMap((turn) => turn.list).filter((t) => t.group === group && t.id !== parent.id).sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
}

/**
 * サブタスクの表示ステータス。`waiting`: 実行順待ち、`blocked`: 先行サブタスクの失敗・中止により開始不能、`running`: 実行中、
 * `approval`: 承認待ち、`ready`: 完了して確認待ち、`adopted`: 反映済み、`failed`: 失敗、`cancelled`: 中止。
 */
export type JobShown = "waiting" | "blocked" | "running" | "approval" | "ready" | "adopted" | "failed" | "cancelled";

export interface JobView {
  index: number;
  job: PlanJob;
  child: AgentTaskView | null;
  state: JobShown;
  /** 担当箇所の行範囲（開始済みサブタスクはターゲット範囲、未開始分はシナリオのラベル範囲から算出。ファイル全体や特定不能時は `null`）。 */
  range: [number, number] | null;
  /** 完了したサブタスクの追加・削除行数サマリー。 */
  delta: { added: number; removed: number } | null;
  /** 先行依存サブタスクのうち、まだ完了していないもののインデックス一覧。 */
  waitingFor: number[];
}

/** シナリオ内のシーン開始・終了行情報。 */
export interface SceneLine {
  file: string;
  label: string;
  from: number;
  to: number;
}

const shown = (child: AgentTaskView | null): JobShown => {
  if (!child) return "waiting";
  switch (child.status) {
    case "ready":
      return "ready";
    case "adopted":
      return "adopted";
    case "failed":
      return "failed";
    case "cancelled":
    case "discarded":
      return "cancelled";
    case "waiting":
      return "approval";
    default:
      return "running";
  }
};

/** 親計画とサブタスク群から各サブタスクの表示用モデル配列を組み立てる。 */
export function jobViews(parent: AgentTaskView, children: readonly AgentTaskView[], scenes: readonly SceneLine[]): JobView[] {
  const jobs = parent.plan?.jobs ?? [];
  // レコードが削除された開始済みサブタスクは中止（cancelled）扱いとする
  const states = jobs.map((job) => (job.task && !children.some((c) => c.id === job.task) ? "cancelled" : shown(children.find((c) => c.id === job.task) ?? null)));
  return jobs.map((job, index) => {
    const child = children.find((c) => c.id === job.task) ?? null;
    let state = states[index]!;
    const waitingFor = (job.after ?? []).filter((a) => states[a] !== "ready" && states[a] !== "adopted");
    // 先行依存サブタスクのいずれかが失敗・中止・ブロック状態であれば blocked にする
    if (state === "waiting" && (job.after ?? []).some((a) => states[a] === "failed" || states[a] === "cancelled" || states[a] === "blocked")) {
      state = "blocked";
      states[index] = "blocked";
    }
    const range = child?.target?.line ? ([child.target.line, child.target.to ?? child.target.line] as [number, number]) : sceneRange(job, scenes);
    return { index, job, child, state, range, delta: child && (state === "ready" || state === "adopted") ? { added: child.changes.reduce((n, c) => n + c.added, 0), removed: child.changes.reduce((n, c) => n + c.removed, 0) } : null, waitingFor };
  });
}

/** 未開始サブタスクの担当シーン群がカバーする最小開始行〜最大終了行を算出する（ファイル全体対象や未定義シーンは `null`）。 */
function sceneRange(job: PlanJob, scenes: readonly SceneLine[]): [number, number] | null {
  const labels = job.scope.scenes;
  if (!labels || labels.length === 0) return null;
  const found = labels.map((l) => scenes.find((s) => s.file === job.scope.file && s.label === l));
  if (found.some((s) => !s)) return null;
  return [Math.min(...found.map((s) => s!.from)), Math.max(...found.map((s) => s!.to))];
}

/** サブタスク群の状態別件数内訳を集計する。 */
export function planCounts(views: readonly JobView[]): { total: number; done: number; ready: number; running: number; waiting: number; failed: number } {
  const count = (...s: JobShown[]) => views.filter((v) => s.includes(v.state)).length;
  return { total: views.length, done: count("ready", "adopted"), ready: count("ready"), running: count("running", "approval"), waiting: count("waiting"), failed: count("failed", "cancelled", "blocked") };
}

/** 担当範囲が重複しているサブタスク番号のペア一覧を返す（小さい番号が先）。 */
export const planOverlaps = (jobs: readonly PlanJob[]): [number, number][] => overlappingJobs(jobs);

/** 計画フェーズがユーザーの操作待ち（計画確認待ち `review` または一時停止 `paused`）か判定する。 */
export const planWaitsForYou = (phase: PlanPhase): boolean => phase === "review" || phase === "paused";

/** 計画編集 UI 向けにファイルごとのシーンラベル名リストをまとめる。 */
export function scenesByFile(scenes: readonly SceneLine[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const s of scenes) out.set(s.file, [...(out.get(s.file) ?? []), s.label]);
  return out;
}

/** シナリオ本文から担当スコープの行範囲を解決する関数（計画編集後の重複チェック用）。 */
export const rangesOf = scopeRanges;
