import { describe, expect, it } from "vitest";
import { CORE_COMMANDS, type CommandSpec } from "@liminalia/lang";
import { classifyLines } from "../src/client/model/lines.ts";
import { cueGroups } from "../src/client/model/cues.ts";
import { formatMs, instructionIndex, pageAt, pageLines, setDuration, setWait, shiftStart, snapMs, sceneTimeline, TIMELINE_PAGE_HOLD, timelineModel, waitsOf } from "../src/client/model/timeline.ts";

const specs = new Map<string, CommandSpec>(CORE_COMMANDS.map((s) => [s.name, s]));
const spec = (name: string) => specs.get(name)!;
const speakers = ["ミナ"];

const model = (lines: string[], page: number) => {
  const table = classifyLines(lines, speakers);
  return timelineModel(lines, table, cueGroups(table), page, (n) => specs.get(n));
};

describe("タイムライン", () => {
  const lines = ["# a", "@bg room.png time=1s", "@wait 500ms", "@chara ミナ smile time=400ms", "ミナ「やあ」", "", "@quake time=300ms", "二つ目"];

  it("カーソルのページと、ページの並び", () => {
    const table = classifyLines(lines, speakers);
    const groups = cueGroups(table);
    expect(pageAt(table, groups, 3)).toBe(5);
    expect(pageAt(table, groups, 5)).toBe(5);
    expect(pageAt(table, groups, 1)).toBeNull();
    expect(pageLines(table)).toEqual([5, 8]);
  });

  it("本文をまたぐ時間軸を作り、分岐とラベルで区切る", () => {
    const script = [...lines, "@jump #later", "# later", "別のシーン。"];
    const table = classifyLines(script, speakers);
    const timeline = sceneTimeline(script, table, cueGroups(table), 8, (n) => specs.get(n), () => 40);
    expect(timeline.span).toEqual([5, 8]);
    const nextCut = timeline.flow.lanes.flatMap((lane) => lane.blocks).find((block) => block.line === 7);
    expect(nextCut?.start).toBeGreaterThanOrEqual(TIMELINE_PAGE_HOLD + 1900);
    expect(timeline.edits.has(7)).toBe(true);
  });

  it("帯の開始と長さ、書き換えられるところ", () => {
    const m = model(lines, 5);
    expect(m.lines).toEqual([2, 3, 4]);
    const blocks = m.flow.lanes.flatMap((l) => l.blocks).sort((a, b) => a.line - b.line);
    // @bg はデフォルトで完了待機するため、@wait は 1000ms から、後続の立ち絵は 1500ms から開始される
    expect(blocks.map((b) => [b.line, b.start, b.duration])).toEqual([
      [2, 0, 1000],
      [3, 1000, 500],
      [4, 1500, 400],
    ]);
    expect(m.edits.get(2)).toEqual({ param: "time", canWait: true, earlier: 0 });
    expect(m.edits.get(4)).toEqual({ param: "time", canWait: true, earlier: 500 });
    expect(m.edits.get(3)).toEqual({ param: "time", canWait: false, earlier: 0 });
  });

  it("長さを書き換える（既定と同じなら書かない）", () => {
    expect(setDuration("@chara ミナ smile time=400ms", spec("chara"), 1500)).toBe("@chara ミナ smile time=1500ms");
    expect(setDuration("  @bg room.png", spec("bg"), 2000)).toBe("  @bg room.png time=2s");
    expect(setDuration("@wait 500ms", spec("wait"), 800)).toBe("@wait 800ms");
    expect(setDuration("@chara-hide-all", spec("chara-hide-all"), Number(spec("chara-hide-all").params.time?.default?.replace("ms", "")))).toBe("@chara-hide-all");
  });

  it("待つ・待たないを書き換える", () => {
    expect(setWait("@chara ミナ smile", spec("chara"), true)).toBe("@chara ミナ smile wait=true");
    expect(setWait("@chara ミナ smile wait=true", spec("chara"), false)).toBe("@chara ミナ smile");
    expect(waitsOf("@bg room.png", spec("bg"))).toBe(true);
    expect(waitsOf("@bg room.png wait=false", spec("bg"))).toBe(false);
  });

  it("開始をずらす: 直前の @wait を伸び縮みさせ、無くなれば行を消す", () => {
    const later = shiftStart(lines, [2, 3, 4], 4, 250, spec("wait"))!;
    expect(later.lines[2]).toBe("@wait 750ms");
    expect(later.line).toBe(4);
    const gone = shiftStart(lines, [2, 3, 4], 4, -500, spec("wait"))!;
    expect(gone.lines.slice(1, 4)).toEqual(["@bg room.png time=1s", "@chara ミナ smile time=400ms", "ミナ「やあ」"]);
    expect(gone.line).toBe(3);
  });

  it("開始をずらす: @wait が無ければ後ろへずらすときだけ前に足す", () => {
    const added = shiftStart(lines, [2, 3, 4], 2, 1000, spec("wait"))!;
    expect(added.lines.slice(1, 3)).toEqual(["@wait 1s", "@bg room.png time=1s"]);
    expect(added.line).toBe(3);
    expect(shiftStart(lines, [2, 3, 4], 2, -100, spec("wait"))).toBeNull();
  });

  it("長さの字面と刻み", () => {
    expect(formatMs(1000)).toBe("1s");
    expect(formatMs(1250)).toBe("1250ms");
    expect(formatMs(0)).toBe("0ms");
    expect(snapMs(1260)).toBe(1250);
  });

  it("再生を始める命令の番号（ファイルの実行単位の中の位置）", () => {
    const text = lines.join("\n");
    // 行構成: # a（ラベル）、@bg、@wait、@chara、台詞、@quake、地の文
    expect(instructionIndex(text, "start", speakers, 2)).toBe(1);
    expect(instructionIndex(text, "start", speakers, 7)).toBe(5);
    expect(instructionIndex(text, "start", speakers, 6)).toBe(-1);
  });
});
