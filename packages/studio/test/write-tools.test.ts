import { describe, expect, it } from "vitest";
import { CORE_COMMANDS } from "@liminalia/lang";
import { classifyLines, textContent } from "../src/client/model/lines.ts";
import { setExpression } from "../src/client/model/expression.ts";
import { changeSpeaker, proseHeadOf } from "../src/client/model/speaker-change.ts";
import { lineRefs } from "../src/client/model/line-refs.ts";
import { sceneRange, sceneText } from "../src/client/model/scene-text.ts";
import { cleanFavorites, mergeOldFavorites } from "../src/client/favorites.ts";
import { dayGain, playMinutes, recentGains, recordDay } from "../src/client/model/text-progress.ts";
import { nextBookmark } from "../src/client/editor/bookmarks.ts";
import { addTab, closeTab } from "../src/client/file-tabs.tsx";
import { canRuby, glossaryRuby, rubyTerms, rubyText } from "../src/client/model/ruby.ts";

const chara = CORE_COMMANDS.find((c) => c.name === "chara")!;
const speakers = ["アカリ", "ソウ"];

describe("ファイルのタブ", () => {
  it("開いたファイルを今のタブの右へ足し、多すぎれば今のファイル以外の古いものから外す", () => {
    expect(addTab(["a", "b", "c"], "x", "a")).toEqual(["a", "x", "b", "c"]);
    expect(addTab(["a", "b"], "b", "a")).toEqual(["a", "b"]);
    expect(addTab([], "a", null)).toEqual(["a"]);
    expect(addTab(["a", "b", "c"], "x", "a", 3)).toEqual(["a", "x", "c"]);
  });

  it("閉じたのが今のファイルなら、右（無ければ左）を開く", () => {
    expect(closeTab(["a", "b", "c"], "b", "b")).toEqual({ tabs: ["a", "c"], open: "c" });
    expect(closeTab(["a", "b", "c"], "c", "c")).toEqual({ tabs: ["a", "b"], open: "b" });
    expect(closeTab(["a", "b"], "a", "b")).toEqual({ tabs: ["b"], open: null });
    expect(closeTab(["a"], "a", "a")).toEqual({ tabs: [], open: null });
  });
});

describe("ブックマーク", () => {
  it("次と前のブックマーク（端まで行けば反対の端から）", () => {
    expect(nextBookmark([3, 10, 20], 5, 1)).toBe(10);
    expect(nextBookmark([3, 10, 20], 20, 1)).toBe(3);
    expect(nextBookmark([3, 10, 20], 10, -1)).toBe(3);
    expect(nextBookmark([3, 10, 20], 2, -1)).toBe(20);
    expect(nextBookmark([], 2, 1)).toBeNull();
  });
});

describe("文字数の進み具合", () => {
  it("その日の最初と最後の字数を覚え、前に数えた日からの進みを出す", () => {
    let daily = recordDay({}, "2026-11-04", 1000)!;
    expect(daily).toEqual({ "2026-11-04": [1000, 1000] });
    daily = recordDay(daily, "2026-11-04", 1500)!;
    expect(recordDay(daily, "2026-11-04", 1500)).toBeNull();
    // 初回記録日はその日の最初の記録値を基準に増分を計算する
    expect(dayGain(daily, "2026-11-04")).toBe(500);
    daily = recordDay(daily, "2026-11-06", 1400)!;
    // 前回記録日（未記録の 11-05 を飛ばした 11-04）の最終値を基準に計算し、文字数が減っていれば負の値になる
    expect(dayGain(daily, "2026-11-06")).toBe(-100);
    expect(dayGain(daily, "2026-11-05")).toBe(0);
    expect(recentGains(daily, new Date(2026, 10, 6), 3)).toEqual([
      { date: "2026-11-04", gain: 500 },
      { date: "2026-11-05", gain: 0 },
      { date: "2026-11-06", gain: -100 },
    ]);
  });

  it("想定プレイ時間は 1 分 500 字で切り上げる", () => {
    expect(playMinutes(0)).toBe(0);
    expect(playMinutes(501)).toBe(2);
    expect(playMinutes(30000)).toBe(60);
  });
});

describe("お気に入り", () => {
  it("前の置き場の分は、同じ行の並びを除いて後ろへ足す", () => {
    const have = [{ label: "暗転", lines: ["@mask"] }];
    expect(mergeOldFavorites(have, [{ label: "暗転（前）", lines: ["@mask"] }, { label: "揺れ", lines: ["@quake"] }, { label: "揺れ2", lines: ["@quake"] }])).toEqual([...have, { label: "揺れ", lines: ["@quake"] }]);
    expect(mergeOldFavorites(have, [{ label: "暗転", lines: ["@mask"] }])).toBeNull();
    expect(cleanFavorites([{ label: "a", lines: ["x"] }, { label: "b", lines: [] }, null, { lines: ["y"] }])).toEqual([{ label: "a", lines: ["x"] }]);
  });
});

describe("シーンの本文を写す", () => {
  it("コマンドとコメントを除き、話者名「台詞」と地の文と選択肢を一行ずつ", () => {
    const lines = ["　頭の文。", "# a", "// メモ", "@chara アカリ normal", "　坂の{r 天文台|てんもんだい}。{click}", "アカリ「やあ{br}ね」", "ソウ{name ？？？}「だれ」", "@choice", "- 行く -> #go if=(game.x)", "- 戻る -> #back", "@end", "# b", "　次のシーン。"];
    const table = classifyLines(lines, speakers);
    const r = sceneRange(table, "a")!;
    expect(r).toEqual({ from: 2, to: 11 });
    expect(sceneText(lines, table, r.from, r.to, "選択肢：")).toBe(["　坂の天文台《てんもんだい》。", "アカリ「やあ", "ね」", "？？？「だれ」", "選択肢：行く", "選択肢：戻る"].join("\n"));
    expect(sceneRange(table, "")).toEqual({ from: 1, to: 1 });
    expect(sceneRange(table, "none")).toBeNull();
  });
});

describe("ルビ", () => {
  const info = (line: string) => classifyLines([line], speakers)[0]!;

  it("書き方の外の本文の字だけに振れる", () => {
    const line = "アカリ「{r 流星群|りゅうせいぐん}が来る」";
    expect(canRuby(line, info(line), 4, 7)).toBe(false);
    expect(canRuby(line, info(line), line.indexOf("来る"), line.indexOf("来る") + 2)).toBe(true);
    // 話者名の部分にはルビを振れない
    expect(canRuby(line, info(line), 0, 3)).toBe(false);
    expect(canRuby("@bg a.webp", info("@bg a.webp"), 4, 5)).toBe(false);
  });

  it("用語集の読みは、長い語を先に、読みのある語だけ", () => {
    expect(rubyTerms([{ term: "流星", reading: "りゅうせい" }, { term: "流星群", reading: "りゅうせいぐん" }, { term: "丘" }, { term: "ゆき", reading: "ゆき" }])).toEqual([
      { term: "流星群", reading: "りゅうせいぐん" },
      { term: "流星", reading: "りゅうせい" },
    ]);
  });

  it("用語集の読みで、シーンごとに最初の一つへ振る（振ってあるシーンと書き方の中は飛ばす）", () => {
    const lines = ["# a", "@bg 天文台.webp", "　天文台に流星群が来る。", "　また天文台。", "# b", "　{r 天文台|てんもんだい}へ。", "　天文台の夜。", "ソウ「天文台か」"];
    const terms = rubyTerms([{ term: "天文台", reading: "てんもんだい" }, { term: "流星群", reading: "りゅうせいぐん" }]);
    const r = glossaryRuby(lines, classifyLines(lines, speakers), terms);
    expect(r.lines).toEqual(["# a", "@bg 天文台.webp", "　{r 天文台|てんもんだい}に{r 流星群|りゅうせいぐん}が来る。", "　また天文台。", "# b", "　{r 天文台|てんもんだい}へ。", "　天文台の夜。", "ソウ「天文台か」"]);
    expect(r.count).toBe(2);
    expect(r.first).toBe(3);
    expect(rubyText("空", "そら")).toBe("{r 空|そら}");
  });
});

describe("行が使うもの", () => {
  const specs = new Map(CORE_COMMANDS.map((c) => [c.name, c] as const));
  const refs = (lines: string[], from = 1, to = lines.length) => lineRefs(lines, classifyLines(lines, speakers), from, to, (n) => specs.get(n), (s) => (s === "アカリ" ? "akari" : null));

  it("キャラクター・素材・シーン・変数を見つけた順に一度ずつ", () => {
    const lines = ["@chara アカリ smile", "@bg room.webp", "アカリ「{= game.count}回目」", "@if game.count > 1", "@jump #night", "@end", "@bgm theme.ogg"];
    expect(refs(lines)).toEqual([
      { kind: "cast", who: "アカリ" },
      { kind: "asset", folder: "backgrounds", path: "room.webp" },
      { kind: "cast", who: "akari" },
      { kind: "variable", path: "game.count" },
      { kind: "scene", target: "#night" },
      { kind: "asset", folder: "bgm", path: "theme.ogg" },
    ]);
  });

  it("選択肢のジャンプ先と、本文の中のコマンドも見る。式のジャンプ先は入れない", () => {
    const lines = ["@choice", "- 行く -> #go", "- 戻る -> (game.back)", "@end", "　音が鳴った。{@se chime.wav}"];
    expect(refs(lines)).toEqual([
      { kind: "scene", target: "#go" },
      { kind: "variable", path: "game.back" },
      { kind: "asset", folder: "se", path: "chime.wav" },
    ]);
  });
});

describe("話者を変える", () => {
  const change = (line: string, speaker: string | null, head = "") => changeSpeaker(line, classifyLines([line], speakers)[0]!, speaker, head);

  it("台詞の話者だけを置き換える（{name …} はそのまま）", () => {
    expect(change("アカリ「やあ」", "ソウ")).toBe("ソウ「やあ」");
    expect(change("  アカリ{name ？？？}「やあ」", "ソウ")).toBe("  ソウ{name ？？？}「やあ」");
    expect(change("アカリ「やあ」", "アカリ")).toBeNull();
  });

  it("台詞を地の文に、地の文を台詞にする", () => {
    expect(change("アカリ「やあ」", null, "　")).toBe("　やあ");
    expect(change("　坂をのぼった。", "アカリ")).toBe("アカリ「坂をのぼった。」");
    expect(change("（心の声）", "ソウ")).toBe("ソウ（心の声）");
    expect(change("　坂をのぼった。", null)).toBeNull();
  });

  it("行の終わりの固定の行 ID（#line:ID）は本文に入れず、話者を変えても残す", () => {
    const line = "アカリ「やあ」 #line:a1b2c3d4";
    expect(textContent(line, classifyLines([line], speakers)[0]!).text).toBe("「やあ」");
    expect(change(line, null, "　")).toBe("　やあ #line:a1b2c3d4");
    expect(change("　坂をのぼった。 #line:b2c3d4e5", "アカリ")).toBe("アカリ「坂をのぼった。」 #line:b2c3d4e5");
    expect(change(line, "ソウ")).toBe("ソウ「やあ」 #line:a1b2c3d4");
  });

  it("英語の台詞（引用符）も同じに扱い、英語の作品では地の文を引用符で囲む", () => {
    const en = ["Yui", "Ren"];
    const swap = (line: string, speaker: string | null, english = false) => changeSpeaker(line, classifyLines([line], en)[0]!, speaker, "", english);
    expect(swap('Yui "Hello."', "Ren")).toBe('Ren "Hello."');
    expect(swap("Yui“Hi.”", "Ren")).toBe("Ren“Hi.”");
    expect(swap('Yui "Hello."', null)).toBe("Hello.");
    expect(swap("Yui{name ???} “Who?”", null)).toBe("Who?");
    expect(swap('"Run."', "Yui")).toBe('Yui "Run."');
    expect(swap("She ran.", "Yui", true)).toBe('Yui "She ran."');
    expect(swap("She ran.", "Yui")).toBe("Yui「She ran.」");
  });

  it("地の文の頭の全角空白は、ファイルの地の文に合わせる", () => {
    const lines = ["　一。", "　二。", "三。"];
    expect(proseHeadOf(lines, classifyLines(lines, speakers))).toBe("　");
    expect(proseHeadOf(["一。"], classifyLines(["一。"], speakers))).toBe("");
  });
});

describe("台詞の表情を変える", () => {
  const run = (lines: string[], line: number, who: string, variant: string) => setExpression(lines, classifyLines(lines, speakers), line, who, variant, chara);

  it("ページの中のその人物の @chara の差分を書き換える", () => {
    const lines = ["本文。", "@chara アカリ normal at=left", "@chara ソウ normal", "アカリ「やあ」"];
    const r = run(lines, 4, "アカリ", "smile")!;
    expect(r.lines).toEqual(["本文。", "@chara アカリ smile at=left", "@chara ソウ normal", "アカリ「やあ」"]);
    expect(r.cursor).toBe(4);
  });

  it("差分を書いていない @chara には差分を足す", () => {
    const r = run(["@chara アカリ at=left", "アカリ「やあ」"], 2, "アカリ", "smile")!;
    expect(r.lines[0]).toBe("@chara アカリ smile at=left");
  });

  it("ページに無ければ、台詞の前に @chara を足す（前の本文より前は見ない）", () => {
    const lines = ["@chara アカリ normal", "本文。", "アカリ「やあ」"];
    const r = run(lines, 3, "アカリ", "surprised")!;
    expect(r.lines).toEqual(["@chara アカリ normal", "本文。", "@chara アカリ surprised", "アカリ「やあ」"]);
    expect(r.cursor).toBe(4);
  });

  it("同じ差分なら何もしない", () => {
    expect(run(["@chara アカリ smile", "アカリ「やあ」"], 2, "アカリ", "smile")).toBeNull();
  });
});
