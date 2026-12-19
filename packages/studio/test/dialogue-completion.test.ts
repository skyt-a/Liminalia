import { describe, expect, it } from "vitest";
import { classifyLines } from "../src/client/model/lines.ts";
import { openDialogueAt, recentDialogueSpeakers } from "../src/client/editor/dialogue-completion.ts";

const speakers = ["アカリ", "ソウ", "ラジオ"];
const recent = (lines: string[]) => recentDialogueSpeakers(classifyLines(lines, speakers), lines.length);

describe("会話の直後の話者候補", () => {
  it("直前の話者とその前の別の話者を、重複させず近い順に返す", () => {
    expect(recent(["ソウ「一」", "アカリ「二」", "アカリ「三」", ""])).toEqual(["アカリ", "ソウ"]);
    expect(recent(["アカリ「一」", "アカリ「二」", ""])).toEqual(["アカリ"]);
  });
  it("直前が台詞でなければ出さず、ラベル、流れの切れ目（@jump、@return）、場面転換を越えて探さない", () => {
    expect(recent(["アカリ「一」", "地の文。", ""])).toEqual([]);
    for (const boundary of ["# next", "@jump #next", "@return", "@scene-change", "@bg room.png"]) {
      expect(recent(["ソウ「前」", boundary, "アカリ「今」", ""])).toEqual(["アカリ"]);
    }
    // 条件分岐の内部および直後は同一シーンが継続するため越えて探索する（キャスト近傍ソートと同じ境界規則）
    expect(recent(["ソウ「前」", "@if game.flag", "アカリ「今」", ""])).toEqual(["アカリ", "ソウ"]);
    expect(recent(["ソウ「前」", "@if game.flag", "  @jump #x", "@end", "アカリ「今」", ""])).toEqual(["アカリ", "ソウ"]);
    expect(recent(["ソウ「一」", "地の文。", "@chara アカリ normal", "アカリ「二」", ""])).toEqual(["アカリ", "ソウ"]);
    expect(recent(["ソウ「一」", "@set game.x = true", "アカリ「二」", ""])).toEqual(["アカリ", "ソウ"]);
  });
});

describe("台詞の途中の改行", () => {
  const closeAt = (text: string, before: string) => openDialogueAt(text, classifyLines([text], speakers)[0]!, text.indexOf(before));
  it("括弧内の分割を見分け、対応する閉じ括弧を返す", () => {
    expect(closeAt("アカリ「前半。後半」", "後半")).toBe("」");
    expect(closeAt("アカリ『前半。後半』", "後半")).toBe("』");
    expect(closeAt('アカリ "Before. After"', "After")).toBe('"');
    expect(closeAt("アカリ「前半」後半", "後半")).toBeNull();
  });
  it("入れ子の括弧と本文中の構文を分け、構文の途中なら補完しない", () => {
    expect(closeAt("アカリ「『引用』して後半」", "後半")).toBe("」");
    expect(closeAt("アカリ「{r 漢字|かんじ}の後半」", "後半")).toBe("」");
    expect(closeAt("アカリ「{r 漢字|かんじ}の後半」", "漢字")).toBeNull();
    expect(closeAt(String.raw`アカリ "He said \"yes\". After"`, "After")).toBe('"');
  });
});
