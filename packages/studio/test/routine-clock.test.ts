import { describe, expect, it } from "vitest";
import type { AiRoutine, RunTrigger } from "@liminalia/editor/routine-types";
import { newRoutine } from "../src/model/ai-routines.ts";
import { createRoutineClock } from "../src/client/model/routine-clock.ts";

const at = (month: number, day: number, hour = 0, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();

function setup(routines: AiRoutine[], opened: number) {
  const clock = { now: opened };
  const asked: [string, RunTrigger][] = [];
  const last: Record<string, number | undefined> = {};
  const c = createRoutineClock({
    routines: () => routines,
    last: () => last,
    run: (id, trigger) => void asked.push([id, trigger]),
    now: () => clock.now,
  });
  return { c, clock, asked, last, routines };
}

describe("定期実行の時計", () => {
  it("予定の時刻を過ぎたら一度だけ頼む。サーバーが始めた時刻を覚える前に続けて見ても、重ねて頼まない", () => {
    const night = { ...newRoutine("night", "毎晩"), schedule: { kind: "daily", time: "02:00" } as const };
    const t = setup([night], at(11, 29, 1, 0));
    t.c.tick();
    expect(t.asked).toEqual([]);
    t.clock.now = at(11, 29, 2, 0);
    t.c.tick();
    t.c.tick();
    expect(t.asked).toEqual([["night", "schedule"]]);
    // サーバー側の最終実行時刻が更新された後も、同一スケジュール枠では重複トリガーしない
    t.last.night = at(11, 29, 2, 0);
    t.clock.now = at(11, 29, 2, 30);
    t.c.tick();
    expect(t.asked).toHaveLength(1);
    // 翌日の指定時刻に達したら再びトリガーする
    t.clock.now = at(11, 30, 2, 0);
    t.c.tick();
    expect(t.asked).toHaveLength(2);
  });

  it("画面を開く前の予定の時刻は頼まない（閉じているあいだは動かさない）", () => {
    const night = { ...newRoutine("night", "毎晩"), schedule: { kind: "daily", time: "02:00" } as const };
    const t = setup([night], at(11, 29, 9, 0));
    t.clock.now = at(11, 29, 9, 30);
    t.c.tick();
    expect(t.asked).toEqual([]);
  });

  it("開いたときは画面を開いて一度だけ。切にしていたものは、あとで入にしても頼まない", () => {
    const open = { ...newRoutine("open", "開いたとき"), schedule: { kind: "open" } as const };
    const off = { ...newRoutine("off", "切"), schedule: { kind: "open" } as const, enabled: false };
    const t = setup([open, off], at(11, 29, 9, 0));
    t.c.tick();
    t.c.tick();
    expect(t.asked).toEqual([["open", "open"]]);
    off.enabled = true;
    t.c.tick();
    expect(t.asked).toEqual([["open", "open"]]);
  });

  it("保存のあとは、最後の保存から分が過ぎてから一度頼む", () => {
    const save = { ...newRoutine("save", "保存のあと"), schedule: { kind: "save", minutes: 5 } as const };
    const t = setup([save], at(11, 29, 9, 0));
    t.clock.now = at(11, 29, 10, 0);
    t.c.tick();
    expect(t.asked).toEqual([]);
    t.c.saved();
    expect(t.c.saveAt()).toBe(at(11, 29, 10, 0));
    t.clock.now = at(11, 29, 10, 4);
    t.c.tick();
    expect(t.asked).toEqual([]);
    // 保存が連続した場合は最後の保存時刻から待機時間をカウントし直す
    t.c.saved();
    t.clock.now = at(11, 29, 10, 8);
    t.c.tick();
    expect(t.asked).toEqual([]);
    t.clock.now = at(11, 29, 10, 9);
    t.c.tick();
    t.c.tick();
    expect(t.asked).toEqual([["save", "save"]]);
  });

  it("待機時間内の保存を保留し、サーバーが一時的に断った場合も再度頼む", async () => {
    const routine: AiRoutine = { ...newRoutine("review", "読み直し"), schedule: { kind: "save", minutes: 1 }, run: ["aiReview"] };
    const opened = at(11, 29, 10);
    let now = opened + 2 * 60_000;
    let calls = 0;
    const c = createRoutineClock({
      routines: () => [routine], last: () => ({ review: opened }), now: () => now,
      run: async () => ++calls === 1 ? "recent" : "started",
    });
    c.saved();
    now += 60_000;
    c.tick();
    expect(calls).toBe(0);
    now = opened + 15 * 60_000;
    c.tick();
    c.tick();
    expect(calls).toBe(1);
    await Promise.resolve();
    now += 30_000;
    c.tick();
    await Promise.resolve();
    c.tick();
    expect(calls).toBe(2);
  });

  it("画面が背面に隠れているあいだは AI の読み直しを含む自動定期実行を送らず、画面に戻ったら実行する", () => {
    let hidden = true;
    const clock = { now: at(11, 29, 1, 0) };
    const asked: [string, RunTrigger][] = [];
    const checkOnly: AiRoutine = { ...newRoutine("local-check", "チェックのみ"), schedule: { kind: "daily", time: "02:00" }, run: ["check"] };
    const withAi: AiRoutine = { ...newRoutine("ai-review", "AI 読み直し"), schedule: { kind: "daily", time: "02:00" }, run: ["check", "aiReview"], agent: { id: "claude" } };
    const c = createRoutineClock({
      routines: () => [checkOnly, withAi],
      last: () => ({}),
      run: (id, trigger) => void asked.push([id, trigger]),
      hidden: () => hidden,
      now: () => clock.now,
    });
    clock.now = at(11, 29, 2, 0);
    c.tick();
    // 機械チェックは走るが、AI の読み直しを含む定期実行は背面放置中は発火しない
    expect(asked).toEqual([["local-check", "schedule"]]);
    hidden = false;
    c.tick();
    expect(asked).toEqual([["local-check", "schedule"], ["ai-review", "schedule"]]);
  });
});
