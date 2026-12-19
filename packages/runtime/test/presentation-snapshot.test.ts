import { describe, expect, it } from "vitest";
import { createState, createStep, HeadlessHost, Runtime, type CommandImpl, type RuntimeSnapshot } from "../src/index.ts";

const json = (snapshot: RuntimeSnapshot): RuntimeSnapshot => JSON.parse(JSON.stringify(snapshot));

describe("台本の入力待ちを保存する", () => {
  it("選択肢は表示後のシードと候補を保ち、選択と時間切れを同じ遷移で扱う", async () => {
    const source = '@choice timeout=1s default=2\n- {= random()} -> #a\n- 二 -> #b\n@end\n# a\n一。\n@stop\n# b\n二。';
    const loadSource = async () => source;
    const host = new HeadlessHost({ loadSource });
    const runtime = new Runtime(host, { seed: 33 });
    let saved: RuntimeSnapshot | undefined;
    host.choose = async () => {
      saved = runtime.save({ choiceRemaining: 77 });
      runtime.stop();
      return null;
    };
    await runtime.start("a");
    expect(saved!.choice?.options.map((o) => o.text)).toEqual([expect.any(String), "二"]);
    expect(saved!.choice?.fallback).toBe(1);
    expect(saved!.choice?.timeout).toBe(77);
    const step = createStep();
    const timedOut = { type: "choose", selected: null, timedOut: true } as const;
    const direct = step(saved!, timedOut);
    expect(step(json(saved!), timedOut)).toStrictEqual(direct);
    expect(direct.effects).toEqual([{ type: "choice-result", selected: 1, stop: false }]);

    const second = new HeadlessHost({ loadSource, choices: [1] });
    const resumed = new Runtime(second, { seed: 33 });
    await resumed.load(json(saved!));
    expect(second.trace.find((event) => event.type === "choice")).toMatchObject({ options: saved!.choice!.options.map((o) => o.text) });
    expect(resumed.state.seed).toBe(saved!.seed);
    expect(resumed.state.chosen).toEqual({ 二: 1 });
  });

  it("表示済みの台詞を再開しても、文中の命令と式を再実行しない", async () => {
    const loadSource = async () => "前{@count}後{= game.count}";
    let calls = 0;
    const commands: CommandImpl[] = [{
      spec: { name: "count", positional: [], params: {}, summary: "", example: "" },
      run(_args, ctx) {
        calls++;
        ctx.runtime.setVariable("game.count", calls);
      },
    }];
    const host = new HeadlessHost({ loadSource });
    const runtime = new Runtime(host, { commands });
    let saved: RuntimeSnapshot | undefined;
    host.waitClick = async () => { saved = runtime.save(); };
    await runtime.start("a");
    const snapshot = json(saved!);
    expect(snapshot.dialogue?.page.parts).toHaveLength(3);
    const step = createStep();
    const input = { type: "advance-dialogue", keep: "none" } as const;
    expect(step(snapshot, input)).toStrictEqual(step(saved!, input));

    const second = new HeadlessHost({ loadSource });
    const resumed = new Runtime(second, { commands });
    await resumed.load(snapshot);
    expect(second.trace.find((event) => event.type === "page")).toMatchObject({ text: "前後1" });
    expect(calls).toBe(1);
    expect(resumed.state.game.count).toBe(1);
  });

  it("文中のクリック待ちは、保存した後ろの断片から続ける", async () => {
    const loadSource = async () => "前{@mark}{click}後{@mark}";
    let calls = 0;
    const commands: CommandImpl[] = [{
      spec: { name: "mark", positional: [], params: {}, summary: "", example: "" },
      run() { calls++; },
    }];
    const host = new HeadlessHost({ loadSource });
    const runtime = new Runtime(host, { commands });
    let saved: RuntimeSnapshot | undefined;
    host.waitClick = async () => {
      saved = runtime.save();
      runtime.stop();
    };
    await runtime.start("a");
    expect(saved!.dialogue?.continuation).toBeDefined();
    expect(calls).toBe(1);

    const second = new HeadlessHost({ loadSource });
    const resumed = new Runtime(second, { commands });
    await resumed.load(json(saved!));
    expect(second.trace.find((event) => event.type === "page")).toMatchObject({ text: "前後" });
    expect(calls).toBe(2);
  });

  it("セーブは JSON の往復で欠落する値を受け取らない", () => {
    const runtime = new Runtime(new HeadlessHost({ loadSource: async () => "" }));
    runtime.state = createState("a");
    runtime.state.stage.extra.bad = new Date(0) as unknown as never;
    expect(() => runtime.save()).toThrow(/JSON/);
    runtime.state.stage.extra.bad = Number.POSITIVE_INFINITY;
    expect(() => runtime.save()).toThrow(/JSON/);
    delete runtime.state.stage.extra.bad;
    expect(json(runtime.save())).toStrictEqual(runtime.save());
  });
});
