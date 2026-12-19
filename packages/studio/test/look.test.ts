import { describe, expect, it } from "vitest";
import type { StageMarks, StageTrack } from "../src/protocol.ts";
import { Look, marksIn } from "../src/client/look.tsx";

/** シーン一覧、シナリオ画面、進行状況ビューが持続トラックのデータから指定行範囲のステージ状態を抽出する処理（look.tsx の marksIn）のテスト。 */

const marks = (background: string | null, ...who: string[]): StageMarks => ({
  background,
  bgm: null,
  loopingSe: {},
  sprites: Object.fromEntries(who.map((w) => [w, { variant: "normal", appearance: "", at: "center", flip: false }])),
});

const track: StageTrack = {
  file: "start",
  hash: "x",
  how: "entry",
  states: [marks("dusk.png"), marks("dusk.png", "アカリ"), marks("night.png", "アカリ", "ソウ"), marks("night.png")],
  lines: { 23: 0, 27: 1, 30: 1, 45: 2, 60: 3 },
};

describe("marksIn", () => {
  it("範囲で最初に状態を持つ行の背景と、範囲の中で出ている人物（出た順）", () => {
    expect(marksIn(track, 15, 43)).toEqual({ background: "dusk.png", sprites: ["アカリ"], first: track.states[0] });
    expect(marksIn(track, 44, 70)).toMatchObject({ background: "night.png", sprites: ["アカリ", "ソウ"] });
  });

  it("範囲に状態が無ければ、その前の一番近い行の様子", () => {
    expect(marksIn(track, 31, 40)).toEqual({ background: "dusk.png", sprites: [], first: track.states[1] });
    expect(marksIn(track, 28, 28).first).toBe(track.states[1]);
  });

  it("どの状態より前の行・材料が無いときは何も出さない", () => {
    expect(marksIn(track, 1, 10)).toEqual({ background: null, sprites: [], first: null });
    expect(marksIn(null, 1, 100)).toEqual({ background: null, sprites: [], first: null });
  });
});

describe("話者名のキャスト名（Look.castOf）", () => {
  const look = new Look(() => "");
  look.cast = { ユイカ: { appearances: {} }, 高瀬陽一: { appearances: {} }, 高瀬美咲: { appearances: {} }, 瀬川ハル: { appearances: {} }, 白石: { appearances: {}, speaker: "ミナ" } };

  it("同じ名前・speaker で決まるものはそのまま", () => {
    expect(look.castOf("ユイカ")).toBe("ユイカ");
    expect(look.castOf("ミナ")).toBe("白石");
  });

  it("決まらなければ名前に話者名を含む人物。出ている人物を先に見て、全体では一人に決まるときだけ", () => {
    expect(look.castOf("ハル")).toBe("瀬川ハル");
    expect(look.castOf("高瀬")).toBeNull();
    expect(look.castOf("高瀬", ["高瀬陽一", "ユイカ"])).toBe("高瀬陽一");
    expect(look.castOf("???")).toBeNull();
  });
});
