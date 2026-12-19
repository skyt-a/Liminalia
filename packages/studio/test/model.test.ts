import { describe, expect, it } from "vitest";
import { CORE_COMMANDS, type CommandSpec } from "@liminalia/lang";
import { initialStage, type StageState } from "@liminalia/runtime";
import { classifyLines } from "../src/client/model/lines.ts";
import { cueGroups, optionCondition, parseCommandLine, summarize } from "../src/client/model/cues.ts";
import { currentValues, findInlineCommands, formatValue, rewriteCommand, rewriteCommandLine } from "../src/client/model/rewrite.ts";
import { matchLines, textChanges } from "../src/client/model/diff.ts";
import { merge3, mergedText } from "../src/client/model/merge3.ts";
import { computeBands, markAt } from "../src/client/model/bands.ts";
import { computeFlow, timing } from "../src/client/model/flow.ts";
import { bandPeek, cuePeek, PEEK_CHROME, PEEK_MARGIN, peekImageSize, placePeek, spriteImage } from "../src/client/model/peek.ts";
import { assetCandidates, assetExists, filterCandidates, missingAssets } from "../src/client/model/assets.ts";
import { historyDiff } from "../src/client/model/history.ts";
import { filterByCategory, severityCounts } from "../src/client/panes/check.tsx";
import { flowNow } from "../src/client/panes/flow.tsx";
import { size, when } from "../src/client/panes/history.tsx";
import { afterView, lineView, type LineView } from "../src/client/editor/context.ts";
import { playedView } from "../src/client/model/played.ts";
import { stageMarks, stageTrack } from "../src/sweep.ts";
import type { CheckedDiagnostic, Sweep } from "../src/protocol.ts";
import { createRegistry, parse } from "@liminalia/lang";

const specs = new Map<string, CommandSpec>(CORE_COMMANDS.map((s) => [s.name, s]));
const spec = (name: string) => specs.get(name)!;
const speakers = ["ミナ", "ケイ"];

describe("行の種類", () => {
  it("本文・台詞・命令・流れ・選択肢・部品の中", () => {
    const t = classifyLines(
      ["# a", "@bg room.png", "ミナ「やあ」", "それは「愛」だった", "@choice", "- 行く -> #b", "@end", "@define fx(t: duration = 1s)", "@mask time=(t)", "@end", "@set game.x = 1", "// メモ", "", "\\@本文"],
      speakers,
    );
    expect(t.map((i) => i.kind)).toEqual(["label", "command", "say", "prose", "flow", "option", "flow", "flow", "command", "flow", "flow", "comment", "blank", "prose"]);
    expect(t[8]!.inDefine).toBe(true);
    expect(t[2]!.name).toBe("ミナ");
  });

  it("話者{name 表示名}「…」は台詞で、話者はそのまま。本文は表示名のあとから", async () => {
    const { textContent } = await import("../src/client/model/lines.ts");
    const lines = ["ミナ{name ？？？}「やあ」", "ケイ{name {= game.player}}「おう」", "ミナ{name ？？？}まだ地の文"];
    const t = classifyLines(lines, speakers);
    expect(t.map((i) => [i.kind, i.name, i.display])).toEqual([
      ["say", "ミナ", "？？？"],
      ["say", "ケイ", "{= game.player}"],
      ["prose", null, undefined],
    ]);
    expect(textContent(lines[0]!, t[0]!).text).toBe("「やあ」");
    expect(textContent(lines[1]!, t[1]!).text).toBe("「おう」");
  });

  it("英語の台詞（話者名の後ろの \" “。半角の空白一つは本文に入れない）は @liminalia/lang と同じに見分ける", async () => {
    const { textContent, speechLine } = await import("../src/client/model/lines.ts");
    const lines = ['Mina "Hi."', "Mina“Hi.”", '  Mina{name ???} "Who?"', 'Mina  "Hi."', "Mina 'Hi.'", 'Note: "x"', "ミナ 「やあ」"];
    const t = classifyLines(lines, ["Mina", "ミナ"]);
    expect(t.map((i) => [i.kind, i.name])).toEqual([
      ["say", "Mina"],
      ["say", "Mina"],
      ["say", "Mina"],
      ["prose", null],
      ["prose", null],
      ["prose", null],
      ["prose", null],
    ]);
    expect(lines.slice(0, 3).map((l, i) => textContent(l, t[i]!))).toEqual([
      { text: '"Hi."', offset: 5 },
      { text: "“Hi.”", offset: 4 },
      { text: '"Who?"', offset: 17 },
    ]);
    expect([speechLine("Mina", '"Hi."'), speechLine("ミナ", "「やあ」")]).toEqual(['Mina "Hi."', "ミナ「やあ」"]);
  });

  it("@script の中身は行の規則を当てない", () => {
    const t = classifyLines(["@script", "# not label", "@end", "本文"], speakers);
    expect(t.map((i) => i.kind)).toEqual(["flow", "script", "flow", "prose"]);
  });

  it("@html は命令の行で、中身は @script と同じく行の規則を当てない", () => {
    const t = classifyLines(["@html card x=10", "ミナ「<b>やあ</b>」", "# not label", "@end", "本文"], speakers);
    expect(t.map((i) => i.kind)).toEqual(["command", "script", "script", "flow", "prose"]);
    expect(t[0]!.name).toBe("html");
  });
});

describe("札", () => {
  it("命令の行を次の本文の行にまとめ、流れの区切りを越えない", () => {
    const lines = ["@bg a.png", "@set game.x = 1", "", "@chara ミナ smile", "本文", "@stop-bgm", "# next", "@bgm b.ogg", "@jump #x", "@define p()", "@wait 1s", "@end"];
    expect(cueGroups(classifyLines(lines, speakers))).toEqual([
      { lines: [1, 4], host: 5 },
      { lines: [6], host: null },
      { lines: [8], host: null },
    ]);
  });

  it("短い日本語の要約", () => {
    const s = (line: string) => summarize(parseCommandLine(line)!, specs.get(parseCommandLine(line)!.name)).text;
    expect(s("@bg night_sky.png time=1s")).toBe("背景 night_sky 1秒");
    expect(s("@chara アカリ smile at=left")).toBe("アカリ smile 左");
    // 未指定の位置や表情差分は要約に含めない（表示中キャラクターは現在の状態を維持するため）
    expect(s("@chara アカリ normal")).toBe("アカリ normal");
    expect(s("@chara アカリ at=right")).toBe("アカリ 右");
    expect(s("@camera zoom=1.3 time=900ms")).toBe("カメラ 寄り 0.9秒");
    expect(s("@camera x=10")).toBe("カメラ 移動 1秒");
    expect(s("@stop-bgm time=2s")).toBe("BGM 停止 2秒");
    expect(s("@se rain.ogg loop=true channel=1")).toBe("効果音 rain ループ");
    expect(s("@mask color=#ffffff time=150ms")).toBe("覆う #ffffff 0.15秒");
    expect(s("@mask time=1s")).toBe("暗転 1秒");
    // プロジェクト独自のカスタムコマンドはコマンド名と先頭パラメータ値を表示する
    expect(s("@stage image=hill.png")).toBe("stage hill");
    // @scene-change は暗転時間（省略時は既定の 1 秒）を表示する
    expect(s("@scene-change hill.png")).toBe("場面転換 hill 1秒");
    expect(s("@scene-change fade-out=2s fade-in=500ms")).toBe("場面転換 2秒");
  });

  it("選択肢の行の条件（if=）を札にする式", () => {
    expect(optionCondition('  - 扉 -> #door x=10 if=(game.key == "a b") y=3')).toBe('game.key == "a b"');
    expect(optionCondition("- 扉 -> #door")).toBeNull();
    expect(optionCondition("- 扉 -> #door image=a.png")).toBeNull();
    expect(optionCondition("@chara アカリ smile")).toBeNull();
  });
});

describe("命令の行の書き換え", () => {
  it("値を変え、既定値は書かず、位置引数は前、新しい引数は仕様の順に後ろへ", () => {
    expect(rewriteCommand("chara アカリ smile at=left", spec("chara"), { variant: "normal", time: "300ms" })).toBe("chara アカリ normal at=left time=300ms");
    // at パラメータには固定の既定値が無い（表示中キャラクターの現在位置を維持する）ため、center 指定も省略せず出力する
    expect(rewriteCommand("chara アカリ smile at=left time=300ms", spec("chara"), { at: "center", time: "0ms" })).toBe("chara アカリ smile at=center");
    expect(rewriteCommand("chara アカリ smile wait=true", spec("chara"), { at: "right" })).toBe("chara アカリ smile wait=true at=right");
    expect(rewriteCommand("chara アカリ solo smile", spec("chara"), { at: "right" })).toBe("chara アカリ smile solo=true at=right");
    expect(rewriteCommand("chara アカリ solo", spec("chara"), { solo: "false" })).toBe("chara アカリ");
    expect(rewriteCommand("bg a.png time=1s", spec("bg"), { time: "0s" })).toBe("bg a.png");
    // 旧形式の fade= は time= に正規化し、位置指定の時間（@mask 600ms）は time=600ms に変換する
    expect(rewriteCommand("bg a.png fade=1s", spec("bg"), { time: "2s" })).toBe("bg a.png time=2s");
    expect(rewriteCommand("mask 600ms", spec("mask"), { color: "#ffffff" })).toBe("mask time=600ms color=#ffffff");
    expect(rewriteCommand("camera zoom=1.2 time=(temp.t)", spec("camera"), { zoom: "1.5" })).toBe("camera zoom=1.5 time=(temp.t)");
  });

  it("字下げを保ち、仕様に無い引数は残す", () => {
    expect(rewriteCommandLine("  @bgm a.ogg mystery=1", spec("bgm"), { volume: "60" })).toBe("  @bgm a.ogg mystery=1 volume=60");
  });

  it("フォームの値を .lim の字面にする", () => {
    expect(formatValue({ kind: "duration" }, "300")).toBe("300ms");
    expect(formatValue({ kind: "string" }, "two words")).toBe('"two words"');
    expect(formatValue({ kind: "asset", folder: "backgrounds" }, "a.png")).toBe("a.png");
    expect(formatValue({ kind: "string" }, "")).toBeNull();
  });

  it("本文中の {@…} を探し、今の値を読む", () => {
    const text = 'ミナ「三回は{click}{@chara ミナ surprised at="left"}むり\\{@x}」';
    const found = findInlineCommands(text);
    expect(found).toHaveLength(1);
    expect(text.slice(found[0]!.from, found[0]!.to)).toBe('{@chara ミナ surprised at="left"}');
    const values = currentValues(found[0]!.source, spec("chara"));
    expect(values.get("who")!.text).toBe("ミナ");
    expect(values.get("at")!.text).toBe("left");
  });
});

describe("行の差分", () => {
  it("一致する行の組", () => {
    expect(matchLines(["a", "b", "c", "d"], ["a", "x", "c", "d", "e"])).toEqual([
      [0, 0],
      [2, 2],
      [3, 3],
    ]);
  });

  it("最小限の置き換えを当てると同じ文字列になる", () => {
    const cases: [string, string][] = [
      ["a\nb\nc", "a\nB\nc"],
      ["a\nb\nc", "a\nc"],
      ["a\nb\nc", "a\nb\nc\nd"],
      ["a\nb\nc", "x\na\nb\nc"],
      ["a\nb\nc", "a\nb"],
      ["a", ""],
      ["", "a\nb"],
      ["a\nb\nc\nd\ne", "a\nc\nX\nd\ne\nf"],
    ];
    for (const [a, b] of cases) {
      let s = a;
      for (const c of [...textChanges(a, b)].reverse()) s = s.slice(0, c.from) + c.insert + s.slice(c.to);
      expect(s).toBe(b);
    }
  });
});

describe("三方向の合わせ直し", () => {
  const base = ["# a", "一", "二", "三", "四", "五"].join("\n");

  it("重ならない変更は両方取り込む", () => {
    const ours = base.replace("二", "二（直した）");
    const theirs = base.replace("五", "五\n六");
    const r = merge3(base, ours, theirs);
    expect(r.clean).toBe(true);
    expect(mergedText(r)).toBe(["# a", "一", "二（直した）", "三", "四", "五", "六"].join("\n"));
  });

  it("同じ変更は一つにする", () => {
    const both = base.replace("三", "さん");
    const r = merge3(base, both, both);
    expect(r.clean).toBe(true);
    expect(mergedText(r)).toBe(both);
  });

  it("重なった変更は両方を返し、選んだ側で合わせる", () => {
    const r = merge3(base, base.replace("三", "3"), base.replace("三", "参"));
    expect(r.clean).toBe(false);
    expect(r.chunks.filter((c) => c.kind === "conflict")).toEqual([{ kind: "conflict", base: ["三"], ours: ["3"], theirs: ["参"] }]);
    expect(mergedText(r, ["theirs"])).toBe(base.replace("三", "参"));
    expect(mergedText(r, ["both"])).toBe(base.replace("三", "3\n参"));
  });

  it("同じ位置への挿入は重なる", () => {
    const r = merge3(base, base.replace("一", "一\nA"), base.replace("一", "一\nB"));
    expect(r.clean).toBe(false);
  });
});

describe("持続の帯", () => {
  const stage = (patch: Partial<StageState>): StageState => ({ ...initialStage(), ...patch });
  const ミナ = { variant: "normal", appearance: "", at: "left", flip: false };

  it("命令の行まで伸ばし、フェードの終わり・続く端・表情の切り替えを出す", () => {
    const lines = [
      "@bg hill.png", //1
      "@bgm night.ogg", //2
      "@chara ミナ normal at=left", //3
      "一", //4
      "@chara ミナ smile at=left", //5
      "二", //6
      "@stop-bgm time=2s", //7
      "三", //8
    ];
    const states = new Map<number, StageState>([
      [4, stage({ background: "hill.png", bgm: { file: "night.ogg", volume: 100, loop: true }, sprites: { ミナ } })],
      [6, stage({ background: "hill.png", bgm: { file: "night.ogg", volume: 100, loop: true }, sprites: { ミナ: { ...ミナ, variant: "smile" } } })],
      [8, stage({ background: "hill.png", sprites: { ミナ: { ...ミナ, variant: "smile" } } })],
    ]);
    const model = computeBands({ lines, table: classifyLines(lines, speakers), states, specs });
    const lane = (id: string) => model.lanes.find((l) => l.id === id)!;
    expect(lane("bg").segments).toEqual([{ from: 1, to: 8, label: "hill", value: "hill.png", openStart: false, openEnd: true, fadeOut: false, ticks: [] }]);
    expect(lane("bgm").segments[0]).toMatchObject({ from: 2, to: 7, fadeOut: true, openEnd: false });
    expect(lane("ch:ミナ").segments[0]!.ticks).toEqual([{ line: 5, label: "smile@left" }]);
    expect(markAt(lane("bgm"), 7)).toMatchObject({ end: true, start: false });
    expect(markAt(lane("bgm"), 8)).toBeNull();
  });

  it("前から続く帯と、通らなかった行", () => {
    const lines = ["一", "二", "三"];
    const states = new Map<number, StageState>([
      [1, stage({ background: "a.png" })],
      [3, stage({ background: "a.png" })],
    ]);
    const model = computeBands({ lines, table: classifyLines(lines, speakers), states, specs });
    expect(model.unreached).toEqual([2]);
    expect(model.lanes[0]!.segments.map((s) => [s.from, s.to, s.openStart])).toEqual([
      [1, 1, true],
      [3, 3, false],
    ]);
  });

  it("背景が替わると前の帯は替える命令の手前で終わる", () => {
    const lines = ["@bg a.png", "一", "@bg b.png", "二"];
    const states = new Map<number, StageState>([
      [2, stage({ background: "a.png" })],
      [4, stage({ background: "b.png" })],
    ]);
    const segs = computeBands({ lines, table: classifyLines(lines, speakers), states, specs }).lanes[0]!.segments;
    expect(segs.map((s) => [s.from, s.to, s.label])).toEqual([
      [1, 2, "a"],
      [3, 4, "b"],
    ]);
  });
});

describe("覗き窓（帯と札にポインタを乗せたとき）", () => {
  const stage = (patch: Partial<StageState>): StageState => ({ ...initialStage(), ...patch });
  const ミナ = { variant: "normal", appearance: "", at: "left", flip: false };
  const cast = {
    ミナ: {
      appearances: {
        default: { variants: { normal: { image: "mina/normal.png" }, smile: { image: "mina/smile.png", cacheKey: "k1" } } },
        winter: { variants: { normal: { image: "mina/winter_normal.png" } } },
      },
    },
  };
  const lines = ["@bg hill.png", "@bgm night.ogg", "@chara ミナ normal at=left", "一", "@chara ミナ smile at=left", "二", "@chara ミナ normal appearance=winter at=right", "三"];
  const states = new Map<number, StageState>([
    [4, stage({ background: "hill.png", bgm: { file: "night.ogg", volume: 100, loop: true }, sprites: { ミナ } })],
    [6, stage({ background: "hill.png", bgm: { file: "night.ogg", volume: 100, loop: true }, sprites: { ミナ: { ...ミナ, variant: "smile" } } })],
    [8, stage({ background: "hill.png", bgm: { file: "night.ogg", volume: 100, loop: true }, sprites: { ミナ: { ...ミナ, appearance: "winter", at: "right" } } })],
  ]);
  const model = computeBands({ lines, table: classifyLines(lines, speakers), states, specs });
  const lane = (id: string) => model.lanes.find((l) => l.id === id)!;

  it("背景の帯は範囲とその背景の画像、BGM は名前と範囲だけ", () => {
    expect(bandPeek(lane("bg"), 5, states, cast, lines.length)).toEqual({
      title: "背景 hill",
      notes: ["1 行から 末尾まで"],
      image: { folder: "backgrounds", path: "hill.png" },
      missing: null,
    });
    const bgm = bandPeek(lane("bgm"), 4, states, cast, lines.length)!;
    expect(bgm.title).toBe("BGM night");
    expect(bgm.image).toBeNull();
    expect(bgm.missing).toBeNull();
  });

  it("立ち絵の帯は、その行の時点の差分・立ち絵セットの画像（命令の行は帯の中の近い行の様子）", () => {
    const at = (line: number) => bandPeek(lane("ch:ミナ"), line, states, cast, lines.length)!;
    // 立ち絵登場コマンドの行（ステージ状態は次の本文行から参照する）
    expect(at(3).image).toEqual({ folder: "characters", path: "mina/normal.png" });
    expect(at(4).notes[0]).toBe("normal 左");
    // 表情差分を切り替えた後
    expect(at(6).image).toEqual({ folder: "characters", path: "mina/smile.png", cacheKey: "k1" });
    // 立ち絵セット（appearance）を切り替えた後
    expect(at(8).image).toEqual({ folder: "characters", path: "mina/winter_normal.png" });
    expect(at(8).notes[0]).toBe("normal（winter） 右");
    expect(bandPeek(lane("ch:ミナ"), 2, states, cast, lines.length)).toBeNull();
  });

  it("キャストに差分が無い・様子が分からないときは、画像の代わりにわけを出す", () => {
    const empty = bandPeek(lane("ch:ミナ"), 4, states, {}, lines.length)!;
    expect(empty.image).toBeNull();
    expect(empty.missing).toContain("normal");
    const unknown = bandPeek(lane("ch:ミナ"), 4, new Map(), cast, lines.length);
    expect(unknown).toMatchObject({ image: null });
  });

  it("札は、背景・立ち絵の命令だけ画像を引く（差分を書いていなければ、その行を実行した直後の様子で）", () => {
    const cmd = (line: string) => parseCommandLine(line)!;
    expect(cuePeek(cmd("@bg sea/day.png time=1s"), spec("bg"), "背景 day 1秒", cast, null)?.image).toEqual({ folder: "backgrounds", path: "sea/day.png" });
    expect(cuePeek(cmd("@chara ミナ smile at=left"), spec("chara"), "ミナ smile 左", cast, null)?.image).toEqual({ folder: "characters", path: "mina/smile.png", cacheKey: "k1" });
    expect(cuePeek(cmd("@chara ミナ normal appearance=winter"), spec("chara"), "ミナ normal 中央", cast, null)?.image?.path).toBe("mina/winter_normal.png");
    expect(cuePeek(cmd("@chara ミナ nosuch"), spec("chara"), "ミナ nosuch 中央", cast, null)).toMatchObject({ image: null, missing: "キャラクターに差分 nosuch がありません" });
    expect(cuePeek(cmd("@bgm night.ogg"), spec("bgm"), "BGM night", cast, null)).toBeNull();
    expect(spriteImage(cast, "ミナ", "", "normal")).toEqual({ path: "mina/normal.png" });
    expect(spriteImage(cast, "だれ", "", "normal")).toBeNull();
  });
});

describe("演出の流れ", () => {
  it("待つ命令は本文を遅らせ、待たない命令は並ぶ。クリック待ちと本文中の命令", () => {
    const before = [
      { ...parseCommandLine("@camera zoom=1.2 time=900ms")!, line: 1 },
      { ...parseCommandLine("@chara ミナ smile time=300ms")!, line: 2 },
    ];
    const flow = computeFlow(before, "「三回{click}{@chara ミナ surprised}むり」", 3, specs, 10);
    expect(flow.lanes.map((l) => l.name)).toEqual(["カメラ", "ミナ"]);
    expect(flow.lanes[0]!.blocks[0]).toMatchObject({ start: 0, duration: 900, wait: true });
    expect(flow.lanes[1]!.blocks).toMatchObject([
      { start: 900, duration: 300, wait: false },
      { start: 930, duration: 0, wait: false },
    ]);
    expect(flow.text).toEqual([
      { start: 900, duration: 30, text: "「三回" },
      { start: 930, duration: 30, text: "むり」" },
    ]);
    expect(flow.clicks).toEqual([930]);
    expect(flow.total).toBe(1200);
    // コマンド行の実行完了時刻: 待機するコマンドは演出終了時点、待機しないコマンドは開始時点を返す
    expect(flowNow(flow, 1)).toBe(900);
    expect(flowNow(flow, 2)).toBe(900);
    expect(flowNow(flow, 9)).toBeNull();
  });

  it("長さと待つかどうかは仕様の既定から", () => {
    expect(timing(parseCommandLine("@bg a.png time=1s")!, spec("bg"))).toEqual({ duration: 1000, wait: true });
    expect(timing(parseCommandLine("@bg a.png time=1s wait=false")!, spec("bg"))).toEqual({ duration: 1000, wait: false });
    expect(timing(parseCommandLine("@reset-camera")!, spec("reset-camera"))).toEqual({ duration: 1000, wait: true });
    expect(timing(parseCommandLine("@mask time=500ms")!, spec("mask"))).toEqual({ duration: 500, wait: true });
    // @scene-change の所要時間は暗転、暗転維持（hold）、明転（fade-in）の合計になる
    expect(timing(parseCommandLine("@scene-change a.png")!, spec("scene-change"))).toEqual({ duration: 2000, wait: true });
    expect(timing(parseCommandLine("@scene-change a.png time=1500ms hold=100ms fade-in=500ms")!, spec("scene-change"))).toEqual({ duration: 2100, wait: true });
  });

  it("wait を持たない命令は仕様の waits で決め、書いた wait があればそれが優先する", () => {
    const plain: CommandSpec = { name: "flash", summary: "", positional: [], params: { time: { type: { kind: "duration" }, default: "200ms", doc: "" } }, example: "" };
    expect(timing(parseCommandLine("@flash")!, plain)).toEqual({ duration: 200, wait: false });
    expect(timing(parseCommandLine("@flash")!, { ...plain, waits: true })).toEqual({ duration: 200, wait: true });
    const withWait: CommandSpec = { ...plain, waits: true, params: { ...plain.params, wait: { type: { kind: "bool" }, default: "true", doc: "" } } };
    expect(timing(parseCommandLine("@flash wait=false")!, withWait)).toEqual({ duration: 200, wait: false });
    // CommandSpec が未定義の未知コマンドは待機なし（wait: false）として扱う
    expect(timing(parseCommandLine("@nosuch time=1s")!, undefined)).toEqual({ duration: 1000, wait: false });
    // @window は wait パラメータを持たないが、ランタイム仕様に合わせて完了待機あり（wait: true）とする
    expect(timing(parseCommandLine("@window hide")!, spec("window")).wait).toBe(true);
  });
});

describe("持続の帯（ファイル全体の材料から）", () => {
  it("StageTrack の様子（StageMarks）から帯を作り、StageState から作ったものと同じになる", () => {
    const lines = ["@bg a.png", "@bgm x.ogg", "一", "@se rain.ogg loop=true channel=2", "二", "@stop-se channel=2", "三"];
    const full = (patch: Partial<StageState>): StageState => ({ ...initialStage(), ...patch });
    const raw = new Map<number, StageState>([
      [3, full({ background: "a.png", bgm: { file: "x.ogg", volume: 100, loop: true } })],
      [5, full({ background: "a.png", bgm: { file: "x.ogg", volume: 100, loop: true, paused: true }, loopingSe: { "2": { file: "rain.ogg", volume: 100 } } })],
      [7, full({ background: "a.png", bgm: { file: "x.ogg", volume: 100, loop: true } })],
    ]);
    const table = classifyLines(lines, speakers);
    const fromState = computeBands({ lines, table, states: raw, specs });
    const sweep: Sweep = { file: "f", hash: "h", how: "entry", route: [], base: { game: {}, assigned: {} }, runs: [], lines: {}, after: {}, stages: [] };
    for (const [l, st] of raw) sweep.lines[l] = { save: { stage: st } as Sweep["lines"][number]["save"], temp: {}, assigned: {}, choices: { run: 0, count: 0 } };
    const track = stageTrack(sweep);
    const marks = new Map(Object.entries(track.lines).map(([l, i]) => [Number(l), track.states[i]!]));
    expect(computeBands({ lines, table, states: marks, specs })).toEqual(fromState);
    expect(fromState.lanes.find((l) => l.id === "se:2")!.segments.map((x) => [x.from, x.to])).toEqual([[4, 6]]);
    // BGM の一時停止状態は持続トラック表示に影響しないため同一状態として集約される
    expect(track.states).toHaveLength(2);
    expect(stageMarks(raw.get(5)!).bgm).toEqual({ file: "x.ogg", volume: 100, loop: true });
  });
});

describe("現在地の行の状態", () => {
  it("ファイルに入った時点の変数とその出どころを足し、回ごとの選択肢の並びから引いて全体に戻す", () => {
    const step = (option: number) => ({ file: "f", line: 3, option, text: String(option) });
    const sweep = { base: { game: { a: 1, b: 2 }, assigned: { "game.a": { file: "x", line: 1 }, "game.b": { file: "x", line: 2 } } }, runs: [[step(0)], [step(1), step(0), step(1)]] };
    const state = { save: { game: { a: 5 }, stage: initialStage() } as unknown as Sweep["lines"][number]["save"], unset: ["b"], temp: { t: 1 }, assigned: { "game.a": { file: "y", line: 9 } }, choices: { run: 1, count: 2 } };
    const v = lineView(sweep, state);
    expect(v.game).toEqual({ a: 5 });
    expect(v.kind).toBe("page");
    expect(v.save?.game).toBe(v.game);
    expect(v.assigned).toEqual({ "game.a": { file: "y", line: 9 }, "game.b": { file: "x", line: 2 } });
    expect(v.temp).toEqual({ t: 1 });
    expect(v.choices).toEqual([step(1), step(0)]);
  });

  it("命令の行の直後の状態は、舞台の様子を stages から引き、セーブは持たない", () => {
    const stage = { ...initialStage(), background: "b.png" };
    const sweep = { base: { game: { a: 1, b: 2 }, assigned: { "game.a": { file: "x", line: 1 } } }, runs: [[{ file: "f", line: 3, option: 0, text: "0" }]], stages: [initialStage(), stage] };
    const v = afterView(sweep, { stage: 1, game: { a: 7 }, unset: ["b"], temp: {}, assigned: { "game.a": { file: "f", line: 4 } }, choices: { run: 0, count: 1 } });
    expect(v.kind).toBe("after");
    expect(v.save).toBeNull();
    expect(v.stage.background).toBe("b.png");
    expect(v.game).toEqual({ a: 7 });
    expect(v.assigned).toEqual({ "game.a": { file: "f", line: 4 } });
    expect(v.choices).toHaveLength(1);
  });
});

describe("舞台で遊んだ状態（追従）", () => {
  const step = (line: number, option: number, text: string) => ({ file: "start", line, option, text });
  const save = (game: Record<string, unknown>, background: string | null) => ({ version: 1, position: { unit: "start", index: 0 }, locals: {}, callStack: [], game, stage: { ...initialStage(), background }, seed: 1 }) as unknown as Sweep["lines"][number]["save"];
  const view: LineView = {
    kind: "page",
    save: save({ wished: true, looked: true, n: 1 }, "a.png"),
    stage: { ...initialStage(), background: "a.png" },
    game: { wished: true, looked: true, n: 1 },
    temp: { t: 1 },
    assigned: { "game.wished": { file: "start", line: 120 }, "game.looked": { file: "start", line: 40 }, "game.n": { file: "start", line: 2 }, "temp.t": { file: "start", line: 3 } },
    choices: [step(90, 1, "見る")],
  };
  const base = { view, route: [{ file: "prologue", line: 5, option: 0, text: "入る" }, step(90, 1, "見る")], routed: true };

  it("舞台で値を入れた行があればそれを、値が同じならそのページの出どころを使い、選んだ選択肢を道筋に足す", () => {
    const p = playedView(base, {
      save: save({ wished: false, looked: true, n: 1 }, "b.png"),
      temp: { t: 1 },
      assigned: { "game.wished": { file: "start", line: 128 } },
      choices: [step(117, 1, "黙って見ている")],
    });
    expect(p.view.kind).toBe("page");
    expect(p.view.game).toEqual({ wished: false, looked: true, n: 1 });
    expect(p.view.stage.background).toBe("b.png");
    expect(p.view.assigned["game.wished"]).toEqual({ file: "start", line: 128 });
    expect(p.view.assigned["game.looked"]).toEqual({ file: "start", line: 40 });
    expect(p.view.assigned["temp.t"]).toEqual({ file: "start", line: 3 });
    expect(p.unknown.size).toBe(0);
    expect(p.route.map((s) => s.text)).toEqual(["入る", "見る", "黙って見ている"]);
    expect(p.playedChoices).toBe(1);
  });

  it("入れ子のパスは、その下で最後に入れた行を使う", () => {
    const p = playedView(base, {
      save: save({ wished: true, looked: true, n: 1, bag: { a: 1, b: 2 } }, "a.png"),
      temp: {},
      assigned: { "game.bag.a": { file: "start", line: 7 }, "game.bag.b": { file: "start", line: 8 } },
      choices: [],
    });
    expect(p.view.assigned["game.bag"]).toEqual({ file: "start", line: 8 });
  });

  it("値が変わったのに行が分からない変数（システム画面が onAssign を渡さない）は、出どころを外して unknown に入れる", () => {
    const p = playedView(base, { save: save({ wished: false, looked: true, n: 2, fresh: 0 }, "a.png"), temp: {}, assigned: {}, choices: [] });
    expect(p.view.assigned["game.wished"]).toBeUndefined();
    expect([...p.unknown].sort()).toEqual(["game.fresh", "game.n", "game.wished"]);
    expect(p.view.assigned["game.looked"]).toEqual({ file: "start", line: 40 });
  });
});

describe("素材の候補", () => {
  const assets = { backgrounds: ["hill_dusk.webp", "hill_night.webp", "sea/day.png"], sound: ["chime.wav"] };

  it("使っているものを先に（無いものも）、続けてフォルダの残りを名前順に", () => {
    expect(assetCandidates(assets, "backgrounds", ["hill_night.webp", "gone.png"])).toEqual([
      { path: "hill_night.webp", used: true, exists: true },
      { path: "gone.png", used: true, exists: false },
      { path: "hill_dusk.webp", used: false, exists: true },
      { path: "sea/day.png", used: false, exists: true },
    ]);
    expect(assetCandidates(assets, "video", [])).toEqual([]);
  });

  it("打った文字で絞り、名前の頭で当たるものを先に", () => {
    const all = assetCandidates(assets, "backgrounds", []);
    expect(filterCandidates(all, "day", 10).map((c) => c.path)).toEqual(["sea/day.png"]);
    expect(filterCandidates(all, "night", 10).map((c) => c.path)).toEqual(["hill_night.webp"]);
    expect(filterCandidates(all, "", 2)).toHaveLength(2);
  });

  it("打鍵中の検査で、一覧に無い素材を知らせる（一覧に無いフォルダは分からないので知らせない）", () => {
    const registry = createRegistry(CORE_COMMANDS);
    const script = parse("@bg hill_dusk.webp\n@bg nothing.png\n@se chime.wav\n@bgm any.ogg\n本文", "f", { speakers });
    expect(missingAssets(script, registry, assets).map((d) => [d.line, d.code, d.message])).toEqual([[2, "missing-asset", "素材 backgrounds/nothing.png がありません"]]);
    expect(assetExists(assets, "bgm", "any.ogg")).toBe(true);
  });
});

describe("点検の絞り込み", () => {
  it("選んだ分類だけ（何も選ばなければすべて）", () => {
    const d = (category: CheckedDiagnostic["category"]): CheckedDiagnostic => ({ severity: "error", code: "x", message: category, file: "f", line: 1, category });
    const list = [d("syntax"), d("asset"), d("asset"), d("target")];
    expect(filterByCategory(list, new Set())).toHaveLength(4);
    expect(filterByCategory(list, new Set(["asset"])).map((x) => x.category)).toEqual(["asset", "asset"]);
    expect(filterByCategory(list, new Set(["asset", "syntax"]))).toHaveLength(3);
  });

  it("分類の件数は、エラー・警告・情報に分けて数える（情報を赤や黄の数に混ぜない）", () => {
    expect(severityCounts([{ severity: "info" }, { severity: "info" }])).toEqual({ error: 0, warning: 0, info: 2 });
    expect(severityCounts([{ severity: "info" }, { severity: "warning" }, { severity: "error" }, { severity: "error" }])).toEqual({ error: 2, warning: 1, info: 1 });
    expect(severityCounts([])).toEqual({ error: 0, warning: 0, info: 0 });
  });
});

describe("前の版の差分", () => {
  it("変わった行と前後だけを残し、あいだの同じ行は畳む", () => {
    const before = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].join("\n");
    const after = ["a", "B", "c", "d", "e", "f", "g", "h", "i", "j", "k"].join("\n");
    const diff = historyDiff(before, after, 2);
    expect(diff).toMatchObject({ removed: 1, added: 2 });
    expect(diff.rows).toEqual([
      { kind: "same", before: 1, after: 1, text: "a" },
      { kind: "removed", before: 2, text: "b" },
      { kind: "added", after: 2, text: "B" },
      { kind: "same", before: 3, after: 3, text: "c" },
      { kind: "same", before: 4, after: 4, text: "d" },
      { kind: "skip", count: 4 },
      { kind: "same", before: 9, after: 9, text: "i" },
      { kind: "same", before: 10, after: 10, text: "j" },
      { kind: "added", after: 11, text: "k" },
    ]);
  });

  it("同じなら行は無い", () => {
    expect(historyDiff("a\nb", "a\nb")).toEqual({ rows: [], removed: 0, added: 0 });
  });

  it("日時と大きさの書き方", () => {
    const now = new Date(2026, 9, 23, 15, 0, 0);
    expect(when(new Date(2026, 9, 23, 9, 5, 7).toISOString(), now)).toBe("今日 9:05:07");
    expect(when(new Date(2026, 9, 22, 23, 0, 0).toISOString(), now)).toBe("昨日 23:00:00");
    expect(when(new Date(2026, 8, 1, 8, 0, 0).toISOString(), now)).toBe("9月1日 8:00:00");
    expect(when(new Date(2025, 8, 1, 8, 0, 0).toISOString(), now)).toBe("2025年9月1日 8:00:00");
    expect(size(900)).toBe("900 バイト");
    expect(size(12_800)).toBe("13 KB");
    expect(size(2_150)).toBe("2.1 KB");
    // 大容量アセット（Git LFS 案内対象など）は MB 単位でフォーマットする
    expect(size(51 * 1024 * 1024)).toBe("51 MB");
    expect(size(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });
});

describe("覗き窓の大きさと置き場所", () => {
  const big = { width: 1440, height: 900 };

  it("背景は 16:9 で幅 480、立ち絵は高さ 420（画面に収まるとき）", () => {
    expect(peekImageSize("backgrounds", big)).toEqual({ width: 480, height: 270 });
    expect(peekImageSize("characters", big)).toEqual({ width: 315, height: 420 });
  });

  it("縦長の作品の背景は、作品の縦横比の枠にする", () => {
    expect(peekImageSize("backgrounds", big, { width: 720, height: 1280 })).toEqual({ width: 270, height: 480 });
    expect(peekImageSize("backgrounds", big, { width: 1280, height: 720 })).toEqual({ width: 480, height: 270 });
    expect(peekImageSize("characters", big, { width: 720, height: 1280 })).toEqual({ width: 315, height: 420 });
  });

  it("画面に収まらなければ、比を保って画面の高さ・幅に合わせて縮める", () => {
    const low = peekImageSize("characters", { width: 1440, height: 400 });
    expect(low.height).toBeLessThanOrEqual(400 - PEEK_MARGIN * 2 - PEEK_CHROME.height);
    expect(Math.abs(low.width / low.height - 315 / 420)).toBeLessThan(0.01);
    const narrow = peekImageSize("backgrounds", { width: 360, height: 900 });
    expect(narrow.width).toBeLessThanOrEqual(360 - PEEK_MARGIN * 2 - PEEK_CHROME.width);
    expect(Math.abs(narrow.width / narrow.height - 16 / 9)).toBeLessThan(0.02);
  });

  const inside = (p: { left: number; top: number }, box: { width: number; height: number }, vp: { width: number; height: number }) =>
    p.left >= PEEK_MARGIN && p.top >= PEEK_MARGIN && p.left + box.width <= vp.width - PEEK_MARGIN && p.top + box.height <= vp.height - PEEK_MARGIN;

  it("ポインタの右下に置き、はみ出すなら左・上へ", () => {
    const box = { width: 500, height: 330 };
    expect(placePeek(box, { x: 100, y: 100 }, big)).toEqual({ left: 116, top: 112 });
    const corner = placePeek(box, { x: 1400, y: 880 }, big);
    expect(corner).toEqual({ left: 1400 - 16 - 500, top: 880 - 12 - 330 });
  });

  it("どこに乗せても画面の内に収まる", () => {
    const box = { width: 500, height: 600 };
    for (const x of [0, 300, 720, 1100, 1440]) {
      for (const y of [0, 200, 450, 700, 900]) expect(inside(placePeek(box, { x, y }, big), box, big)).toBe(true);
    }
  });
});
