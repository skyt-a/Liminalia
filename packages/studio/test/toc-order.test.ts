import { describe, expect, it } from "vitest";
import type { FileInfo, StoryMap } from "../src/protocol.ts";
import { folderItems, markerFileOrder, storyOrder } from "../src/client/panes/toc.tsx";

const file = (name: string): FileInfo => ({ file: name, lines: 1, hash: "", labels: [] });
const node = (id: string) => ({ id, file: id.split("#")[0]!, label: id.split("#")[1] ?? null, line: 1, end: 1, pages: 1, text: "", anchor: 1 });

describe("storyOrder", () => {
  it("はじめから移り先を書いた順にたどり、ファイルに初めて着いた順に並べる。たどり着かないものは名前順で別に返す", () => {
    const map: StoryMap = {
      entry: "p1",
      nodes: ["p1", "p1#end", "killer", "p2", "e10", "e2", "draft"].map(node),
      edges: [
        { from: "p1", to: "p1#end", kind: "next", line: 9 },
        { from: "p1", to: "killer", kind: "jump", line: 5 },
        { from: "killer", to: "p2", kind: "jump", line: 3 },
        { from: "p1#end", to: "e2", kind: "jump", line: 12 },
        { from: "p2", to: "e10", kind: "choice", line: 2 },
        { from: "p2", to: "nowhere", kind: "jump", line: 4, missing: true },
      ],
    };
    const r = storyOrder(["draft", "e10", "e2", "killer", "p1", "p2", "zz10", "zz9"].map(file), map);
    expect(r.reached.map((f) => f.file)).toEqual(["p1", "killer", "p2", "e10", "e2"]);
    expect(r.unreached.map((f) => f.file)).toEqual(["draft", "zz9", "zz10"]);
    const files = ["draft", "e10", "e2", "killer", "p1", "p2", "zz10", "zz9"].map(file);
    expect(markerFileOrder(files, "story", map).map((f) => f.file)).toEqual(["p1", "killer", "p2", "e10", "e2", "draft", "zz9", "zz10"]);
    expect(markerFileOrder(files, "name", map).map((f) => f.file)).toEqual(["draft", "e2", "e10", "killer", "p1", "p2", "zz9", "zz10"]);
    expect(markerFileOrder(files, "story", null).map((f) => f.file)).toEqual(markerFileOrder(files, "name", map).map((f) => f.file));
  });
});

describe("folderItems", () => {
  it("名前順のファイルにフォルダの見出しを挟み、たたんだフォルダの中は出さない", () => {
    const files = ["epilogue", "part1/a", "part1/chapter2/b", "part1/chapter2/c", "start"].map(file);
    expect(markerFileOrder(files, "name", null).map((f) => f.file)).toEqual(["part1/chapter2/b", "part1/chapter2/c", "part1/a", "epilogue", "start"]);
    const show = (closed: string[]) => folderItems(files, new Set(closed)).map((i) => (i.kind === "folder" ? `${"  ".repeat(i.depth)}${i.name}/(${i.files})` : `${"  ".repeat(i.depth)}${i.name}`));
    expect(show([])).toEqual(["part1/(3)", "  chapter2/(2)", "    b", "    c", "  a", "epilogue", "start"]);
    expect(show(["part1/chapter2"])).toEqual(["part1/(3)", "  chapter2/(2)", "  a", "epilogue", "start"]);
    expect(show(["part1"])).toEqual(["part1/(3)", "epilogue", "start"]);
  });
});
