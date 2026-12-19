import { describe, expect, it } from "vitest";
import { check, CORE_COMMANDS, createRegistry, parse } from "@liminalia/lang";
import { HeadlessHost, Runtime, type StageState } from "@liminalia/runtime";
import { combinePlugins } from "@liminalia/plugin-host";
import std, { actState as A, animState as M } from "../src/commands/index.ts";

const { specs, implementations } = combinePlugins([std]);
const registry = createRegistry([...CORE_COMMANDS, ...specs]);

type HostDiagnostic = Parameters<HeadlessHost["onDiagnostic"]>[0];

async function runScenario(src: string): Promise<{ pages: StageState[]; diagnostics: HostDiagnostic[] }> {
  const pages: StageState[] = [];
  const diagnostics: HostDiagnostic[] = [];
  let runtime: Runtime | null = null;
  class H extends HeadlessHost {
    override async present(event: Parameters<HeadlessHost["present"]>[0]) {
      if (event.type === "page") pages.push(structuredClone(runtime!.state.stage));
      return super.present(event);
    }
    override onDiagnostic(d: HostDiagnostic) {
      diagnostics.push(d);
    }
  }
  const host = new H({ loadSource: async () => src });
  runtime = new Runtime(host, { speakers: ["ユイ", "レン"], commands: implementations });
  await runtime.start("a");
  return { pages, diagnostics };
}

describe("@keyframe の区間ごとの ease=", () => {
  it("コマごとの ease= と easing= を frame.easing に読み、style に混ぜず、後のコマへ引き継がない", () => {
    const frames = M.parseFrames("0% y=0 ease=easeOutQuad; 45% y=-24 opacity=0.9 easing=easeInQuad; 80% y=0");
    expect(frames).toEqual([
      { at: 0, transform: { "translate-y": "0px" }, style: {}, easing: "easeOutQuad" },
      { at: 45, transform: { "translate-y": "-24px" }, style: { opacity: "0.9" }, easing: "easeInQuad" },
      { at: 80, transform: { "translate-y": "0px" }, style: {} },
    ]);

    const plan = M.planKanim({}, frames, {
      time: 400,
      easing: "linear",
      count: 1,
      loop: false,
      delay: 0,
      direction: "normal",
      keep: false,
      reset: false,
    });
    expect(plan.frames.map((f) => ({ at: f.at, easing: f.easing, style: f.style }))).toEqual([
      { at: 0, easing: "easeOutQuad", style: {} },
      { at: 45, easing: "easeInQuad", style: { opacity: "0.9" } },
      { at: 80, easing: undefined, style: { opacity: "0.9" } },
      { at: 100, easing: undefined, style: { opacity: "0.9" } },
    ]);
  });
});

describe("立ち絵の所作（@chara-act・@chara-act-off）", () => {
  it("一回きりの反応は単体でも台詞の途中でも状態に残さない", async () => {
    const { pages, diagnostics } = await runScenario(
      [
        "@chara ユイ normal",
        "@chara-act ユイ nod",
        "ユイ「うん……{@chara-act ユイ flinch}えっ！」",
        "@chara-act ユイ hop count=2 strength=1.2",
        "ユイ「やった！」",
      ].join("\n"),
    );
    expect(diagnostics).toEqual([]);
    expect(pages.map((s) => s.sprites.ユイ?.extra ?? null)).toEqual([null, null]);
  });

  it("姿勢と繰り返しは並立し、表情を替えても残り、only= で片方ずつ外せ、退場で消える", async () => {
    const { pages, diagnostics } = await runScenario(
      [
        "@chara ユイ normal",
        "@chara レン normal",
        "@chara-act ユイ step-in strength=1.2",
        "@chara-act ユイ shiver time=200ms",
        "@chara-act レン crouch",
        "一",
        "@chara ユイ smile",
        "二",
        "@chara-act-off ユイ only=loop",
        "三",
        "@chara-act-off",
        "四",
        "@chara-act ユイ step-back",
        "@chara-hide ユイ",
        "@chara ユイ normal",
        "五",
      ].join("\n"),
    );
    expect(diagnostics).toEqual([]);
    expect(pages.map((s) => A.actOf(s.sprites.ユイ))).toEqual([
      { pose: { type: "step-in", strength: 1.2 }, loop: { type: "shiver", strength: 1, time: 200 } },
      { pose: { type: "step-in", strength: 1.2 }, loop: { type: "shiver", strength: 1, time: 200 } },
      { pose: { type: "step-in", strength: 1.2 } },
      null,
      null,
    ]);
    expect(pages.map((s) => A.actOf(s.sprites.レン))).toEqual([
      { pose: { type: "crouch", strength: 1 } },
      { pose: { type: "crouch", strength: 1 } },
      { pose: { type: "crouch", strength: 1 } },
      null,
      null,
    ]);
    // すべて外したあとは extra 自体も空に戻してセーブを膨らませない
    expect(pages[3]!.sprites.ユイ?.extra).toBeUndefined();
  });

  it("出ていない人物への @chara-act は chara-act-hidden の警告を出して続行する", async () => {
    const { pages, diagnostics } = await runScenario("@chara-act ユイ nod\n次へ進む");
    expect(pages).toHaveLength(1);
    expect(diagnostics.map((d) => ({ severity: d.severity, code: d.code }))).toEqual([
      { severity: "warning", code: "chara-act-hidden" },
    ]);
  });

  it("不正な strength や count は実行時エラーにする。構文チェックも候補と人物を検査する", async () => {
    const badStrength = await runScenario("@chara ユイ normal\n@chara-act ユイ nod strength=0\n一");
    expect(badStrength.diagnostics.some((d) => d.code === "runtime" && d.message.includes("strength"))).toBe(true);

    const badCount = await runScenario("@chara ユイ normal\n@chara-act ユイ hop count=0\n一");
    expect(badCount.diagnostics.some((d) => d.code === "runtime" && d.message.includes("count"))).toBe(true);

    const staticDiags = check(
      parse("@chara ユイ normal\n@chara-act ユイ unknown-gesture\n@chara-act 誰か nod", "a"),
      {
        registry,
        speakers: new Set(["ユイ"]),
        cast: new Set(["ユイ"]),
      },
    );
    expect(staticDiags.map((d) => ({ line: d.line, code: d.code }))).toEqual([
      { line: 2, code: "bad-value" },
      { line: 3, code: "bad-value" },
    ]);
  });
});
