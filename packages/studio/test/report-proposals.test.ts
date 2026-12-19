import { describe, expect, it } from "vitest";
import { extractReportProposals, mentionedProposalTarget, resolveReportProposalTarget } from "../src/client/model/report-proposals.ts";

describe("レポート・相談の複数案の抜き出し（extractReportProposals）", () => {
  it("番号付き項目と引用（> ...）で書かれた 3 案をタイトルつきで抜き出す", () => {
    const md = [
      "chapter1.lim の 42 行目単体の書き換え案を3つ出します。",
      "",
      "1. 控えめに確かめる案（素直で `chapter2` とも繋がりやすい）",
      "> アカリ「……頼む。向こうなら何か手がかりを知っているかもしれない」",
      "",
      "2. 距離を置いて受け止める案",
      "> アカリ「……わかった。もっとも、急いですぐ片づく話でもないだろうしな」",
      "",
      "3. 判断を委ねる案",
      "> アカリ「……頼む。詳しいことは後で聞くとして、今は先に進むしかない」",
      "",
      "どれで反映しますか？",
    ].join("\n");

    const opts = extractReportProposals(md);
    expect(opts).toHaveLength(3);
    expect(opts[0]).toEqual({
      index: 0,
      title: "控えめに確かめる案（素直で chapter2 とも繋がりやすい）",
      code: "アカリ「……頼む。向こうなら何か手がかりを知っているかもしれない」",
    });
    expect(opts[1]?.title).toBe("距離を置いて受け止める案");
    expect(opts[2]?.title).toBe("判断を委ねる案");
  });

  it("```lim コードブロックが複数あれば優先し、変更前ラベルのブロックは除外する", () => {
    const md = [
      "変更前:",
      "```lim",
      "アカリ「古い台詞」",
      "```",
      "",
      "### 案 1: やわらかい口調",
      "```lim",
      "アカリ「新しい台詞1」",
      "```",
      "",
      "### 案 2: きっぱりした口調",
      "```lim",
      "アカリ「新しい台詞2」",
      "```",
    ].join("\n");

    const opts = extractReportProposals(md);
    expect(opts.map((o) => ({ title: o.title, code: o.code }))).toEqual([
      { title: "やわらかい口調", code: "アカリ「新しい台詞1」" },
      { title: "きっぱりした口調", code: "アカリ「新しい台詞2」" },
    ]);
  });

  it("```lim があれば、一緒に頼んだ別の成果物（```text の画像生成プロンプトなど）を別案に並べない", () => {
    const md = [
      "## 1. 前半パートの加筆案",
      "",
      "```lim",
      "アカリ「一番星、見つけたよ」",
      "```",
      "",
      "## 2. スチル用プロンプト",
      "",
      "**英語プロンプト**",
      "```text",
      "Visual novel illustration, a student pointing at the evening sky from a hilltop.",
      "```",
    ].join("\n");
    const options = extractReportProposals(md);
    expect(options).toHaveLength(1);
    expect(options[0]!.code).toBe("アカリ「一番星、見つけたよ」");
  });

  it("画像生成プロンプトだけの返事（言語指定なし・```text・複数ブロック）はシナリオ書き換え案として抜き出さない", () => {
    const bare = [
      "構図のイメージです。",
      "",
      "```",
      "Anime visual novel event CG, 16:9 widescreen, laboratory.",
      "```",
    ].join("\n");
    expect(extractReportProposals(bare)).toEqual([]);

    const textMulti = [
      "### 案 1: 引きの構図",
      "```text",
      "Wide shot, university laboratory, cool fluorescent lights.",
      "```",
      "",
      "### 案 2: 寄りの構図",
      "```text",
      "Close-up portrait, dark hair in a low ponytail, lab coat.",
      "```",
    ].join("\n");
    expect(extractReportProposals(textMulti)).toEqual([]);
  });

  it("返事の本文からファイルと行範囲を補完し、明示的な行指定があればそちらを優先する", () => {
    expect(mentionedProposalTarget("start.lim の 12 行目の書き換え案")).toEqual({ file: "start", from: 12, to: 12 });
    expect(mentionedProposalTarget("scenario/ep1.lim:20〜24 の案")).toEqual({ file: "ep1", from: 20, to: 24 });

    const sceneOnly = {
      target: { file: "start", label: "night" },
      events: [],
    };
    expect(resolveReportProposalTarget(sceneOnly, "start.lim の 42 行目の案です", () => ({ from: 10, to: 80 }))).toEqual({ file: "start", from: 42, to: 42 });

    const withLine = {
      target: { file: "start", line: 15, to: 17, label: "night" },
      events: [],
    };
    expect(resolveReportProposalTarget(withLine, "start.lim の 42 行目の案です", () => ({ from: 10, to: 80 }))).toEqual({ file: "start", from: 15, to: 17 });
  });

  it("単一のシナリオ用コードブロックも 1 案として抜き出し、単一の引用ブロックだけは抜き出さない", () => {
    const singleCode = [
      "修正案です。",
      "",
      "```lim",
      "アカリ「これで大丈夫だと思う」",
      "```",
    ].join("\n");
    expect(extractReportProposals(singleCode)).toEqual([
      { index: 0, title: "修正案です。", code: "アカリ「これで大丈夫だと思う」" },
    ]);

    const beforeAfter = [
      "変更前:",
      "```lim",
      "アカリ「元の台詞」",
      "```",
      "",
      "変更後:",
      "```lim",
      "アカリ「直した台詞」",
      "```",
    ].join("\n");
    expect(extractReportProposals(beforeAfter)).toEqual([
      { index: 0, title: "変更後", code: "アカリ「直した台詞」" },
    ]);

    const singleQuote = [
      "次の台詞が気になります。",
      "",
      "> アカリ「元の台詞」",
    ].join("\n");
    expect(extractReportProposals(singleQuote)).toEqual([]);
  });
});
