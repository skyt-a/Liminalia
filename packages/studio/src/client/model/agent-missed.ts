/**
 * ユーザーが別ウィンドウ・別アプリを見ている間に消えてしまった AI 通知の再表示キュー（UI 非依存モデル、再表示制御は `agents-view.tsx`）。
 * 承認待ちや完了のトースト通知は十数秒で自動消去されるため、ウィンドウ非アクティブ中に発火した通知を記録しておき、
 * フォーカス復帰時に「すでにトーストが消えており、かつ現在も未対応で有効な通知」だけを最新分から再表示する。
 */

/** アクションボタン付き通知トーストの表示維持時間（ms。`app/notice-actions.ts` の `ACTION_SHOWN` と同値）。 */
export const NOTICE_SHOWN_MS = 12_000;
/** キューに保持する最大件数と、復帰時にまとめて再表示する上限件数。 */
const KEEP = 20;
const AGAIN = 3;

export interface Missed {
  /** 初回通知を出したタイムスタンプ（ms）。 */
  at: number;
  /** 現在も再通知が必要か判定する（承認がまだ未回答か、完了タスクがまだ未確認か）。 */
  valid(): boolean;
  /** 通知トーストを再表示するコールバック。 */
  show(): void;
}

export interface MissedNotices {
  /** ウィンドウ非アクティブ中に発火した通知を記録する。 */
  add(m: Omit<Missed, "at">): void;
  /** フォーカス復帰時にキューを消費し、表示期限切れかつ現在も有効な通知を最新最大 `AGAIN` 件まで時系列順で返す。 */
  comeBack(): Missed[];
  /** AI 会話画面を直接開いた際に保留中の再通知キューをクリアする。 */
  clear(): void;
}

export function missedNotices(now: () => number = Date.now): MissedNotices {
  const list: Missed[] = [];
  return {
    add(m) {
      list.push({ ...m, at: now() });
      if (list.length > KEEP) list.splice(0, list.length - KEEP);
    },
    comeBack() {
      const all = list.splice(0);
      return all.filter((m) => now() - m.at > NOTICE_SHOWN_MS && m.valid()).slice(-AGAIN);
    },
    clear() {
      list.length = 0;
    },
  };
}
