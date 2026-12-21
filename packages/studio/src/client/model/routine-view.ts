import type { AiRoutine, RoutineRun } from "@liminalia/editor/routine-types";
import { countFindings } from "../../model/ai-routines.ts";

/**
 * 定期実行パネル（agent-routines-view.tsx）の表示フォーマットモデル（UI 非依存、文言は S から生成）。
 * 時刻表記、一覧ステータスドット色、および指摘引用行の話者・台詞分離を担当する。
 */

/** 時刻を `H:MM` 形式（時はゼロ埋めなし、分は 2 桁）にフォーマットする。 */
export function clockText(at: number): string {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** ローカル暦日ベースの日数差（at の日付 − now の日付）を返す。DST 切替日の 23/25 時間差を吸収するため丸めて算出する。 */
export function dayDiff(at: number, now: number): number {
  const startOf = (t: number) => {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  return Math.round((startOf(at) - startOf(now)) / 86_400_000);
}

/** 相対日時表示用の分類モデル（今日、明日、昨日、1 週間以内の未来は曜日、それ以外は月日）。 */
export type When = { kind: "today" | "tomorrow" | "yesterday"; time: string } | { kind: "weekday"; day: number; time: string } | { kind: "date"; month: number; day: number; time: string };

export function whenOf(at: number, now: number): When {
  const time = clockText(at);
  const diff = dayDiff(at, now);
  if (diff === 0) return { kind: "today", time };
  if (diff === 1) return { kind: "tomorrow", time };
  if (diff === -1) return { kind: "yesterday", time };
  const d = new Date(at);
  // 未来の 2〜6 日後は曜日表記とし、過去の日付は未来と混同しないよう常に月日表記にする
  if (diff > 1 && diff < 7) return { kind: "weekday", day: d.getDay(), time };
  return { kind: "date", month: d.getMonth() + 1, day: d.getDate(), time };
}

/** 一覧のステータスドット種別（ready: 未無視の指摘あり、ok: 指摘なし、fail: 実行失敗、off: 未実行または無効）。 */
export type RoutineDot = "ready" | "ok" | "fail" | "off";

/** 直近の実行結果からステータスドット種別を決定する（無効化中または未実行なら "off"）。 */
export function routineDot(routine: AiRoutine, last: RoutineRun | undefined, ignored: ReadonlySet<string>): RoutineDot {
  if (!routine.enabled || !last) return "off";
  if (last.status === "failed") return "fail";
  if (last.omitted?.length) return "ready";
  const counts = countFindings(last, ignored);
  return Object.values(counts).some((n) => n > 0) ? "ready" : "ok";
}

/** 実行結果に含まれる有効な指摘総数を返す（無視済みの指摘は除外）。 */
export function findingTotal(run: RoutineRun, ignored: ReadonlySet<string>): number {
  return Object.values(countFindings(run, ignored)).reduce((a, b) => a + b, 0);
}

/** 各定期実行 ID に対する最新の実行結果マップを構築する（runs は新しい順を前提とする）。 */
export function lastRuns(runs: readonly RoutineRun[]): Map<string, RoutineRun> {
  const out = new Map<string, RoutineRun>();
  for (const r of runs) if (!out.has(r.routine)) out.set(r.routine, r);
  return out;
}

/**
 * シナリオ引用行を話者名と台詞本文に分離する（開き括弧の前の文字列が既知の話者名と一致する場合のみ話者として扱う）。
 * 台詞行でなければ全体を text として返す。
 */
export function quoteParts(line: string, speakers: readonly string[]): { speaker: string | null; text: string } {
  const open = line.search(/[「『（(]/);
  if (open > 0) {
    const name = line.slice(0, open).trim();
    if (name !== "" && speakers.includes(name)) return { speaker: name, text: line.slice(open) };
  }
  return { speaker: null, text: line };
}
