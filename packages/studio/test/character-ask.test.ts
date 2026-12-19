import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { characterBrief, characterResult, reaches, workspaceCharacterSource, type CharacterSource } from "../src/server/character/ask.ts";
import { answerLines, characterInstructions, characterQuestion, characterTaskInstructions, storyStop, storyUntil } from "../src/server/character/prompt.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

/**
 * 「キャラクターに聞く」の物語範囲収集（docs/design/ai-mode.md）をテンプレートプロジェクトと実ランタイムで検証するテスト。
 * 停止位置は指定行、または同一ファイル内でそれ以降最初に実行コマンドが現れる行の直前（初回到達時点）となる。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

let dir: string;
let src: CharacterSource;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-character-ask-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  // どこからもジャンプされない未到達ファイル
  writeFileSync(join(dir, "scenario", "lost.lim"), "# lost\nソウ「ここへは、だれも来ない」\n");
  const ws = await StudioWorkspace.open(loadProject(dir));
  src = workspaceCharacterSource(ws, () => ({ ソウ: "天文台の鍵を預かっている" }));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** 指定行に到達するまでの経過ページ一覧（"ファイル:行" 形式、start ファイルは行番号のみ）を返す。未到達の場合は null。 */
async function story(file: string, line: number): Promise<string[] | null> {
  const stop = storyStop(src.script(file)!, line);
  if (!stop) return null;
  const pages = await storyUntil({ loadSource: (f) => src.loadSource(f), runtime: src.runtime(), start: src.start(), stop });
  return pages ? pages.map((p) => (p.file === "start" ? String(p.line) : `${p.file}:${p.line}`)) : null;
}

describe("話の範囲の止め所", () => {
  it("命令のある行はその行。空行、コメント、選択肢の項目、@else、@end の行は、後ろの命令の行。後ろに無ければ届かない", () => {
    const at = (file: string, line: number) => storyStop(src.script(file)!, line)?.line ?? null;
    // コメント行は最初のラベルへ、@choice や選択肢項目と @end は次のラベルへ、シーン間の空行も次のラベルへ解決される
    expect([at("start", 1), at("start", 52), at("start", 53), at("start", 56), at("start", 58), at("start", 72), at("start", 73)]).toEqual([15, 52, 58, 58, 58, 72, 74]);
    // @if と @elif は条件評価行そのもの、@else は分岐内の先頭行、@end は直後の行に解決される
    expect([at("start", 140), at("start", 145), at("start", 148), at("start", 151)]).toEqual([140, 145, 149, 152]);
    // ファイル末尾のコマンド行より後ろは未到達（null）となる
    expect([at("start", 161), at("start", 162), at("epilogue", 25), at("epilogue", 26)]).toEqual([161, null, 25, null]);
  });

  it("その行の手前までの話を、遊ぶ順に集める（その行のページは入れない）", async () => {
    // 1 行目: まだページが 1 つも実行されていない状態
    expect(await story("start", 1)).toEqual([]);
    // 選択肢の直前まで（49 行目が末尾）。選択肢項目行や直後のラベル行でも同じ結果になる
    for (const line of [52, 53, 58]) expect((await story("start", line))?.at(-1)).toBe("49");
    // 望遠鏡シーンの台詞直前（60 行目と 65 行目は含まれ、指定行である 66 行目は含まれない）
    const s66 = (await story("start", 66))!;
    expect(s66.slice(-2)).toEqual(["60", "65"]);
    expect(s66).not.toContain("66");
    // 後続ページの無いコマンド行（@jump #menu や最終コマンド行）にも到達できる
    expect((await story("start", 72))?.at(-1)).toBe("71");
    expect((await story("epilogue", 25))?.at(-1)).toBe("epilogue:22");
  });

  it("分岐の中の行は、その枝に入る道筋で集める。@end の後ろは、どの枝でもよい", async () => {
    // 条件分岐内の行（願いごとを伝えて望遠鏡ものぞいた分岐: 141、142 行目が含まれる）
    expect((await story("start", 143))?.slice(-2)).toEqual(["141", "142"]);
    // @elif と @else は最初の条件が不成立だったルート（135〜137 行目）を通って到達する
    for (const line of [145, 148]) {
      const s = (await story("start", line))!;
      expect(s.slice(-3)).toEqual(["135", "136", "137"]);
      expect(s).not.toContain("141");
    }
    expect((await story("start", 151))?.at(-1)).toBe("144");
  });

  it("@call で入る行は、はじめに呼ばれたところ。ほかのファイルの行も届く", async () => {
    const s159 = (await story("start", 159))!;
    expect(s159.at(-1)).toBe("71");
    expect(s159).not.toContain("159");
    expect((await story("start", 161))?.at(-1)).toBe("159");
    expect((await story("epilogue", 13))?.slice(-2)).toEqual(["epilogue:10", "epilogue:11"]);
  });

  it("届かない行（どこからも飛んでこないファイル、最後の命令より後ろ）", async () => {
    expect(await reaches(src, { file: "lost", line: 2 })).toBe(false);
    expect(await reaches(src, { file: "start", line: 162 })).toBe(false);
    expect(await reaches(src, { file: "start", line: 72 })).toBe(true);
    expect(await characterBrief(src, { id: "ソウ", speakers: ["ソウ"], until: { file: "lost", line: 2 } }, undefined)).toBeNull();
  });

  it("はじめからのルート探索が時間上限を超えたときは失敗にせず、先祖ファイルと対象ファイルから文脈を補って集める", async () => {
    const stop = storyStop(src.script("epilogue")!, 13)!;
    const map = src.storyMap?.();
    // 最初の start 読み込みだけ遅延させて routeBudgetMs を超過させる（フォールバック時の読み込みは即返す）
    let slowed = false;
    const slowLoad = async (file: string) => {
      if (file === "start" && !slowed) {
        slowed = true;
        await new Promise((r) => setTimeout(r, 40));
      }
      return src.loadSource(file);
    };
    const pages = await storyUntil({ loadSource: slowLoad, runtime: src.runtime(), start: "start", stop, ...(map ? { map } : {}), routeBudgetMs: 10 });
    expect(pages).not.toBeNull();
    // 対象ファイル（epilogue）の直前ページに加えて、先祖ファイル（start）の文脈も前に補われる
    expect(pages!.map((p) => `${p.file}:${p.line}`).slice(-2)).toEqual(["epilogue:10", "epilogue:11"]);
    expect(pages!.some((p) => p.file === "start")).toBe(true);
  });
});

describe("キャラクターとして答える前置き", () => {
  it("話の範囲が無ければ、台詞をすべてとメモを渡す。範囲があれば、そこまでの話と、その中で言った台詞だけ", async () => {
    const all = (await characterBrief(src, { id: "ソウ", speakers: ["ソウ"] }, undefined))!;
    expect(all.story).toBeNull();
    expect(all.memo).toBe("天文台の鍵を預かっている");
    expect(all.says.map((s) => s.line)).toContain(150);
    const text = characterInstructions(all);
    expect(text).toContain("あなたは、ノベルゲームの登場人物「ソウ」です");
    expect(text).toContain("メモ（作者の覚え書き）:\n天文台の鍵を預かっている");
    expect(text).not.toContain("## これまでの話");

    const until = (await characterBrief(src, { id: "ソウ", speakers: ["ソウ"], until: { file: "start", line: 66 } }, undefined))!;
    // 66 行目の手前まで: 60 行目の台詞は発話済み、67 行目は未発話
    expect(until.says.map((s) => s.line)).toEqual([33, 35, 38, 41, 49, 60]);
    const story = characterInstructions(until);
    expect(story).toContain("## これまでの話");
    expect(story).toContain("レンズだけは毎年みがいてる");
    expect(story).not.toContain("手をのばしても");
    expect(story).toContain("この先に起きることは知りません");
  });

  it("答えを台詞の並びにする（名前、かぎかっこ、箇条書きの印、空行を外す）", () => {
    expect(answerLines("ソウ「待つのは得意なんだ」\n\n- 「レンズは毎年みがく」\nソウ：星はまだ早い\n名前の無い台詞", ["ソウ"])).toEqual(["待つのは得意なんだ", "レンズは毎年みがく", "星はまだ早い", "名前の無い台詞"]);
    // 長い話者名から優先的にマッチさせる（表示名と話者名のプレフィックス重複対策）
    expect(answerLines("ソウさん「こんばんは」", ["ソウ", "ソウさん"])).toEqual(["こんばんは"]);
    const r = characterResult("「待つのは得意なんだ」\n「星はまだ早い」", ["ソウ"])!;
    expect(r).toMatchObject({ kind: "text", lim: "", say: ["待つのは得意なんだ", "星はまだ早い"], text: "「待つのは得意なんだ」\n「星はまだ早い」" });
    expect(characterResult("\n  \n", ["ソウ"])).toBeNull();
  });

  it("聞いた行があるとき ```lim の囲みがあれば修正提案（kind: lim）と台詞（say）に分ける", () => {
    const raw = "それなら、もう少し短く言うかな。\n\n```lim\nソウ「手を伸ばしても、ちゃんと遠いんだ」\n```";
    const ranged = characterResult(raw, ["ソウ"], { ranged: true, speakers: ["ソウ"], commands: new Set(), assets: new Set() })!;
    expect(ranged).toMatchObject({
      kind: "lim",
      lim: "ソウ「手を伸ばしても、ちゃんと遠いんだ」",
      say: ["それなら、もう少し短く言うかな。"],
      text: "「それなら、もう少し短く言うかな。」",
      warnings: [],
    });
    // 対象行を持たない会話（ranged: false）では ```lim コードブロックを編集提案として扱わない
    const plain = characterResult(raw, ["ソウ"], { ranged: false })!;
    expect(plain.kind).toBe("text");
    expect(plain.lim).toBe("");
    // ```lim コードブロックのみの応答でも有効な提案結果として扱う
    const limOnly = characterResult("```lim\nソウ「これでどう？」\n```", ["ソウ"], { ranged: true })!;
    expect(limOnly).toMatchObject({ kind: "lim", lim: "ソウ「これでどう？」", say: [] });
  });

  it("問いには、見せている行の本文と、会話を起こし直したときの前のやり取りを添える", () => {
    expect(characterQuestion({ question: "どう思う？", name: "ソウ" })).toBe("どう思う？");
    const q = characterQuestion({
      question: "この台詞、あなたらしい？",
      name: "ソウ",
      shown: { file: "start", from: 67, to: 67, text: "ソウ「近く見えるだけさ。{click}手をのばしても、ちゃんと遠い」" },
      history: [{ question: "望遠鏡は好き？", answer: ["好きだよ", "毎年みがいてる"] }],
    });
    expect(q).toBe(
      [
        "## これまでのやり取り\n作者: 望遠鏡は好き？\nソウ: 「好きだよ」「毎年みがいてる」",
        "## 作者が見せている行（start.lim 67 行）\nソウ「近く見えるだけさ。{click}手をのばしても、ちゃんと遠い」",
        "## 作者の問い\nこの台詞、あなたらしい？",
      ].join("\n\n"),
    );
  });

  it("キャラクター依頼の前置きには人物のメモ・台詞・話の範囲までの話と編集依頼の決まりが入る", async () => {
    const brief = (await characterBrief(src, { id: "ソウ", speakers: ["ソウ"], until: { file: "start", line: 66 } }, undefined))!;
    const text = characterTaskInstructions(brief);
    expect(text).toContain("キャラクター視点での編集依頼（ソウ）");
    expect(text).toContain("天文台の鍵を預かっている");
    expect(text).toContain("これまでの話");
    expect(text).toContain("作業コピー");
    expect(text).not.toContain("ファイルを読んだりコマンドを動かしたりしません");
  });
});
