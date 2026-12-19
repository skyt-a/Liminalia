/**
 * レンダラプロセスクラッシュ時の自動リロード可否を判定するレート制限ロジック（Electron 非依存、src/main/crash-guard.ts から使用）。
 * 短時間に繰り返しクラッシュするページは無限リロードループを防ぐため自動リロードを打ち切ってユーザーに通知する。
 */

/** クラッシュ回数をカウントする時間ウィンドウ（ミリ秒）。 */
export const CRASH_WINDOW_MS = 60_000;
/** 時間ウィンドウ内にこの回数以上クラッシュした場合は自動リロードを停止する上限値。 */
export const CRASH_LIMIT = 3;
/** 応答停止（unresponsive）状態のレンダラを待機する上限時間（ミリ秒。超過時は強制終了してリロードする）。 */
export const HANG_LIMIT_MS = 30_000;

/** 正常終了（ウィンドウクローズやアプリ終了に伴う終了）でありリカバリ不要な終了理由かどうかを判定する。 */
export function isCleanExit(reason: string): boolean {
  return reason === "clean-exit";
}

/** WebContents ごとのクラッシュ発生時刻履歴を保持し、自動リロードの可否を判定するクラス。 */
export class CrashLimit {
  private readonly times = new Map<number, number[]>();

  constructor(
    private readonly windowMs = CRASH_WINDOW_MS,
    private readonly limit = CRASH_LIMIT,
  ) {}

  /** クラッシュ発生を記録し、直近ウィンドウ内の累計回数と自動リロードを実行すべきか（reload）を返す。 */
  record(id: number, now: number): { count: number; reload: boolean } {
    const recent = (this.times.get(id) ?? []).filter((t) => now - t < this.windowMs);
    recent.push(now);
    this.times.set(id, recent);
    return { count: recent.length, reload: recent.length < this.limit };
  }

  /** 指定した WebContents のクラッシュ履歴をクリアする（ユーザー操作による手動リロード時やウィンドウ破棄時）。 */
  forget(id: number): void {
    this.times.delete(id);
  }
}

/** Electron の render-process-gone の reason コードをログ出力用の日本語説明に変換する。 */
export function goneReason(reason: string): string {
  switch (reason) {
    case "crashed":
      return "クラッシュ";
    case "oom":
      return "メモリ不足";
    case "killed":
      return "止められた";
    case "abnormal-exit":
      return "異常終了";
    case "launch-failed":
      return "起動できない";
    case "integrity-failure":
      return "コードの整合性の確認に失敗";
    default:
      return reason;
  }
}
