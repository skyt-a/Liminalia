import { describe, expect, it } from "vitest";
import type { PlaytestChoice, PlaytestPage, PlaytestReaction, PlaytestRetry, PlaytestTurn } from "@liminalia/editor/playtest-types";
import type { StageState } from "@liminalia/runtime";
import { answeredUpto, frameDelay, frameOfPage, framePage, frameStill, latestFrame, stillOf, watchFrames } from "../src/client/model/playtest-watch.ts";

/** AI テストプレイ観戦プレビューのフレーム再生順と静止画解決ロジック（model/playtest-watch.ts）のテスト。 */

const page = (n: number, line: number, text = `p${n}`, scene?: number): PlaytestPage => ({ n, file: "start", line, speaker: null, text, ...(scene !== undefined ? { scene } : {}) });
const choice = (after: number, line: number, options: string[], picked: number): PlaytestChoice => ({ after, file: "start", line, options, picked, reason: "r" });
const reaction = (p: PlaytestPage, kind: PlaytestReaction["kind"], text: string): PlaytestReaction => ({ id: `${p.n}${kind}`, page: p.n, kind, text, file: p.file, line: p.line, source: p.text });
const turn = (from: number, to: number): PlaytestTurn => ({ from, to, interest: 2 });

describe("再生の並び", () => {
  it("答えの届いたページまでを読んだ順に並べ、選択肢は直前のページのあとに置く（答えを待っている区切りは入れない）", () => {
    const ps = [page(1, 2), page(2, 3), page(3, 5), page(4, 9)];
    const frames = watchFrames({ pages: ps, reactions: [reaction(ps[1]!, "moved", "よかった"), reaction(ps[3]!, "odd", "まだ届いていない")], choices: [choice(2, 4, ["a", "b"], 1)], turns: [turn(1, 2), turn(3, 3)] });
    expect(frames.map((f) => (f.kind === "page" ? `p${f.page.n}:${f.reactions.length}` : `c${f.choice.line}`))).toEqual(["p1:0", "p2:1", "c4", "p3:0"]);
    expect(answeredUpto({ turns: [turn(1, 2), turn(3, 3), { from: 4, to: 3, interest: 2 }] })).toBe(3);
    expect(frames.map(framePage)).toEqual([1, 2, 2, 3]);
    expect(frameOfPage(frames, 2)).toBe(1);
    expect(frameOfPage(frames, 9)).toBe(3);
    expect(latestFrame(frames, { turns: [turn(1, 2), turn(3, 3)] })).toBe(3);
  });

  it("バッドエンドから戻って選び直した選択肢は、元の選択肢が出たときの画面に重ね、位置はバッドエンドまで読んだページのまま", () => {
    const ps = [page(1, 2, "どちらへ行く？", 0), page(2, 9, "暗くて道が分からない", 1), page(3, 15, "星が見える", 2)];
    const retries: PlaytestRetry[] = [{ after: 2, choices: 1, ending: { kind: "bad", title: "迷子", bad: true }, at: { file: "start", line: 10 }, back: 0 }];
    const frames = watchFrames({ pages: ps, reactions: [], choices: [choice(1, 3, ["森へ", "丘へ"], 0), choice(2, 3, ["森へ", "丘へ"], 1)], turns: [turn(1, 3)], retries });
    expect(frames.map((f) => (f.kind === "page" ? `p${f.page.n}` : `c${f.choice.picked}`))).toEqual(["p1", "c0", "p2", "c1", "p3"]);
    // バックトラック後の再選択フレームは分岐元ページ（ページ 1）の画面上に重ねて表示し、初回選択や通常ページはそれぞれの直前ページ画面を使う
    expect(frames.map((f) => frameStill(f)?.n ?? null)).toEqual([1, 1, 2, 1, 3]);
    expect(frames.map(framePage)).toEqual([1, 1, 2, 2, 3]);
  });

  it("選び直した選択肢が戻った先と違う所に出たとき（読み込んでも選択肢が出直さなかった）は、直前のページの画面のまま", () => {
    const ps = [page(1, 2), page(2, 9), page(3, 20)];
    const retries: PlaytestRetry[] = [{ after: 2, choices: 1, ending: { kind: "bad", bad: true }, at: null, back: 0 }];
    const frames = watchFrames({ pages: ps, reactions: [], choices: [choice(1, 3, ["a", "b"], 0), choice(2, 18, ["c", "d"], 0)], turns: [turn(1, 3)], retries });
    expect(frames.map((f) => frameStill(f)?.n ?? null)).toEqual([1, 1, 2, 2, 3]);
  });

  it("コマを出しておく時間は字数で決め、速さを掛け、長すぎても上限で次へ", () => {
    const short = { kind: "page" as const, page: page(1, 2, "あ"), reactions: [] };
    const long = { kind: "page" as const, page: page(1, 2, "あ".repeat(1000)), reactions: [] };
    expect(frameDelay(short, "normal")).toBe(955);
    expect(frameDelay(short, "fast")).toBeLessThan(frameDelay(short, "normal"));
    expect(frameDelay(long, "normal")).toBe(14_000);
  });

  it("舞台の控えに、そのページの本文を戻す（思考中は本文とメッセージウィンドウを隠す）", () => {
    const scene = { window: true, nvl: false, noclickPage: { speaker: null, parts: [] } } as unknown as StageState;
    const shown = stillOf(scene, page(3, 5, "一行目\n二行目"));
    expect(shown.noclickPage?.parts.filter((x) => "text" in x).map((x) => ("text" in x ? x.text : ""))).toEqual(["一行目", "二行目"]);
    expect(stillOf(scene, null, true).window).toBe(false);
    expect(stillOf(scene, null, true).noclickPage).toBeUndefined();
  });
});
