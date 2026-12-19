import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { HeadlessHost, Runtime, type SaveData } from "@liminalia/runtime";
import { combinePlugins } from "@liminalia/plugin-host";
import std from "@liminalia/std/commands";
import { playStart, startLine } from "../src/client/model/play-from.ts";
import { Sweeper } from "../src/sweep.ts";

/** テンプレート「星を待つ丘」（読み取り専用）から「ここからテストプレイ」用のセーブデータを生成し、実ランタイムで再生検証するテスト。 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const speakers = (JSON.parse(readFileSync(join(TEMPLATE, "cast.json"), "utf8")) as { speakers: string[] }).speakers;
const { implementations } = combinePlugins([std]);
const source = (file: string) => readFileSync(join(TEMPLATE, "scenario", `${file}.lim`), "utf8");
const sweeper = () => new Sweeper({ loadSource: async (f) => source(f), runtime: { speakers, commands: implementations }, entry: "start" });

/** 生成したセーブデータから実ランタイムを起動し、最初のページ（または選択肢）到達時点のトレースと状態を返す。 */
async function playFrom(save: SaveData) {
  const host = new HeadlessHost({ loadSource: async (f) => source(f), maxPages: 1, whenChoicesRunOut: "stop" });
  const runtime = new Runtime(host, { speakers, commands: implementations });
  host.onLimit = () => runtime.stop();
  await runtime.load(JSON.parse(JSON.stringify(save)) as SaveData);
  return { trace: host.trace, state: runtime.state };
}

describe("ここから遊ぶ（行から始めるセーブ）", () => {
  it("シーンの頭（ラベル）から: 前のシーンの背景・BGM・立ち絵と変数を持って、そのシーンの命令から流す", async () => {
    const r = await sweeper().sweep("start");
    const start = playStart(r, source("start"), speakers, 97);
    expect(start?.line).toBe(97);
    const stage = start!.save.stage;
    expect(stage.background).toBe("hill_night.webp");
    expect(stage.bgm).toMatchObject({ file: "quiet_night.wav" });
    expect(Object.keys(stage.sprites).sort()).toEqual(["アカリ", "ソウ"]);
    expect(start!.save.game).toMatchObject({ wished: false });
    const { trace } = await playFrom(start!.save);
    // シーン先頭の @set と @call から実行されるため、最初の表示ページはサブルーチン内のラジオ台詞になる
    expect(trace.find((t) => t.type === "page")).toMatchObject({ file: "start", line: 159, speaker: "ラジオ" });
    expect((trace.find((t) => t.type === "page") as { text: string }).text).toContain("午前零時");
  });

  it("命令の行から: その行を実行する直前の状態から、その命令を実行する", async () => {
    const r = await sweeper().sweep("start");
    // 26 行目の @chara アカリ では、まだ立ち絵が表示されていない直前状態から開始する
    const start = playStart(r, source("start"), speakers, 26)!;
    expect(start.line).toBe(26);
    expect(start.save.stage.sprites).toEqual({});
    expect(start.save.stage.background).toBe("hill_dusk.webp");
    const { trace, state } = await playFrom(start.save);
    // セーブ状態の復元（restore）直後に 26 行目の @chara コマンドが実行される
    expect(trace.filter((t) => t.type === "command").map((t) => (t as { name: string }).name).slice(0, 2)).toEqual(["restore", "chara"]);
    expect(trace.find((t) => t.type === "page")).toMatchObject({ line: 27, speaker: "アカリ" });
    expect(Object.keys(state.stage.sprites)).toEqual(["アカリ"]);
  });

  it("本文の行は、その行の状態のセーブ（プレビューと同じ）", async () => {
    const r = await sweeper().sweep("start");
    const start = playStart(r, source("start"), speakers, 113)!;
    expect(start.line).toBe(113);
    const { trace } = await playFrom(start.save);
    expect(trace.find((t) => t.type === "page")).toMatchObject({ line: 113, speaker: "ソウ" });
  });

  it("選択肢の行は @choice の行から、空行は次の命令から", async () => {
    const lines = source("start").split("\n");
    expect(startLine(lines, speakers, 118)).toBe(117);
    // @define マクロ定義ブロックの内部行からはテストプレイを開始できない
    expect(startLine(["@define m()", "@bg a.png", "@end", "# a", "本文"], [], 2)).toBeNull();
    const r = await sweeper().sweep("start");
    const choice = playStart(r, source("start"), speakers, 119)!;
    expect(choice.line).toBe(117);
    const { trace } = await playFrom(choice.save);
    expect(trace.find((t) => t.type === "choice")).toMatchObject({ options: ["願いごとを言ってみる", "黙って見ている"] });
    expect(playStart(r, source("start"), speakers, 42)?.line).toBe(43);
  });

  it("ほかのファイルの頭から: 入った時点の舞台（前のファイルの背景）と変数で始める", async () => {
    const r = await sweeper().sweep("epilogue");
    expect(r.base.stage?.background).toBe("hill_night.webp");
    const start = playStart(r, source("epilogue"), speakers, 1)!;
    expect(start.line).toBe(3);
    expect(start.save.stage.background).toBe("hill_night.webp");
    expect(start.save.game).toEqual({ looked: true, wished: true });
    const { trace, state } = await playFrom(start.save);
    expect(trace.find((t) => t.type === "page")).toMatchObject({ file: "epilogue", line: 10 });
    expect(state.stage.background).toBe("hill_morning.webp");
  });

  it("@call した部品の中の行は、戻り先を持ったまま始める", async () => {
    const r = await sweeper().sweep("start");
    const start = playStart(r, source("start"), speakers, 157)!;
    expect(start.save.callStack.length).toBe(1);
  });
});

it("独自画面に入る行から、そこまでの system と temp の値を使って再開する", async () => {
  const plugin = (await import("../../../examples/stamp-plugin/src/commands.ts")).default;
  const commands = combinePlugins([plugin]).implementations;
  const text = [
    "@set system.fromEarlierScene = true",
    "@set temp.evidence = 2",
    "@stamp-challenge",
    "{= system.fromEarlierScene}:{= temp.evidence}:{= game.stampMatched}",
  ].join("\n");
  const loadSource = async () => text;
  const sweep = await new Sweeper({ entry: "main", loadSource, runtime: { commands } }).sweep("main");
  const start = playStart(sweep, text, [], 3)!;
  expect(start.save).toMatchObject({ system: { fromEarlierScene: true }, temp: { evidence: 2 } });
  const host = new HeadlessHost({ loadSource, choices: [0, 0, 0] });
  const runtime = new Runtime(host, { commands });
  await runtime.load(JSON.parse(JSON.stringify(start.save)));
  expect(host.trace).toContainEqual(expect.objectContaining({ type: "page", line: 4, text: "true:2:true" }));
});
