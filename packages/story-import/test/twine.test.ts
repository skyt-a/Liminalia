import { describe, expect, it } from "vitest";
import { importTwine } from "../src/index.ts";
import { lower, type LowerOptions, type Node, type Section } from "../src/ir.ts";

const options: LowerOptions = {
  file: "book",
  counted: new Map(),
  end: "stop",
  onceVariable: (label) => "game.seen_" + label,
  issue: (issue) => { throw new Error(issue.message); },
};

describe("長いシナリオの取り込み", () => {
  it("循環する 5,000 節の Twine を末尾まで変換する", () => {
    const size = 5000;
    const input = Array.from({ length: size }, (_, i) => ":: Page" + i + "\n本文" + i + "。\n[[Page" + ((i + 1) % size) + "]]").join("\n\n");
    const result = importTwine(input);
    expect(result.files[0]!.text).toContain("本文4999。");
    expect(result.stats.choices).toBe(size);
  });

  it("深い循環に含まれる一度きりの選択だけにフラグを割り当てる", () => {
    const sections: Section[] = Array.from({ length: 10000 }, (_, i) => ({
      label: "s" + i, body: [{ k: "jump", target: { label: "s" + (i + 1) } }],
    }));
    const once = (to: string): Node => ({
      k: "choice", line: 1, fallback: null,
      options: [{ text: "進む", line: 1, label: null, once: true, cond: null, body: [{ k: "jump", target: { label: to } }] }],
    });
    sections[0]!.body = [once("s1")];
    sections.push({ label: "s10000", body: [once("s1")] });
    const lines = lower(sections, options, new Set());
    expect(lines.filter((l) => l.startsWith("@set"))).toEqual(["@set game.seen_s10000-c1 = true"]);
  });

  it("同じ深さのラベルを連続しても変換順を保つ", () => {
    const body: Node[] = Array.from({ length: 12000 }, (_, i) => ({ k: "label", name: "s" + i }));
    const lines = lower([{ label: null, body }], options, new Set());
    expect(lines.filter((l) => l.startsWith("# "))).toEqual(body.map((_, i) => "# s" + i));
    expect(lines.at(-1)).toBe("@stop");
  });
});
