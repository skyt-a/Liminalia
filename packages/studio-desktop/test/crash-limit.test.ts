import { describe, expect, it } from "vitest";
import { CRASH_LIMIT, CRASH_WINDOW_MS, CrashLimit, goneReason, isCleanExit } from "../src/shared/crash-limit.ts";

/** レンダラクラッシュ時の自動リロード回数制限ロジック（src/shared/crash-limit.ts）の単体テスト。 */
describe("画面が落ちたときの開き直し", () => {
  it("短い間に続けて落ちたら、開き直すのをやめる", () => {
    const limit = new CrashLimit();
    const t = 1_000_000;
    const results = Array.from({ length: CRASH_LIMIT }, (_, i) => limit.record(1, t + i * 1000));
    expect(results.map((r) => r.reload)).toEqual([...Array(CRASH_LIMIT - 1).fill(true), false]);
    expect(results.at(-1)!.count).toBe(CRASH_LIMIT);
    // 異なる WebContents ID は独立してカウントされる
    expect(limit.record(2, t).reload).toBe(true);
  });

  it("間が空けば数え直し、開き直すと選んだら忘れる", () => {
    const limit = new CrashLimit();
    limit.record(1, 0);
    limit.record(1, 1000);
    expect(limit.record(1, CRASH_WINDOW_MS + 2000)).toEqual({ count: 1, reload: true });
    limit.record(1, CRASH_WINDOW_MS + 3000);
    limit.forget(1);
    expect(limit.record(1, CRASH_WINDOW_MS + 4000)).toEqual({ count: 1, reload: true });
  });

  it("閉じた・終えたときは開き直さず、理由は日本語でログに出す", () => {
    expect(isCleanExit("clean-exit")).toBe(true);
    expect(isCleanExit("crashed")).toBe(false);
    expect(isCleanExit("killed")).toBe(false);
    expect(goneReason("oom")).toBe("メモリ不足");
    expect(goneReason("something-new")).toBe("something-new");
  });
});
