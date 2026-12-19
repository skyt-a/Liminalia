import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { CONSULT_ACTIONS } from "@liminalia/editor/agent-types";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { assetNames, buildContext, commandGuide, commandsIn, consultInstructions, CONSULT_INSTRUCTIONS, INSTRUCTIONS, LIM_PRIMER, makePrompt, PRIMER_EXAMPLES, PROOFREAD_POLICY, readReferences, reviewPrompt, type CommandInfo, type ContextInput } from "../src/server/consult/prompt.ts";

/**
 * AI 相談プロンプト生成処理のテスト。サンプルデータにはテンプレート（templates/default）の登場人物と素材を使用する。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const CONSULT_SOURCES = resolve(import.meta.dirname, "../src/server/consult");

let dir: string;
let ws: StudioWorkspace;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-consult-prompt-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "world.md"), "# 世界\n天文台は、町のはずれの丘の上にある。\n");
  writeFileSync(join(dir, "docs", "notes.txt"), "アカリは天文部の部員。\n");
  writeFileSync(join(dir, "docs", ".hidden.md"), "隠しファイルは読まない\n");
  mkdirSync(join(dir, "docs", ".private"), { recursive: true });
  writeFileSync(join(dir, "docs", ".private", "x.md"), "隠しフォルダは読まない\n");
  writeFileSync(join(dir, "docs", "image.png"), "binary");
  ws = await StudioWorkspace.open(loadProject(dir));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const text = () => ws.fileText("start").text;

function input(over: Partial<ContextInput> = {}): ContextInput {
  const t = text();
  return {
    root: dir,
    scenarioDir: join(dir, "scenario"),
    file: "start",
    text: t,
    from: 3,
    to: 4,
    references: [],
    speakers: ws.castFile.speakers,
    cast: ws.castFile as ContextInput["cast"],
    assets: assetNames(ws.assets()),
    used: commandsIn(t),
    ...over,
  };
}

describe("書き方の手引き", () => {
  it("手引きの例は、ひな形のプロジェクトのチェックで、その行にエラーが出ない（書式が変わって古くなったら落ちる）", () => {
    // テンプレートに存在する立ち絵、素材、話者を使った記載例のみを収録している。英語引用符の例は話者を追加して検証する
    const lines = [PRIMER_EXAMPLES.dialogue, PRIMER_EXAMPLES.chara, PRIMER_EXAMPLES.bg, PRIMER_EXAMPLES.inline];
    const source = ["# primer", ...lines].join("\n");
    const errors = ws.checkText("primer", source).filter((d) => d.severity === "error");
    expect(errors.map((d) => `${d.line}: ${d.message}`)).toEqual([]);
    // 旧仕様のパラメータ表記（fade=）や廃止された用語がプロンプト手引きに残っていないことを確認する
    expect(LIM_PRIMER).not.toMatch(/fade=/);
    for (const old of ["台本", "命令", "引数", "検査"]) expect(`${CONSULT_INSTRUCTIONS}${PROOFREAD_POLICY}${Object.values(INSTRUCTIONS).join("")}`).not.toContain(old);
  });

  it("英語の引用符の例は、話者を足したプロジェクトで台詞として読める", async () => {
    const english = mkdtempSync(join(tmpdir(), "liminalia-consult-en-"));
    try {
      cpSync(TEMPLATE, english, { recursive: true });
      const cast = JSON.parse(readFileSync(join(english, "cast.json"), "utf8")) as { speakers: string[] };
      writeFileSync(join(english, "cast.json"), JSON.stringify({ ...cast, speakers: [...cast.speakers, "Yui"] }));
      const w = await StudioWorkspace.open(loadProject(english));
      const found = w.checkText("primer", ["# primer", PRIMER_EXAMPLES.english].join("\n")).filter((d) => d.severity === "error");
      expect(found).toEqual([]);
    } finally {
      rmSync(english, { recursive: true, force: true });
    }
  });

  it("操作の頼み方は、操作の一覧に漏れなくある", () => {
    expect(Object.keys(INSTRUCTIONS).sort()).toEqual([...CONSULT_ACTIONS].sort());
  });

  it("前置きは、プロジェクトのファイルを読めるとは言わず、プロジェクトの指示があれば添える", () => {
    expect(CONSULT_INSTRUCTIONS).toContain("プロジェクトのファイルは読めません");
    expect(consultInstructions("")).toBe(CONSULT_INSTRUCTIONS);
    expect(consultInstructions("  台詞は短く。  ")).toBe(`${CONSULT_INSTRUCTIONS}\n\n## プロジェクトの指示（作者が決めたこのプロジェクトの決まり。最優先で守ってください）\n台詞は短く。`);
  });

  it("相談の部品に、作品固有の記述、人物名、作者個人のスキル名を持ち込まない（AGENTS.md）", () => {
    // 禁止語句は、このテストファイル自身が自己ヒットしないよう文字列を分割して定義する
    const banned = new RegExp([["マ", "ユ"], ["景", "「"], ["For", "ge"], ["LIMI", "NAL(?!IA)"], ["[Aa]ka", "ire"], ["赤", "入れ"]].map((p) => p.join("")).join("|"));
    const found: string[] = [];
    for (const f of readdirSync(CONSULT_SOURCES)) if (banned.test(readFileSync(join(CONSULT_SOURCES, f), "utf8"))) found.push(`consult/${f}`);
    // 行種別判定と提案検証はクライアント側（シナリオ画面）でも共有するため model 配下に置かれている
    if (banned.test(readFileSync(resolve(import.meta.dirname, "../src/model/lim-lines.ts"), "utf8"))) found.push("model/lim-lines.ts");
    for (const f of readdirSync(import.meta.dirname).filter((n) => /^consult-.*\.test\.ts$/.test(n))) if (banned.test(readFileSync(join(import.meta.dirname, f), "utf8"))) found.push(f);
    expect(found).toEqual([]);
  });
});

describe("文脈", () => {
  it("選んだ行を最優先に、前後、話者、キャラクター、使っているコマンド、素材を添える。読めるファイルがあるとは書かない", () => {
    const lines = text().split("\n");
    const c = buildContext(input({ from: 19, to: 20 }));
    expect(c.selected).toBe(lines.slice(18, 20).join("\n"));
    expect([c.from, c.to]).toEqual([19, 20]);
    expect(c.text).toContain("## 対象\nシナリオ: scenario/start.lim\n選んだ行: 19-20");
    expect(c.text).toContain(`## 選んだ行（最優先）\n${c.selected}`);
    expect(c.text).toContain("## 直前の文脈");
    expect(c.text).toContain("## 直後の文脈");
    expect(c.text).toContain("## 話者名\nアカリ、ソウ、ラジオ");
    expect(c.text).toMatch(/アカリ.*normal/);
    expect(c.text).toContain("## プロジェクトで使っているコマンド\n");
    expect(c.text).toContain("@bgm");
    expect(c.text).toContain("backgrounds/hill_dusk.webp");
    expect(c.text).not.toContain("必要なら読めるファイル");
    expect(c.commands.has("chara")).toBe(true);
    expect(c.assets.has("backgrounds/hill_dusk.webp")).toBe(true);
  });

  it("選んだ行は、行の外へ出ても本文の中に収める", () => {
    const n = text().split("\n").length;
    const c = buildContext(input({ from: n + 40, to: n + 50 }));
    expect([c.from, c.to]).toEqual([n, n]);
    const first = buildContext(input({ from: -5, to: 0 }));
    expect([first.from, first.to]).toEqual([1, 1]);
  });

  it("整合性チェックは、シナリオ全体を添える", () => {
    const c = buildContext(input({ action: "consistency", from: 3, to: 4 }));
    expect(c.text).toContain("## 今のシナリオ全体");
    expect(c.text).not.toContain("## 直前の文脈");
  });

  it("コマンドの名前は、行の @name と本文の途中の {@name から拾う", () => {
    expect([...commandsIn("@bg a.webp\n  @se b.wav\nアカリ「{@chara アカリ sad}あ」\nただの @text")].sort()).toEqual(["bg", "chara", "se"]);
  });
});

describe("正本の資料", () => {
  it("ファイルはその中身、フォルダは中の文書を読み、隠しファイルと文書でないものは読まない", () => {
    const r = readReferences(dir, ["docs/world.md", "docs"], 5000);
    // 同一ファイルは重複除去して 1 度だけ読み込む
    expect(r.paths).toEqual(["docs/world.md", "docs/notes.txt"]);
    expect(r.text).toContain("### docs/world.md\n# 世界");
    expect(r.text).toContain("アカリは天文部の部員");
    expect(r.text).not.toContain("隠し");
    expect(r.text).not.toContain("binary");
  });

  it("プロジェクトの外を指すもの（.. や、外へ出る記号リンク）と、隠しフォルダは読まない", () => {
    const outside = mkdtempSync(join(tmpdir(), "liminalia-outside-"));
    try {
      writeFileSync(join(outside, "secret.md"), "外のファイル");
      symlinkSync(outside, join(dir, "docs", "escape"));
      symlinkSync(join(outside, "secret.md"), join(dir, "docs", "link.md"));
      const r = readReferences(dir, ["../secret.md", "docs/escape", "docs/link.md", ".liminalia", ".git/config", `${outside}/secret.md`], 5000);
      expect(r).toEqual({ text: "", paths: [] });
      // ディレクトリ内のシンボリックリンクであってもプロジェクト外を指す場合は読み込まない
      expect(readReferences(dir, ["docs"], 5000).text).not.toContain("外のファイル");
    } finally {
      rmSync(join(dir, "docs", "escape"), { force: true });
      rmSync(join(dir, "docs", "link.md"), { force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("複数の名前で指定した同じ資料は一度だけ添え、隠し資料へのリンクは除く", () => {
    symlinkSync(join(dir, "docs", "world.md"), join(dir, "world.md"));
    mkdirSync(join(dir, ".private"), { recursive: true });
    writeFileSync(join(dir, ".private", "draft.md"), "未公開の下書き");
    symlinkSync(join(dir, ".private", "draft.md"), join(dir, "draft.md"));
    expect(readReferences(dir, ["world.md", "docs/world.md", "draft.md"], 5000).paths).toEqual(["world.md"]);
  });

  it("字数の予算に収め、ファイルごとに切る", () => {
    mkdirSync(join(dir, "big"), { recursive: true });
    for (let i = 0; i < 4; i++) writeFileSync(join(dir, "big", `n${i}.md`), `${i}`.repeat(5000));
    const r = readReferences(dir, ["big"], 3000);
    expect(r.paths).toHaveLength(4);
    expect(r.text.length).toBeLessThanOrEqual(3000 + 40);
    expect(r.text).toContain("文字を省略");
    rmSync(join(dir, "big"), { recursive: true, force: true });
  });

  it("文脈の「正本の資料」に入る", () => {
    const c = buildContext(input({ references: ["docs/world.md"] }));
    expect(c.text).toContain("## 正本の資料\n### docs/world.md");
    expect(buildContext(input()).text).not.toContain("## 正本の資料");
  });
});

describe("頼む文", () => {
  it("相談はそのまま、操作は頼み方と添えた指示と、出し方を添える", () => {
    const c = buildContext(input());
    const chat = makePrompt({ mode: "chat", message: " このあと、どうなる？ " }, c);
    expect(chat).toContain("## 相談\nこのあと、どうなる？");
    expect(chat).toContain(c.text);
    // 継続相談で新規セッションを立ち上げた場合は、これまでの会話履歴をコンテキストと相談文の間に挿入する
    const resumed = makePrompt({ mode: "chat", message: "続き" }, c, "## これまでのやり取り\n前の返事");
    expect(resumed.indexOf(c.text)).toBeLessThan(resumed.indexOf("## これまでのやり取り"));
    expect(resumed.indexOf("## これまでのやり取り")).toBeLessThan(resumed.indexOf("## 相談"));
    const action = makePrompt({ mode: "action", action: "continue", instruction: "短く" }, c);
    expect(action.split("\n").slice(0, 3)).toEqual(["操作: 続きを提案", INSTRUCTIONS.continue, "添えた指示: 短く"]);
    expect(action).toContain("```lim の囲み");
    expect(makePrompt({ mode: "action", action: "consistency" }, c)).toContain("次の JSON Schema に合う JSON だけを返してください");
    expect(makePrompt({ mode: "action", action: "command", instruction: "画面を揺らす" }, c)).toContain("入れるコマンドの行だけを");
    expect(makePrompt({ mode: "action", action: "expand" }, c)).toContain("選んだ行の全部と足した行を書きます");
  });

  it("校正は校閲の基準を添え、自動の点検かどうかを書き分ける", () => {
    const c = buildContext(input());
    const manual = makePrompt({ mode: "action", action: "proofread" }, c);
    expect(manual).toContain(PROOFREAD_POLICY);
    expect(manual).toContain("これは書き手が選んだ原稿の校正の依頼です");
    expect(manual).toContain(`\`\`\`lim\n${c.selected}\n\`\`\``);
    const auto = reviewPrompt("案", c, { automatic: true });
    expect(auto).toContain("これは AI が直前に作った案の、かならず行う自己点検です");
    expect(auto).not.toContain("書き手が選んだ原稿");
  });
});

describe("やりたいことからコマンド", () => {
  const commands: CommandInfo[] = [
    { name: "quake", summary: "画面を揺らす", positional: [], params: { time: { type: { kind: "duration" }, default: "300ms", doc: "揺れる長さ" } }, example: "@quake time=300ms", keywords: ["揺らす"] },
    { name: "mask", summary: "画面を覆う（暗転）", positional: [], params: {}, example: "@mask time=1s", keywords: ["暗転"] },
    { name: "bgm", summary: "BGM を流す。長い説明が続く", positional: ["file"], params: { file: { type: { kind: "asset", folder: "bgm" }, required: true, doc: "曲" }, mode: { type: { kind: "enum", values: ["loop", "once"] } } }, example: "@bgm a.ogg" },
  ];

  it("近いコマンドはパラメータまで、ほかは名前と説明の頭だけを渡す", () => {
    const guide = commandGuide(commands, "画面を揺らしてから暗転");
    const others = guide.indexOf("### そのほかのコマンド（使うなら説明どおりのパラメータで）");
    expect(guide.indexOf("### @quake")).toBeGreaterThanOrEqual(0);
    expect(guide.indexOf("### @quake")).toBeLessThan(others);
    expect(guide.indexOf("### @mask")).toBeLessThan(others);
    expect(guide).toContain("- time= duration（既定 300ms） 揺れる長さ");
    expect(guide.slice(others)).toContain("@bgm: BGM を流す");
    expect(guide).not.toContain("### @bgm");
    // 指示文と関連度が低い場合は詳細仕様を展開せずコマンド一覧のみを記載する
    const none = commandGuide(commands, "zzz");
    expect(none).not.toContain("### @quake");
    expect(none).toContain("@quake: 画面を揺らす");
    // 位置指定パラメータの順番と、アセット種別および列挙型の表記を確認する
    const bgm = commandGuide(commands, "bgm を流す");
    expect(bgm).toContain("file（1 番目。名前を付けずに書く） 素材（bgm）（必須） 曲");
    expect(bgm).toContain("mode= loop|once");
  });
});
