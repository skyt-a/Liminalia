import { FINDING_KINDS, ROUTINE_KINDS, ROUTINE_NAME_MAX, ROUTINES_MAX, type AiRoutine, type FindingKind, type RoutineFinding, type RoutineRun, type RoutineSchedule, type RunTrigger } from "@liminalia/editor/routine-types";
import { cleanOptions } from "./ai-settings.ts";

/**
 * AI 定期実行（`docs/design/ai-mode.md` 第10章2）のスケジュール計算・バリデーション・集計モデル（クライアント・サーバー共有、UI 非依存）。
 * 時刻指定はユーザーのローカルタイムゾーン基準で解釈する（例: 「毎日 2:00」はローカル時計の 02:00）。
 *
 * スケジューラは Studio を開いている間のみ動作し、Studio 起動時刻（`openedAt`）より前の予定時刻は遡って実行しない
 * （閉じていた期間の未実行分を起動直後にまとめて走らせないため）。
 */

const ID = /^[\w-]{1,64}$/;
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const MINUTE = 60_000;
export const AI_AUTO_GAP_MS = 15 * MINUTE;

/** 時刻文字列をゼロ埋め `"HH:MM"` 形式（例: `"2:05"` → `"02:05"`）に正規化する（不正形式は `null`）。 */
export function cleanTime(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = TIME.exec(v.trim());
  return m ? `${m[1]!.padStart(2, "0")}:${m[2]}` : null;
}

/** 「保存から N 分後」の分数として有効な整数値（1〜240 分）か判定する。 */
const saveMinutes = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 240;

/** スケジュール定義オブジェクトを検証・正規化する（不正形式は `null`）。 */
function cleanSchedule(raw: unknown): RoutineSchedule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  switch (s.kind) {
    case "daily":
    case "weekdays": {
      const time = cleanTime(s.time);
      return time ? { kind: s.kind, time } : null;
    }
    case "weekly": {
      const time = cleanTime(s.time);
      return time && typeof s.day === "number" && Number.isInteger(s.day) && s.day >= 0 && s.day <= 6 ? { kind: "weekly", day: s.day, time } : null;
    }
    case "save":
      return saveMinutes(s.minutes) ? { kind: "save", minutes: s.minutes } : null;
    case "open":
      return { kind: "open" };
    default:
      return null;
  }
}

/**
 * 保存された定期実行リストを検証・正規化する（UI 保存値および手動編集された JSON の双方に対応）。
 * 不正エントリ・重複 ID・実行項目が空のエントリを除外し、最大 `ROUTINES_MAX` 件までに制限する（非配列なら `undefined`）。
 */
export function cleanRoutines(raw: unknown): AiRoutine[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const kept: AiRoutine[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" && ID.test(r.id) ? r.id : null;
    const name = typeof r.name === "string" && r.name.trim() !== "" ? r.name.trim().slice(0, ROUTINE_NAME_MAX) : null;
    const schedule = cleanSchedule(r.schedule);
    // 実行項目リストは定義順（ROUTINE_KINDS）に揃えて重複を除去する
    const wanted = Array.isArray(r.run) ? r.run : [];
    const run = ROUTINE_KINDS.filter((k) => wanted.includes(k));
    if (!id || !name || !schedule || run.length === 0 || kept.some((k) => k.id === id)) continue;
    const agentId = r.agent && typeof r.agent === "object" ? (r.agent as { id?: unknown }).id : undefined;
    const options = r.agent && typeof r.agent === "object" ? cleanOptions((r.agent as { options?: unknown }).options) : undefined;
    // 使用エージェント指定は AI レビュー（aiReview）が含まれる場合のみ保持する
    const agent = run.includes("aiReview") && typeof agentId === "string" && agentId.trim() !== "" && agentId.length <= 100 ? { id: agentId.trim(), ...(options ? { options } : {}) } : undefined;
    const notify = r.notify && typeof r.notify === "object" ? (r.notify as { found?: unknown; clean?: unknown }) : {};
    kept.push({ id, name, enabled: run.includes("aiReview") ? r.enabled === true : r.enabled !== false, schedule, run, ...(agent ? { agent } : {}), notify: { found: notify.found !== false, clean: notify.clean === true } });
    if (kept.length >= ROUTINES_MAX) break;
  }
  return kept;
}

/** 新規作成時のデフォルト定期実行エントリを生成する（毎日 02:00 にチェック実行、指摘あり時のみ通知）。 */
export function newRoutine(id: string, name: string): AiRoutine {
  return { id, name, enabled: true, schedule: { kind: "daily", time: "02:00" }, run: ["check"], notify: { found: true, clean: false } };
}

/** 基準日 `base` から `days` 日後の指定時刻 `time`（`"HH:MM"`）のエポックミリ秒を返す（夏時間切替や月末またぎもカレンダー日基準で計算）。 */
function slotOn(base: Date, days: number, time: string): number {
  const [h, m] = time.split(":").map(Number);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days, h, m).getTime();
}

/** 指定タイムスタンプ `at` の曜日がスケジュール条件（毎日 / 平日＝月〜金 / 毎週指定曜日）に一致するか判定する。 */
function onDay(s: Extract<RoutineSchedule, { time: string }>, at: number): boolean {
  const day = new Date(at).getDay();
  if (s.kind === "daily") return true;
  if (s.kind === "weekdays") return day >= 1 && day <= 5;
  return day === s.day;
}

/** 現在時刻 `now` より後で最初に到来する時刻指定スケジュールの実行予定時刻を返す（保存後・起動時トリガーは `null`）。 */
function slotAfter(s: RoutineSchedule, now: number): number | null {
  if (s.kind === "save" || s.kind === "open") return null;
  const base = new Date(now);
  for (let i = 0; i <= 8; i++) {
    const t = slotOn(base, i, s.time);
    if (t > now && onDay(s, t)) return t;
  }
  return null;
}

/** 現在時刻 `now` 以前で最も新しい予定時刻スロットを返す（時刻指定スケジュール以外は `null`）。 */
export function latestSlot(routine: AiRoutine, now: number): number | null {
  const s = routine.schedule;
  if (s.kind === "save" || s.kind === "open") return null;
  const base = new Date(now);
  for (let i = 0; i >= -8; i--) {
    const t = slotOn(base, i, s.time);
    if (t <= now && onDay(s, t)) return t;
  }
  return null;
}

/**
 * 次回実行予定時刻（エポックミリ秒）を算出する。毎日・平日・毎週は次回スロット時刻、「保存後」は最終保存 `saveAt`＋待機分数
 * （未保存時は `null`）、「開いたとき」は定時を持たないため `null` を返す。
 */
export function nextRun(routine: AiRoutine, now: number, o: { saveAt?: number | null } = {}): number | null {
  const s = routine.schedule;
  if (s.kind === "save") return o.saveAt === null || o.saveAt === undefined ? null : o.saveAt + s.minutes * MINUTE;
  return slotAfter(s, now);
}

/** 定期実行の到来判定に用いる現在時刻と履歴状態。 */
export interface ClockState {
  now: number;
  /** 現在の Studio セッションを開いた時刻（これより前の予定スロットは実行対象にしない）。 */
  openedAt: number;
  /** 定期実行 ID ごとの最終実行開始時刻マップ。 */
  last: Readonly<Record<string, number | undefined>>;
  /** 直近にシナリオが保存された時刻（セッション内で未保存なら `null`）。 */
  saveAt: number | null;
  /** 現在のセッションオープン後に「開いたとき」トリガーを実行済みの定期実行 ID 集合。 */
  started: ReadonlySet<string>;
}

/** 現在時点で実行期限が到来している有効な定期実行一覧とそのトリガー種別を返す（無効化されている項目は除外）。 */
export function dueRoutines(routines: readonly AiRoutine[], c: ClockState): { routine: AiRoutine; trigger: RunTrigger }[] {
  const out: { routine: AiRoutine; trigger: RunTrigger }[] = [];
  for (const routine of routines) {
    if (!routine.enabled) continue;
    const last = c.last[routine.id];
    const s = routine.schedule;
    if (s.kind === "open") {
      if (!c.started.has(routine.id)) out.push({ routine, trigger: "open" });
    } else if (s.kind === "save") {
      if (c.saveAt !== null && c.now >= c.saveAt + s.minutes * MINUTE && (last === undefined || last < c.saveAt)) out.push({ routine, trigger: "save" });
    } else {
      const slot = latestSlot(routine, c.now);
      if (slot !== null && slot >= c.openedAt && (last === undefined || last < slot)) out.push({ routine, trigger: "schedule" });
    }
  }
  return out;
}

/** 実行結果から無視リスト（`ignored`）に含まれない有効な指摘一覧を元の順序で返す。 */
export function visibleFindings(run: RoutineRun, ignored: ReadonlySet<string>): RoutineFinding[] {
  return run.findings.filter((f) => !ignored.has(f.id));
}

/** 無視されていない指摘の種別ごとの件数を集計する。 */
export function countFindings(run: RoutineRun, ignored: ReadonlySet<string>): Record<FindingKind, number> {
  const out = Object.fromEntries(FINDING_KINDS.map((k) => [k, 0])) as Record<FindingKind, number>;
  for (const f of visibleFindings(run, ignored)) out[f.kind]++;
  return out;
}
