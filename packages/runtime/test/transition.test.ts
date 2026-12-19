import { describe, expect, it } from "vitest";
import { READ_KEY } from "@liminalia/lang";
import { createState, createStep, HeadlessHost, Runtime, type RuntimeSnapshot } from "../src/index.ts";

describe("実行中の状態と保存データの独立性", () => {
  it("公開 step は元の辞書や代入値を変更しない", () => {
    const step = createStep();
    const source = createState("a");
    source.game = { user: { items: [1] } };
    source.visits = { a: 3 };
    source.system[READ_KEY] = { a: true };
    const expected = structuredClone(source);
    const item = { score: 5 };
    const changed = step(source, { type: "assign", scope: "game", keys: ["user", "items", 2], value: item, operator: "=" });
    item.score = 9;
    expect(changed.next.game).toStrictEqual({ user: { items: [1, null, { score: 5 }] } });
    const visited = step(source, { type: "visit", key: "__proto__" }).next;
    expect(visited.visits).toStrictEqual({ a: 3, ["__proto__"]: 1 });
    expect(visited.system[READ_KEY]).toStrictEqual({ a: true, ["__proto__"]: true });
    expect(source).toStrictEqual(expected);
  });

  it("代入エラーは部分的な更新を残さず、前のセーブや冒頭の値を変えない", async () => {
    const runtime = new Runtime(new HeadlessHost({ loadSource: async () => "# s\n@set game.n += 1\n本文。\n# t\n@set game.n += 1" }));
    const saved: RuntimeSnapshot[] = [];
    runtime.onVariableChange(() => saved.push(runtime.save()));
    await runtime.start("a");
    const first = saved.find((s) => s.game.n === 1)!;
    expect(first.visits).toEqual({ a: 1, "a#s": 1 });
    expect(runtime.save().visits).toEqual({ a: 1, "a#s": 1, "a#t": 1 });
    expect(runtime.state.game.n).toBe(2);
    const incoming = { list: [2] };
    runtime.setVariable("game.data", incoming);
    incoming.list[0] = 3;
    expect(() => runtime.setVariable("game.data.list.10003", 4)).toThrow();
    expect(() => runtime.setVariable("game.invalid.value", NaN)).toThrow();
    expect(() => runtime.setVariable("game.__proto__.changed", true)).toThrow();
    expect(runtime.state.game).toStrictEqual({ n: 2, data: { list: [2] } });
    expect(first.game).toStrictEqual({ n: 1 });
  });

  it("プレビューは未変更の既読を共有し、直接更新も検出する。通常のセーブは常に独立する", async () => {
    const runtime = new Runtime(new HeadlessHost({ loadSource: async () => "# s\n本文。" }), { fastHeadless: true });
    await runtime.start("a");
    runtime.setVariable("game.n", [1, 2]);
    const prev = runtime.historySnapshot();
    expect(runtime.historySnapshot(prev).visits).toBe(prev.visits);
    expect(runtime.save().visits).not.toBe(runtime.state.visits);
    (runtime.state.game.n as number[])[1] = 4;
    runtime.state.visits!["a#s"] = 7;
    runtime.system[READ_KEY] = { b: true };
    const next = runtime.historySnapshot(prev);
    expect(next).toStrictEqual(runtime.save());
    expect(prev.game.n).toEqual([1, 2]);
    expect(prev.visits!["a#s"]).toBe(1);
    expect(prev.system[READ_KEY]).toEqual({ a: true, "a#s": true });
  });
});
