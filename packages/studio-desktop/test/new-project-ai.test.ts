import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { readStudioState, STUDIO_STATE_FILE, writeStudioState } from "../../studio/src/server/studio-state.ts";
import { rememberedAi, rememberNewProject, writeAiChoice } from "../src/main/new-project-store.ts";
import { AI_STATE_FILE, lastAiAnswer, newProjectMemory, studioStateForAi } from "../src/shared/new-project-ai.ts";

/**
 * 新規プロジェクト作成時の「AI を使う」初期設定（docs/design/ai-mode.md 第 18 章）の単体テスト。
 * プロジェクト側の `.liminalia/studio.json`（OFF 時のみ書き込み）と次回初期値 `new-project.json` の出力内容を検証する。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

describe("次の新規プロジェクトの初期値（前の答えを覚える）", () => {
  it("前の答えが切のときだけ切。記録が無い、読めない、古い形（保存先だけ）は入", () => {
    expect(lastAiAnswer(undefined)).toBe(true);
    expect(lastAiAnswer(null)).toBe(true);
    expect(lastAiAnswer("ai")).toBe(true);
    expect(lastAiAnswer([])).toBe(true);
    expect(lastAiAnswer({ parent: "/Users/a/Liminalia" })).toBe(true);
    expect(lastAiAnswer({ parent: "/Users/a/Liminalia", ai: true })).toBe(true);
    expect(lastAiAnswer({ parent: "/Users/a/Liminalia", ai: "false" })).toBe(true);
    expect(lastAiAnswer({ parent: "/Users/a/Liminalia", ai: false })).toBe(false);
  });
});

describe("new-project.json に書く中身", () => {
  it("入のときは保存先だけ（前と同じ形。ai の鍵は書かない）", () => {
    expect(newProjectMemory(undefined, { parent: "/Users/a/Liminalia", ai: true })).toEqual({ parent: "/Users/a/Liminalia" });
    expect(newProjectMemory({ parent: "/old" }, { parent: "/Users/a/Liminalia", ai: true })).toEqual({ parent: "/Users/a/Liminalia" });
  });

  it("切のときだけ ai: false を足す。次に入で作ると鍵ごと消える", () => {
    const off = newProjectMemory({ parent: "/old" }, { parent: "/new", ai: false });
    expect(off).toEqual({ parent: "/new", ai: false });
    expect(lastAiAnswer(off)).toBe(false);
    const on = newProjectMemory(off, { parent: "/new", ai: true });
    expect(on).toEqual({ parent: "/new" });
    expect("ai" in on).toBe(false);
    expect(lastAiAnswer(on)).toBe(true);
  });

  it("ほかの項目は残し、壊れた前の記録（文字、配列、null）は無いものとして作る", () => {
    expect(newProjectMemory({ parent: "/old", other: 1 }, { parent: "/new", ai: false })).toEqual({ parent: "/new", ai: false, other: 1 });
    for (const broken of ["x", [], null, 3]) expect(newProjectMemory(broken, { parent: "/new", ai: false })).toEqual({ parent: "/new", ai: false });
  });
});

describe("作った作品の .liminalia/studio.json", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-new-project-ai-"));
    cpSync(TEMPLATE, dir, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("置き場は Studio の手元だけの設定と同じ（STUDIO_STATE_FILE）で、ひな形の gitignore に入っている（共同作者に届かない）", () => {
    expect(AI_STATE_FILE).toBe(STUDIO_STATE_FILE.replaceAll("\\", "/"));
    const ignore = readFileSync(join(TEMPLATE, "gitignore"), "utf8").split("\n");
    expect(ignore).toContain(".liminalia/*");
    expect(ignore).not.toContain("!.liminalia/studio.json");
  });

  it("入のときは何も書かない", () => {
    expect(studioStateForAi(undefined, true)).toBeNull();
    expect(studioStateForAi('{"lastOpen":{"file":"start","line":1}}', true)).toBeNull();
  });

  it("切のときは ai.enabled に false を書く。Studio が書く書式と同じで、Studio が読める", () => {
    const text = studioStateForAi(undefined, false)!;
    const project = loadProject(dir);
    // Studio 本体の writeStudioState が出力する JSON フォーマットと完全一致することを検証
    writeStudioState(project, { ai: { enabled: false } });
    expect(readFileSync(join(dir, AI_STATE_FILE), "utf8")).toBe(text);
    rmSync(join(dir, ".liminalia"), { recursive: true, force: true });
    mkdirSync(join(dir, ".liminalia"), { recursive: true });
    writeFileSync(join(dir, AI_STATE_FILE), text);
    expect(readStudioState(project)).toEqual({ ai: { enabled: false } });
  });

  it("切のとき、前からある項目は残し、ai だけを置き換える（壊れた記録は新しく書く）", () => {
    const current = JSON.stringify({ lastOpen: { file: "start", line: 3 }, ai: { enabled: true }, textGoal: 20000 });
    expect(JSON.parse(studioStateForAi(current, false)!)).toEqual({ lastOpen: { file: "start", line: 3 }, ai: { enabled: false }, textGoal: 20000 });
    for (const broken of ["{", "", "[]", "null", "3"]) expect(JSON.parse(studioStateForAi(broken, false)!)).toEqual({ ai: { enabled: false } });
    // 冪等性（同じ入力に対して再実行しても出力が変化しないこと）を確認
    const once = studioStateForAi(current, false)!;
    expect(studioStateForAi(once, false)).toBe(once);
  });

  it("共有する設定（shared.json）には何も書かない。書くのは手元の studio.json の文だけ", () => {
    expect(existsSync(join(dir, ".liminalia/shared.json"))).toBe(false);
    expect(Object.keys(JSON.parse(studioStateForAi(undefined, false)!))).toEqual(["ai"]);
  });

  describe("作った作品への書き込み（メインのプロセスが、開く前に行う）", () => {
    it("入のときは、ファイルも .liminalia のフォルダも作らない（何も書かない）", () => {
      writeAiChoice(dir, true);
      expect(existsSync(join(dir, ".liminalia"))).toBe(false);
    });

    it("切のときは studio.json を作り、Studio が読むと「AI を使う」が切になる。作ったあと、共有する shared.json は作らない", () => {
      writeAiChoice(dir, false);
      expect(readStudioState(loadProject(dir))).toEqual({ ai: { enabled: false } });
      expect(existsSync(join(dir, ".liminalia/shared.json"))).toBe(false);
      expect(readdirSync(join(dir, ".liminalia"))).toEqual(["studio.json"]);
    });

    it("ほかのエンジンの作品から作ったあとのように、前から studio.json がある作品でも、前の項目を残す", () => {
      mkdirSync(join(dir, ".liminalia"), { recursive: true });
      writeFileSync(join(dir, AI_STATE_FILE), JSON.stringify({ textGoal: 30000 }));
      writeAiChoice(dir, false);
      expect(readStudioState(loadProject(dir))).toEqual({ textGoal: 30000, ai: { enabled: false } });
    });

    it("書けないとき（.liminalia の場所がファイル）は投げる。呼んだ側が記録に残して作品を開く", () => {
      writeFileSync(join(dir, ".liminalia"), "ファイル");
      expect(() => writeAiChoice(dir, false)).toThrow();
    });
  });
});

describe("次の新規プロジェクトの記録（new-project.json）", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-new-project-memory-"));
    file = join(dir, "new-project.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("記録が無ければ入。切で作ると、次の初期値は切になり、入で作ると入へ戻る（保存先も一緒に覚える）", () => {
    expect(rememberedAi(file)).toBe(true);
    rememberNewProject(file, "/Users/a/Liminalia", false);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ parent: "/Users/a/Liminalia", ai: false });
    expect(rememberedAi(file)).toBe(false);
    rememberNewProject(file, "/Users/a/Elsewhere", true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ parent: "/Users/a/Elsewhere" });
    expect(rememberedAi(file)).toBe(true);
  });

  it("保存先だけの前の形の記録は入として読み、読めない記録は入", () => {
    writeFileSync(file, `${JSON.stringify({ parent: "/Users/a/Liminalia" })}\n`);
    expect(rememberedAi(file)).toBe(true);
    writeFileSync(file, "{");
    expect(rememberedAi(file)).toBe(true);
    rememberNewProject(file, "/Users/a/Liminalia", false);
    expect(rememberedAi(file)).toBe(false);
  });
});
