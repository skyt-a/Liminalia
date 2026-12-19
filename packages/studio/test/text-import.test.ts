import { describe, expect, it } from "vitest";
import { importText, parseTable } from "../src/client/model/text-import.ts";

const o = { speakers: ["アカリ"], format: "auto" as const, indentProse: true };

describe("テキスト・表の流し込み", () => {
  it("台詞の書き方をそろえ、地の文の頭に全角スペースを足す。空行は捨てる", () => {
    const r = importText("アカリ「おはよう」\n\n【ソウ】やあ\nレン：また明日\n坂をのぼった。\n「誰？」", o);
    expect(r.lines).toEqual(["アカリ「おはよう」", "ソウ「やあ」", "レン「また明日」", "　坂をのぼった。", "「誰？」"]);
    expect(r.newSpeakers).toEqual(["ソウ", "レン"]);
    expect([r.says, r.prose, r.format]).toEqual([3, 2, "text"]);
  });

  it("「そして「…」と言った」は地の文。括弧の中の改行は {br} でつなぐ", () => {
    const r = importText("そして「こんにちは」と言った。\nアカリ「一行目\n二行目」", o);
    expect(r.lines).toEqual(["　そして「こんにちは」と言った。", "アカリ「一行目{br}二行目」"]);
  });

  it("英語の台詞（引用符）: 名前の後ろの \" “ は台詞にし、空白は一つにそろえる。英語の作品なら括弧の無い台詞を \"\" で囲む", () => {
    const en = { speakers: ["Yui"], format: "text" as const, indentProse: false };
    const r = importText('Yui "Hello."\nRen“Wait!”\nKen: Bye.\nHe said "hi" and left.\nYui "Line one\nline two."', en);
    expect(r.lines).toEqual(['Yui "Hello."', "Ren “Wait!”", "Ken「Bye.」", 'He said "hi" and left.', 'Yui "Line one{br}line two."']);
    expect(r.newSpeakers).toEqual(["Ren", "Ken"]);
    expect(importText("Ken: Bye.\n[Yui] Hi.", { ...en, english: true }).lines).toEqual(['Ken "Bye."', 'Yui "Hi."']);
    // 和文括弧（「」）の前に空白がある行は英語モードでも台詞行として変換しない
    expect(importText("ユイ 「はい」", en).lines).toEqual(["ユイ 「はい」"]);
  });

  it("《》のルビは {r 親文字|よみ} にする（｜の付いたものと、漢字にかなの読み。題の《》と、逃がした { } を含むものは変えない）", () => {
    const r = importText("｜流星群《りゅうせいぐん》が来る。\nアカリ「東京《とうきょう》へ」\n絵画《星月夜》を見た。\n｜{a}《b》", { ...o, indentProse: false });
    expect(r.lines).toEqual(["{r 流星群|りゅうせいぐん}が来る。", "アカリ「{r 東京|とうきょう}へ」", "絵画《星月夜》を見た。", "｜\\{a\\}《b》"]);
  });

  it("本文の { } \\ と行頭の @ # は逃がし、.lim の行はそのまま通す", () => {
    const r = importText("@bg room.png\n# start\n#ハッシュタグ\n{波括弧}", { ...o, indentProse: false });
    expect(r.lines).toEqual(["@bg room.png", "# start", "\\#ハッシュタグ", "\\{波括弧\\}"]);
  });

  it("表: 見出しの列を使い、名前の空いた行は地の文", () => {
    const csv = '話者,セリフ\nアカリ,"よろしく、ね"\n,風が吹いた\nソウ,"""あ"""';
    const r = importText(csv, o);
    expect(r.format).toBe("table");
    // ダブルクォートで始まる台詞本文は英語台詞形式（話者名と引用符の間に半角スペース）で出力する
    expect(r.lines).toEqual(["アカリ「よろしく、ね」", "　風が吹いた", 'ソウ "あ"']);
    expect(importText("アカリ\tおはよう\n\t静か", o).lines).toEqual(["アカリ「おはよう」", "　静か"]);
    expect(parseTable("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it.each(["Hello, world", "Hello,\tworld"])("表の自動判定では引用符内のカンマを列の区切りに数えない: %j", (body) => {
    const r = importText(`name,text\nAlice,"${body}"`, { ...o, english: true });
    expect(r).toMatchObject({ format: "table", lines: [`Alice "${body}"`], newSpeakers: ["Alice"], says: 1, prose: 0 });
  });

  it("表の自動判定では二重の引用符を含むセルも一列として数える", () => {
    const r = importText('話者,本文\r\n\r\nアカリ,"彼は ""Hi, there"" と言った。"\r\nソウ,また明日', o);
    expect(r).toMatchObject({ format: "table", lines: ['アカリ「彼は "Hi, there" と言った。」', "ソウ「また明日」"] });
  });

  it("表の自動判定は単独の CR でも行を分ける", () => {
    const r = importText("name,text\rAlice,Hello", { ...o, english: true });
    expect(r).toMatchObject({ format: "table", lines: ['Alice "Hello"'] });
  });

  it.each([
    '"text, hello"\n"bye, world"',
    '"text,\thello"\n"bye,\tworld"',
    'name,text\nAlice,"Hello, world"\n,,',
    'name,text\nAlice,"Hello, world',
    'name,text\nAlice,"Hello,\nworld"',
  ])("複数列の同じ行幅を確認できないときはテキストのままにする: %j", (input) => {
    expect(importText(input, o).format).toBe("text");
  });
});

describe("parseTable", () => {
  it.each([
    ['Alice,"hello\tworld"', [["Alice", "hello\tworld"]]],
    ['"Alice\tSmith","hello"', [["Alice\tSmith", "hello"]]],
    ['Alice,"say ""hello\tworld"""', [["Alice", 'say "hello\tworld"']]],
    ['Alice,"hello\n\tworld"', [["Alice", "hello\n\tworld"]]],
    ['Alice\t"hello\tworld"', [["Alice", "hello\tworld"]]],
    ['"Alice"\t"say ""hello"", world"', [["Alice", 'say "hello", world']]],
    ["", []],
    ['Alice,"hello\tworld', [["Alice", "hello\tworld"]]],
  ])("引用符の外のタブだけを区切りに使う: %j", (input, expected) => {
    expect(parseTable(input)).toEqual(expected);
  });
});

describe("Ink と Yarn Spinner のインポート", () => {
  it("自動で形式を見分け、変数の初期値は先頭の @set に書く", () => {
    const ink = importText("VAR coins = 2\n=== shop ===\nアカリ: いらっしゃい\n* [買う]\n  -> END", o);
    expect(ink.format).toBe("ink");
    expect(ink.lines).toContain("@set game.coins = 2");
    expect(ink.lines).toContain("アカリ「いらっしゃい」");
    expect(ink.newSpeakers).toEqual([]);
    const yarn = importText("title: Start\n---\nソウ: やあ\n<<fog>>\n===", o);
    expect(yarn.format).toBe("yarn");
    expect(yarn.lines).toContain("ソウ「やあ」");
    expect(yarn.lines).toContain("// <<fog>>");
    expect(yarn.newSpeakers).toEqual(["ソウ"]);
  });

  it("変換できない箇所を notes に出す", () => {
    const r = importText("=== a ===\n<- b\n-> END", { ...o, format: "ink" });
    expect(r.notes.length).toBe(1);
    expect(r.notes[0]).toContain("スレッド");
  });

  it("Ren'Py と Twine（Twee 3）も自動で見分け、lim import-renpy / import-twine と同じに変換する", () => {
    const rpy = importText('define a = Character("アカリ")\nlabel start:\n    show akari smile\n    a "おはよう"\n    menu:\n        "行く":\n            jump start\n', o);
    expect(rpy.format).toBe("renpy");
    expect(rpy.lines).toContain("アカリ「おはよう」");
    expect(rpy.lines).toContain("@chara akari smile");
    expect(rpy.castNames).toEqual(["akari"]);
    const twee = importText(":: Start\n(set: $n to 1)\nはじまり。\n[[次へ->Next]]\n\n:: Next\nおわり。\n", o);
    expect(twee.format).toBe("twine");
    expect(twee.lines).toContain("@set game.n = 1");
    expect(twee.lines).toContain("  - 次へ -> #Next");
    expect(twee.castNames).toEqual([]);
    expect(importText("Hello.", { ...o, format: "twine" }).format).toBe("twine");
  });

  it("先頭の注記（どこから変換したか）は、英語の表示なら英語で書く", () => {
    const rpy = 'label start:\n    "Hi."\n';
    expect(importText(rpy, o).lines[0]).toBe("// input.rpy から lim import-renpy で変換");
    expect(importText(rpy, { ...o, language: "en" }).lines[0]).toBe("// Converted from input.rpy with lim import-renpy");
    expect(importText("Hello.\n-> END\n", { ...o, format: "ink", language: "en" }).lines[0]).toBe("// Converted from input.ink with lim import-ink");
    expect(importText("title: Start\n---\nHi.\n===\n", { ...o, format: "yarn", language: "en" }).lines[0]).toBe("// Converted from input.yarn with lim import-yarn");
    expect(importText(":: Start\nHi.\n", { ...o, format: "twine", language: "en" }).lines[0]).toBe("// Converted from input.twee with lim import-twine");
  });
});
