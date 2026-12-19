import { describe, expect, it, vi } from "vitest";
import type { AiRoutine, RoutineRun } from "@liminalia/editor/routine-types";
import { newRoutine } from "../src/model/ai-routines.ts";
import { clockText, dayDiff, findingTotal, lastRuns, quoteParts, routineDot, whenOf } from "../src/client/model/routine-view.ts";
import { createRoutineStore } from "../src/client/agent-routines-state.ts";
import { stringsAgentSettings } from "../src/client/strings/agent-settings.ts";
import { stringsAgentSettingsEn } from "../src/client/strings/agent-settings-en.ts";

const at = (month: number, day: number, hour = 0, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();

const run = (over: Partial<RoutineRun> = {}): RoutineRun => ({ id: "r", routine: "night", name: "n", at: "2026-11-29T02:00:00.000Z", ms: 1, trigger: "schedule", status: "ok", ran: ["check"], skipped: [], findings: [], ...over });
const finding = (id: string) => ({ id, kind: "warning" as const, file: "start", line: 1, more: 0, message: id });

describe("定期実行の画面の言葉の材料", () => {
  it("時刻は、時を 0 埋めせず、分を 2 桁にする", () => {
    expect(clockText(at(11, 29, 2, 0))).toBe("2:00");
    expect(clockText(at(11, 29, 14, 5))).toBe("14:05");
    expect(clockText(at(11, 29, 0, 9))).toBe("0:09");
  });

  it("日数の差は、暦の上の日で数える（夜中の前後でも）", () => {
    expect(dayDiff(at(11, 30, 0, 1), at(11, 29, 23, 59))).toBe(1);
    expect(dayDiff(at(11, 29, 2, 0), at(11, 29, 23, 0))).toBe(0);
    expect(dayDiff(at(11, 28, 23, 59), at(11, 29, 0, 1))).toBe(-1);
  });

  it("日時は、きょう、あした、きのう、先の一週間は曜日、それ以外は月日で言う", () => {
    const now = at(11, 29, 12, 0);
    expect(whenOf(at(11, 29, 2, 0), now)).toEqual({ kind: "today", time: "2:00" });
    expect(whenOf(at(11, 30, 9, 0), now)).toEqual({ kind: "tomorrow", time: "9:00" });
    expect(whenOf(at(11, 28, 2, 14), now)).toEqual({ kind: "yesterday", time: "2:14" });
    // 2026-12-02 は水曜日（day: 3）として表示される
    expect(whenOf(at(12, 2, 9, 0), now)).toEqual({ kind: "weekday", day: 3, time: "9:00" });
    // 過去の日付は未来の予定と紛らわしいため曜日表記にせず月日で表示する
    expect(whenOf(at(11, 26, 2, 9), now)).toEqual({ kind: "date", month: 11, day: 26, time: "2:09" });
    expect(whenOf(at(12, 20, 2, 9), now)).toEqual({ kind: "date", month: 12, day: 20, time: "2:09" });
  });

  it("一覧のしるしは、切にしている、まだ実行していない、実行できなかった、指摘がある、指摘がない、の順に決める。無視した指摘は数えない", () => {
    const r: AiRoutine = newRoutine("night", "n");
    expect(routineDot({ ...r, enabled: false }, run(), new Set())).toBe("off");
    expect(routineDot(r, undefined, new Set())).toBe("off");
    expect(routineDot(r, run({ status: "failed" }), new Set())).toBe("fail");
    expect(routineDot(r, run({ findings: [finding("a")] }), new Set())).toBe("ready");
    expect(routineDot(r, run({ findings: [finding("a")] }), new Set(["a"]))).toBe("ok");
    expect(routineDot(r, run(), new Set())).toBe("ok");
    expect(findingTotal(run({ findings: [finding("a"), finding("b")] }), new Set(["b"]))).toBe(1);
  });

  it("定期実行ごとの最後の実行は、新しい順の並びの最初のもの", () => {
    const last = lastRuns([run({ id: "a", routine: "x" }), run({ id: "b", routine: "y" }), run({ id: "c", routine: "x" })]);
    expect([last.get("x")?.id, last.get("y")?.id]).toEqual(["a", "b"]);
  });

  it("引用は、頭の名前が話者のときだけ話者と台詞に分ける", () => {
    expect(quoteParts("ハル「明日からは、もうだれもここをのぼらない」", ["ハル", "ユイカ"])).toEqual({ speaker: "ハル", text: "「明日からは、もうだれもここをのぼらない」" });
    expect(quoteParts("ハル 「待っている」", ["ハル"])).toEqual({ speaker: "ハル", text: "「待っている」" });
    expect(quoteParts("ハル「待っている」", ["ユイカ"])).toEqual({ speaker: null, text: "ハル「待っている」" });
    expect(quoteParts("地の文です。", ["ハル"])).toEqual({ speaker: null, text: "地の文です。" });
  });

  it("自動送信の確認文に共通指示を含め、空のときは余分な節を付けない", () => {
    const fnJa = stringsAgentSettings.routines.automaticConfirm as (name: string, agent: string, instructions?: string) => string;
    const fnEn = stringsAgentSettingsEn.routines.automaticConfirm as (name: string, agent: string, instructions?: string) => string;
    expect(fnJa("夜の確認", "Alpha", "台詞は短く。")).toContain("台詞は短く。");
    expect(fnEn("Nightly", "Alpha", "Keep lines short.")).toContain("Keep lines short.");
    expect(fnJa("夜の確認", "Alpha", "   ")).not.toContain("共通");
    expect(fnEn("Nightly", "Alpha", "   ")).not.toContain("Project instructions");
  });

  it("承認ダイアログ表示後に studioState の共通指示が変わっても、開いた時点の共通指示を固定して送信する", async () => {
    const r: AiRoutine = { ...newRoutine("night", "夜の確認"), run: ["aiReview"], agent: { id: "alpha" } };
    let currentInstructions = "確認した指示";
    let releaseConfirm!: (ok: boolean) => void;
    let enteredConfirm!: () => void;
    const confirmWaiting = new Promise<void>((res) => { enteredConfirm = res; });
    const sent: [AiRoutine, boolean, string | undefined][] = [];

    const store = createRoutineStore({
      api: {
        studioState: async () => ({ aiRoutines: [r], aiInstructions: currentInstructions }),
        agentRoutines: async () => ({ runs: [], ignored: [], last: {}, running: null, approvedReviews: [] }),
        runAgentRoutine: async () => ({ started: false, reason: "disabled" }),
        ignoreRoutineFinding: async () => ({ runs: [], ignored: [], last: {}, running: null }),
        confirmAiUse: () => {
          enteredConfirm();
          return new Promise<boolean>((res) => { releaseConfirm = res; });
        },
        setReviewApproval: vi.fn(async (routine: AiRoutine, allow: boolean, instructions?: string) => {
          sent.push([routine, allow, instructions]);
          return { runs: [], ignored: [], last: {}, running: null, approvedReviews: allow ? [routine.id] : [] };
        }),
      },
      update: async (change) => {
        const st = { aiRoutines: [r], aiInstructions: currentInstructions };
        change(st);
        return st;
      },
      notify: () => undefined,
    });

    await store.load();
    // 確認ダイアログを開いた時点の共通指示を保持
    const snapshot = (store as unknown as { instructions?: () => string }).instructions?.();
    expect(snapshot).toBe("確認した指示");

    // 確認ダイアログ待機中に別経路で aiInstructions が変わり、再読み込みが走る
    const approving = store.setApproval(r, true);
    await confirmWaiting;
    currentInstructions = "待機中に書き換わった指示";
    await store.load();
    releaseConfirm(true);
    await approving;

    expect(sent).toHaveLength(1);
    expect(sent[0]![2]).toBe("確認した指示");
  });
});
