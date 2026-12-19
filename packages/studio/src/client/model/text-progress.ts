/**
 * 文字数目標と日次執筆進捗の計算モデル（チェックパネルの文字数統計用）。
 * 集計した表示文字数（台詞・地の文・選択肢、lim stats と同一基準）を日付ごとに記録し、
 * 当日の増分（当日最新値 − 直近記録日の最終値、過去記録が無ければ当日の初回計測値との差）および想定プレイ時間を算出する。
 * データはプロジェクトの Studio 用メタデータ（.liminalia/studio.json の textGoal / textDaily）に保存し、ゲーム本体には含めない。
 */

/** 想定プレイ時間の算出に用いる基準読了速度（1 分あたりの文字数）。 */
export const READ_CHARS_PER_MINUTE = 500;
/** 日次履歴を保持する最大日数。 */
export const DAILY_KEEP = 400;

/** 日付（YYYY-MM-DD） → `[当日初回計測文字数, 当日最新計測文字数]` のマップ。 */
export type TextDaily = Record<string, [number, number]>;

/** ローカルタイムゾーンでの日付文字列（`YYYY-MM-DD`）を返す。 */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 当日の文字数を記録した新しい履歴マップを返す（最新 DAILY_KEEP 日分に切り詰め、変化がなければ null）。 */
export function recordDay(daily: TextDaily, date: string, total: number): TextDaily | null {
  const was = daily[date];
  if (was && was[1] === total) return null;
  const next: TextDaily = { ...daily, [date]: [was ? was[0] : total, total] };
  const dates = Object.keys(next).sort();
  for (const old of dates.slice(0, Math.max(0, dates.length - DAILY_KEEP))) delete next[old];
  return next;
}

/** 指定日の執筆文字数増分を返す（直前の記録日の最終値との差、過去記録が無ければ当日初回値との差、未記録日は 0）。 */
export function dayGain(daily: TextDaily, date: string): number {
  const today = daily[date];
  if (!today) return 0;
  const before = Object.keys(daily)
    .filter((d) => d < date)
    .sort()
    .at(-1);
  return today[1] - (before ? daily[before]![1] : today[0]);
}

/** today までの直近 days 日間の日別増分配列を古い順で返す。 */
export function recentGains(daily: TextDaily, today: Date, days = 14): { date: string; gain: number }[] {
  const out: { date: string; gain: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const date = localDate(d);
    out.push({ date, gain: dayGain(daily, date) });
  }
  return out;
}

/** 目標文字数の入力文字列をパースする（空欄・非数値・0 以下は目標解除の null、小数は切り捨て）。 */
export function goalFromInput(text: string): number | null {
  const n = Math.floor(Number(text));
  return text.trim() === "" || !Number.isFinite(n) || n <= 0 ? null : n;
}

/** 文字数から想定プレイ時間（分、切り上げ）を算出する。 */
export function playMinutes(chars: number): number {
  return Math.ceil(chars / READ_CHARS_PER_MINUTE);
}
