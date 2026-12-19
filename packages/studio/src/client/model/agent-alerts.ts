import type { AgentTaskView } from "../../protocol.ts";
import { pendingApprovals as pendingOf, shownPath } from "./agent-threads.ts";

/**
 * AI タスクの進捗イベント（`agent-task`）からユーザー通知すべき状態遷移を抽出する。
 * ストリーミング中もイベントが繰り返し届くため、前回観測した状態から変化したタイミングのみ通知を生成する。
 * - 承認要求: 未回答の承認リクエストが新たに追加されたとき（承認 ID 単位で追跡し、連続要求も検知）。
 * - 完了・失敗: 実行中タスクが「確認待ち」または「失敗」に遷移したとき。複数案グループの場合はグループ内の全タスクが完了した時点で1件にまとめる
 *   （反映・破棄・キャンセルはユーザー自身の操作による遷移のため通知しない）。
 */

const ACTIVE = new Set<AgentTaskView["status"]>(["preparing", "running", "waiting", "checking"]);

export type AgentAlert =
  | { kind: "approval"; task: AgentTaskView; approval: string; title: string }
  | { kind: "done"; group: string; tasks: AgentTaskView[] };

export interface AgentWatch {
  /**
   * 一覧取得したタスク群のうち未登録のものを初期状態として記録する（通知は発火させない）。
   * すでに追跡中のタスクはイベント経由の状態のほうが新しい場合があるため上書きしない。
   */
  seed(tasks: readonly AgentTaskView[], reconciled?: boolean): void;
  /** 到着したタスク状態を前回状態と比較し、発火すべき通知リストを返す。 */
  next(task: AgentTaskView): AgentAlert[];
  /** 未回答の承認リクエストを抱えている実行中タスク数を返す。 */
  waiting(): number;
}

/** タスク内の未回答承認リクエスト一覧を返す（`agent-threads.ts` と同じイベント順序ベースの判定）。 */
export const pendingApprovals = (t: AgentTaskView) => pendingOf(t);

// ---- 承認通知用のサマリー生成（要求種別と件数） ----

/**
 * 承認通知に添える要求概要を返す。トリガーとなった承認と同一種別の未回答承認を集計し（例: 「素材の読み取り 3 件」）、
 * 1件のみの場合は対象（コマンド・パス・見出し）を添える（最終的な文言整形は UI 側の `strings` で行う）。
 */
export function approvalSummary(t: AgentTaskView, approvalId: string): { kind: string; count: number; subject: string } | null {
  const open = pendingOf(t);
  const asked = open.find((a) => a.id === approvalId) ?? t.events.findLast((e): e is Extract<AgentTaskView["events"][number], { type: "approval" }> => e.type === "approval" && e.id === approvalId);
  if (!asked) return null;
  const kind = asked.kind ?? "tool";
  const count = Math.max(1, open.filter((a) => (a.kind ?? "tool") === kind).length);
  const subject = (asked.command ?? shownPath(asked.paths?.[0] ?? "", t.workcopy?.path) ?? "") || asked.title;
  return { kind, count, subject: subject.length > 80 ? `${subject.slice(0, 80)}…` : subject };
}

interface Seen {
  status: AgentTaskView["status"];
  group: string;
  approvals: ReadonlySet<string>;
}

export function agentWatch(): AgentWatch {
  const known = new Map<string, Seen>();
  const empty: ReadonlySet<string> = new Set();
  const active = new Map<string, number>();
  let waiting = 0;
  /** 同一グループ内の他タスク完了を待っている完了済みタスクの一時保持マップ（グループ ID → タスクマップ）。 */
  const finished = new Map<string, Map<string, AgentTaskView>>();
  const remember = (t: AgentTaskView) => {
    // 非アクティブ状態のタスクに残っている承認イベントはすでに回答不能なため集計対象から外す
    const approvals = ACTIVE.has(t.status) ? pendingApprovals(t) : [];
    const before = known.get(t.id);
    if (before?.approvals.size) waiting--;
    if (approvals.length) waiting++;
    // 全履歴の走査を避け、実行中の組だけ件数を持つ。進捗だけの通知では更新しない。
    const prev = before && ACTIVE.has(before.status) ? before.group : undefined;
    const next = ACTIVE.has(t.status) ? t.group : undefined;
    if (prev !== next) {
      if (prev !== undefined) {
        const count = active.get(prev)! - 1;
        if (count) active.set(prev, count);
        else active.delete(prev);
      }
      if (next !== undefined) active.set(next, (active.get(next) ?? 0) + 1);
    }
    known.set(t.id, { status: t.status, group: t.group, approvals: approvals.length ? new Set(approvals.map((a) => a.id)) : empty });
    return approvals;
  };
  return {
    seed(tasks, reconciled = false) {
      // 取得中の通知も反映した一覧なら、切断中に回答済み・削除済みになった記録も更新する。
      if (reconciled) {
        known.clear();
        active.clear();
        waiting = 0;
      }
      for (const t of tasks) if (!known.has(t.id)) remember(t);
      if (reconciled) for (const [group, done] of finished) {
        for (const id of done.keys()) {
          const current = known.get(id);
          if (!current || current.group !== group || ACTIVE.has(current.status)) done.delete(id);
        }
        if (!done.size || !active.has(group)) finished.delete(group);
      }
    },
    next(t) {
      const before = known.get(t.id);
      const approvals = remember(t);
      const out: AgentAlert[] = [];
      if (ACTIVE.has(t.status)) {
        for (const a of approvals) if (!before?.approvals.has(a.id)) out.push({ kind: "approval", task: t, approval: a.id, title: a.title });
      }
      if (before && ACTIVE.has(before.status) && (t.status === "ready" || t.status === "failed")) {
        const list = finished.get(t.group) ?? new Map<string, AgentTaskView>();
        list.set(t.id, t);
        finished.set(t.group, list);
      } else if (ACTIVE.has(t.status)) {
        // フォローアップ送信などでタスクが再稼働した場合は保留中の完了記録をクリアし、次回完了時に改めて通知させる
        const list = finished.get(t.group);
        if (list?.delete(t.id) && !list.size) finished.delete(t.group);
      }
      const done = finished.get(t.group);
      if (done && done.size > 0 && !active.has(t.group)) {
        finished.delete(t.group);
        out.push({ kind: "done", group: t.group, tasks: [...done.values()].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)) });
      }
      return out;
    },
    waiting: () => waiting,
  };
}
