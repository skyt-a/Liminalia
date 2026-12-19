import { expect, it } from "vitest";
import { check, createRegistry, parse, type CommandSpec } from "../src/index.ts";

it("引数の必須・択一・排他条件を行ごとに判定し、診断を仕様の順で返す", () => {
  const text = { type: { kind: "string" as const }, doc: "" };
  const frame: CommandSpec = {
    name: "frame", summary: "枠", positional: [], example: "@frame id=card image=card.png",
    params: {
      id: { ...text, required: true },
      hint: text,
      image: { ...text, requiredUnless: ["color"] },
      color: text,
      title: { ...text, redundantWith: ["left", "right"] },
      left: text,
      right: text,
    },
  };
  const script = parse(["@frame", "@frame id=a color=red", "@frame title=t left=l right=r", "@frame id=x image=pic title=t left=l", "@frame id=z image=pic title=t left=l right=r"].join("\n"), "test");
  const registry = createRegistry([frame]);
  const list = check(script, { registry });
  expect(list.map((d) => [d.line, d.code, d.message, d.column])).toEqual([
    [1, "missing-param", "@frame には id が必要です", undefined],
    [1, "missing-param", "@frame には image か color が必要です", undefined],
    [3, "missing-param", "@frame には id が必要です", undefined],
    [3, "missing-param", "@frame には image か color が必要です", undefined],
    [3, "redundant-param", "left と right を書いたときは title は使われません", 8],
    [5, "redundant-param", "left と right を書いたときは title は使われません", 23],
  ]);
  const free = createRegistry([{ ...frame, params: Object.fromEntries(Object.keys(frame.params).map((key) => [key, text])) }]);
  expect(check(script, { registry: free })).toEqual([]);
  expect(check(script, { registry })).toStrictEqual(list);
  const macro = parse("@define frame(key: string)\n　本文。\n@end\n@frame\n@frame key=a\n@frame", "test");
  expect(check(macro, { registry }).map((d) => [d.line, d.code])).toEqual([[1, "define-shadows-command"], [4, "missing-param"], [6, "missing-param"]]);
});
