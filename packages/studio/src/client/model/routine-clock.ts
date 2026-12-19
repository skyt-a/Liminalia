import type { AiRoutine, RunTrigger } from "@liminalia/editor/routine-types";
import type { RunOutcome } from "../agent-routines-state.ts";
import { AI_AUTO_GAP_MS, dueRoutines } from "../../model/ai-routines.ts";

/**
 * AI 定期実行のスケジューラ（Studio を開いている間のみ稼働、docs/design/ai-mode.md 10.2 節）。
 * 開発サーバー自体は Studio を閉じていても稼働し続けるため、「Studio を開いている間のみ実行」を満たすようスケジュール判定はクライアント側で行い、
 * サーバー側は実行要求の受付と二重実行の排他制御のみを担当する。タイマー駆動は呼び出し側が持ち、テストからは tick() を直接呼び出せる設計とする。
 */

export interface RoutineClockHost {
  routines(): readonly AiRoutine[];
  /** 各定期実行の最終開始時刻マップ（開発サーバー側が記録しているタイムスタンプ）。 */
  last(): Readonly<Record<string, number | undefined>>;
  /** 定期実行の開始をサーバーへ要求する（完了は待たず、開始スキップ時の理由は戻り値で返る）。 */
  run(id: string, trigger: RunTrigger): Promise<RunOutcome> | void;
  /** Studio タブ／ウィンドウが非表示状態か（非表示中は AI 呼び出しを伴う自動定期実行を保留し、画面復帰時に実行する）。 */
  hidden?(): boolean;
  now?(): number;
}

export interface RoutineClock {
  /** 現在時刻で実行期限に達している定期実行を判定し、順次開始を要求する。 */
  tick(): void;
  /** シナリオ保存を通知する（「保存後 N 分」トリガーの起点を更新する）。 */
  saved(): void;
  /** 直近のシナリオ保存時刻を返す（未保存なら null。次回実行予定時刻の表示に使用）。 */
  saveAt(): number | null;
}

export function createRoutineClock(host: RoutineClockHost): RoutineClock {
  const now = () => host.now?.() ?? Date.now();
  /** Studio 画面を開いた時刻。これ以前の過去スケジュール分は遡って実行しない。 */
  const openedAt = now();
  /** このセッションで既に「Studio を開いたとき（open）」トリガーを発火済みの定期実行 ID 集合。 */
  const started = new Set<string>();
  /** クライアント側で実行要求を送った直後の時刻記録（サーバー側の最終実行時刻が反映されるまでの重複要求を防ぐ）。 */
  const asked: Record<string, number> = {};
  let saveAt: number | null = null;
  return {
    tick() {
      const at = now();
      const routines = host.routines();
      // 画面オープン時点で無効（enabled=false）だった "open" スケジュールは、後から有効化してもオープン時トリガーとしては発火させない
      for (const r of routines) if (r.schedule.kind === "open" && !r.enabled) started.add(r.id);
      const last: Record<string, number | undefined> = { ...host.last() };
      for (const [id, t] of Object.entries(asked)) last[id] = Math.max(last[id] ?? 0, t);
      const backgrounded = host.hidden?.() === true;
      for (const { routine, trigger } of dueRoutines(routines, { now: at, openedAt, last, saveAt, started })) {
        const previous = last[routine.id];
        const aiReview = routine.run.includes("aiReview");
        if (aiReview && backgrounded) continue;
        const pendingSave = aiReview && trigger === "save";
        if (pendingSave && previous !== undefined && at - previous < AI_AUTO_GAP_MS) continue;
        asked[routine.id] = at;
        if (trigger === "open") started.add(routine.id);
        const result = host.run(routine.id, trigger);
        if (pendingSave) void result?.then((outcome) => {
          if ((outcome === "recent" || outcome === "busy") && asked[routine.id] === at) delete asked[routine.id];
        });
      }
    },
    saved() {
      saveAt = now();
    },
    saveAt: () => saveAt,
  };
}
