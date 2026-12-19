import { describe, expect, it } from "vitest";
import { lineRefParts, parseBlocks } from "../src/client/agent-text.tsx";

describe("エージェントの返事の表（parseBlocks）", () => {
  it("前後に段落がある標準的な表を分ける", () => {
    const src = [
      "基本表記の案です。",
      "",
      "| 候補 | 推奨 | 理由 |",
      "|---|---|---|",
      "| 分かる / わかる | **分かる** | 全体で統一しやすいため |",
      "| すべて / 全て | **すべて** | ひらがなの方が読みやすいため |",
      "",
      "残りの候補も送ってください。",
    ].join("\n");

    expect(parseBlocks(src)).toEqual([
      { kind: "para", text: "基本表記の案です。" },
      {
        kind: "table",
        headers: ["候補", "推奨", "理由"],
        align: [null, null, null],
        rows: [
          ["分かる / わかる", "**分かる**", "全体で統一しやすいため"],
          ["すべて / 全て", "**すべて**", "ひらがなの方が読みやすいため"],
        ],
      },
      { kind: "para", text: "残りの候補も送ってください。" },
    ]);
  });

  it("列の揃え指定と外側の | が無い書き方を読む", () => {
    const src = [
      "項目 | 件数 | 状態 | 備考",
      ":--- | ---: | :---: | ---",
      "背景 | 12 | 済 | 昼と夜",
      "立ち絵 | 4 | 未 |",
    ].join("\n");

    expect(parseBlocks(src)).toEqual([
      {
        kind: "table",
        headers: ["項目", "件数", "状態", "備考"],
        align: ["left", "right", "center", null],
        rows: [
          ["背景", "12", "済", "昼と夜"],
          ["立ち絵", "4", "未", ""],
        ],
      },
    ]);
  });

  it("セル内のエスケープした | とコードスパン内の | で列を割らない", () => {
    const src = [
      "| 書き方 | 例 |",
      "| --- | --- |",
      "| OR 記号 | `a | b` と a \\| b |",
      "| 空セル | |",
    ].join("\n");

    expect(parseBlocks(src)).toEqual([
      {
        kind: "table",
        headers: ["書き方", "例"],
        align: [null, null],
        rows: [
          ["OR 記号", "`a | b` と a | b"],
          ["空セル", ""],
        ],
      },
    ]);
  });

  it("セル数の過不足をヘッダー列数にそろえ、データ行が 0 行の表も読む", () => {
    const src = [
      "| A | B |",
      "|---|---|",
      "| 1 |",
      "| 1 | 2 | 3 |",
      "",
      "| 見出しだけ |",
      "| --- |",
    ].join("\n");

    expect(parseBlocks(src)).toEqual([
      {
        kind: "table",
        headers: ["A", "B"],
        align: [null, null],
        rows: [
          ["1", ""],
          ["1", "2"],
        ],
      },
      {
        kind: "table",
        headers: ["見出しだけ"],
        align: [null],
        rows: [],
      },
    ]);
  });

  it("空行なしで前後の段落・見出し・箇条書きと接しても分ける", () => {
    const src = [
      "一覧:",
      "| 名前 | 値 |",
      "|---|---|",
      "| x | 1 |",
      "### 次の節",
      "- 項目 A",
    ].join("\n");

    expect(parseBlocks(src)).toEqual([
      { kind: "para", text: "一覧:" },
      { kind: "table", headers: ["名前", "値"], align: [null, null], rows: [["x", "1"]] },
      { kind: "heading", level: 3, text: "次の節" },
      { kind: "list", ordered: false, items: ["項目 A"] },
    ]);
  });

  it("水平線・列数不一致・コードブロック内の表は表にしない", () => {
    const src = [
      "見出し風の文",
      "---",
      "",
      "| A | B |",
      "|---|",
      "| 1 | 2 |",
      "",
      "```markdown",
      "| A | B |",
      "|---|---|",
      "| 1 | 2 |",
      "```",
    ].join("\n");

    expect(parseBlocks(src)).toEqual([
      { kind: "para", text: "見出し風の文\n---" },
      { kind: "para", text: "| A | B |\n|---|\n| 1 | 2 |" },
      { kind: "code", lang: "markdown", text: "| A | B |\n|---|---|\n| 1 | 2 |" },
    ]);
  });

  it("コードブロックの言語指定を保持し、言語なしでは lang を付けない", () => {
    const src = ["```", "アカリ「おはよう」", "```", "", "```lim", "@chara アカリ smile", "```"].join("\n");
    expect(parseBlocks(src)).toEqual([
      { kind: "code", text: "アカリ「おはよう」" },
      { kind: "code", lang: "lim", text: "@chara アカリ smile" },
    ]);
  });
});

describe("答えの中の行番号（lineRefParts）", () => {
  it("「373行」「373 行目」「360〜373行」を行番号として分け、ほかの文は文字のまま残す", () => {
    expect(lineRefParts("23行（誤用）: 「天文台が」へ改める。")).toEqual([
      { kind: "line", text: "23行", from: 23, to: 23 },
      { kind: "text", text: "（誤用）: 「天文台が」へ改める。" },
    ]);
    expect(lineRefParts("360〜373 行目と 391-392行の流れ")).toEqual([
      { kind: "line", text: "360〜373 行目", from: 360, to: 373 },
      { kind: "text", text: "と " },
      { kind: "line", text: "391-392行", from: 391, to: 392 },
      { kind: "text", text: "の流れ" },
    ]);
  });

  it("「L373」「L360-L373」「line 373」も行番号として分け、「L373行」は一つにまとめる", () => {
    expect(lineRefParts("L23（誤用）とL30-L32、L40–42")).toEqual([
      { kind: "line", text: "L23", from: 23, to: 23 },
      { kind: "text", text: "（誤用）と" },
      { kind: "line", text: "L30-L32", from: 30, to: 32 },
      { kind: "text", text: "、" },
      { kind: "line", text: "L40–42", from: 40, to: 42 },
    ]);
    expect(lineRefParts("L23行目の語尾")).toEqual([
      { kind: "line", text: "L23行目", from: 23, to: 23 },
      { kind: "text", text: "の語尾" },
    ]);
    expect(lineRefParts("See line 23 and lines 30-32.")).toEqual([
      { kind: "text", text: "See " },
      { kind: "line", text: "line 23", from: 23, to: 23 },
      { kind: "text", text: " and " },
      { kind: "line", text: "lines 30-32", from: 30, to: 32 },
      { kind: "text", text: "." },
    ]);
  });

  it("英数字の続きの L と line、桁の多すぎる L は分けない", () => {
    expect(lineRefParts("HTML5 と online 3 と L1234567")).toEqual([{ kind: "text", text: "HTML5 と online 3 と L1234567" }]);
  });

  it("行番号の無い文と、桁の多すぎる数は分けない", () => {
    expect(lineRefParts("指摘はありません。")).toEqual([{ kind: "text", text: "指摘はありません。" }]);
    expect(lineRefParts("1234567行")).toEqual([{ kind: "text", text: "1234567行" }]);
  });
});
