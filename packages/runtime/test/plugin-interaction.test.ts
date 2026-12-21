import { compileInteraction, createState, createStep, HeadlessHost, routeCoverage, Runtime, stepInteraction, type RuntimeSnapshot, type SaveData } from "@liminalia/runtime";
import { combinePlugins } from "@liminalia/plugin-host";
import { describe, expect, it } from "vitest";
import plugin, { stampChallenge } from "../../../examples/stamp-plugin/src/commands.ts";

const declaration = stampChallenge.interaction!;
const contract = compileInteraction(declaration);
const loadSource = async () => [
  "@set system.profile = 3",
  "@set temp.mark = 7",
  "@stamp-challenge",
  "@if game.stampMatched",
  "一致。",
  "@else",
  "未確認。",
  "@end",
].join("\n");
const commands = combinePlugins([plugin]).implementations;

function start(): RuntimeSnapshot {
  return {
    ...createState("main", 23),
    plugins: { [contract.id]: { version: contract.version, state: contract.initial() } },
    interaction: { command: stampChallenge.name, pluginId: contract.id, position: { unit: "main", index: 0 }, args: {} },
  };
}

describe("宣言された独自画面", () => {
  it("各操作後の JSON 往復と独立実行で状態・効果が一致する", () => {
    const go = (snapshot: RuntimeSnapshot, event: string) => stepInteraction(contract, snapshot, { type: "plugin", pluginId: contract.id, event });
    const initial = start();
    let live = initial;
    let restored = start();
    for (const event of ["blue", "red", "submit"]) {
      const result = go(live, event);
      const roundTrip = JSON.parse(JSON.stringify(restored)) as RuntimeSnapshot;
      expect(go(roundTrip, event)).toStrictEqual(result);
      expect(go(live, event)).toStrictEqual(result);
      live = result.next;
      restored = go(roundTrip, event).next;
    }
    expect(initial).toStrictEqual(start());
    expect(live.game.stampMatched).toBe(true);
    expect(live.interaction).toBeNull();
  });

  it("画面途中のセーブを開くと操作済みの印が残り、スコープを上書きできる", async () => {
    const first = new HeadlessHost({ loadSource, choices: [0], whenChoicesRunOut: "stop" });
    const runtime = new Runtime(first, { commands });
    const profile = { profile: 1 };
    runtime.system = profile;
    await runtime.start("main");
    expect(profile.profile).toBe(1);
    const saved = JSON.parse(JSON.stringify(runtime.save())) as SaveData;
    expect(saved).toMatchObject({ interaction: { pluginId: contract.id }, system: { profile: 3 }, temp: { mark: 7 } });
    const second = new HeadlessHost({ loadSource, choices: [0, 0] });
    const restored = new Runtime(second, { commands });
    await restored.load(saved, { system: { profile: 9 } });
    expect(second.trace.filter((entry) => entry.type === "choice").map((entry) => entry.options)).toEqual([
      ["赤い印を見る", "照合をやめる"],
      ["照合する", "照合をやめる"],
    ]);
    expect(restored.state).toMatchObject({ game: { stampMatched: true }, system: { profile: 9 }, temp: { mark: 7 } });
  });

  it("全ルートテストで操作順の両方と成功・中断に到達する", async () => {
    const result = await routeCoverage({ entry: "main", loadSource, runtime: { commands }, runs: 16 });
    expect(result.complete).toBe(true);
    expect(result.reached.get("main")).toEqual(new Set([5, 7]));
    expect(result.runs.some((r) => r.merged)).toBe(true);
  });

  it("変数と乱数のステップは入力を変えず、再開後に同じ値と効果を返す", () => {
    const step = createStep([contract]);
    const initial = createState("main", 55);
    const inputs = [
      { type: "clock", ms: 100_000, offsetMinutes: -540 },
      { type: "assign", scope: "temp", keys: ["n"], operator: "=", value: [1] as [number] },
      { type: "assign", scope: "temp", keys: ["n", 3], operator: "+=", value: 5 },
      { type: "assign", scope: "system", keys: ["unlocks", "first"], operator: "=", value: true },
      { type: "random" },
    ] as const;
    let snapshot = initial;
    for (const input of inputs) {
      const before = JSON.stringify(snapshot);
      const direct = step(snapshot, input);
      expect(step(JSON.parse(before), input)).toStrictEqual(direct);
      expect(JSON.stringify(snapshot)).toBe(before);
      snapshot = direct.next;
    }
    expect(snapshot).toMatchObject({ temp: { n: [1, null, null, 5] }, system: { unlocks: { first: true } } });
  });

  it("不正な状態とプラグイン式の関数呼び出しを拒否する", () => {
    expect(() => compileInteraction({ ...declaration, initialState: { blue: true } })).toThrow(/schema/);
    expect(() => compileInteraction({ ...declaration, screens: { inspect: [
      { id: "x", label: "x", next: null, when: "random() > 0" },
    ] } })).toThrow(/Calls/);
    expect(() => stepInteraction(contract, start(), { type: "plugin", pluginId: contract.id, event: "submit" })).toThrow(/Unavailable/);
  });
});

it("旧版の操作中・終了後の状態を明示的に移行し、入力セーブを変更しない", async () => {
  const migrated = compileInteraction({ ...declaration, version: 2, migrations: [
    { from: 1, state: "{ blue: state.old, red: false }", screens: { oldScreen: "inspect" } },
  ] });
  const old = new Runtime(new HeadlessHost({ loadSource, whenChoicesRunOut: "stop" }), { commands });
  await old.start("main");
  for (const screen of ["oldScreen", null]) {
    const saved = old.save();
    if (!screen) saved.interaction = null;
    saved.plugins![contract.id] = { version: 1, state: { screen, value: { old: true } } };
    const copy = structuredClone(saved);
    const runtime = new Runtime(new HeadlessHost({ loadSource, whenChoicesRunOut: "stop" }), {
      commands: commands.map((cmd) => cmd.interaction?.id === contract.id ? { ...cmd, interaction: migrated } : cmd),
    });
    if (!screen) saved.position = { unit: "main", index: 3 };
    const before = structuredClone(saved);
    expect((await runtime.load(saved)).reason).not.toBe("error");
    expect(runtime.save().plugins![contract.id]).toMatchObject({ version: 2, state: { screen: screen ? "inspect" : null, value: { blue: true, red: false } } });
    expect(saved).toEqual(before);
    copy.plugins![contract.id]!.version = 3;
    expect((await runtime.load(copy)).reason).toBe("error");
    expect(runtime.save().plugins![contract.id]!.version).toBe(2);
  }
  expect(() => migrated.migrate!(1, { screen: "oldScreen", value: { old: 123 } })).toThrow(/schema/);
});
