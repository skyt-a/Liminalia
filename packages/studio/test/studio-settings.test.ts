import { describe, expect, it } from "vitest";
import { goalFromInput } from "../src/client/model/text-progress.ts";
import { DEFAULT_TODO_WORDS, parseTodoWords } from "../src/client/model/todos.ts";
import { S } from "../src/client/strings.ts";
import { S_EN } from "../src/client/strings-en.ts";

/**
 * Studio 設定（studio-settings.tsx）の純粋関数・文言定義の単体テスト。
 * 進行状況パネルと共通の目標字数パーサー（goalFromInput）、TODO キーワードのパース処理（parseTodoWords）、およびラベル文言の一致を検証する。
 */
describe("目標の字数の読み取り（進行状況の欄と Studio の設定で同じ）", () => {
  it("正の数だけを目標にし、小数は切り捨てる", () => {
    expect(goalFromInput("12000")).toBe(12000);
    expect(goalFromInput(" 8000 ")).toBe(8000);
    expect(goalFromInput("12000.9")).toBe(12000);
    expect(goalFromInput("1e3")).toBe(1000);
  });

  it("空、空白、数でない文字、0 以下は、目標を外す（null）", () => {
    for (const text of ["", "   ", "目標", "abc", "0", "0.5", "-5", "NaN", "Infinity"]) expect(goalFromInput(text), text).toBeNull();
  });
});

describe("TODO コメントの言葉の読み取り", () => {
  it("読点、カンマ、空白で区切る。重なる言葉（大文字と小文字の違いも）は一つにする", () => {
    expect(parseTodoWords("TODO、メモ, note  Note")).toEqual(["TODO", "メモ", "note"]);
  });

  it("空にすると既定の言葉に戻る（設定には既定と同じ並びは書かない）", () => {
    expect(parseTodoWords("")).toEqual([...DEFAULT_TODO_WORDS]);
    expect(parseTodoWords("  、 ")).toEqual([...DEFAULT_TODO_WORDS]);
  });

  it("欄に出す並べ方は、画面の言語の区切り（日本語は読点）で、読み取りがそのまま戻せる", () => {
    const shown = DEFAULT_TODO_WORDS.join(S.listSep);
    expect(shown).toBe("TODO、FIXME、XXX");
    expect(parseTodoWords(shown)).toEqual([...DEFAULT_TODO_WORDS]);
    const english = DEFAULT_TODO_WORDS.join(S_EN.listSep);
    expect(parseTodoWords(english)).toEqual([...DEFAULT_TODO_WORDS]);
  });
});

describe("欄の名前", () => {
  it("日本語と英語の両方にあり、メニューと題が同じ名前（Studio 設定）", () => {
    expect(S.studioSettings.menu).toBe("Studio 設定");
    expect(S.studioSettings.title).toBe(S.studioSettings.menu);
    expect(S_EN.studioSettings.menu).toBe("Studio settings");
    expect(S_EN.studioSettings.title).toBe(S_EN.studioSettings.menu);
  });

  it("今ある画面の欄と同じ言葉を使う（コメントの名前、目標の字数）", () => {
    expect(S.studioSettings.goal).toBe(S.textProgress.goalLabel);
    expect(S_EN.studioSettings.goal).toBe(S_EN.textProgress.goalLabel);
    // 「AI を使う」スイッチの文言は Studio 設定のセクション一覧用に定義されている
    expect(S.studioSettings.ai).toBe("AI を使う");
    expect(S_EN.studioSettings.ai).toBe("Use AI");
  });

  it("常設の説明は置かず、見出しの行に「ローカル設定」だけを出す（説明は、そのツールチップ）。中点を使わない", () => {
    expect(S.studioSettings.local).toBe("ローカル設定");
    for (const text of [S.studioSettings.local, S_EN.studioSettings.local, S.studioSettings.note, S_EN.studioSettings.note]) {
      expect(text.length).toBeLessThanOrEqual(80);
      expect(text).not.toMatch(/[・·]/);
    }
  });

  it("節の名前は、日本語と英語の両方にある（表示と言語、エディタ、コメントの名前）", () => {
    expect(S.studioSettings.sections).toEqual({ display: "表示と言語", editor: "エディタ", reviewer: "コメントの名前" });
    expect(Object.keys(S_EN.studioSettings.sections)).toEqual(Object.keys(S.studioSettings.sections));
  });
});
