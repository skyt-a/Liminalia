import { describe, expect, it } from "vitest";
import { CORE_COMMANDS, parse, parseLiteral } from "@liminalia/lang";
import { bgmLines, clampMarks, computePeaks, defaultMarks, formatClock, formatLoopSeconds, initialMarks, loopEdits, loopPosition, loopValuesDiffer, playOffset } from "../src/client/model/bgm-loop.ts";

const spec = CORE_COMMANDS.find((c) => c.name === "bgm")!;
const lines = (text: string, path = "a.ogg") => bgmLines(parse(text, "s"), text, path);

describe("シナリオの @bgm の行", () => {
  it("その曲の行だけを、書いた位置つきで拾う（@if の中も）。loop=false の行は入れない", () => {
    const text = ["@bgm a.ogg", "@bgm b.ogg", "@bgm file=a.ogg loop-start=12.5s loop-end=60s", "@if (game.x)", "  @bgm a.ogg loop-start=500", "@end", "@bgm a.ogg loop=false"].join("\n");
    expect(lines(text).map((l) => [l.line, l.start, l.end])).toEqual([
      [1, null, null],
      [3, 12.5, 60],
      [5, 0.5, null],
    ]);
  });

  it("行ごとの違いを知らせる（式で書いた行も違うとみなす）", () => {
    expect(loopValuesDiffer(lines("@bgm a.ogg loop-start=1s\n@bgm a.ogg loop-start=1000ms"))).toBe(false);
    expect(loopValuesDiffer(lines("@bgm a.ogg loop-start=1s\n@bgm a.ogg loop-start=2s"))).toBe(true);
    expect(loopValuesDiffer(lines("@bgm a.ogg loop-start=1s\n@bgm a.ogg"))).toBe(true);
    expect(loopValuesDiffer(lines("@bgm a.ogg loop-start=(game.x)\n@bgm a.ogg loop-start=(game.x)"))).toBe(true);
  });
});

describe("目印", () => {
  it("初期値はシナリオの最初の行、無ければ埋め込み、無ければ頭と最後", () => {
    expect(initialMarks(lines("@bgm a.ogg\n@bgm a.ogg loop-start=3s"), { start: 1, end: 9 }, 10)).toEqual({ start: 3, end: 9 });
    expect(initialMarks(lines("@bgm a.ogg"), { start: 1, end: 9 }, 10)).toEqual({ start: 1, end: 9 });
    expect(initialMarks(lines("@bgm a.ogg"), null, 10)).toEqual({ start: 0, end: 10 });
  });

  it("曲の中に収め、交差させない（動かした側を止める）", () => {
    expect(clampMarks({ start: -1, end: 99 }, 10)).toEqual({ start: 0, end: 10 });
    expect(clampMarks({ start: 8, end: 5 }, 10, "start")).toEqual({ start: 4.95, end: 5 });
    expect(clampMarks({ start: 5, end: 2 }, 10, "end")).toEqual({ start: 5, end: 5.05 });
  });
});

describe("行の書き換え", () => {
  const defaults = defaultMarks(null, 100);

  it("秒の字面はミリ秒の桁まで。書いた字面はそのまま読める", () => {
    expect(formatLoopSeconds(12.5)).toBe("12.5s");
    expect(formatLoopSeconds(1.23456)).toBe("1.235s");
    expect(formatLoopSeconds(60)).toBe("60s");
    expect(formatLoopSeconds(0)).toBe("0s");
    expect(parseLiteral("1.235s")).toMatchObject({ kind: "duration", ms: 1235 });
    expect(parseLiteral("0s")).toMatchObject({ kind: "duration", ms: 0 });
  });

  it("loop-start と loop-end を足し、もとの引数は残す", () => {
    const edits = loopEdits(lines("@bgm a.ogg volume=60 time=2s"), { start: 12.5, end: 60 }, defaults, spec);
    expect(edits).toEqual([{ file: "s", from: 1, to: 1, expect: "@bgm a.ogg volume=60 time=2s", text: "@bgm a.ogg volume=60 time=2s loop-start=12.5s loop-end=60s" }]);
  });

  it("字下げを保ち、書いてある値を替える", () => {
    const text = "@if (game.x)\n  @bgm a.ogg loop-start=1s loop-end=2s\n@end";
    expect(loopEdits(lines(text), { start: 3, end: 4 }, defaults, spec)[0]!.text).toBe("  @bgm a.ogg loop-start=3s loop-end=4s");
  });

  it("省いたときの位置と同じならパラメータを消す", () => {
    expect(loopEdits(lines("@bgm a.ogg loop-start=1s loop-end=2s"), { start: 0, end: 100 }, defaults, spec)[0]!.text).toBe("@bgm a.ogg");
    // ファイル埋め込みループ位置がある場合、同値なら省略し、先頭（0 秒）へ戻した場合は明示的に 0s を出力する
    const tagged = defaultMarks({ start: 5, end: 50 }, 100);
    expect(loopEdits(lines("@bgm a.ogg"), { start: 5, end: 50 }, tagged, spec)).toEqual([]);
    expect(loopEdits(lines("@bgm a.ogg"), { start: 0, end: 50 }, tagged, spec)[0]!.text).toBe("@bgm a.ogg loop-start=0s");
  });

  it("変わらない行は入れない（字面も触らない）", () => {
    expect(loopEdits(lines("@bgm  a.ogg   loop-start=1500ms"), { start: 1.5, end: 100 }, defaults, spec)).toEqual([]);
  });

  it("式で書いた位置も置き換える", () => {
    expect(loopEdits(lines("@bgm a.ogg loop-start=(game.x)"), { start: 2, end: 100 }, defaults, spec)[0]!.text).toBe("@bgm a.ogg loop-start=2s");
  });
});

describe("再生位置", () => {
  const marks = { start: 2, end: 5 };

  it("終わりまでは進み、終わりから先は開始へ戻って回る", () => {
    expect(loopPosition(0, 4, marks)).toBe(4);
    expect(loopPosition(0, 5, marks)).toBe(2);
    expect(loopPosition(4, 2, marks)).toBe(3);
    expect(loopPosition(4, 5, marks)).toBe(3);
  });

  it("終わりより後ろからは鳴らさず、開始から", () => {
    expect(playOffset(1, marks)).toBe(1);
    expect(playOffset(6, marks)).toBe(2);
  });

  it("時刻の字面", () => {
    expect(formatClock(83.456)).toBe("1:23.46");
    expect(formatClock(0)).toBe("0:00.00");
  });
});

describe("波形の材料", () => {
  it("区間ごとの最小と最大（すべてのチャンネルから）", () => {
    const left = new Float32Array([0.5, -0.25, 0, 0]);
    const right = new Float32Array([0, 0, 0.75, -1]);
    const p = computePeaks([left, right], 2);
    expect([...p.max]).toEqual([0.5, 0.75]);
    expect([...p.min]).toEqual([-0.25, -1]);
  });

  it("標本が無ければ 0", () => {
    const p = computePeaks([], 3);
    expect([...p.max]).toEqual([0, 0, 0]);
  });
});
