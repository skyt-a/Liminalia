import { describe, expect, it } from "vitest";
import { parse, translationKey, type Expr, type TranslationFile } from "@liminalia/lang";
import { estimateValue, IMAGE_STAND_IN, pagesOf, translatedPages, VALUE_STAND_IN } from "../src/client/model/overflow.ts";

describe("あふれるページを計る本文", () => {
  it("台詞と地の文（@if の中も）を、ルビ・改行・飾り・式の値の代わりの字の部品にする", () => {
    const text = ["# a", "アカリ「{r 流星群|りゅうせいぐん}を{b 見に}来た」", "@if game.x", "　{= game.n}回目。{br}次の行。{click}続き。", "@end"].join("\n");
    const pages = pagesOf(parse(text, "a", { speakers: ["アカリ"] }), (s) => `${s}さん`);
    expect(pages.map((p) => [p.line, p.speaker, p.label])).toEqual([
      [2, "アカリ", "アカリさん"],
      [4, null, undefined],
    ]);
    const say = pages[0]!.parts;
    expect(say.find((p) => "text" in p && p.ruby === "りゅうせいぐん")).toBeTruthy();
    expect(say.find((p) => "text" in p && p.text === "見に" && p.style.bold)).toBeTruthy();
    const prose = pages[1]!.parts.map((p) => ("br" in p ? "\n" : p.text)).join("");
    expect(prose).toBe(`　${VALUE_STAND_IN}回目。\n次の行。続き。`);
  });

  it("式の値は文字列の初期値・字面の文字列で計り、文中の画像は高さの大きさの字一つにする", () => {
    const text = ["{= game.name}は{= name}と{= game.n}を見た。{img icon/star.png 40}{img icon/moon.png}", "{= game.flag ? \"長いほうの名前\" : \"短い\"}。"].join("\n");
    const initial = new Map<string, unknown>([["game.name", "アカリ"], ["game.n", 3]]);
    const options = { value: (expr: Expr) => estimateValue(expr, (path) => initial.get(path)) };
    const pages = pagesOf(parse(text, "a"), undefined, options);
    const first = pages[0]!.parts.filter((p): p is Extract<typeof p, { text: string }> => "text" in p);
    expect(first.map((p) => p.text).join("")).toBe(`アカリはアカリと${VALUE_STAND_IN}を見た。${IMAGE_STAND_IN}${IMAGE_STAND_IN}`);
    expect(first.filter((p) => p.text === IMAGE_STAND_IN).map((p) => p.style.size)).toEqual([40, null]);
    expect(pages[1]!.parts.map((p) => ("text" in p ? p.text : "")).join("")).toBe("長いほうの名前。");
  });

  it("訳した言語のページ: 訳のある行だけを訳で、場面の訳と話者名の訳も使う", () => {
    const text = ["# a", "アカリ「こんにちは」", "　空が青い。", "# b", "アカリ「こんにちは」", "　まだ訳していない。", "アカリ{name 謎の声}「誰？」"].join("\n");
    const script = parse(text, "f", { speakers: ["アカリ"] });
    const key = (s: string) => translationKey("f", "line", s);
    const translation: TranslationFile = {
      language: "en",
      speakers: { アカリ: "Akari", 謎の声: "A voice" },
      lines: {
        [key("「こんにちは」")]: { source: "「こんにちは」", text: "Hello", contexts: { b: "Hello {r again|again}{br}and again" } },
        [key("　空が青い。")]: { source: "　空が青い。", text: "The sky is blue." },
        [key("　まだ訳していない。")]: { source: "　まだ訳していない。", text: "" },
        [key("「誰？」")]: { source: "「誰？」", text: "Who?" },
      },
    };
    const pages = translatedPages(script, translation);
    const plain = (p: (typeof pages)[number]) => p.parts.map((x) => ("br" in x ? "\n" : x.text)).join("");
    expect(pages.map((p) => [p.line, p.label ?? null, plain(p)])).toEqual([
      [2, "Akari", "Hello"],
      [3, null, "The sky is blue."],
      [5, "Akari", "Hello again\nand again"],
      [7, "A voice", "Who?"],
    ]);
  });
});
