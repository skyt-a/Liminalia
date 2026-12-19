import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { textStats, parse } from "@liminalia/lang";
import { classifyLines } from "../src/client/model/lines.ts";
import { lineChars, rangeChars, sceneAround } from "../src/client/model/scene-chars.ts";
import { DEFAULT_TODO_WORDS, parseTodoWords, todoItems, todoSearch } from "../src/client/model/todos.ts";
import { searchProject } from "../src/server/search.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { readStudioState, writeStudioState } from "../src/server/studio-state.ts";

describe("TODO コメント", () => {
  it("対象の言葉は読点、カンマ、空白で区切り、重なりを除く。空なら既定", () => {
    expect(parseTodoWords("TODO、要確認, FIXME todo")).toEqual(["TODO", "要確認", "FIXME"]);
    expect(parseTodoWords("  ")).toEqual([...DEFAULT_TODO_WORDS]);
  });

  it("コメントの頭の言葉の行だけを、すべてのファイルから拾う（開いているファイルは保存前の内容）", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-todos-"));
    try {
      cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
      writeFileSync(join(dir, "scenario/notes.lim"), ["// TODO: 背景を差し替える", "  //fixme 音量", "// TODOS は対象外", "アカリ「TODO は本文なので対象外」", "// 要確認 呼び方", "// メモ"].join("\n"));
      const ws = await StudioWorkspace.open(loadProject(dir));
      const items = todoItems(searchProject(ws, todoSearch(["TODO", "FIXME", "要確認"])));
      const mine = items.filter((t) => t.file === "notes");
      expect(mine.map((t) => [t.line, t.word, t.text])).toEqual([
        [1, "TODO", "背景を差し替える"],
        [2, "fixme", "音量"],
        [5, "要確認", "呼び方"],
      ]);
      const open = todoItems(searchProject(ws, { ...todoSearch(["TODO"]), open: { file: "notes", text: "// TODO 新しい" } })).filter((t) => t.file === "notes");
      expect(open.map((t) => t.text)).toEqual(["新しい"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("対象の言葉は制作画面のデータ（.liminalia/studio.json）に覚え、形の合わないものは捨てる", () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-todos-state-"));
    try {
      cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
      const project = loadProject(dir);
      writeStudioState(project, { todoWords: ["TODO", " 要確認 ", 3, "", "TODO"] });
      expect(readStudioState(project).todoWords).toEqual(["TODO", "要確認"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("見出しの「このシーン N 字」", () => {
  const lines = ["// 頭", "# a", "アカリ「こんにちは、{r 世界|せかい}」", "　地の文 です。{@wait 1s}", "@bg room.webp", "@choice", "- 行く -> #b", "@end", "# b", "アカリ『{= game.name}さん』"];
  const table = classifyLines(lines, ["アカリ"]);

  it("lim stats と同じ数え方（ルビは親文字、コマンドと値と空白は数えない、台詞の外の括弧は数えない）", () => {
    expect(lineChars(lines[2]!, table[2]!)).toBe(8);
    expect(lineChars(lines[3]!, table[3]!)).toBe(6);
    expect(lineChars(lines[6]!, table[6]!)).toBe(2);
    expect(lineChars(lines[4]!, table[4]!)).toBe(0);
    expect(lineChars(lines[9]!, table[9]!)).toBe(2);
    // lim stats（textStats）の合計文字数と一致することを確認する
    const stats = textStats(new Map([["f", parse(lines.join("\n"), "f", { speakers: ["アカリ"] })]]));
    expect(rangeChars(lines, table, 1, lines.length)).toBe(stats.total.say.chars + stats.total.prose.chars + stats.total.choice.chars);
  });

  it("シーンはラベルから次のラベルの前まで（最初のラベルより前はファイルの頭から）", () => {
    expect(sceneAround(table, 4)).toEqual({ from: 2, to: 8, label: "a" });
    expect(sceneAround(table, 1)).toEqual({ from: 1, to: 1, label: null });
    expect(sceneAround(table, 10)).toEqual({ from: 9, to: 10, label: "b" });
    expect(rangeChars(lines, table, 2, 8)).toBe(16);
  });
});
