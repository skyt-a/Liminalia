import { describe, expect, it } from "vitest";
import { parse } from "@liminalia/lang";
import { scriptSpeakerCounts } from "../src/scene-speakers.ts";
import { classifyLines } from "../src/client/model/lines.ts";
import { lineSpeakerCounts, matchSpeaker, rankSpeakers } from "../src/client/model/speaker-ranking.ts";
import type { FileInfo } from "../src/protocol.ts";

const speakers = ["遠い人", "アカリ", "ソウ", "多数", "未登場"];
const file = (name: string, speakerCounts: Record<string, number>): FileInfo => ({ file: name, lines: 1, hash: "", labels: [], speakerCounts });

describe("話者補完の並び", () => {
  it("前後の近い台詞を先にし、そのほかは全ファイルの登場数順にする", () => {
    const lines = ["# scene", "ソウ「前」", "", "アカリ「後」", "# other", "遠い人「別場面」"];
    const table = classifyLines(lines, speakers);
    const files = [file("current", { ソウ: 500 }), file("other", { 多数: 20, 遠い人: 5, アカリ: 3 })];
    expect(rankSpeakers(speakers, table, 3, files, "current")).toEqual(["アカリ", "ソウ", "多数", "遠い人", "未登場"]);
    expect(lineSpeakerCounts(table)).toEqual({ ソウ: 1, アカリ: 1, 遠い人: 1 });
  });

  it("距離が同じなら全体の登場回数で決め、30 行より遠い台詞は全体の回数で並べる", () => {
    const table = classifyLines(["ソウ「前」", "", "アカリ「後」", ...Array(35).fill("地の文。"), "遠い人「遠く」"], speakers);
    const files = [file("other", { アカリ: 10, ソウ: 2, 遠い人: 100, 多数: 102 })];
    expect(rankSpeakers(speakers, table, 2, files, "current")).toEqual(["アカリ", "ソウ", "多数", "遠い人", "未登場"]);
  });

  it("分岐の中（@if の本文）と分岐の直後は同じ場面なので越え、ラベル、@jump、@return で止める", () => {
    const lines = [
      "遠い人「前の場面」",
      "# scene",
      "ソウ「前」",
      "@if game.x",
      "",
      "  アカリ「中」",
      "  @jump #other",
      "@end",
      "",
      "# other",
      "多数「次の場面」",
    ];
    const table = classifyLines(lines, speakers);
    const files = [file("other", { 多数: 20, 遠い人: 10 })];
    // @if ブロック先頭行: 直前のソウと同一分岐内のアカリを近傍話者として優先する（@jump 以降は除外）
    expect(rankSpeakers(speakers, table, 5, files, "current")).toEqual(["アカリ", "ソウ", "多数", "遠い人", "未登場"]);
    // @end の直後: 分岐内の @jump は通過しうるため越えて集計し、ラベル境界の前後にある別シーン（多数 / 遠い人）は集計しない
    expect(rankSpeakers(speakers, table, 9, files, "current")).toEqual(["アカリ", "ソウ", "多数", "遠い人", "未登場"]);
    // 同一フロー内の無条件 @jump や @return より後ろの行は近傍集計に含めない
    const jumped = classifyLines(["ソウ「前」", "@jump #x", "アカリ「後」", "", "@return", "多数「先」"], speakers);
    expect(rankSpeakers(speakers, jumped, 4, files, "current")).toEqual(["アカリ", "多数", "遠い人", "ソウ", "未登場"]);
    // @else 分岐内から見た場合、直前の then 分岐内の @jump はこの分岐のフローを遮断しない
    const branches = classifyLines(["# s", "ソウ「前」", "@if game.x", "  アカリ「一」", "  @jump #a", "@else", "", "@end"], speakers);
    expect(rankSpeakers(speakers, branches, 7, files, "current")).toEqual(["アカリ", "ソウ", "多数", "遠い人", "未登場"]);
  });

  it("@define の中と外は別の文脈なので、境目を越えない", () => {
    const table = classifyLines(["ソウ「外」", "@define m()", "  アカリ「中」", "", "@end", "", "多数「外」"], speakers);
    const files = [file("other", { 多数: 20, 遠い人: 10 })];
    expect(rankSpeakers(speakers, table, 4, files, "current")).toEqual(["アカリ", "多数", "遠い人", "ソウ", "未登場"]);
    expect(rankSpeakers(speakers, table, 6, files, "current")).toEqual(["多数", "遠い人", "アカリ", "ソウ", "未登場"]);
  });

  it("分岐やマクロの台詞を作品全体の数に含める", () => {
    const text = "アカリ「一」\n@if game.x\nソウ「二」\n@else\nソウ「三」\n@end\n@define say()\nアカリ「四」\n@end";
    expect(scriptSpeakerCounts(parse(text, "a", { speakers }))).toEqual({ アカリ: 2, ソウ: 2 });
  });

  it("一文字は先頭、複数文字は大文字小文字を区別せず途中を飛ばして探す", () => {
    expect(matchSpeaker("Minato", "m")).toEqual([0, 1]);
    expect(matchSpeaker("Minato", "i")).toBeNull();
    expect(matchSpeaker("Minato", "mto")).toEqual([0, 1, 4, 5, 5, 6]);
    expect(matchSpeaker("天野澄", "天澄")).toEqual([0, 1, 2, 3]);
  });
});
