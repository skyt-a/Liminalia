import { describe, expect, it } from "vitest";
import { characterOf } from "@liminalia/editor/agent-types";
import { askedIntact, askedOf, firstAgent, isCharacterTask, isOwnDialogue, locateAsked, proposalOf, rangeEnd, rangeOf, resolveAskedFromMessage, sameRange, shiftRange, type AskedLine } from "../src/client/model/character-ask.ts";

/**
 * 「キャラクターに聞く」機能の UI 非依存モデル（物語範囲の算出、質問対象行の再特定、回答行からの提案生成、初期エージェント選択）のテスト。
 * テストデータはテンプレート（templates/default）の登場人物を使用する。
 */
const SPEAKERS = ["ソウ"];

describe("話の範囲", () => {
  it("記録の範囲は、行を選んだものとして読む。無ければ台詞とメモだけ", () => {
    expect(rangeOf(null)).toEqual({ how: "none" });
    expect(rangeOf({ id: "ソウ", speakers: ["ソウ"] })).toEqual({ how: "none" });
    expect(rangeOf({ id: "ソウ", speakers: ["ソウ"], until: { file: "main.lim", line: 69 } })).toEqual({ how: "pick", file: "main.lim", line: 69 });
  });

  it("終わりの行は、その行の手前（69 行目の手前までは 68 行まで）", () => {
    expect(rangeEnd({ how: "none" })).toBeNull();
    expect(rangeEnd({ how: "cursor", file: "main.lim", line: 69 })).toBe(68);
  });

  it("同じ行を指せば、どこから決めたかを問わず同じ", () => {
    expect(sameRange({ how: "selected", file: "a.lim", line: 3 }, { how: "pick", file: "a.lim", line: 3 })).toBe(true);
    expect(sameRange({ how: "selected", file: "a.lim", line: 3 }, { how: "pick", file: "b.lim", line: 3 })).toBe(false);
    expect(sameRange({ how: "none" }, { how: "none" })).toBe(true);
    expect(sameRange({ how: "none" }, { how: "pick", file: "a.lim", line: 3 })).toBe(false);
  });
});

describe("聞いた行の探し直し", () => {
  const asked: AskedLine = { file: "main.lim", from: 3, to: 3, text: "ソウ「鍵はここにある」" };

  it("同じ場所の本文が同じなら、そのまま", () => {
    const lines = ["# main", "", "ソウ「鍵はここにある」", "ソウ「鍵はここにある」"];
    expect(locateAsked(asked, lines)).toBe(asked);
  });

  it("前に行が増えたり減ったりしたら、同じ本文のいちばん近い場所", () => {
    const grown = ["# main", "地の文", "", "ソウ「鍵はここにある」", "", "", "", "ソウ「鍵はここにある」"];
    expect(locateAsked(asked, grown)).toEqual({ ...asked, from: 4, to: 4 });
    const shrunk = ["ソウ「鍵はここにある」", "# main"];
    expect(locateAsked(asked, shrunk)).toEqual({ ...asked, from: 1, to: 1 });
  });

  it("どこにも無ければ（書き換えた）、同じ場所のまま。いまもそのままかも見分ける", () => {
    const edited = ["# main", "", "ソウ「鍵は無くした」"];
    expect(locateAsked(asked, edited)).toBe(asked);
    expect(askedIntact(asked, edited)).toBe(false);
    expect(askedIntact(asked, ["# main", "", "ソウ「鍵はここにある」"])).toBe(true);
  });

  it("複数の行も、並びごと探す", () => {
    const two: AskedLine = { file: "main.lim", from: 2, to: 3, text: "ソウ「一つ目」\nソウ「二つ目」" };
    expect(locateAsked(two, ["", "", "ソウ「一つ目」", "ソウ「二つ目」"])).toEqual({ ...two, from: 3, to: 4 });
  });

  it("聞いた行が動いたぶん、同じファイルの範囲もずらす（2 より前にはしない）", () => {
    const range = { how: "selected" as const, file: "main.lim", line: 3 };
    expect(shiftRange(range, asked, { ...asked, from: 5, to: 5 })).toEqual({ ...range, line: 5 });
    expect(shiftRange(range, asked, { ...asked, from: 1, to: 1 })).toEqual({ ...range, line: 2 });
    expect(shiftRange(range, asked, asked)).toBe(range);
    // 別ファイルの範囲指定や「範囲なし（none）」は行シフトの対象外とする
    const other = { how: "pick" as const, file: "intro.lim", line: 10 };
    expect(shiftRange(other, asked, { ...asked, from: 5, to: 5 })).toBe(other);
    expect(shiftRange({ how: "none" }, asked, { ...asked, from: 5, to: 5 })).toEqual({ how: "none" });
  });
});

describe("選んだ行が自分の台詞か", () => {
  const speakers = ["ソウ", "ミナ"];

  it("空行を除く全行が聞く相手自身の台詞のときだけ true", () => {
    expect(isOwnDialogue("ソウ「鍵はここにある」", speakers, ["ソウ"])).toBe(true);
    expect(isOwnDialogue("ソウ「一つ目」\n\nソウ「二つ目」", speakers, ["ソウ"])).toBe(true);
    expect(isOwnDialogue("坂の上に天文台がある。", speakers, ["ソウ"])).toBe(false);
    expect(isOwnDialogue("ミナ「本当？」", speakers, ["ソウ"])).toBe(false);
    expect(isOwnDialogue("ソウ「鍵はここにある」\nミナ「本当？」", speakers, ["ソウ"])).toBe(false);
    expect(isOwnDialogue("ソウ「鍵はここにある」\n坂の上に天文台がある。", speakers, ["ソウ"])).toBe(false);
  });
});

describe("回答の行から作る案", () => {
  it("置き換えは行 ID を残し、後ろに追加は残さない", () => {
    expect(proposalOf("ソウ「鍵はここにある」 #line:a1b2", SPEAKERS, "鍵なら、もう渡した")).toEqual({
      replace: "ソウ「鍵なら、もう渡した」 #line:a1b2",
      insert: "ソウ「鍵なら、もう渡した」",
    });
  });

  it("fallback 無しでは聞いた行が一行の台詞でなければ作らない", () => {
    expect(proposalOf("坂の上に天文台がある。", SPEAKERS, "ある")).toBeNull();
    expect(proposalOf("ソウ「一つ目」\nソウ「二つ目」", SPEAKERS, "まとめて")).toBeNull();
    expect(proposalOf("ソウ「鍵」", SPEAKERS, " ")).toBeNull();
  });

  it("fallback ありなら地の文・複数行・別キャラ台詞でも後ろに追加だけの案を作る", () => {
    expect(proposalOf("坂の上に天文台がある。", SPEAKERS, "星が近くて好きなんだ", { speaker: "ソウ", ownSpeakers: ["ソウ"] })).toEqual({
      replace: null,
      insert: "ソウ「星が近くて好きなんだ」",
    });
    expect(proposalOf("  ソウ「一つ目」\n  ソウ「二つ目」", SPEAKERS, "まとめて言うよ", { speaker: "ソウ", ownSpeakers: ["ソウ"] })).toEqual({
      replace: null,
      insert: "  ソウ「まとめて言うよ」",
    });
    expect(proposalOf("ミナ「本当？」", ["ソウ", "ミナ"], "本当だよ", { speaker: "ソウ", ownSpeakers: ["ソウ"] })).toEqual({
      replace: null,
      insert: "ソウ「本当だよ」",
    });
    expect(proposalOf("The observatory stands on the hill.", ["Sou"], "It's quiet here.", { speaker: "Sou", ownSpeakers: ["Sou"], english: true })).toEqual({
      replace: null,
      insert: "Sou “It's quiet here.”",
    });
  });
});

describe("最初のエージェント", () => {
  const list = [{ id: "codex" }, { id: "claude" }];

  it("新しい依頼の選びにあるものの先頭と、その最初の設定（空の値は外す）", () => {
    expect(firstAgent(list, { claude: [{ model: "opus", effort: "" }] })).toEqual({ id: "claude", options: { model: "opus" } });
    expect(firstAgent(list, { claude: [{}] })).toEqual({ id: "claude" });
  });

  it("選びに使えるものが無ければ一覧の先頭。一覧が空なら無し", () => {
    expect(firstAgent(list, { gemini: [{ model: "pro" }] })).toEqual({ id: "codex" });
    expect(firstAgent(list, {})).toEqual({ id: "codex" });
    expect(firstAgent([], { claude: [{}] })).toBeNull();
  });
});

describe("質問文の貼り付け行から対象行を照合", () => {
  const speakers = ["ソウ", "ミナ"];
  const lines = [
    "# main",
    "ソウ「演奏会のポスター、どこに貼ろうか」",
    "",
    "ミナ「駅前の掲示板はどうですか」",
    "ソウ「今日はピアノの調律があるんだ」 #line:a1b2",
    "",
    "ソウ「……その前に、駅まで一緒に歩こうか」",
    "ソウ「開演は七時だよ」",
    "ソウ「開演は七時だよ」",
  ];
  const current: AskedLine = { file: "main", from: 2, to: 2, text: lines[1]! };

  it("別箇所の連続した台詞（間の空行や #line: を含む）が貼られていれば、その範囲に切り替える", () => {
    const msg = [
      "ソウ「今日はピアノの調律があるんだ」",
      "ソウ「……その前に、駅まで一緒に歩こうか」",
      "ここは？",
    ].join("\n");
    expect(resolveAskedFromMessage(msg, current, "main", lines, speakers)).toEqual({
      file: "main",
      from: 5,
      to: 7,
      text: lines.slice(4, 7).join("\n"),
    });
  });

  it("引用記号 > 付きで別箇所の 1 行を貼った場合も一意一致すれば切り替える", () => {
    const msg = "> ミナ「駅前の掲示板はどうですか」\nこの返事どう思う？";
    expect(resolveAskedFromMessage(msg, current, "main", lines, speakers)).toEqual({
      file: "main",
      from: 4,
      to: 4,
      text: lines[3]!,
    });
  });

  it("通常の追加質問なら現在の対象行を維持する", () => {
    expect(resolveAskedFromMessage("もう少し柔らかい言い方にして", current, "main", lines, speakers)).toBe(current);
  });

  it("同じ台詞が複数箇所にある場合は誤爆防止で null にする", () => {
    expect(resolveAskedFromMessage("ソウ「開演は七時だよ」\nここは？", current, "main", lines, speakers)).toBeNull();
  });

  it("現在の対象行と異なる台詞が貼られているのに一致しない場合も誤爆防止で null にする", () => {
    expect(resolveAskedFromMessage("ソウ「全然別の未保存の台詞だよ」\nここは？", current, "main", lines, speakers)).toBeNull();
  });
});

describe("キャラクター依頼の記録の読み取り", () => {
  it("相談（consult.character）と依頼（character）の両方をキャラクター記録として見分ける", () => {
    const ch = { id: "ソウ", speakers: ["ソウ"], name: "ソウ", until: { file: "start", line: 67 } };
    const consultTask = { stage: "consult" as const, consult: { mode: "chat" as const, character: ch } };
    const editTask = { character: ch };
    expect(characterOf(consultTask)).toEqual(ch);
    expect(characterOf(editTask)).toEqual(ch);
    expect(isCharacterTask(consultTask)).toBe(true);
    expect(isCharacterTask(editTask)).toBe(true);
    expect(isCharacterTask({})).toBe(false);
  });

  it("askedOf は相談の source だけでなく、依頼の target からも対象行を読む", () => {
    expect(askedOf({ target: { file: "start", line: 67, to: 69, text: "ソウ「test」" } })).toEqual({
      file: "start",
      from: 67,
      to: 69,
      text: "ソウ「test」",
    });
    expect(askedOf({ target: { file: "start", line: 67 } })).toEqual({
      file: "start",
      from: 67,
      to: 67,
      text: "",
    });
    expect(askedOf({ target: { file: "start" } })).toBeNull();
  });
});
