import { describe, expect, it } from "vitest";
import type { Sweep } from "../src/protocol.ts";
import { CORE_COMMANDS, type CommandSpec } from "@liminalia/lang";
import { initialStage, type StageState } from "@liminalia/runtime";
import { computeBands, segmentOrigin, stageOriginAt } from "../src/client/model/bands.ts";
import { classifyLines } from "../src/client/model/lines.ts";
import { elementName, namedElementAt, showValue, situationOf, stateAt } from "../src/client/model/pick-info.ts";

/** プレビュー上でピックされた要素の情報を、プレイヤーからの文字列ではなく Studio 自身の解析データから解決する処理のテスト。 */

describe("要素の名前（その行のコマンドから）", () => {
  it("立ち絵はキャラクター、背景は絵の名前。読めないものは null", () => {
    expect(elementName("sprite", "@chara ユイカ normal at=left time=400ms")).toBe("ユイカ");
    expect(elementName("sprite", '@chara "山田 太郎" normal')).toBe("山田 太郎");
    expect(elementName("background", "@scene-change cape_night.png time=1200ms")).toBe("cape_night.png");
    expect(elementName("background", "@bg hill_dusk.webp time=0ms")).toBe("hill_dusk.webp");
    expect(elementName("background", '@bg "hill dusk.webp"')).toBe("hill dusk.webp");
    // 画像ファイルではなく単色指定の @bg コマンド
    expect(elementName("background", "@bg color=#000000")).toBeNull();
    // 台詞行や対象要素種別と一致しないコマンド行は null を返す
    expect(elementName("sprite", "ユイカ「こんにちは」")).toBeNull();
    expect(elementName("message", "@chara ユイカ")).toBeNull();
    expect(elementName("choice", "@choice")).toBeNull();
  });
});

const stage = (over: object = {}) => ({ background: "backgrounds/cape_night.png", sprites: { ユイカ: {}, ハル: {} }, bgm: { file: "bgm/quiet_night.wav", volume: 1, loop: true }, loopingSe: {}, window: true, ...over });
const sweep = (): Sweep =>
  ({
    file: "start",
    hash: "h",
    route: [],
    how: "entry",
    base: { game: { "game.helped": true, "game.trust": 3 }, assigned: {} },
    runs: [[]],
    lines: { 63: { save: { stage: stage(), game: { "game.trust": 4 } }, temp: {}, assigned: {}, choices: { run: 0, count: 0 } } },
    after: { 56: { stage: 0, game: {}, temp: {}, assigned: {}, choices: { run: 0, count: 0 } } },
    stages: [stage({ background: null, sprites: {}, bgm: null })],
  }) as unknown as Sweep;

describe("その行の状態", () => {
  it("本文の行は行の状態から、命令の行は命令のあとの状態から読む。通らなかった行は null", () => {
    const text = stateAt(sweep(), 63)!;
    expect(Object.keys(text.stage.sprites)).toEqual(["ユイカ", "ハル"]);
    // ゲーム変数はファイル突入時の初期状態に指定行までの変更差分を重ねて算出する
    expect(text.game).toEqual({ "game.helped": true, "game.trust": 4 });
    const command = stateAt(sweep(), 56)!;
    expect(command.stage.background).toBeNull();
    expect(command.game).toEqual({ "game.helped": true, "game.trust": 3 });
    expect(stateAt(sweep(), 99)).toBeNull();
  });

  it("その時点の様子と、周りの台本で使っている変数の値を出す（3 件まで。知らない変数は出さない）", () => {
    const s = situationOf(stateAt(sweep(), 63)!, "@if game.helped\nユイカ「…」\n@set game.trust += 1\n@if game.missing\n@if game.a1\n@if game.a2\n@if game.a3");
    expect(s.background).toBe("cape_night.png");
    expect(s.sprites).toEqual(["ユイカ", "ハル"]);
    expect(s.bgm).toBe("quiet_night.wav");
    expect(s.variables).toEqual([{ path: "game.helped", value: "true" }, { path: "game.trust", value: "4" }]);
    const none = situationOf(stateAt(sweep(), 56)!, "");
    expect(none).toEqual({ background: null, sprites: [], bgm: null, variables: [] });
  });

  it("値の見せ方: 文字は引用符つき", () => {
    expect(showValue("a")).toBe('"a"');
    expect(showValue(3)).toBe("3");
    expect(showValue(false)).toBe("false");
  });
});

describe("種類と名前で届いた要素を、制作画面の状態から引く", () => {
  const specs = new Map<string, CommandSpec>(CORE_COMMANDS.map((c) => [c.name, c]));
  const st = (patch: Partial<StageState>): StageState => ({ ...initialStage(), ...patch });
  const アカリ = { variant: "normal", appearance: "", at: "center", flip: false };
  const ソウ = { variant: "normal", appearance: "", at: "right", flip: false };
  const lines = [
    "@bg hill_dusk.webp time=0ms", // 1
    "坂をのぼりきった先に、小さな天文台がある。", // 2
    "@chara アカリ normal at=center", // 3
    "アカリ「着いた」", // 4
    "@chara アカリ surprised at=left", // 5
    "@chara ソウ normal at=right", // 6
    "ソウ「お客さんか」", // 7
    "@bg dome_inside.webp", // 8
    "@chara-hide ソウ", // 9
    "中は暗い。", // 10
  ];
  const states = new Map<number, StageState>([
    [2, st({ background: "hill_dusk.webp" })],
    [4, st({ background: "hill_dusk.webp", sprites: { アカリ } })],
    [7, st({ background: "hill_dusk.webp", sprites: { アカリ: { ...アカリ, variant: "surprised", at: "left" }, ソウ } })],
    [10, st({ background: "dome_inside.webp", sprites: { アカリ: { ...アカリ, variant: "surprised", at: "left" } } })],
  ]);
  const lanes = computeBands({ lines, table: classifyLines(lines, ["アカリ", "ソウ"]), states, specs }).lanes;
  const text = (n: number) => lines[n - 1] ?? "";

  it("その行に出ている背景と立ち絵の、出した行を返す（表情を替えた行があれば、その行）", () => {
    expect(stageOriginAt(lanes, 4, "bg")).toEqual({ line: 1, value: "hill_dusk.webp" });
    expect(stageOriginAt(lanes, 4, "ch", "アカリ")).toEqual({ line: 3, value: "アカリ" });
    expect(stageOriginAt(lanes, 7, "ch", "アカリ")).toEqual({ line: 5, value: "アカリ" });
    expect(stageOriginAt(lanes, 7, "ch", "ソウ")).toEqual({ line: 6, value: "ソウ" });
    expect(stageOriginAt(lanes, 10, "bg")).toEqual({ line: 8, value: "dome_inside.webp" });
    // 指定行の時点でステージ上に表示されていない要素は null を返す
    expect(stageOriginAt(lanes, 2, "ch", "アカリ")).toBeNull();
    expect(stageOriginAt(lanes, 10, "ch", "ソウ")).toBeNull();
    expect(stageOriginAt(lanes, 4, "ch", "だれか")).toBeNull();
    expect(segmentOrigin({ from: 3, ticks: [{ line: 5, label: "" }, { line: 9, label: "" }] }, 7)).toBe(5);
  });

  it("届いた名前が、その行の状態と合うときだけ通し、行はコマンドの行、名前は状態の値にする", () => {
    expect(namedElementAt(lanes, 4, { kind: "sprite", name: "アカリ" }, text)).toEqual({ line: 3, name: "アカリ" });
    expect(namedElementAt(lanes, 7, { kind: "sprite", name: "アカリ" }, text)).toEqual({ line: 5, name: "アカリ" });
    expect(namedElementAt(lanes, 7, { kind: "sprite", name: "ソウ" }, text)).toEqual({ line: 6, name: "ソウ" });
    expect(namedElementAt(lanes, 4, { kind: "background", name: "hill_dusk.webp" }, text)).toEqual({ line: 1, name: "hill_dusk.webp" });
    expect(namedElementAt(lanes, 10, { kind: "background", name: "dome_inside.webp" }, text)).toEqual({ line: 8, name: "dome_inside.webp" });
    // 指定行のステージ状態に存在しない要素名（プレイヤー側からの未検証データをそのまま信用しない）
    expect(namedElementAt(lanes, 4, { kind: "sprite", name: "ソウ" }, text)).toBeNull();
    expect(namedElementAt(lanes, 4, { kind: "sprite", name: "<img src=x>" }, text)).toBeNull();
    expect(namedElementAt(lanes, 4, { kind: "background", name: "dome_inside.webp" }, text)).toBeNull();
    expect(namedElementAt(lanes, 10, { kind: "background", name: "hill_dusk.webp" }, text)).toBeNull();
    expect(namedElementAt([], 4, { kind: "sprite", name: "アカリ" }, text)).toBeNull();
  });

  it("前のファイルから続いている要素（このファイルに出した行が無い）は、表示中の行にする", () => {
    // 別ファイルで表示された背景と立ち絵がこのファイルの先頭行から引き継がれているケース
    const carried = ["つづき。", "アカリ「まだ明るい」"];
    const s = new Map<number, StageState>([
      [1, st({ background: "hill_dusk.webp", sprites: { アカリ } })],
      [2, st({ background: "hill_dusk.webp", sprites: { アカリ } })],
    ]);
    const l = computeBands({ lines: carried, table: classifyLines(carried, ["アカリ"]), states: s, specs }).lanes;
    expect(namedElementAt(l, 2, { kind: "sprite", name: "アカリ" }, (n) => carried[n - 1] ?? "")).toEqual({ line: 2, name: "アカリ" });
    expect(namedElementAt(l, 2, { kind: "background", name: "hill_dusk.webp" }, (n) => carried[n - 1] ?? "")).toEqual({ line: 2, name: "hill_dusk.webp" });
  });
});
