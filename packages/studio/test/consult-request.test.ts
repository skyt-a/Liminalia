import { describe, expect, it } from "vitest";
import type { AgentOption } from "@liminalia/agents";
import { CONSULT_TEXT_MAX, REHEARSAL_REQUEST, parseConsultRequest, selectionError } from "../src/server/consult-request.ts";
import { pickOptions } from "../src/server/agents.ts";
import { englishServerText } from "../src/server/errors-en.ts";
import { lineKind } from "../src/model/lim-lines.ts";

/** AI 相談リクエストのパース、選択範囲バリデーション、およびエージェントオプション解決のテスト。 */

const base = { mode: "action", action: "continue", file: "start", from: 3, to: 4, agents: ["codex"] };
const bad = (over: Record<string, unknown>, message: string) => {
  expect(() => parseConsultRequest({ ...base, ...over })).toThrowError(expect.objectContaining({ status: 400, message }));
  // エラーメッセージが英語ロケール変換で日本語を残さず翻訳されることを確認する
  expect(englishServerText(message)).not.toMatch(/[ぁ-んァ-ヶ一-龠]/);
};

describe("頼みの読み取り", () => {
  it("読み合わせは行の範囲と一つのエージェント、異なる参加者を受け取る", () => {
    const rehearsal = { mode: "chat", message: "待ち合わせ", from: 3, to: 3, rehearsal: ["a", "b"] };
    expect(parseConsultRequest({ ...base, ...rehearsal }).rehearsal).toEqual(["a", "b"]);
    expect(parseConsultRequest({ ...base, ...rehearsal, to: 4 }).to).toBe(4);
    expect(
      parseConsultRequest({
        ...base,
        ...rehearsal,
        rehearsalMode: "separate",
        rehearsalAgents: { b: { id: "claude", options: { model: "sonnet" } } },
        requestId: "req-1234",
      }),
    ).toMatchObject({
      rehearsalMode: "separate",
      rehearsalAgents: { b: { id: "claude", options: { model: "sonnet" } } },
      requestId: "req-1234",
    });
    bad({ ...rehearsal, rehearsal: ["a", "a"] }, REHEARSAL_REQUEST);
    bad({ ...rehearsal, from: 4, to: 3 }, REHEARSAL_REQUEST);
    bad({ ...rehearsal, agents: ["codex", "claude"] }, REHEARSAL_REQUEST);
    bad({ ...rehearsal, rehearsalMode: "single", rehearsalAgents: { b: "claude" } }, REHEARSAL_REQUEST);
    bad({ ...rehearsal, rehearsalMode: "separate", rehearsalAgents: { unknown: "claude" } }, REHEARSAL_REQUEST);
  });
  it("操作と自由な相談を読み、使わない項目は持たない", () => {
    expect(parseConsultRequest(base)).toEqual({ mode: "action", action: "continue", file: "start", from: 3, to: 4, blind: false, agents: ["codex"] });
    expect(parseConsultRequest({ ...base, instruction: "  短く  ", message: "使わない" })).toMatchObject({ instruction: "短く", message: "使わない" });
    expect(parseConsultRequest({ mode: "chat", message: " どう思う？ ", file: "start", from: 1, to: 1, agents: [{ id: "codex", options: { model: "m" } }], thread: "abc-123" })).toEqual({
      mode: "chat",
      message: "どう思う？",
      file: "start",
      from: 1,
      to: 1,
      thread: "abc-123",
      blind: false,
      agents: [{ id: "codex", options: { model: "m" } }],
    });
    // 定型アクションも同一スレッドに紐付けられる（アクション自体は単発実行でセッションを保持しない）
    expect(parseConsultRequest({ ...base, thread: "abc" })).toMatchObject({ mode: "action", thread: "abc" });
    // スレッド ID として不正な文字を含む指定は無視する
    expect(parseConsultRequest({ mode: "chat", message: "a", file: "start", from: 1, to: 1, agents: ["x"], thread: "../x" })).not.toHaveProperty("thread");
  });

  it("周りの行（前後の行数）と、渡す資料の選びは、形が合うときだけ持つ", () => {
    expect(parseConsultRequest({ ...base, around: 10 })).toMatchObject({ around: 10 });
    // around: 0 は前後コンテキスト行を付与しない指定として扱う
    expect(parseConsultRequest({ ...base, around: 0 })).toMatchObject({ around: 0 });
    for (const around of [-1, 3.5, 201, "10", null]) expect(parseConsultRequest({ ...base, around })).not.toHaveProperty("around");
    expect(parseConsultRequest({ ...base })).not.toHaveProperty("around");
    // references は有効な相対パスのみ採用する（空配列は参照資料なし、未指定は設定された全資料を参照）
    expect(parseConsultRequest({ ...base, references: ["docs/a.md", "../x", 3, "docs/a.md"] })).toMatchObject({ references: ["docs/a.md"] });
    expect(parseConsultRequest({ ...base, references: [] })).toMatchObject({ references: [] });
    expect(parseConsultRequest({ ...base })).not.toHaveProperty("references");
    expect(parseConsultRequest({ ...base, references: "docs/a.md" })).not.toHaveProperty("references");
  });

  it("行の範囲なし（file、from、to を送らない）は、自由な相談だけ読む。決まった操作は断る", () => {
    expect(parseConsultRequest({ mode: "chat", message: "この素材はどこで使えそう？", agents: ["codex"] })).toEqual({ mode: "chat", message: "この素材はどこで使えそう？", blind: false, agents: ["codex"] });
    // null 指定はフィールド未送信と同等に扱う
    expect(parseConsultRequest({ mode: "chat", message: "a", file: null, from: null, to: null, agents: ["codex"] })).not.toHaveProperty("file");
    bad({ file: undefined, from: undefined, to: undefined }, "操作には、シナリオの行（file と from、to）を送ってください");
    // file / from / to のいずれか 1 つでも送信された場合は行範囲指定としてバリデーションする
    expect(() => parseConsultRequest({ mode: "chat", message: "a", from: 1, to: 2, agents: ["codex"] })).toThrowError(expect.objectContaining({ status: 400, message: "file を送ってください" }));
    expect(() => parseConsultRequest({ mode: "chat", message: "a", file: "start", agents: ["codex"] })).toThrowError(expect.objectContaining({ status: 400, message: "from と to（行番号）を送ってください" }));
  });

  it("目隠しは、二つ以上のエージェントのときだけ", () => {
    expect(parseConsultRequest({ ...base, agents: ["a", "b"], blind: true }).blind).toBe(true);
    expect(parseConsultRequest({ ...base, agents: ["a"], blind: true }).blind).toBe(false);
  });

  it("形の誤りは、理由を添えて 400", () => {
    bad({ mode: "x" }, "mode（chat か action）を送ってください");
    bad({ mode: undefined }, "mode（chat か action）を送ってください");
    bad({ action: "nothing" }, "action（操作の名前）を送ってください");
    bad({ mode: "chat", action: undefined, message: "  " }, "相談の内容を書いてください");
    bad({ action: "command" }, "やりたいことを書いてください（例: 画面を揺らしてから暗転）");
    bad({ message: "あ".repeat(CONSULT_TEXT_MAX + 1) }, "相談の内容が長すぎます");
    bad({ file: "../x" }, "file を送ってください");
    bad({ file: 3 }, "file を送ってください");
    bad({ from: 1.5 }, "from と to（行番号）を送ってください");
    bad({ to: "4" }, "from と to（行番号）を送ってください");
    bad({ agents: [] }, "agents（1〜6 件）を送ってください");
    bad({ agents: Array(7).fill("x") }, "agents（1〜6 件）を送ってください");
    bad({ agents: "codex" }, "agents（1〜6 件）を送ってください");
    expect(() => parseConsultRequest(null)).toThrowError(expect.objectContaining({ status: 400 }));
    // instruction（やりたいこと）を指定すれば command アクションを要求できる
    expect(parseConsultRequest({ ...base, action: "command", instruction: "画面を揺らす" })).toMatchObject({ action: "command", instruction: "画面を揺らす" });
  });
});

describe("選んだ行の確かめ", () => {
  const speakers = ["アカリ"];
  const kinds = (...lines: string[]) => lines.map((l) => lineKind(l, speakers));

  it("磨くのは本文だけの行、膨らませる・校正するのは本文を含む行", () => {
    const text = kinds("　地の文。", "アカリ「台詞」", "");
    const mixed = kinds("@bg x.webp", "　地の文。");
    const commands = kinds("@bg x.webp", "# label");
    expect(selectionError("polish", text)).toBeNull();
    expect(selectionError("polish", mixed)).toBe("地の文か台詞だけの行を選んでください");
    for (const action of ["expand", "proofread"] as const) {
      expect(selectionError(action, mixed)).toBeNull();
      expect(selectionError(action, commands)).toBe("本文を含む行を選んでください");
    }
    for (const action of ["continue", "scenery", "direction", "command", "consistency"] as const) expect(selectionError(action, commands)).toBeNull();
    expect(englishServerText("地の文か台詞だけの行を選んでください")).toBe("Select only lines of narration or dialogue");
  });
});

describe("エージェントの項目の選び方", () => {
  const known: AgentOption[] = [
    // effort の選択肢は選択中の model に依存する（定義順で model より前にあっても依存解決順は変わらない）
    { id: "effort", name: "Effort", category: "model_config", current: "high", choices: [], dependsOn: { option: "model", choices: { a: [{ value: "low", name: "Low" }, { value: "high", name: "High" }], b: [{ value: "medium", name: "Medium" }] }, current: { a: "high", b: "medium" } } },
    { id: "model", name: "Model", category: "model", current: "a", choices: [{ value: "a", name: "Model A" }, { value: "b", name: "Model B" }] },
    { id: "mode", name: "Mode", category: "mode", current: "default", choices: [{ value: "default", name: "Default" }, { value: "plan", name: "Plan" }] },
  ];

  it("候補にある値だけを、モデル、深さの順に確かめて残し、画面に出す名前を作る", () => {
    // 入力オブジェクトのキー順にかかわらず、model を先に確定してから effort の有効値を検証する
    expect(pickOptions(known, { effort: "medium", model: "b" })).toEqual({ options: { model: "b", effort: "medium" }, labels: ["Model B", "Medium"] });
    // リクエストで model が未指定の場合はエージェント側の現在選択されている model を基準に検証する
    expect(pickOptions(known, { effort: "low" })).toEqual({ options: { effort: "low" }, labels: ["Low"] });
    // 選択された model でサポートされない effort 値は除外する
    expect(pickOptions(known, { model: "b", effort: "low" })).toEqual({ options: { model: "b" }, labels: ["Model B"] });
  });

  it("知らない項目、候補にない値、空の値、文字でない値は外す", () => {
    expect(pickOptions(known, { mode: "plan", nothing: "x", model: "zzz", effort: 3 })).toEqual({ options: { mode: "plan" }, labels: ["Plan"] });
    expect(pickOptions(known, { mode: "" })).toEqual({ options: {}, labels: [] });
    for (const wanted of [undefined, null, "a", 3, []]) expect(pickOptions(known, wanted)).toEqual({ options: {}, labels: [] });
  });
});
