import { describe, expect, it } from "vitest";
import { parse } from "@liminalia/lang";
import { HeadlessHost, Runtime, type ProgramCache } from "../src/index.ts";
import { buildProgram } from "../src/program.ts";
import { buildPageEdit, parsePageEdit } from "../src/page-edit.ts";

const speakers = ["ミオ"];
const script = (source: string) => parse(source, "start", { speakers });

describe("Studio の 1 行差分解析", () => {
  it("地の文・台詞の書き換えで全体解析と同じ本文、位置、既読・ボイス用のキーになる", () => {
    const original = "\uFEFF最初。\r\n# a\r\n　同じ文。\r\nミオ「目印」 #line:id\r\n　同じ文。\r\n@stop";
    const base = script(original);
    for (const after of [original.replace("最初", "書き出し"), original.replace("目印", "次の台詞"), original.replace("同じ文", "変更")]) {
      const edited = parsePageEdit(base, original, after, speakers);
      const full = script(after);
      expect(edited).toStrictEqual(full);
      expect(buildProgram(edited!)).toStrictEqual(buildProgram(full));
      expect(edited!.body.at(-1)).toBe(base.body.at(-1));
    }
    expect(base).toStrictEqual(script(original));
  });

  it("既読・ボイスキーは重複や分岐・定義の境界でも全計算と一致する", () => {
    for (const lines of [
      ["　★。"], ["　★。", "　後。", "　最後。"], ["　最初。", "　★。"],
      ["　最初。", "# label", "　★。", "@wait 10ms", "ミオ「次」", "　最後。"],
      ["　甲。", "　★。", "　甲。", "　乙。", "　甲。"],
      ["　甲。", "　乙。", "　甲。", "　★。", "　甲。"],
      ["　甲。", "　★。", "　乙。", "　乙。", "　乙。"],
      ["　★。", "@if true", "　分岐。", "@end", "　最後。"],
      ["@define sample", "　定義内。", "@end", "　★。", "　最後。"],
      ["ミオ「★」", "ミオ「乙」", "ミオ「乙」"],
    ]) {
      const source = lines.join("\n");
      let before = source.replace("★", "乙"), base = script(before), prior = buildProgram(base);
      for (const value of ["丙", "追記🙂", "乙"]) {
        const after = source.replace("★", value);
        const edited = parsePageEdit(base, before, after, speakers);
        expect(edited, source).not.toBeNull();
        const actual = buildPageEdit(base, edited!, prior);
        expect(actual, source).toStrictEqual(buildProgram(script(after)));
        expect(prior, source).toStrictEqual(buildProgram(script(before)));
        before = after;
        base = edited!;
        prior = actual!;
      }
    }
  });

  it("原文を正規化して同値になる編集で既読キーを変えない", () => {
    for (const [before, after] of [
      ["　本文。\n　次。", "　本文。 \t\n　次。"],
      ['ミオ"Hello."\n　次。', 'ミオ "Hello."\n　次。'],
    ] as const) {
      const base = script(before);
      const prior = buildProgram(base);
      const edited = parsePageEdit(base, before, after, speakers);
      expect(edited).toStrictEqual(script(after));
      const next = buildPageEdit(base, edited!, prior);
      expect(next).toStrictEqual(buildProgram(script(after)));
      expect([...next!.pageKeys]).toStrictEqual([...prior.pageKeys]);
    }
  });

  it("構造や行 ID、診断、複数行に影響し得る変更は再解析に任せる", () => {
    const before = "# a\n本文。\n@if game.a\n中の文。\n@end\n@stop";
    const base = script(before);
    for (const after of [
      before.replace("本文。", ""),
      before.replace("本文。", "@stop"),
      before.replace("本文。", "// コメント"),
      before.replace("本文。", "本文。 #line:id"),
      before.replace("本文。", "前半。\n後半。"),
      before.replace("中の文。", "変更"),
      before.replace("本文。", "{= game.a}"),
      before.replace("本文。", "ミオ「台詞」"),
      before.replaceAll("文", "字"),
      before.replace("# a", "# b"),
    ]) expect(parsePageEdit(base, before, after, speakers), after).toBeNull();
  });

  it("行頭への挿入・改行・削除を繰り返しても、採用した差分は必ず全体解析と一致する", () => {
    const before = "\n地の文。\nミオ「夜」\n# a\n@if true\n分岐。\n@end\n本文。\n@stop";
    const base = script(before);
    let accepted = 0;
    for (let i = 0; i <= before.length; i++) {
      for (const t of ["", "加筆", "\n", "#", " ", "。", "「"]) {
        const after = before.slice(0, i) + t + before.slice(i + (t ? 0 : 1));
        const edited = parsePageEdit(base, before, after, speakers);
        if (!edited) continue;
        expect(edited).toStrictEqual(script(after));
        accepted++;
      }
    }
    expect(accepted).toBeGreaterThan(30);
  });
});

it("Studio で本文だけの差分では診断を共有し、警告やコマンド設定が変われば再検査する", async () => {
  const cache: ProgramCache = Object.assign(new Map(), { incrementalText: true });
  const read = async (source: string, programCache: ProgramCache, time = "1200ms") => {
    const host = new HeadlessHost({ loadSource: async () => source });
    const runtime = new Runtime(host, { speakers, programCache, commandDefaults: { "scene-change": { time } } });
    return { program: await runtime.program("start"), trace: host.trace };
  };
  const source = (line: string) => `@jump #missing\n${line}\nNora: "Two."\n@stop`;
  const initial = await read(source("　朝。"), cache);
  expect(initial.trace.length).toBeGreaterThan(0);
  const diagnostics = cache.get("start")!.diagnostics;
  expect(diagnostics).toBeDefined();
  await read(source("　昼。"), cache);
  expect(cache.get("start")!.diagnostics).toBe(diagnostics);
  await read(source("　昼。"), cache, "400ms");
  expect(cache.get("start")!.diagnostics).not.toBe(diagnostics);
  for (const line of ['Nora: "One."', "　本文。", "　漢字《かんじ》。", "　本文。", "　{= missing.value}", "　本文。", "ミオ「朝」", "ミオ「昼」"]) {
    const text = source(line);
    expect(await read(text, cache), line).toStrictEqual(await read(text, new Map()));
  }
});
