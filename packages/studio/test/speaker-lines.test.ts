import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { castUsage } from "../src/server/manage.ts";
import { speakerLines } from "../src/server/speaker-lines.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { filterSpeakerLines, groupByFile } from "../src/client/model/speaker-lines.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let dir: string;
let ws: StudioWorkspace;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-says-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  ws = await StudioWorkspace.open(loadProject(dir));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("話者ごとの台詞", () => {
  it("ファイルの名前順（数字は数として）・行の順に、指定した話者の台詞だけを返す", async () => {
    const speaker = ws.castFile.speakers[0]!;
    writeFileSync(join(dir, "scenario/part10.lim"), `${speaker}「十の台詞」\n`);
    writeFileSync(join(dir, "scenario/part2.lim"), `　地の文。\n${speaker}「二の{r 漢字|かんじ}の台詞」\n@if (true)\n${speaker}「条件の中」\n@end\n`);
    ws = await StudioWorkspace.open(loadProject(dir));
    const lines = speakerLines(ws, new Set([speaker]));
    const files = lines.map((l) => l.file);
    expect(files.indexOf("part2")).toBeLessThan(files.indexOf("part10"));
    expect(lines.filter((l) => l.file === "part2").map((l) => [l.line, l.text])).toEqual([
      [2, "「二の漢字の台詞」"],
      [4, "「条件の中」"],
    ]);
    expect(lines.every((l) => l.speaker === speaker)).toBe(true);
  });

  it("話者ごとの数は GET /cast/usage の台詞の数と同じ", () => {
    const usage = castUsage(ws);
    for (const [speaker, n] of Object.entries(usage.speakers)) expect(speakerLines(ws, new Set([speaker])).length).toBe(n);
  });

  it("話者を指定しなければ何も返さない", () => {
    expect(speakerLines(ws, new Set())).toEqual([]);
  });
});

describe("台詞の絞り込み", () => {
  const lines = [
    { file: "a", line: 1, speaker: "アカリ", text: "カタカナの台詞です" },
    { file: "a", line: 2, speaker: "アカリ", text: "Hello world" },
    { file: "b", line: 3, speaker: "ユイ", text: "ひらがなの台詞です" },
  ];

  it("空なら全部。カタカナとひらがな、大文字と小文字を区別しない", () => {
    expect(filterSpeakerLines(lines, "  ")).toHaveLength(3);
    expect(filterSpeakerLines(lines, "かたかな").map((l) => l.line)).toEqual([1]);
    expect(filterSpeakerLines(lines, "HELLO").map((l) => l.line)).toEqual([2]);
  });

  it("空白で区切ると、すべての言葉を含むもの（話者の名前も対象）", () => {
    expect(filterSpeakerLines(lines, "台詞 ゆい").map((l) => l.line)).toEqual([3]);
    expect(filterSpeakerLines(lines, "台詞 無い言葉")).toEqual([]);
  });

  it("ファイルごとにまとめ、順を保つ", () => {
    expect(groupByFile(lines).map((g) => [g.file, g.lines.length])).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
  });
});
