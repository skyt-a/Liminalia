import { describe, expect, it } from "vitest";
import { classifyLines } from "../src/client/model/lines.ts";
import { rankRehearsalCast } from "../src/client/model/rehearsal-cast.ts";
import type { FileInfo } from "../src/protocol.ts";

const cast = [
  { id: "unused", speaker: "未登場" },
  { id: "other_major", speaker: "他話メイン" },
  { id: "same_file", speaker: "同ファイル" },
  { id: "near_after", speaker: "直後" },
  { id: "near_before", speaker: "直前" },
  { id: "in_range", speaker: "範囲内" },
  { id: "stage_b", speaker: "舞台B" },
  { id: "stage_a", speaker: "舞台A" },
];
const speakers = cast.map((c) => c.speaker);
const fileInfo = (name: string, speakerCounts: Record<string, number>): FileInfo => ({
  file: name,
  lines: 1,
  hash: "",
  labels: [],
  speakerCounts,
});

describe("rankRehearsalCast", () => {
  it("舞台上 → 選択範囲内 → 同シーン前後（前優先・近い順） → 同ファイル → 作品全体 → 元の順で並べる", () => {
    const lines = [
      "同ファイル「別シーン1」",
      "同ファイル「別シーン2」",
      "# current_scene",
      "直前「すぐ前」",
      "範囲内「選択中」",
      "直後「すぐ後ろ」",
    ];
    const table = classifyLines(lines, speakers);
    const files = [
      fileInfo("ep4", { 同ファイル: 1 }),
      fileInfo("ep1", { 他話メイン: 50, 未登場: 0 }),
    ];

    const ranked = rankRehearsalCast({
      cast,
      onStage: ["stage_a", "stage_b"],
      file: "ep4",
      from: 5,
      to: 5,
      table,
      files,
    });

    expect(ranked.map((c) => c.id)).toEqual([
      "stage_a",
      "stage_b",
      "in_range",
      "near_before",
      "near_after",
      "same_file",
      "other_major",
      "unused",
    ]);
  });

  it("table が無いときは onStage → 同ファイルの speakerCounts → 作品全体で並べる", () => {
    const files = [
      fileInfo("ep4", { 同ファイル: 3, 直前: 1 }),
      fileInfo("ep1", { 他話メイン: 40, 直後: 10 }),
    ];

    const ranked = rankRehearsalCast({
      cast,
      onStage: ["stage_b"],
      file: "ep4",
      from: 10,
      to: 15,
      table: null,
      files,
    });

    expect(ranked.map((c) => c.id)).toEqual([
      "stage_b",
      "same_file",
      "near_before",
      "other_major",
      "near_after",
      "unused",
      "in_range",
      "stage_a",
    ]);
  });

  it("castOf で別名義の話者も同一キャラに紐づけて順位付けする", () => {
    const lines = ["ニナ（仮）「テスト」", "地の文。"];
    const table = classifyLines(lines, ["ニナ（仮）", "他話メイン"]);
    const ranked = rankRehearsalCast({
      cast: [
        { id: "other", speaker: "他話メイン" },
        { id: "nina", speaker: "ニナ" },
      ],
      onStage: [],
      file: "ep4",
      from: 2,
      to: 2,
      table,
      files: [fileInfo("ep1", { 他話メイン: 100 })],
      castOf: (sp) => (sp === "ニナ（仮）" ? "nina" : sp === "他話メイン" ? "other" : null),
    });

    expect(ranked.map((c) => c.id)).toEqual(["nina", "other"]);
  });
});
