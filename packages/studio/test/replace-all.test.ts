import { describe, expect, it } from "vitest";
import type { SearchFile } from "../src/protocol.ts";
import { lineMatcher } from "../src/search.ts";
import { applyReplace, fixPlans, lineKey, removalPlans, replaceFiles, runReplace, selectedPlans, type ReplaceFile, type ReplaceHost } from "../src/client/model/replace-all.ts";

/** 開発サーバーの検索 API（POST /search）と同じ行マッチャーを使って 1 ファイル分の検索結果を生成するヘルパー。 */
function found(file: string, text: string, query = "星", regex = false): SearchFile {
  const match = lineMatcher({ query, regex })!;
  const lines = text.split("\n").flatMap((t, i) => {
    const spans = match(t);
    return spans.length > 0 ? [{ line: i + 1, text: t, spans }] : [];
  });
  return { file, hash: `h-${file}`, lines };
}
const source = (file: string, text: string, readOnly = false): ReplaceFile => replaceFiles([found(file, text)], "月", false, () => readOnly)[0]!;

describe("全ファイルの置換の中身", () => {
  it("見本は行ごとの置換後の文字を持つ", () => {
    const [f] = replaceFiles([found("a", "一行目\n星と星\n三行目")], "月", false, () => false);
    expect(f!.lines).toHaveLength(1);
    expect(f!.lines[0]).toMatchObject({ line: 2, before: "星と星", after: "月と月", count: 2 });
  });

  it("パックの台本（pack のあるもの）は読み取り専用にして置換しない（制作画面に書く口が無い。2026-11-19 の rest-p）", () => {
    const [main, pack] = replaceFiles([found("side", "星"), { ...found("packs/extra/scenario/side", "星"), pack: "packs/extra" }], "月", false, () => false);
    expect([main!.readOnly, pack!.readOnly, pack!.pack]).toEqual([false, true, "packs/extra"]);
    expect(selectedPlans([main!, pack!], new Set(), new Set()).map((p) => p.source.file)).toEqual(["side"]);
  });

  it("正規表現なら置換の文字に $1 と $& を使える", () => {
    const [f] = replaceFiles([found("a", "星の話と月の話", "(星|月)の話", true)], "$1たちの[$&]", true, () => false);
    expect(f!.lines[0]!.after).toBe("星たちの[星の話]と月たちの[月の話]");
  });

  it("外した行とファイル、読み取り専用のファイルは置換しない", () => {
    const a = source("a", "星\n星");
    const b = source("b", "星");
    const c = source("c", "星", true);
    const plans = selectedPlans([a, b, c], new Set(["b"]), new Set([lineKey("a", 2)]));
    expect(plans.map((p) => [p.source.file, p.lines.map((l) => l.line)])).toEqual([["a", [1]]]);
  });

  it("見本を作ったあとで中身が変わった行には触らない", () => {
    const { lines } = source("a", "星\n星");
    expect(applyReplace("星\n書き換えた", lines)).toEqual({ text: "月\n書き換えた", count: 1, stale: 1 });
  });
});

describe("全ファイルの置換の実行", () => {
  const disk: Record<string, string> = {};
  const host = (over: Partial<ReplaceHost>): ReplaceHost => ({
    openText: () => null,
    applyOpen: () => {},
    readOnly: () => false,
    read: async (file) => ({ text: disk[file] ?? "星", hash: `h-${file}` }),
    write: async () => true,
    ...over,
  });

  it("開いているファイルはエディタの変更、ほかはそのとき読んで書き込み口を通す", async () => {
    const applied: string[] = [];
    const written: { file: string; text: string; hash: string }[] = [];
    const a = source("a", "星");
    const b = source("b", "星");
    const out = await runReplace(
      host({
        openText: (f) => (f === "a" ? "星" : null),
        applyOpen: (f, t) => applied.push(`${f}:${t}`),
        write: async (file, text, hash) => {
          written.push({ file, text, hash });
          return true;
        },
      }),
      [a, b].map((s) => ({ source: s, lines: s.lines })),
    );
    expect(applied).toEqual(["a:月"]);
    expect(written).toEqual([{ file: "b", text: "月", hash: "h-b" }]);
    expect(out).toMatchObject({ replaced: 2, files: ["a", "b"], conflicted: [], failed: [] });
    // 1 回の Undo 操作で一括して元に戻せるよう、置換前後のテキストとエディタオープン状態が記録される
    expect(out.changes).toEqual([
      { file: "a", before: "星", after: "月", open: true },
      { file: "b", before: "星", after: "月", open: false },
    ]);
  });

  it("探したあとにほかで変わったファイル（読んだ hash が違う・409）と書けないファイルは飛ばして続ける", async () => {
    const files = ["a", "b", "c", "d", "e"].map((f) => source(f, "星"));
    const out = await runReplace(
      host({
        readOnly: (f) => f === "d",
        read: async (file) => ({ text: "星", hash: file === "e" ? "changed" : `h-${file}` }),
        write: async (file) => {
          if (file === "b") throw new Error("つながらない");
          return file !== "a";
        },
      }),
      files.map((s) => ({ source: s, lines: s.lines })),
    );
    expect(out.conflicted).toEqual(["a", "e"]);
    expect(out.failed).toEqual(["b"]);
    expect(out.readOnly).toEqual(["d"]);
    expect(out.files).toEqual(["c"]);
    expect(out.replaced).toBe(1);
  });

  it("開いているファイルの中身が変わっていたら、その行は飛ばして知らせる", async () => {
    const a = source("a", "星\n星");
    const applied: string[] = [];
    const out = await runReplace(host({ openText: () => "星\n変えた", applyOpen: (_f, t) => applied.push(t) }), [{ source: a, lines: a.lines }]);
    expect(applied).toEqual(["月\n変えた"]);
    expect(out.stale).toEqual(["a"]);
    expect(out.replaced).toBe(1);
  });
});

describe("チェックの直し方で行を消す", () => {
  it("中身が直し方の text と同じ行だけを、行ごと消す（読み取り専用のファイルは入れない）", () => {
    const a = { file: "a", text: "@bg x.png\n@cg-unlock  x.png\n本文\n@cg-unlock y.png", hash: "h-a", readOnly: false };
    const b = { file: "b", text: "@cg-unlock x.png", hash: "h-b", readOnly: true };
    const plans = removalPlans(
      [a, b],
      [
        { file: "a", line: 2, text: "@cg-unlock x.png" },
        { file: "a", line: 4, text: "@cg-unlock z.png" },
        { file: "b", line: 1, text: "@cg-unlock x.png" },
      ],
    );
    expect(plans.map((p) => [p.source.file, p.lines.map((l) => l.line)])).toEqual([["a", [2]]]);
    expect(applyReplace(a.text, plans[0]!.lines)).toEqual({ text: "@bg x.png\n本文\n@cg-unlock y.png", count: 1, stale: 0 });
  });

  it("置換と同じく書き込み口で書く（消す行がいくつあっても一度に書く）", async () => {
    const text = "@bg x.png\n@cg-unlock x.png\n@bg y.png\n@cg-unlock y.png\n終わり";
    const written: string[] = [];
    const host: ReplaceHost = { openText: () => null, applyOpen: () => {}, readOnly: () => false, read: async () => ({ text, hash: "h" }), write: async (_f, t) => (written.push(t), true) };
    const plans = removalPlans([{ file: "a", text, hash: "h", readOnly: false }], [{ file: "a", line: 2, text: "@cg-unlock x.png" }, { file: "a", line: 4, text: "@cg-unlock y.png" }]);
    const out = await runReplace(host, plans);
    expect(written).toEqual(["@bg x.png\n@bg y.png\n終わり"]);
    expect(out.replaced).toBe(2);
  });
});

describe("チェックの直し方で置き換える", () => {
  it("桁から後ろの find を置き換え、同じ行の二つ目の直し方も続けて当てる。当てられない行は入れない", () => {
    const a = { file: "a", text: "@chara yui smil\n本当？うそ。。\n@bg hill.png", hash: "h", readOnly: false };
    const plans = fixPlans(
      [a],
      [
        { file: "a", line: 1, column: 12, fix: { kind: "replace", find: "smil", with: "smile" } },
        { file: "a", line: 2, fix: { kind: "replace", find: "？う", with: "？　う" } },
        { file: "a", line: 2, fix: { kind: "replace", find: "。。", with: "。" } },
        { file: "a", line: 3, fix: { kind: "replace", find: "hil.png", with: "hill.png" } },
      ],
    );
    expect(plans[0]!.lines.map((l) => [l.line, l.after, l.count])).toEqual([
      [1, "@chara yui smile", 1],
      [2, "本当？　うそ。", 2],
    ]);
    expect(applyReplace(a.text, plans[0]!.lines).text).toBe("@chara yui smile\n本当？　うそ。\n@bg hill.png");
  });

  it("何行かをまとめる直し方（replace-lines）は、最初の行を置き換えて続く行を消す。行が変わっていれば当てない", () => {
    const text = "地の文\n  @mask time=1s\n  @chara-hide-all\n  @bg a.jpg\n  @mask-off time=1s\n次";
    const fix = { kind: "replace-lines" as const, lines: ["@mask time=1s", "@chara-hide-all", "@bg a.jpg", "@mask-off time=1s"], with: "@scene-change a.jpg" };
    const plans = fixPlans([{ file: "a", text, hash: "h", readOnly: false }], [{ file: "a", line: 2, fix }]);
    expect(applyReplace(text, plans[0]!.lines).text).toBe("地の文\n  @scene-change a.jpg\n次");
    expect(fixPlans([{ file: "a", text: text.replace("a.jpg", "b.jpg"), hash: "h", readOnly: false }], [{ file: "a", line: 2, fix }])).toEqual([]);
  });
});
