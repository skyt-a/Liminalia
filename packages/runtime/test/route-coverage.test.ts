import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { coverage, routeCoverage, type Value } from "../src/index.ts";

/** 第 1 章の選択で設定した変数値に応じて第 2 章の分岐先が変わるテスト用シナリオ。 */
const files: Record<string, string> = {
  ch1: [
    "どちらへ？", // 1
    "@choice", // 2
    "- 右 -> #right", // 3
    "- 左 -> #left", // 4
    "@end", // 5
    "# right", // 6
    "@set game.side = 1", // 7
    "@jump ch2", // 8
    "# left", // 9
    "@set game.side = 2", // 10
    "@jump ch2", // 11
  ].join("\n"),
  ch2: [
    "@if game.side == 1", // 1
    "右の先。", // 2
    '@title-screen ending="RIGHT END"', // 3
    "@end", // 4
    "@if game.side == 2", // 5
    "左の先。", // 6
    '@title-screen ending="LEFT END"', // 7
    "@end", // 8
    "どちらでもない。", // 9
  ].join("\n"),
};
const loadSource = async (f: string) => files[f]!;

describe("はじめから流すルートの網羅", () => {
  it("ほかのファイルで決めた変数を引き継いで分かれ、どのエンディングに届いたかを数える", async () => {
    const endings = new Map([
      ["ch2:3", "RIGHT END"],
      ["ch2:7", "LEFT END"],
    ]);
    const r = await routeCoverage({ entry: "ch1", loadSource, runs: 2, endings });
    expect(Object.fromEntries(r.endings)).toEqual({ "RIGHT END": 1, "LEFT END": 1 });
    expect([...(r.reached.get("ch2") ?? [])].sort()).toEqual([2, 6]);
    expect(r.runs.map((x) => x.choices)).toEqual([1, 1]);
    // ファイル単体カバレッジでは変数が初期値のまま ch2 を実行するため、フォールバック行（9 行目）のみ到達する
    const each = await coverage({ files: ["ch2"], loadSource, runs: 1 });
    expect([...each.files[0]!.reached]).toEqual([9]);
  });

  it("エンディングの一覧に無い終わり方は、終わった場所で数える", async () => {
    // endings マップ未指定時は `@title-screen` で停止した箇所の位置表記で集計される
    const r = await routeCoverage({ entry: "ch1", loadSource, runs: 1 });
    expect([...r.endings.keys()]).toEqual(["止まった（ch2:3）"]);
    const plain = await routeCoverage({ entry: "ch2", loadSource, runs: 1 });
    expect([...plain.endings.keys()]).toEqual(["ファイルの終わり（ch2:9）"]);
  });
});

/**
 * 複合分岐フィクスチャ（`fixtures/branching`: ネスト選択肢、ルート合流、条件付き選択肢、変数分岐エンディング、別ファイル遷移エンディング）。
 * 常に同じインデックスを選び続ける単純戦略では到達できないエンディングも含めて網羅できることを検証する。
 */
const FIXTURE = join(import.meta.dirname, "fixtures", "branching");
const fixture = async (f: string) => readFileSync(join(FIXTURE, "scenario", `${f}.lim`), "utf8");
const fixtureVariables = (JSON.parse(readFileSync(join(FIXTURE, "liminalia.json"), "utf8")) as { variables: Record<string, Value> }).variables;
/** フィクスチャ内の終了コマンド位置（`"file:line"`）→ エンディング名のマップを抽出する。 */
const fixtureEndings = async () => {
  const out = new Map<string, string>();
  for (const f of ["start", "epilogue"]) {
    (await fixture(f)).split("\n").forEach((line, i) => {
      const m = /^@title-screen ending="(.+)"$/.exec(line);
      if (m) out.set(`${f}:${i + 1}`, m[1]!);
    });
  }
  return out;
};

describe("選び方を広げて流す（全ルートテストと lim coverage）", () => {
  it("ファイルごとに流す網羅は、見本の本文の行をすべて通り、選び方を試し終える", async () => {
    const r = await coverage({ files: ["start", "epilogue"], loadSource: fixture, runtime: { variables: fixtureVariables } });
    for (const f of r.files) expect([...f.reached].sort((a, b) => a - b), f.file).toEqual(f.lines);
    expect(r.files.map((f) => f.complete)).toEqual([true, true]);
    expect(r.diagnostics).toEqual([]);
  });

  it("はじめから流すと、7 通りの選び方をすべて試し、4 つの結末すべてに届く", async () => {
    const endings = await fixtureEndings();
    const r = await routeCoverage({ entry: "start", loadSource: fixture, runtime: { variables: fixtureVariables }, endings });
    expect(r.complete).toBe(true);
    expect(r.runs).toHaveLength(7);
    expect(Object.fromEntries(r.endings)).toEqual({ 真実: 2, 勇気: 1, 落とし物: 2, 帰り道: 2 });
    const each = await coverage({ files: ["start", "epilogue"], loadSource: fixture, runtime: { variables: fixtureVariables } });
    for (const f of each.files) expect([...(r.reached.get(f.file) ?? [])].sort((a, b) => a - b), f.file).toEqual(f.lines);
  });

  it("上限の回数で止め、試し終えていないことを返す（まだ選ばれていない選択肢を先に試すので、少ない回数でも結末に届く）", async () => {
    const endings = await fixtureEndings();
    const r = await routeCoverage({ entry: "start", loadSource: fixture, runtime: { variables: fixtureVariables }, endings, runs: 4 });
    expect(r.complete).toBe(false);
    expect(r.runs).toHaveLength(4);
    expect(r.endings.size).toBeGreaterThanOrEqual(3);
    const each = await coverage({ files: ["start"], loadSource: fixture, runtime: { variables: fixtureVariables }, runs: 2 });
    expect(each.files[0]!.complete).toBe(false);
  });

  it("外れから戻る回数が増える経路は打ち切っても完了扱いにしない", async () => {
    const quiz = ["# gate", "合言葉は？", "@choice", "- 月 -> #wrong", "- 星 -> #pass", "@end", "# wrong", "違う。", "@jump #gate", "# pass", "通れた。"].join("\n");
    const r = await routeCoverage({ entry: "q", loadSource: async () => quiz, runs: 8 });
    expect(r.complete).toBe(false);
    expect(r.runs.length).toBe(8);
    expect([...(r.reached.get("q") ?? [])].sort((a, b) => a - b)).toEqual([2, 8, 11]);
  });

  it("同じ選択肢を4回目に出したときも訪問回数を保ち、別ファイルの分岐に届く", async () => {
    const scripts: Record<string, string> = {
      start: ["# hub", "@choice", "- もう一周 -> #hub", "- 出る -> exit", "@end"].join("\n"),
      exit: ['@if visits("start#hub") >= 4', "4回目以降の本文。", "@else", "通常の本文。", "@end"].join("\n"),
    };
    const r = await routeCoverage({ entry: "start", loadSource: async (f) => scripts[f]!, runs: 8 });
    expect(r.reached.get("exit")).toEqual(new Set([2, 4]));
    expect(r.complete).toBe(false);
  });

  it("実行の手数を使い切ったときは、未試行の選択肢が無くても探索を完了扱いにしない", async () => {
    const loadSource = async () => "# loop\n@jump #loop";
    const runtime = { maxSteps: 10 };
    const route = await routeCoverage({ entry: "start", loadSource, runtime });
    expect(route.complete).toBe(false);
    expect(route.runs).toHaveLength(1);
    const perFile = await coverage({ files: ["start"], loadSource, runtime });
    expect(perFile.files[0]?.complete).toBe(false);
  });

  it("回数を参照する選択肢のループを、繰り返しの上限で打ち切る", async () => {
    const loop = ["# top", "@choice", '- もう一周 -> #top if=(visits("#top") > 0)', "@end"].join("\n");
    const r = await routeCoverage({ entry: "start", loadSource: async () => loop, runs: 1 });
    expect(r.complete).toBe(false);
    expect(r.runs[0]?.ending).toContain("選択回数の上限");
  });

  it("描画しないループでも、実行中の中止を受け取る", async () => {
    const abort = new AbortController();
    const pending = routeCoverage({ entry: "start", loadSource: async () => "# loop\n@jump #loop", signal: abort.signal });
    setTimeout(() => abort.abort(), 0);
    const r = await pending;
    expect(r.complete).toBe(false);
    expect(r.runs[0]?.ending).toMatch(/^止まった/);
  });

  it("ループを 3 回通って開く分岐に到達する", async () => {
    const src = [
      "# gate", "@choice", `- 調べる -> #gate if=(visits("q#gate") < 4)`,
      `- 奥へ -> #done if=(visits("q#gate") >= 4)`, "@end", "# done", "通れた。",
    ].join("\n");
    const r = await routeCoverage({ entry: "q", loadSource: async () => src, runs: 8 });
    expect(r.complete).toBe(true);
    expect(r.reached.get("q")).toEqual(new Set([7]));
  });

  it("終わらない選択ループも操作数の上限で終了する", async () => {
    const loop = ["# top", "@choice", "- 右 -> #top", "- 左 -> #top", "@end"].join("\n");
    const r = await coverage({ files: ["l"], loadSource: async () => loop, runs: 4 });
    expect(r.files[0]!.complete).toBe(false);
  });

  it("random は種ごとに選び方を広げる", async () => {
    const src = ["@if random() < 0.5", "表。", "@else", "裏。", "@end", "@choice", "- a -> #a", "- b -> #b", "@end", "# a", "A。", "# b", "B。"].join("\n");
    const r = await coverage({ files: ["r"], loadSource: async () => src, runs: 4, seeds: [1, 2, 3, 4, 5, 6, 7, 8] });
    expect(r.files[0]!.reached.size).toBe(4);
    expect(r.files[0]!.complete).toBe(true);
  });
});
