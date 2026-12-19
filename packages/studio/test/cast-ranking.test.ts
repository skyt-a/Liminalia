import { describe, expect, it } from "vitest";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { CORE_COMMANDS, type CastEntry, type CommandSpec } from "@liminalia/lang";
import { defineCommandPlugin, t, toSpec } from "@liminalia/plugin-host";
import std from "@liminalia/std/commands";
import { castOptions, complete } from "../src/client/editor/complete.tsx";
import { contextExtensions, setSweep, sweepField, type ScriptContext } from "../src/client/editor/context.ts";
import type { AfterState, Sweep } from "../src/protocol.ts";
import { castNear } from "../src/client/model/cast-ranking.ts";
import { classifyLines } from "../src/client/model/lines.ts";

/** キャラクター名パラメータの補完候補ソート（カーソル行の近くに現れるキャラクターを優先表示）のテスト。 */

const CHARA: CommandSpec = {
  name: "chara",
  summary: "立ち絵",
  positional: ["who", "variant"],
  params: { who: { type: { kind: "cast" }, required: true }, variant: { type: { kind: "variant" } }, appearance: { type: { kind: "appearance" } } },
  example: "",
} as unknown as CommandSpec;
const HIDE: CommandSpec = CORE_COMMANDS.find((c) => c.name === "chara-hide")!;
const specs = new Map([["chara", CHARA], ["chara-hide", HIDE]]);

const entry = (speaker?: string): CastEntry => ({ ...(speaker ? { speaker } : {}), appearances: {} }) as unknown as CastEntry;
/** キャスト定義と標準の表示順。春野アカリは台詞上では話者名「アカリ」として記述する。 */
const cast: Record<string, CastEntry> = { 北条ハル: entry("ハル"), ミオ: entry(), 春野アカリ: entry("アカリ"), ソウ: entry(), 遠野レン: entry("レン") };
const speakers = ["ハル", "ミオ", "アカリ", "ソウ", "レン"];

const near = (doc: string[], line: number) => castNear(cast, doc, classifyLines(doc, speakers), line, (n) => specs.get(n));

describe("その行の近くに出てくる人物", () => {
  it("前の台詞の話者をキャストの名前に引き当て、近い順に並べる", () => {
    const doc = ["# start", "ソウ「一」", "アカリ「二」", "地の文。", "", "ミオ「後ろ」"];
    // アカリは 2 行前（距離 2）、ミオは 1 行後（距離 2.5）、ソウは 3 行前（距離 3）
    expect(near(doc, 5)).toEqual(["春野アカリ", "ミオ", "ソウ"]);
  });

  it("後ろの行は倍の遠さとして数え、同じ遠さなら前を先にする", () => {
    const doc = ["ソウ「前の三行目」", "地の文。", "地の文。", "", "ミオ「すぐ後」", "地の文。", "ハル「三行後」"];
    // ミオは 1 行後（距離 2.5）、ソウは 3 行前（距離 3）、ハルは 3 行後（距離 6.5）
    expect(near(doc, 4)).toEqual(["ミオ", "ソウ", "北条ハル"]);
  });

  it("立ち絵の命令が指す人物も数える", () => {
    const doc = ["@chara 遠野レン normal", "ミオ「一」", ""];
    expect(near(doc, 3)).toEqual(["ミオ", "遠野レン"]);
  });

  it("場面の区切り（@bg・@scene-change・ラベル）と @chara-hide-all を越えない", () => {
    expect(near(["ハル「前の場面」", "@bg room.webp", "ミオ「一」", ""], 4)).toEqual(["ミオ"]);
    expect(near(["ハル「前の場面」", "# next", "ミオ「一」", ""], 4)).toEqual(["ミオ"]);
    expect(near(["ハル「消える前」", "@chara-hide-all", "ミオ「一」", "", "@scene-change", "ソウ「次の場面」"], 4)).toEqual(["ミオ"]);
  });

  it("分岐の中（@if の本文の一行目）と分岐の直後は越えて上の行の人物を数え、ラベルの先は数えない", () => {
    const doc = ["ハル「前の場面」", "# scene", "ソウ「前」", "@if game.x", "", "  ミオ「中」", "  @jump #other", "@end", "", "# other", "@chara 遠野レン"];
    // ソウは 2 行前（距離 2）、ミオは 1 行後（距離 2.5）。@jump 以降やラベル境界をまたぐハルとレンは集計対象外
    expect(near(doc, 5)).toEqual(["ソウ", "ミオ"]);
    // ミオは 3 行前、ソウは 5 行前（条件分岐内の @jump は通過し得るため越えて探索する）
    expect(near(doc, 9)).toEqual(["ミオ", "ソウ"]);
    // 同一ブロック内の無条件 @jump や @return は越えて探索しない
    expect(near(["ハル「前」", "@jump #x", "ミオ「一」", ""], 4)).toEqual(["ミオ"]);
    expect(near(["ハル「前」", "@return", "ミオ「一」", ""], 4)).toEqual(["ミオ"]);
  });

  it("キャストに無い話者は数えない", () => {
    const doc = ["通行人「やあ」", "ミオ「一」", ""];
    expect(castNear(cast, doc, classifyLines(doc, [...speakers, "通行人"]), 3, (n) => specs.get(n))).toEqual(["ミオ"]);
  });
});

describe("人物の欄の補完", () => {
  const ctx = (): ScriptContext => ({ file: "start", speakers, specs, cast, files: [], assets: {}, assetUrl: () => "" });
  const options = (doc: string[], line: number, spec = CHARA) => {
    const state = EditorState.create({ doc: doc.join("\n"), extensions: [contextExtensions(ctx())] });
    return castOptions(state, spec, "who", line);
  };

  it("近くの人物を近い順に上へ置き（boost が下がっていく）、ほかの人物もふだんの順で残す", () => {
    const doc = ["# start", "ミオ「一」", "アカリ「二」", "@chara ", "アカリ「三」"];
    const result = options(doc, 4);
    expect(result.map((o) => o.label)).toEqual(["春野アカリ", "ミオ", "北条ハル", "ソウ", "遠野レン"]);
    const [first, second, ...rest] = result;
    expect(first!.boost!).toBeGreaterThan(second!.boost!);
    expect(second!.boost!).toBeGreaterThan(0);
    expect(rest.every((o) => o.boost === undefined)).toBe(true);
  });

  it("近くに誰もいなければ、ふだんの順のまま boost を付けない", () => {
    const result = options(["# start", "地の文。", "@chara "], 3);
    expect(result.map((o) => o.label)).toEqual(Object.keys(cast));
    expect(result.every((o) => o.boost === undefined)).toBe(true);
  });

  it("@chara の直後の一覧は、点数が同じなら名前の順に並べ直されても、近い人物が上に来る", () => {
    const doc = "# start\nソウ「一」\n地の文。\nミオ「二」\n@chara \nミオ「三」";
    const state = EditorState.create({ doc, extensions: [contextExtensions(ctx())] });
    const result = complete(new CompletionContext(state, doc.indexOf("@chara ") + 7, true))!;
    // 補完ポップアップと同じソート順（boost 降順、同値ならラベル辞書順）
    const shown = result.options
      .filter((o) => o.type === "variable")
      .sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
      .map((o) => o.label);
    expect(shown.slice(0, 2)).toEqual(["ミオ", "ソウ"]);
    expect(new Set(shown)).toEqual(new Set(Object.keys(cast)));
  });

  it("消す命令は、表示中の人物をいちばん上に置き、続けて近くの人物を並べる", () => {
    const doc = ["# start", "@chara 北条ハル", "ソウ「一」", "ミオ「二」", "@chara-hide "];
    const stage = { sprites: { 北条ハル: { variant: "normal", appearance: "", at: "center", flip: false } } } as unknown as Sweep["stages"][number];
    const after: AfterState = { stage: 0, game: {}, temp: {}, assigned: {}, choices: { run: 0, count: 0 } };
    const sweep = { how: "entry", base: { game: {}, assigned: {} }, runs: [[]], lines: {}, after: {}, stages: [stage] } as unknown as Sweep;
    const info = { sweep, byLine: new Map(), afterByLine: new Map([[4, after]]), window: { from: 1, to: 5 } };
    const state = EditorState.create({ doc: doc.join("\n"), extensions: [contextExtensions(ctx()), sweepField] }).update({ effects: setSweep.of(info) }).state;
    const result = castOptions(state, HIDE, "who", 5);
    expect(result.slice(0, 3).map((o) => [o.label, o.detail])).toEqual([
      ["北条ハル", "表示中"],
      ["ミオ", "キャラクター"],
      ["ソウ", "キャラクター"],
    ]);
  });
});

describe("プラグインの命令とマクロの人物の欄（表示中の人物に効く引数）", () => {
  // 開発サーバーの /project レスポンスと同形式（SDK の toSpec を経由して JSON 化した CommandSpec 配列）
  const plugin = defineCommandPlugin({
    name: "demo",
    commands: [
      { name: "nod", summary: "うなずかせる", positional: ["who"], params: { who: t.required(t.cast("うなずく人", undefined, { shown: true })) }, example: "@nod ミオ" },
      { name: "call-out", summary: "呼ぶ", positional: ["who"], params: { who: t.required(t.cast("呼ぶ人")) }, example: "@call-out ミオ" },
    ],
  });
  const sent: CommandSpec[] = JSON.parse(JSON.stringify([...CORE_COMMANDS, ...std.commands.map(toSpec), ...plugin.commands.map(toSpec)]));
  const all = new Map(sent.map((s) => [s.name, s] as const));
  /** 北条ハルを表示した後、ソウとミオの台詞を経た 5 行目時点のエディタ状態を生成する（北条ハルがステージ上に表示中）。 */
  const stateAt = (doc: string[]) => {
    const ctx: ScriptContext = { file: "start", speakers, specs: all, cast, files: [], assets: {}, assetUrl: () => "" };
    const stage = { sprites: { 北条ハル: { variant: "normal", appearance: "", at: "center", flip: false } } } as unknown as Sweep["stages"][number];
    const after: AfterState = { stage: 0, game: {}, temp: {}, assigned: {}, choices: { run: 0, count: 0 } };
    const sweep = { how: "entry", base: { game: {}, assigned: {} }, runs: [[]], lines: {}, after: {}, stages: [stage] } as unknown as Sweep;
    const info = { sweep, byLine: new Map(), afterByLine: new Map([[4, after]]), window: { from: 1, to: doc.length } };
    return EditorState.create({ doc: doc.join("\n"), extensions: [contextExtensions(ctx), sweepField] }).update({ effects: setSweep.of(info) }).state;
  };
  /** 補完ポップアップと同じソート順（boost 降順、同値ならラベル辞書順）で上位 3 件のラベルと詳細を返す。 */
  const top3 = (doc: string[], at: string) => {
    const text = doc.join("\n");
    const result = complete(new CompletionContext(stateAt(doc), text.indexOf(at) + at.length, true))!;
    return result.options
      .filter((o) => o.type === "variable")
      .sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
      .slice(0, 3)
      .map((o) => [o.label, o.detail]);
  };
  const shownFirst = [["北条ハル", "表示中"], ["ミオ", "キャラクター"], ["ソウ", "キャラクター"]];
  const nearOnly = [["ミオ", "キャラクター"], ["ソウ", "キャラクター"], ["北条ハル", "キャラクター"]];

  it("表示中の人物に効くと書いたプラグインの命令は、表示中の人物を上に並べる", () => {
    expect(top3(["# start", "@chara 北条ハル", "ソウ「一」", "ミオ「二」", "@nod "], "@nod ")).toEqual(shownFirst);
  });

  it("書かないプラグインの命令は、前と同じく近くの人物の順だけで並べる", () => {
    expect(top3(["# start", "@chara 北条ハル", "ソウ「一」", "ミオ「二」", "@call-out "], "@call-out ")).toEqual(nearOnly);
  });

  it("マクロの人物の引数は、本文で最初に渡す先が表示中の人物に効く引数なら、表示中の人物を上に並べる", () => {
    // マクロ呼び出しのパラメータは名前付きで指定する
    const macros = [
      "",
      "@define nod2(who: cast)",
      "  @chara-shake (who) swing=10",
      "  @chara (who) smile",
      "@end",
      "@define enter(who: cast)",
      "  @chara (who) smile",
      "  @chara-shake (who) swing=10",
      "@end",
    ];
    expect(top3(["# start", "@chara 北条ハル", "ソウ「一」", "ミオ「二」", "@nod2 who=", ...macros], "@nod2 who=")).toEqual(shownFirst);
    // マクロ本体で最初に @chara（新規登場コマンド）へ渡されるパラメータでは、表示中キャラクターを優先しない
    expect(top3(["# start", "@chara 北条ハル", "ソウ「一」", "ミオ「二」", "@enter who=", ...macros], "@enter who=")).toEqual(nearOnly);
  });
});
