import { StringStream } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import { limParser } from "../src/client/editor/language.ts";

/** 各行を字句解析した [トークン文字列, ハイライト種別] の配列を返す（種別を持たない空白などは null）。 */
function tokens(lines: string[], speakers: string[] = ["ユイ"]): [string, string | null][][] {
  const parser = limParser(() => speakers);
  const state = parser.startState!(2);
  return lines.map((line) => {
    const out: [string, string | null][] = [];
    const stream = new StringStream(line, 2, 2);
    while (!stream.eol()) {
      const style = parser.token(stream, state);
      out.push([line.slice(stream.start, stream.pos), style]);
      stream.start = stream.pos;
    }
    return out;
  });
}

describe("エディタの色分け", () => {
  it("台詞、地の文、選択肢の行の終わりの #line:ID は本文に入れず、一つの印にする", () => {
    const [say, prose, , option] = tokens(["ユイ「おはよう」 #line:a1b2c3d4", "朝だった。 #line:b2c3d4e5", "@choice", "- 行く -> #go #line:c3d4e5f6", "@end"]);
    expect(say!.at(-1)).toEqual([" #line:a1b2c3d4", "lineId"]);
    expect(say!.map(([t]) => t).join("")).toBe("ユイ「おはよう」 #line:a1b2c3d4");
    expect(prose!.at(-1)).toEqual([" #line:b2c3d4e5", "lineId"]);
    expect(prose!.filter(([, s]) => s === "lineId")).toHaveLength(1);
    expect(option!.at(-1)).toEqual([" #line:c3d4e5f6", "lineId"]);
    expect(option!.find(([, s]) => s === "target")?.[0]).toBe(" -> #go");
  });

  it("ID の形でないものと、命令の行は本文や引数のまま", () => {
    const [bad, cmd] = tokens(["朝だった。 #line:あ", "@bg room.webp"]);
    expect(bad!.some(([, s]) => s === "lineId")).toBe(false);
    expect(cmd!.some(([, s]) => s === "lineId")).toBe(false);
  });
});
