import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import type { CommandSpec } from "@liminalia/lang";
import { loadProject } from "@liminalia/project";
import { macroSource, macroSpecs, specFor } from "../src/client/editor/complete.tsx";
import { targetRangeAt } from "../src/client/editor/goto-link.ts";
import { analysisField, contextExtensions, type ScriptContext } from "../src/client/editor/context.ts";
import { defineNameAt, gotoWhat, macroPlace, macroSitesIn } from "../src/client/goto-target.ts";
import { macroUses } from "../src/server/macros.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

const ctx = (over: Partial<ScriptContext> = {}): ScriptContext => ({ file: "start", speakers: ["アカリ"], specs: new Map(), cast: {}, files: [], assets: {}, assetUrl: () => "", ...over });
const state = (doc: string, over: Partial<ScriptContext> = {}) => EditorState.create({ doc, extensions: [contextExtensions(ctx(over))] });

describe("補完と説明のマクロ（@define）", () => {
  it("@liminalia/lang の読み方で、新しい型と、すぐ上のコメントの要約を拾う", () => {
    const s = state(
      [
        "// 立ち絵を出して名乗らせる",
        "@define intro(who: cast, face: asset(characters), mood: enum(calm|angry) = calm, wait: duration = 300ms)",
        "  @chara (who)",
        "@end",
        "",
        "@define plain(n: int)",
        "@end",
        "アカリ「やあ」",
      ].join("\n"),
    );
    const intro = specFor(s, "intro")!;
    expect(intro.summary).toBe("立ち絵を出して名乗らせる");
    expect(intro.macro).toBe(true);
    expect(intro.params.who!.type).toEqual({ kind: "cast" });
    expect(intro.params.face!.type).toEqual({ kind: "asset", folder: "characters" });
    expect(intro.params.mood!.type).toEqual({ kind: "enum", values: ["calm", "angry"] });
    expect(intro.params.mood!.default).toBe("calm");
    expect(intro.params.who!.required).toBe(true);
    // ドキュメントコメントの無いマクロは summary を「マクロ」とする
    expect(specFor(s, "plain")!.summary).toBe("マクロ");
  });

  it("抜き出す文は、@define の上のコメントから @end までと @use の行だけ", () => {
    const s = state(["@use common", "アカリ「一」", "// 説明", "@define a()", "  アカリ「中」", "@end", "アカリ「二」"].join("\n"));
    const { lines, table } = s.field(analysisField);
    expect(macroSource(lines, table)).toBe(["@use common", "// 説明\n@define a()\n  アカリ「中」\n@end"].join("\n\n"));
  });

  it("@use したファイルのマクロも使え、このファイルの同じ名前が先", () => {
    const shared: CommandSpec[] = [
      { name: "shout", summary: "叫ぶ", macro: true, positional: [], params: {}, example: "" },
      { name: "far", summary: "別のファイル", macro: true, positional: [], params: {}, example: "" },
    ];
    const files = [
      { file: "start", lines: 1, hash: "", labels: [] },
      { file: "common", lines: 4, hash: "", labels: [], defines: [{ name: "shout", line: 1 }] },
      { file: "other", lines: 4, hash: "", labels: [], defines: [{ name: "far", line: 1 }] },
    ];
    const used = state("@use common\n@shout", { files, macros: shared });
    expect(specFor(used, "shout")?.summary).toBe("叫ぶ");
    // @use で読み込んでいないファイルのマクロは補完や仕様解決の対象に含めない（ランタイムと同一規則）
    expect(specFor(used, "far")).toBeUndefined();
    const own = state("@use common\n@define shout()\n@end", { files, macros: shared });
    expect(macroSpecs(own).get("shout")?.summary).toBe("マクロ");
  });

  it("同じ名前の組み込みのコマンドより、このファイルのマクロを先にする（実行器と同じ）", () => {
    const wait: CommandSpec = { name: "wait", summary: "待つ", positional: [], params: {}, example: "" };
    const s = state("// 長く待つ\n@define wait()\n@end", { specs: new Map([["wait", wait]]) });
    expect(specFor(s, "wait")?.summary).toBe("長く待つ");
  });
});

describe("マクロの定義へ移動（F12・⌘クリック）", () => {
  const doc = ["@define shout(text: string)", "  アカリ「{= text}」", "@end", '@shout text="やあ"', "  @with frame", "  @end", 'アカリ「{@shout text="ほう"}だね」', "@jump #end", "@bg room.webp", "# end"].join("\n");
  const frame: CommandSpec = { name: "frame", summary: "枠", macro: true, block: true, positional: [], params: {}, example: "" };
  const files = [
    { file: "start", lines: 11, hash: "", labels: [{ name: "end", line: 11 }], defines: [{ name: "shout", line: 2 }] },
    { file: "common", lines: 4, hash: "", labels: [], defines: [{ name: "frame", line: 2 }] },
  ];
  const bg: CommandSpec = { name: "bg", summary: "背景", positional: ["file"], params: { file: { type: { kind: "string" }, doc: "" } }, example: "" };
  const s = EditorState.create({ doc: `@use common\n${doc}`, extensions: [contextExtensions(ctx({ files, macros: [frame], specs: new Map([["bg", bg]]) }))] });

  it("行のコマンド、@with、本文の中の {@…} のマクロを見つけ、マクロでないコマンドは見ない", () => {
    expect(macroSitesIn(s, 5).map((m) => m.name)).toEqual(["shout"]);
    expect(macroSitesIn(s, 6).map((m) => [m.name, m.from, m.to])).toEqual([["frame", 8, 13]]);
    expect(macroSitesIn(s, 8).map((m) => m.name)).toEqual(["shout"]);
    expect(macroSitesIn(s, 10)).toEqual([]);
    expect(defineNameAt(s, 2)).toBe("shout");
    expect(defineNameAt(s, 5)).toBeNull();
  });

  it("移る先: その位置のジャンプ先、マクロ、行のジャンプ先、行のマクロの順。@define の行は使う行の一覧", () => {
    expect(gotoWhat(s, 5, 2)).toEqual({ kind: "macro", name: "shout" });
    expect(gotoWhat(s, 5, null)).toEqual({ kind: "macro", name: "shout" });
    expect(gotoWhat(s, 9, null)).toEqual({ kind: "target", text: "#end" });
    expect(gotoWhat(s, 2, 3)).toEqual({ kind: "define", name: "shout" });
    expect(gotoWhat(s, 10, null)).toBeNull();
  });

  it("定義の場所は、開いているファイルは今の文書から、ほかのファイルは /project の defines から", () => {
    expect(macroPlace("shout", files, { file: "start", state: s })).toEqual({ file: "start", line: 2 });
    expect(macroPlace("frame", files, { file: "start", state: s })).toEqual({ file: "common", line: 2 });
    expect(macroPlace("nope", files, { file: "start", state: s })).toBeNull();
  });

  it("⌘を押してポインタを乗せたとき、マクロの名前にも下線を引く", () => {
    const line = s.doc.line(5);
    expect(targetRangeAt(s, line.from + 3)).toEqual({ from: line.from, to: line.from + 6, line: 5, offset: 3 });
    expect(targetRangeAt(s, line.from + 10)).toBeNull();
  });
});

describe("マクロを使う行（GET /macro/uses）", () => {
  it("行のコマンド、@with、本文と選択肢の中の {@…}（@if・@define の中も）を、ファイルの名前順、行の順に拾う", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-macros-"));
    try {
      cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
      writeFileSync(join(dir, "scenario/a_macros.lim"), ["@define shout(text: string)", "  アカリ「{= text}」", "@end", "@define twice()", '  @shout text="一"', '  @shout text="二"', "@end"].join("\n"));
      writeFileSync(join(dir, "scenario/b_use.lim"), ["@use a_macros", '@shout text="やあ"', "@if game.x", '  @shout text="中"', "@end", 'アカリ「{@shout text="ほう"}だね」', "@choice", '- {@shout text="え"}行く -> #x', "@end", "@shouting", "# x"].join("\n"));
      const ws = await StudioWorkspace.open(loadProject(dir));
      expect(macroUses(ws, "shout").map((u) => `${u.file}:${u.line}:${u.kind}`)).toEqual(["a_macros:5:command", "a_macros:6:command", "b_use:2:command", "b_use:4:command", "b_use:6:inline", "b_use:8:inline"]);
      expect(macroUses(ws, "shout")[2]!.text).toBe('@shout text="やあ"');
      expect(macroUses(ws, "nobody")).toEqual([]);
      // /project のファイルメタデータに @define マクロ名と定義行番号が含まれることを確認する
      expect(ws.projectInfo().files.find((f) => f.file === "a_macros")?.defines).toEqual([
        { name: "shout", line: 1 },
        { name: "twice", line: 4 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ほかのファイルのマクロの人物の引数（/project の macros）", () => {
  it("本文で最初に渡す先が表示中の人物に効く引数なら、型に shown を付けて送る（標準の命令も見る）", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-macros-shown-"));
    try {
      cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
      writeFileSync(join(dir, "scenario/a_macros.lim"), ["@define nod(who: cast)", "  @chara-shake (who) swing=10", "@end", "@define enter(who: cast)", "  @chara (who)", "  @chara-hide (who)", "@end"].join("\n"));
      const ws = await StudioWorkspace.open(loadProject(dir));
      const sent = new Map(ws.projectInfo().macros!.map((m) => [m.name, m] as const));
      expect(sent.get("nod")!.params.who!.type).toEqual({ kind: "cast", shown: true });
      expect(sent.get("enter")!.params.who!.type).toEqual({ kind: "cast" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
