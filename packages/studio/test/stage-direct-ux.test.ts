import { describe, expect, it } from "vitest";
import { clearScopedHunkNotes, hunkTouchesProse, inlineDiff, previewInlineHunk, setScopedHunkNote } from "../src/client/model/agent-inline.ts";
import { commentsNote, resolveStageMarkLine } from "../src/client/model/review-marks.ts";
import { computeStageSnapshot, formatStageSnapshot } from "../src/server/consult/stage-context.ts";
import { cleanStageMark } from "../src/server/reviews.ts";

describe("プレビュー状態の畳み込み（@chara-act と keep-mask）", () => {
  it("残る姿勢（pose）と繰り返し所作（loop）を保持し、表情変更で引き継ぎ、@chara-act-off で解除する", () => {
    const lines = [
      "@bg hill_dusk.webp",
      "@chara アカリ normal at=center",
      "@chara-act アカリ nod",
      "@chara-act アカリ step-back",
      "@chara-act アカリ shiver",
      "@chara アカリ surprised",
      "アカリ「えっ……」",
      "@chara-act-off アカリ only=loop",
      "@chara-act-off",
    ];
    // 3 行目の nod は単発アクションのため状態に残らない
    expect(computeStageSnapshot(lines, 3).characters[0]).toEqual({ who: "アカリ", variant: "normal", at: "center" });
    // 6 行目で表情差分が変わっても step-back と shiver は維持される
    const snap6 = computeStageSnapshot(lines, 6);
    expect(snap6.characters[0]).toEqual({
      who: "アカリ",
      variant: "surprised",
      at: "center",
      pose: "step-back",
      loop: "shiver",
    });
    expect(formatStageSnapshot(snap6)).toContain("アカリ（差分=surprised、位置=center、姿勢=step-back、所作=shiver）");
    // 8 行目でループアクションのみ解除される
    expect(computeStageSnapshot(lines, 8).characters[0]).toEqual({
      who: "アカリ",
      variant: "surprised",
      at: "center",
      pose: "step-back",
    });
    // 9 行目で全アクションが解除される
    expect(computeStageSnapshot(lines, 9).characters[0]).toEqual({
      who: "アカリ",
      variant: "surprised",
      at: "center",
    });
  });

  it("@scene-change keep-mask=true のときは暗転状態（masked）を維持する", () => {
    const kept = computeStageSnapshot(["@mask", "@scene-change hill_night.webp keep-mask=true"], 2);
    expect(kept.masked).toBe(true);
    const cleared = computeStageSnapshot(["@mask", "@scene-change hill_night.webp"], 2);
    expect(cleared.masked).toBe(false);
  });
});

describe("プレビューコメントの矢印と定義元行（cleanStageMark / commentsNote）", () => {
  it("矢印（arrow）と定義元コマンド行（sourceAt）を検証して保持し、AI 依頼用の文面に整形する", () => {
    const mark = cleanStageMark({
      x: 0.50123,
      y: 0.34987,
      arrow: { toX: 0.78111, toY: 0.35222 },
      element: { kind: "sprite", name: "アカリ" },
      sourceAt: { file: "start", line: 26 },
    });
    expect(mark).toEqual({
      x: 0.5012,
      y: 0.3499,
      arrow: { toX: 0.7811, toY: 0.3522 },
      element: { kind: "sprite", name: "アカリ" },
      sourceAt: { file: "start", line: 26 },
    });

    const note = commentsNote([
      {
        path: "scenario/start.lim",
        line: 30,
        lineText: "アカリ「少し距離を置こう」",
        element: "立ち絵 アカリ",
        sourceAt: { path: "scenario/start.lim", line: 26, lineText: "@chara アカリ normal" },
        arrow: "(50%, 35%) → (78%, 35%)",
        body: "一歩右へ下がる演出を入れる",
      },
    ]);
    expect(note).toContain("要素を出したコマンド行: scenario/start.lim 26 行目（@chara アカリ normal）");
    expect(note).toContain("プレビューの矢印: (50%, 35%) → (78%, 35%)");
  });
});

describe("インライン差分の演出のみ／本文変更あり判定（hunkTouchesProse）", () => {
  const speakers = ["アカリ", "ソウ"];

  it("コマンド行のみの挿入や変更は false（演出のみ）、台詞や地の文の変更は true（本文変更あり）を返す", () => {
    const base = [
      "@bg hill_dusk.webp",
      "@chara アカリ normal",
      "アカリ「着いた……っ。この坂、こんなに長かったっけ」 #line:a1",
      "　夕風が丘を吹き抜けた。",
      "ソウ「もう少し休もう」",
    ];
    const theirs = [
      "@bg hill_dusk.webp",
      "@chara アカリ surprised",
      "@chara-act アカリ step-back",
      "@camera zoom=1.08 time=400ms",
      "アカリ「着いた……っ。この坂、こんなに長かったっけ」 #line:a1",
      "　夕風が丘を吹き抜けた。",
      "ソウ「少しここで休んでいこうか」",
    ];
    const d = inlineDiff(base, theirs, base);
    expect(d.hunks).toHaveLength(2);
    // 1 つ目のハンク: @chara の表情変更と @chara-act / @camera の追加のみ（台詞は不変）のため演出変更のみと判定される
    expect(hunkTouchesProse(d.hunks[0]!, base, speakers)).toBe(false);
    // 2 つ目のハンク: ソウの台詞が書き換わっているため本文変更ありと判定される
    expect(hunkTouchesProse(d.hunks[1]!, base, speakers)).toBe(true);
  });

  it("ハンク単体プレビューは他のハンクを混ぜず、指定したハンクだけを適用する", () => {
    const baseSep = ["@bg day.webp", "　静かな朝。", "@chara アカリ normal", "アカリ「おはよう」"];
    const theirsSep = ["@bg night.webp", "　静かな朝。", "@chara アカリ smile", "アカリ「おはよう」"];
    const diffSep = inlineDiff(baseSep, theirsSep, baseSep);
    expect(diffSep.hunks).toHaveLength(2);
    // 2 つ目のハンク（立ち絵変更）のみ単体プレビューしても、背景は元の day.webp が維持される
    const preview = previewInlineHunk(baseSep, diffSep.hunks[1]!);
    expect(preview.line).toBe(3);
    expect(preview.text.split("\n")).toEqual(["@bg day.webp", "　静かな朝。", "@chara アカリ smile", "アカリ「おはよう」"]);
  });

  it("ハンク修正指示は案 ID とファイルごとに保持され、別ファイルへ移っても消えず送信対象だけ消せる", () => {
    const opening = "task-1\u0001opening";
    const ending = "task-1\u0001ending";
    let notes = setScopedHunkNote({}, opening, "h1", "台詞を残す");
    notes = setScopedHunkNote(notes, ending, "h2", "BGM を変えない");
    expect(notes[opening]?.h1).toBe("台詞を残す");
    expect(notes[ending]?.h2).toBe("BGM を変えない");
    // opening の指示だけを送信成功後にクリアしても ending の指示は残る
    notes = clearScopedHunkNotes(notes, opening);
    expect(notes[opening]).toBeUndefined();
    expect(notes[ending]?.h2).toBe("BGM を変えない");
    // 空白のみの入力はそのハンクの指示を削除する
    notes = setScopedHunkNote(notes, ending, "h2", "   ");
    expect(notes[ending]).toBeUndefined();
  });
});

describe("演出メモ挿入時の対象行追従（resolveStageMarkLine）", () => {
  it("定義行側に行が追加されて後ろにずれても元の対象行を追従する", () => {
    const edited = [
      "@bg hill_dusk.webp",
      "@chara アカリ normal",
      "@chara-act アカリ step-back",
      "@camera zoom=1.08",
      "アカリ「着いた……っ」 #line:a1",
    ];
    // 元々 3 行目にあった台詞が編集後に 5 行目へ移動しているケース
    expect(resolveStageMarkLine({ line: 3, text: "アカリ「着いた……っ」 #line:a1" }, edited)).toBe(5);
    // #line:ID が付与されていない行でも本文ハッシュで行移動に追従する
    expect(resolveStageMarkLine({ line: 2, text: "アカリ「着いた……っ」" }, [
      "@bg hill_dusk.webp",
      "@camera zoom=1.05",
      "@bgm dusk.ogg",
      "アカリ「着いた……っ」",
    ])).toBe(4);
  });

  it("対象の行が削除されて見つからないときは null を返す", () => {
    expect(resolveStageMarkLine({ line: 2, text: "アカリ「消された台詞」" }, ["@bg night.webp", "ソウ「別の台詞」"])).toBeNull();
  });
});
