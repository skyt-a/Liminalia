import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  check,
  checkPluginManifest,
  combinePlugins,
  CORE_COMMANDS,
  createRegistry,
  HeadlessHost,
  parse,
  Runtime,
} from "@liminalia/cli/testing";
import { buildPluginTemplate } from "../../../packages/studio/src/plugin-templates.ts";
import trainingPlugin from "../src/commands.ts";
import { isActionAffordable, simulatePlan, type MenuData } from "../src/shared.ts";

const { implementations, specs } = combinePlugins([trainingPlugin]);

const SAMPLE_DATA: MenuData = {
  menus: {
    week1: {
      title: "今週の育成スケジュール",
      greatScore: 60,
      slots: ["朝", "昼", "夜"],
      actions: [
        { id: "study", title: "戦術座学", staminaDelta: -20, scoreGain: 18, skillGain: 8 },
        { id: "practice", title: "実技鍛錬", staminaDelta: -35, scoreGain: 26, skillGain: 14 },
        { id: "intensive", title: "限界特訓", staminaDelta: -45, scoreGain: 36, skillGain: 20 },
        { id: "rest", title: "休息と整備", staminaDelta: 30, scoreGain: 4, skillGain: 4 },
        { id: "archive", title: "特別調査", staminaDelta: -25, scoreGain: 20, skillGain: 12, eventTarget: "#library_event" },
      ],
    },
  },
};

const SCRIPT = [
  "@set game.training_stamina = 100",
  "@set game.training_score = 10",
  "@set game.training_skill = 5",
  "@training-play week1 great=#great_end exhausted=#tired_end next=#normal_end",
  "# library_event",
  "図書室で特別調査を行った。",
  "@stop",
  "# great_end",
  "大成功を収めた。",
  "@stop",
  "# tired_end",
  "体力を使い果たした。",
  "@stop",
  "# normal_end",
  "予定通り訓練を終えた。",
  "@stop",
].join("\n");

describe("3コマ編成と予測ゲージ付き育成画面（@training-play）", () => {
  it("実画面（automated=false）では3コマ編成の確定後にのみ変数を一括更新し、ランク別ラベルへ分岐する", async () => {
    let staminaDuringPresent = -1;
    let scoreDuringPresent = -1;
    let skillDuringPresent = -1;
    const host = new HeadlessHost({
      loadSource: async () => SCRIPT,
      loadData: async (name) => (name === "training.json" ? SAMPLE_DATA : undefined),
    });
    host.automated = false;
    let runtime!: Runtime;
    const origPresent = host.present.bind(host);
    host.present = async (e) => {
      if (e.type === "command" && e.name === "training-play") {
        // 画面操作中（途中セーブ時点）はまだ game.* が書き換わっていないこと（巻き戻し純粋性）を検証
        staminaDuringPresent = Number(runtime.state.game.training_stamina ?? 100);
        scoreDuringPresent = Number(runtime.state.game.training_score ?? 0);
        skillDuringPresent = Number(runtime.state.game.training_skill ?? 0);
        // 朝: 限界特訓(-45,+36,+20) → 昼: 休息(+30,+4,+4) → 夜: 限界特訓(-45,+36,+20) => 体力 40, 成果 +76(>=60:大成功), 熟練 +44
        return ["intensive", "rest", "intensive"];
      }
      return origPresent(e);
    };
    runtime = new Runtime(host, {
      commands: implementations,
      loadData: async (name) => (name === "training.json" ? SAMPLE_DATA : undefined),
    });

    await runtime.start("chapter1");

    expect([staminaDuringPresent, scoreDuringPresent, skillDuringPresent]).toEqual([100, 10, 5]);
    expect(runtime.state.game).toMatchObject({
      training_stamina: 40,
      training_score: 86,
      training_skill: 49,
    });
    expect(host.trace.some((t) => t.type === "page" && t.text.includes("大成功を収めた"))).toBe(true);
  });

  it("体力制約と回復がコマ順で連動し、5の3乗（125通り）の組み合わせを4つの代表分岐へ集約して網羅検査できる", async () => {
    const menu = SAMPLE_DATA.menus!.week1!;
    // 朝と昼に限界特訓(-45,-45)を入れると残り体力10になり、夜は限界特訓(-45)が不可・休息(+30)が可能になる
    expect(isActionAffordable(menu, ["intensive", "intensive", null], 2, "intensive", 100)).toBe(false);
    expect(isActionAffordable(menu, ["intensive", "intensive", null], 2, "rest", 100)).toBe(true);
    // 昼に休息(+30)を挟めば体力85まで回復し、夜に再び限界特訓(-45)を選べる
    expect(isActionAffordable(menu, ["intensive", "rest", null], 2, "intensive", 100)).toBe(true);
    expect(simulatePlan(menu, ["intensive", "practice", "study"], 100)).toMatchObject({
      endStamina: 0,
      scoreGain: 80,
      rank: "exhausted",
    });

    const runChoice = async (choiceIndex: number) => {
      const host = new HeadlessHost({
        loadSource: async () => SCRIPT,
        loadData: async (name) => (name === "training.json" ? SAMPLE_DATA : undefined),
        choices: [choiceIndex],
      });
      const runtime = new Runtime(host, {
        commands: implementations,
        loadData: async (name) => (name === "training.json" ? SAMPLE_DATA : undefined),
      });
      await runtime.start("chapter1");
      return { host, state: runtime.state.game };
    };

    const special = await runChoice(0);
    expect(special.host.trace.find((t) => t.type === "choice")).toEqual({
      type: "choice",
      options: ["特別調査", "大成功", "通常達成", "疲労困憊"],
      selected: 0,
    });
    expect(special.host.trace.some((t) => t.type === "page" && t.text.includes("図書室で特別調査"))).toBe(true);

    const great = await runChoice(1);
    expect(great.host.trace.some((t) => t.type === "page" && t.text.includes("大成功を収めた"))).toBe(true);

    const normal = await runChoice(2);
    expect(normal.host.trace.some((t) => t.type === "page" && t.text.includes("予定通り訓練を終えた"))).toBe(true);

    const exhausted = await runChoice(3);
    expect(Number(exhausted.state.training_stamina)).toBeLessThanOrEqual(15);
    expect(exhausted.host.trace.some((t) => t.type === "page" && t.text.includes("体力を使い果たした"))).toBe(true);
  });

  it("targets と構文チェック・英語要約・マニフェスト宣言がすべて整合し、ひな形生成とバイト単位で一致する", () => {
    const spec = specs.find((s) => s.name === "training-play")!;
    expect(spec.summaryEn).toBeTruthy();
    for (const [paramName, param] of Object.entries(spec.params)) {
      expect(param.docEn, paramName).toBeTruthy();
    }

    const targets = trainingPlugin.commands[0]!.targets!(
      { menu: "week1", great: "#great_end", exhausted: "#tired_end", next: "#normal_end" },
      (name) => (name === "training.json" ? SAMPLE_DATA : undefined),
    );
    expect(targets).toEqual({ targets: ["#library_event", "#great_end", "#normal_end", "#tired_end"] });

    const registry = createRegistry(CORE_COMMANDS, specs);
    const diags = check(parse(`${SCRIPT}\n@if (game.training_skill >= 10)\n熟練合格\n@end`, "chapter1"), {
      registry,
    });
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);

    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(checkPluginManifest("./plugins/training", pkg)).toEqual([]);
    expect(trainingPlugin.variables).toEqual(["game.training_stamina", "game.training_score", "game.training_skill"]);

    const generated = buildPluginTemplate("training", ["commands", "web", "studio"], { template: "minigame" });
    for (const rel of ["src/shared.ts", "src/commands.ts", "src/web.ts", "src/studio.ts"] as const) {
      expect(readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")).toBe(generated.files[rel]);
    }
  });
});
