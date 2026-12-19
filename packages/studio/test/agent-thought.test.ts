import { describe, expect, it } from "vitest";
import { allThoughtsOf, lastThoughtOf } from "../src/client/agents-thought.tsx";

describe("思考過程の取り出し（lastThoughtOf / allThoughtsOf）", () => {
  it("最新の非空 thought と全 thought の連結を取り出す", () => {
    const events = [
      { type: "thought" as const, text: "  最初の確認  " },
      { type: "tool" as const, id: "t1", title: "Read", status: "done" as const },
      { type: "thought" as const, text: "   " },
      { type: "thought" as const, text: "次の判断" },
    ];
    expect(lastThoughtOf({ events })).toBe("次の判断");
    expect(allThoughtsOf({ events })).toBe("最初の確認\n\n次の判断");
  });

  it("thought が無いか空文字だけのときは空文字を返す", () => {
    expect(lastThoughtOf({ events: [{ type: "thought", text: " \n " }] })).toBe("");
    expect(allThoughtsOf({ events: [] })).toBe("");
  });
});
