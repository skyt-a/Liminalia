import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CORE_COMMANDS, createRegistry, parseArgs, type CommandSpec } from "@liminalia/lang";
import { backportProject, backportTyrano, importTyrano, makeBackportBase, parseSourceMap, type BackportReport, type ImportSourceMap } from "../src/node.ts";
import { lex } from "../src/lexer.ts";
import { diffLines } from "../src/backport/line-diff.ts";
import { editTagBody, scanKsLine } from "../src/backport/ks-line.ts";
import { jsAssignment, jsExpression } from "../src/backport/inverse.ts";
import { convertJsAssignments, convertJsExpression } from "../src/js-expr.ts";
import { commandKey } from "../src/backport/lim-line.ts";
import { lowerLim } from "../src/backport/lower.ts";

/**
 * バックポート（`lim backport`）の統合テスト。フィクスチャの TyranoScript プロジェクトをインポートした `.lim` を編集し、
 * `.ks` へ書き戻して再インポートした結果が一致すること、および `.ks` 側の書式（TyranoBuilder のテキストブロック、話者行、タグ記法）が維持されることを検証する。
 */
const registry = createRegistry(CORE_COMMANDS);
const profile = { skipFiles: ["first"] };
const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);

/** フィクスチャをインポートし、`edit` で `.lim` を編集したうえで `.ks` へ書き戻す。 */
async function backport(name: string, edit: (lim: Files) => void, o: { rewriteAll?: boolean } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "liminalia-backport-test-"));
  temps.push(tmp);
  const source = fixture(name);
  await importTyrano({
    source,
    scenarioOut: join(tmp, "base/lim"),
    dataOut: join(tmp, "base/data"),
    castOut: join(tmp, "base/cast.json"),
    reportOut: join(tmp, "base/import-report.md"),
    sourceMapOut: join(tmp, "base/import-sourcemap.json"),
    registry,
    profile,
  });
  cpSync(join(tmp, "base/lim"), join(tmp, "cur"), { recursive: true });
  const files = new Files(join(tmp, "cur"));
  edit(files);
  const speakers = (JSON.parse(readFileSync(join(tmp, "base/cast.json"), "utf8")) as { speakers: string[] }).speakers;
  const report = await backportTyrano({
    baseKs: join(source, "data/scenario"),
    baseLim: join(tmp, "base/lim"),
    sourceMap: join(tmp, "base/import-sourcemap.json"),
    currentLim: join(tmp, "cur"),
    source,
    out: join(tmp, "out/scenario"),
    registry,
    profile,
    speakers: [...speakers, ...files.speakers],
    ...o,
  });
  const ks = (file: string) => readFileSync(join(tmp, "out/scenario", file), "utf8");
  const baseKs = (file: string) => readFileSync(join(source, "data/scenario", file), "utf8");
  /** 書き戻した `.ks` と元の `.ks` の行差分（`-` 削除行 / `+` 追加行）を返す。 */
  const changes = (file: string) =>
    diffLines(baseKs(file).split("\n"), ks(file).split("\n")).flatMap((op) =>
      op.op === "delete" ? [`- ${baseKs(file).split("\n")[op.a]}`] : op.op === "insert" ? [`+ ${ks(file).split("\n")[op.b]}`] : [],
    );
  return { report, ks, changes, tmp };
}

/** テスト用にコピーした `.lim` ファイルを編集するヘルパー。 */
class Files {
  speakers: string[] = [];
  constructor(readonly root: string) {}
  read(file: string) {
    return readFileSync(join(this.root, file), "utf8").replace(/\n$/, "").split("\n");
  }
  write(file: string, lines: string[]) {
    writeFileSync(join(this.root, file), lines.join("\n") + "\n");
  }
  /** `match` に一致する行を `replacement` に置換する。配列なら複数行に展開し、`null` なら行を削除する。 */
  replace(file: string, match: string, replacement: string | string[] | null) {
    const lines = this.read(file);
    const i = lines.findIndex((l) => l.trim() === match);
    if (i < 0) throw new Error(`${file} に ${match} がありません`);
    lines.splice(i, 1, ...(replacement === null ? [] : Array.isArray(replacement) ? replacement : [replacement]));
    this.write(file, lines);
  }
  /** `match` に一致する行の直後に `added` を挿入する。 */
  after(file: string, match: string, added: string[]) {
    const lines = this.read(file);
    const i = lines.findIndex((l) => l.trim() === match);
    if (i < 0) throw new Error(`${file} に ${match} がありません`);
    lines.splice(i + 1, 0, ...added);
    this.write(file, lines);
  }
  remove(file: string) {
    rmSync(join(this.root, file));
  }
}

const ok = (report: BackportReport) => {
  expect(report.files.flatMap((f) => f.issues.filter((i) => i.severity === "error").map((i) => `${f.lim}:${i.limLine} ${i.message}`))).toEqual([]);
  expect(report.files.flatMap((f) => f.mismatches)).toEqual([]);
  expect(report.verified).toBe(true);
};

describe("取り込みの対応表", () => {
  it(".lim のすべての行に出どころがあり（空行・@use を除く）、本文の行の .ks の範囲にその文がある", async () => {
    for (const name of ["backport-project", "tyrano-text-flow", "chara-project"]) {
      const tmp = mkdtempSync(join(tmpdir(), "liminalia-sourcemap-"));
      temps.push(tmp);
      const report = await importTyrano({
        source: fixture(name),
        scenarioOut: join(tmp, "scenario"),
        dataOut: join(tmp, "data"),
        castOut: join(tmp, "cast.json"),
        reportOut: join(tmp, "import-report.md"),
        sourceMapOut: join(tmp, "import-sourcemap.json"),
        registry,
        profile,
      });
      const map: ImportSourceMap = parseSourceMap(readFileSync(join(tmp, "import-sourcemap.json"), "utf8"));
      expect(map).toEqual(JSON.parse(JSON.stringify(report.sourceMap)));
      for (const [lim, f] of Object.entries(map.files)) {
        if (f.source === null) continue;
        const text = readFileSync(join(tmp, "scenario", lim), "utf8").replace(/\n$/, "").split("\n");
        const ks = readFileSync(join(fixture(name), "data/scenario", f.source), "utf8").split("\n");
        expect(f.lines.length, lim).toBe(text.length);
        text.forEach((line, i) => {
          const o = f.lines[i];
          if (line.trim() === "" || line.startsWith("@use ")) return expect(o, `${lim}:${i + 1}`).toBeNull();
          expect(o, `${lim}:${i + 1} ${line}`).not.toBeNull();
          expect(o!.from).toBeLessThanOrEqual(o!.to);
          if (o!.kind === "text" && !/[{}\\]/.test(line)) {
            // 本文の末尾数文字が対応する .ks の行範囲内に含まれることを確認
            const tail = [...line].slice(-3).join("");
            expect(ks.slice(o!.from - 1, o!.to).join("\n"), `${lim}:${i + 1}`).toContain(tail);
          }
        });
      }
    }
  });

  it("本文の行は .ks の行の範囲、命令の行は出どころのタグを持つ", async () => {
    const { tmp } = await backport("backport-project", () => {});
    const map = parseSourceMap(readFileSync(join(tmp, "base/import-sourcemap.json"), "utf8"));
    const lim = readFileSync(join(tmp, "base/lim/scene2.lim"), "utf8").replace(/\n$/, "").split("\n");
    const lines = map.files["scene2.lim"]!.lines;
    const at = (text: string) => lines[lim.indexOf(text)];
    expect(at("道は二つに分かれていた。{click}{br}どちらも暗い。")).toEqual({ kind: "text", from: 5, to: 6 });
    expect(at("@wait 500ms")).toEqual({ kind: "command", from: 7, to: 7, tags: [lex(readFileSync(join(fixture("backport-project"), "data/scenario/scene2.ks"), "utf8"), "scene2.ks").commands.findIndex((c) => c.name === "wait")] });
    expect(at("@script")).toMatchObject({ kind: "script", from: 8, to: 10 });
    expect(at("# start")).toMatchObject({ kind: "label", from: 1, to: 1 });
    const scene1 = readFileSync(join(tmp, "base/lim/scene1.lim"), "utf8").replace(/\n$/, "").split("\n");
    const m1 = map.files["scene1.lim"]!.lines;
    expect(m1[scene1.indexOf("@choice")]).toMatchObject({ kind: "choice", from: 27, to: 27 });
    expect(m1[scene1.indexOf("  - 北へ行く -> scene1#north")]).toMatchObject({ kind: "option", from: 24, to: 24 });
    expect(m1[scene1.indexOf("  - もう一度 -> scene1#north if=(game.met==1)")]).toMatchObject({ kind: "option", from: 26, to: 26 });
    expect(m1[scene1.indexOf("@if game.met==1")]).toMatchObject({ kind: "if", from: 38, to: 38 });
  });
});

describe("書き戻し", () => {
  it("変更が無ければ、書き直しても .ks は一字一句同じ", async () => {
    for (const name of ["backport-project", "tyrano-text-flow", "chara-project"]) {
      const { report, ks } = await backport(name, () => {}, { rewriteAll: true });
      ok(report);
      expect(report.written).toEqual([]);
      for (const f of readdirSync(join(fixture(name), "data/scenario")).filter((f) => f.endsWith(".ks"))) {
        expect(ks(f)).toBe(readFileSync(join(fixture(name), "data/scenario", f), "utf8"));
      }
    }
  });

  it("本文の書き換えは、その本文だけを書き換える（話者の行・[p]・囲みは保つ）", async () => {
    const { report, changes } = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "ユイ「おはよう。今日は{r 早|はや}いのね」", "ユイ「おはよう。今日は少し{r 遅|おそ}いのね」");
      f.replace("scene1.lim", "窓の外では、雨が上がりかけていた。", "窓の外では、{b 雨}が上がりかけていた。");
    });
    ok(report);
    expect(changes("scene1.ks")).toEqual([
      "- 「おはよう。今日は｜早《はや》いのね」[p]",
      "+ 「おはよう。今日は少し｜遅《おそ》いのね」[p]",
      "- 窓の外では、雨が上がりかけていた。[p]",
      '+ 窓の外では、[font bold="true"]雨[resetfont]が上がりかけていた。[p]',
    ]);
  });

  it("行の終わりの固定の行 ID（#line:ID）は本文に入れず、.ks に戻さない", async () => {
    const { report, changes, ks } = await backport("backport-project", (f) => {
      const lines = f.read("scene1.lim").map((l) => {
        if (l.trim().startsWith("朝の光が")) return `${l} #line:a1b2c3d4`;
        if (l.trim().startsWith("ユイ「おはよう。")) return "ユイ「おはよう。今日は少し{r 遅|おそ}いのね」 #line:b2c3d4e5";
        if (l.trim().startsWith("- 北へ行く")) return `${l} #line:c3d4e5f6`;
        return l;
      });
      f.write("scene1.lim", lines);
    });
    ok(report);
    expect(ks("scene1.ks")).not.toContain("#line:");
    // 行 ID（#line:...）が付与されただけの行は変更せず、本文を編集した行のみ書き戻す
    expect(changes("scene1.ks")).toEqual(["- 「おはよう。今日は｜早《はや》いのね」[p]", "+ 「おはよう。今日は少し｜遅《おそ》いのね」[p]"]);
  });

  it("ルビは基準の .ks の書き方に合わせる（｜親《ルビ》・[srb]・[ruby]）", async () => {
    const { report, changes } = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "ユイ「{r 今朝|けさ}は雨だったから」", "ユイ「{r 今朝|けさ}は{r 霧|きり}だったから」");
      f.replace("scene2.lim", "ユイ「ここが{r 町|ま}の入り口」", "ユイ「ここが{r 町|まち}の{r 門|もん}」");
    });
    ok(report);
    expect(changes("scene1.ks")).toEqual(['- 「[srb text="けさ"]今朝[erb]は雨だったから」[p]', '+ 「[srb text="けさ"]今朝[erb]は[srb text="きり"]霧[erb]だったから」[p]']);
    expect(changes("scene2.ks")).toEqual(["- 「ここが[ruby text=ま]町の入り口」[p]", '+ 「ここが[ruby text="まち"]町の[ruby text="もん"]門」[p]']);
  });

  it("行をまたぐ本文（[l][r]）は、同じタグのあとで行を分ける", async () => {
    const { report, changes } = await backport("backport-project", (f) => {
      f.replace("scene2.lim", "道は二つに分かれていた。{click}{br}どちらも暗い。", "道は三つに分かれていた。{click}{br}どれも暗い。");
    });
    ok(report);
    expect(changes("scene2.ks")).toEqual(["- 道は二つに分かれていた。[l][r]", "- どちらも暗い。[p]", "+ 道は三つに分かれていた。[l][r]", "+ どれも暗い。[p]"]);
  });

  it("英語の台詞（話者名の後ろの引用符）は、話者の行と引用符から始まる本文にする（空白は書かない）", async () => {
    const { report, ks } = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "レン「あとで話す」", 'レン "Later."');
      f.after("scene1.lim", "朝の光が差し込んでいた。", ["ユイ“Morning.”"]);
    });
    ok(report);
    expect(ks("scene1.ks")).toContain(["朝の光が差し込んでいた。[p]", "# ユイ", "“Morning.”[p]"].join("\n"));
    expect(ks("scene1.ks")).toContain(["# レン", "「大事な話がある」[p]", '"Later."[p]'].join("\n"));
  });

  it("話者の変更・本文の追加と削除は、TyranoBuilder の話者の行を足して合わせる", async () => {
    const { report, ks } = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "レン「あとで話す」", "ユイ「あとで話す」");
      f.after("scene1.lim", "朝の光が差し込んでいた。", ["鳥が鳴いた。", "レン「起きてたのか」"]);
      f.replace("scene1.lim", "ユイ「おはよう。今日は{r 早|はや}いのね」", null);
    });
    ok(report);
    expect(ks("scene1.ks")).toContain(
      [
        "[tb_start_text mode=1 ]",
        "#",
        "朝の光が差し込んでいた。[p]",
        "鳥が鳴いた。[p]",
        "# レン",
        "「起きてたのか」[p]",
        "# ユイ",
        '「[srb text="けさ"]今朝[erb]は雨だったから」[p]',
        "#",
        "窓の外では、雨が上がりかけていた。[p]",
        "[_tb_end_text]",
      ].join("\n"),
    );
    expect(ks("scene1.ks")).toContain(["# レン", "「大事な話がある」[p]", "# ユイ", "「あとで話す」[p]", "[_tb_end_text]"].join("\n"));
  });

  it("動かしただけの本文は、元の .ks の行をそのまま使う", async () => {
    const { report, ks } = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "ユイ「{r 今朝|けさ}は雨だったから」", null);
      f.after("scene1.lim", "北の道を進んだ。", ["ユイ「{r 今朝|けさ}は雨だったから」"]);
    });
    ok(report);
    expect(ks("scene1.ks")).toContain(["#", "北の道を進んだ。[p]", "# ユイ", '「[srb text="けさ"]今朝[erb]は雨だったから」[p]', "[_tb_end_text]"].join("\n"));
  });

  it("命令の書き換えは、元のタグの引数だけを書き換える（書き方・変換しない引数は保つ）", async () => {
    const { report, changes } = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "@bg room.jpg time=1s", "@bg street.jpg time=500ms");
      f.replace("scene1.lim", "@chara yui smile at=auto time=500ms wait=true if-hidden=true", "@chara yui sad at=auto time=500ms wait=true if-hidden=true");
      f.replace("scene1.lim", "@set game.met = 1", "@set game.met = 2");
      f.replace("scene1.lim", "@bgm theme.ogg", "@bgm theme2.ogg time=2s");
    });
    ok(report);
    expect(changes("scene1.ks")).toEqual([
      '- [bg  time="1000"  method="crossfade"  storage="room.jpg"  ]',
      '+ [bg  time="500"  method="crossfade"  storage="street.jpg"  ]',
      '- [chara_show  name="yui"  face="smile"  time="500"  ]',
      '+ [chara_show  name="yui"  face="sad"  time="500"  ]',
      '- [tb_eval  exp="f.met=1"  name="met"  cmd="="  op="t"  val="1"  val_2="undefined"  ]',
      '+ [tb_eval  exp="f.met=2"  name="met"  cmd="="  op="t"  val="2"  val_2="undefined"  ]',
      '- [playbgm  volume="100"  time="1000"  loop="true"  storage="theme.ogg"  ]',
      '+ [playbgm  volume="100"  time="2000"  loop="true"  storage="theme2.ogg"  fadein="true"  ]',
    ]);
  });

  it("@chara の z= は [chara_show] の zindex に書き戻す", async () => {
    const { report, changes } = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "@chara yui smile at=auto time=500ms wait=true if-hidden=true", "@chara yui smile at=auto z=3 time=500ms wait=true if-hidden=true");
    });
    ok(report);
    expect(changes("scene1.ks")).toEqual(['- [chara_show  name="yui"  face="smile"  time="500"  ]', '+ [chara_show  name="yui"  face="smile"  time="500"  zindex="3"  ]']);
  });

  it("命令の追加・削除。本文の間に足した命令は、テキストブロックを閉じてから置く", async () => {
    const { report, ks, changes } = await backport("backport-project", (f) => {
      f.after("scene1.lim", "レン「大事な話がある」", ["@wait 300ms"]);
      f.after("scene1.lim", "@bg room.jpg time=1s", ["@bgm morning.ogg"]);
      f.replace("scene1.lim", "@window show", null);
      f.after("scene2.lim", "@wait 500ms", ["@bg night.jpg"]);
    });
    ok(report);
    expect(ks("scene1.ks")).toContain(["# レン", "「大事な話がある」[p]", "[_tb_end_text]", "[wait time=300]", "[tb_start_text mode=1 ]", "「あとで話す」[p]"].join("\n"));
    expect(changes("scene1.ks")).toContain('+ [playbgm  volume="100"  time="1000"  loop="true"  storage="morning.ogg"  ]');
    expect(changes("scene1.ks")).toContain("- [tb_show_message_window  ]");
    expect(changes("scene2.ks")).toEqual(['+ [bg  time="0"  method="crossfade"  storage="night.jpg"  ]']);
  });

  it("命令の行の if=(式) は .ks の cond= にする（タグが二つ以上なら [if] で囲む）", async () => {
    const { report, changes } = await backport("backport-project", (f) => {
      f.after("scene2.lim", "@wait 500ms", ["@bg night.jpg if=(game.night == 1)", "@jump scene1 if=(game.night == 2)"]);
    });
    ok(report);
    expect(changes("scene2.ks")).toEqual(['+ [bg  time="0"  method="crossfade"  storage="night.jpg"  cond="f.night == 1"  ]', '+ @jump storage=scene1.ks target="" cond="f.night == 2"']);
  });

  it("開いて書き戻す命令（@scene-change）の if= は、開いたどのタグにも cond= を付ける", async () => {
    const { report, changes } = await backport("backport-project", (f) => {
      f.after("scene2.lim", "@wait 500ms", ["@scene-change night.jpg if=(game.night == 1)"]);
    });
    ok(report);
    const added = changes("scene2.ks");
    expect(added.length).toBeGreaterThan(1);
    for (const line of added) expect(line).toContain('cond="f.night == 1"');
  });

  it("@open-screen は標準の画面なら [showsave] などに戻し、作品の画面（defineScreen の名前）は書き戻せないと報告する", async () => {
    const saved = await backport("backport-project", (f) => {
      f.after("scene2.lim", "@wait 500ms", ["@open-screen save"]);
    });
    ok(saved.report);
    expect(saved.changes("scene2.ks")).toEqual(["+ [showsave]"]);
    const custom = await backport("backport-project", (f) => {
      f.after("scene2.lim", "@wait 500ms", ["@open-screen demo.map"]);
    });
    expect(custom.report.failed).toBeGreaterThan(0);
    expect(custom.report.markdown).toContain("@open-screen demo.map");
  });

  it("選択肢の文言・飛び先の変更と、選択肢の追加・削除", async () => {
    const { report, changes } = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "- 北へ行く -> scene1#north", "- 北の道へ行く -> scene1#north");
      f.replace("scene1.lim", "- 南へ行く -> scene1#south", ["- 南へ行く -> scene2#start", "- 戻る -> scene1#north"]);
    });
    ok(report);
    expect(changes("scene1.ks")).toEqual([
      '- [glink  color="black"  storage="scene1.ks"  target="*north"  text="北へ行く"  width="700"  ]',
      '- [glink  color="black"  storage="scene1.ks"  target="*south"  text="南へ行く"  width="700"  ]',
      '+ [glink  color="black"  storage="scene1.ks"  target="*north"  text="北の道へ行く"  width="700"  ]',
      '+ [glink  color="black"  storage="scene2.ks"  target="*start"  text="南へ行く"  width="700"  ]',
      '+ [glink  color="black"  storage="scene1.ks"  target="*north"  text="戻る"  width="700"  ]',
    ]);
  });

  it("選択肢の行の if=(式) は、その [glink] の cond（足す・変える・消す）", async () => {
    const changed = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "- 北へ行く -> scene1#north", '- 北へ行く -> scene1#north if=(game.met == 2 && temp.name != "a")');
      f.replace("scene1.lim", "- もう一度 -> scene1#north if=(game.met==1)", "- もう一度 -> scene1#north if=(game.met >= 1)");
    });
    ok(changed.report);
    expect(changed.changes("scene1.ks")).toEqual([
      '- [glink  color="black"  storage="scene1.ks"  target="*north"  text="北へ行く"  width="700"  ]',
      '+ [glink  color="black"  storage="scene1.ks"  target="*north"  text="北へ行く"  width="700"  cond="f.met == 2 && tf.name != \'a\'"  ]',
      '- [glink  color="black"  storage="scene1.ks"  target="*north"  text="もう一度"  width="700"  cond="f.met==1"  ]',
      '+ [glink  color="black"  storage="scene1.ks"  target="*north"  text="もう一度"  width="700"  cond="f.met >= 1"  ]',
    ]);
    const removed = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "- もう一度 -> scene1#north if=(game.met==1)", ["- もう一度 -> scene1#north", "- 待つ -> scene1#south if=(game.met == 0)"]);
    });
    ok(removed.report);
    expect(removed.changes("scene1.ks")).toEqual([
      '- [glink  color="black"  storage="scene1.ks"  target="*north"  text="もう一度"  width="700"  cond="f.met==1"  ]',
      '+ [glink  color="black"  storage="scene1.ks"  target="*north"  text="もう一度"  width="700"  ]',
      '+ [glink  color="black"  storage="scene1.ks"  target="*south"  text="待つ"  width="700"  cond="f.met == 0"  ]',
    ]);
  });

  it("新しい選択肢・ラベル・@if・@jump を足し、ラベルの名前と条件を書き換える", async () => {
    const { report, ks } = await backport("backport-project", (f) => {
      f.replace("scene1.lim", "# south", "# south_road");
      f.replace("scene1.lim", "@if game.met==1", "@if game.met >= 1");
      f.after("scene2.lim", "道は二つに分かれていた。{click}{br}どちらも暗い。", ["@if game.met == 2", "もう一度会った。", "@else", "誰もいない。", "@end", "@choice", "  - 進む -> #go", "  - 戻る -> scene1#north", "@end", "", "# go", "進んだ。", "@jump scene1#south_road"]);
      f.replace("scene1.lim", "- 南へ行く -> scene1#south", "- 南へ行く -> scene1#south_road");
    });
    ok(report);
    expect(ks("scene1.ks")).toContain("*south_road\n");
    expect(ks("scene1.ks")).toContain('[if exp="f.met >= 1"]');
    expect(ks("scene2.ks")).toContain(
      ['[if exp="f.met == 2"]', "もう一度会った。[p]", "[else]", "誰もいない。[p]", "[endif]"].join("\n"),
    );
    expect(ks("scene2.ks")).toContain("*go\n進んだ。[p]\n");
  });

  it("足した行のあいだに基準の空行が挟まっても、足した順のまま書き戻す（@if を落とさない）", async () => {
    // 本文の直後に「ラベルと @if のチャンク」「ベースラインと同じ空行」「@if 内の本文と @end のチャンク」を挿入する。
    // 両チャンクとも同じベースライン行の直後に配置されるが、以前は先頭行の種別（本文か否か）で挿入位置を決めていたため、
    // 後半の本文チャンクが先に出力されて [endif] が [if] より前に並ぶ不具合があった
    // （[endif] が先行することで再インポート時の構文エラーを引き起こしていた回帰テスト）
    const { report, ks } = await backport("backport-insert", (f) => {
      const lines = f.read("scene.lim");
      const at = lines.indexOf("二行目。");
      expect(lines.slice(at, at + 3)).toEqual(["二行目。", "", "# next"]);
      lines.splice(at + 2, 0, "  寄り道の文。", "@end");
      lines.splice(at + 1, 0, "# extra", "@if game.met == 0");
      f.write("scene.lim", lines);
    });
    ok(report);
    const text = ks("scene.ks");
    const order = ["二行目。[p]", "*extra", '[if exp="f.met == 0"]', "寄り道の文。[p]", "[endif]", "*next"].map((s) => text.indexOf(s));
    expect(order.every((x) => x >= 0), text).toBe(true);
    expect([...order].sort((a, b) => a - b), text).toEqual(order);
  });

  it("[link] の選択肢と、装飾・[lr] を含む本文（fixtures/tyrano-text-flow）", async () => {
    const { report, changes } = await backport("tyrano-text-flow", (f) => {
      f.replace("chapter1.lim", "- 北の道 -> #north", "- 北の小道 -> #north");
      f.replace("chapter1.lim", "- 南の道 -> chapter2#south", ["- 南の道 -> chapter2#east", "- 西の道 -> #north"]);
      f.replace("chapter1.lim", "レン「{b {size 32 大事な}}話がある」{click}{br}「{mark #ffff66 今日}のうちに」", "レン「{b {size 32 大事な}}話をしよう」{click}{br}「{mark #ffff66 明日}までに」");
    });
    ok(report);
    expect(changes("chapter1.ks")).toEqual([
      '- 「[font size=32 bold=true]大事な[resetfont]話がある」[lr]',
      '- 「[mark color=0xffff66]今日[endmark]のうちに」[p]',
      '+ 「[font size="32" bold="true"]大事な[resetfont]話をしよう」[lr]',
      '+ 「[mark color="0xffff66"]明日[endmark]までに」[p]',
      '- [link target="*north"]北の道[endlink][r]',
      '- [link storage="chapter2.ks" target="*south"]南の道[endlink]',
      '+ [link target="*north"]北の小道[endlink][r]',
      // 末尾に追加した選択肢の直前行にも、他の選択肢と同様に [r] を補う
      '+ [link storage="chapter2.ks" target="*east"]南の道[endlink][r]',
      '+ [link target="*north"]西の道[endlink][r]',
    ]);
  });

  it("行の最後の {noclick} は [p] を付けずに書き戻し、外したら [p] を付ける", async () => {
    const kept = await backport("tyrano-text-flow", (f) => f.replace("chapter1.lim", "どちらへ行く？{br}{noclick}", "どっちへ行く？{br}{noclick}"));
    ok(kept.report);
    // 選択肢直前の問いかけ行末の [r] はインポート時に {br} として保持されるため、本文編集後も [r] に復元される
    expect(kept.changes("chapter1.ks")).toEqual(["- どちらへ行く？[r]", "+ どっちへ行く？[r]"]);
    const removed = await backport("tyrano-text-flow", (f) => f.replace("chapter1.lim", "どちらへ行く？{br}{noclick}", "どちらへ行く？"));
    expect(removed.changes("chapter1.ks")).toEqual(["- どちらへ行く？[r]", "+ どちらへ行く？[p]"]);
  });

  it("[link] の選択肢の if=(式) は [link] の cond", async () => {
    const { report, changes } = await backport("tyrano-text-flow", (f) => {
      f.replace("chapter1.lim", "- 北の道 -> #north", "- 北の道 -> #north if=(game.x == 1)");
    });
    ok(report);
    expect(changes("chapter1.ks")).toEqual(['- [link target="*north"]北の道[endlink][r]', '+ [link target="*north" cond="f.x == 1"]北の道[endlink][r]']);
  });

  it("改行が CRLF の .ks は CRLF のまま書き戻す", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "liminalia-backport-crlf-"));
    temps.push(tmp);
    cpSync(fixture("backport-project"), join(tmp, "src"), { recursive: true });
    const file = join(tmp, "src/data/scenario/scene1.ks");
    writeFileSync(file, readFileSync(file, "utf8").replace(/\n/g, "\r\n"));
    await importTyrano({ source: join(tmp, "src"), scenarioOut: join(tmp, "lim"), dataOut: join(tmp, "data"), castOut: join(tmp, "cast.json"), reportOut: join(tmp, "r.md"), sourceMapOut: join(tmp, "map.json"), registry, profile });
    cpSync(join(tmp, "lim"), join(tmp, "cur"), { recursive: true });
    const cur = join(tmp, "cur/scene1.lim");
    writeFileSync(cur, readFileSync(cur, "utf8").replace("北の道を進んだ。", "北の道を進んだ。\n鳥が鳴いた。\n@wait 100ms").replace("@bg room.jpg time=1s", "@bg street.jpg time=1s"));
    const report = await backportTyrano({ baseKs: join(tmp, "src/data/scenario"), baseLim: join(tmp, "lim"), sourceMap: join(tmp, "map.json"), currentLim: join(tmp, "cur"), source: join(tmp, "src"), out: join(tmp, "out"), registry, profile });
    ok(report);
    const ks = readFileSync(join(tmp, "out/scene1.ks"), "utf8");
    expect(ks.split("\n").slice(0, -1).every((l) => l.endsWith("\r"))).toBe(true);
    expect(ks).toContain("北の道を進んだ。[p]\r\n鳥が鳴いた。[p]\r\n[_tb_end_text]\r\n");
  });

  it("新しい .lim は新しい .ks に、消した .lim は消す候補として報告する", async () => {
    const { report, ks } = await backport("backport-project", (f) => {
      f.write("scene3.lim", ["@bg room.jpg", "", "ユイ「三つめの場面」", "地の文。", "@jump scene1"]);
      f.remove("scene2.lim");
    });
    ok(report);
    expect(report.files.find((x) => x.lim === "scene2.lim")?.status).toBe("deleted");
    expect(report.files.find((x) => x.lim === "scene3.lim")?.status).toBe("new");
    expect(report.markdown).toContain("scene2.lim → scene2.ks");
    // プロジェクト既存の書式（TyranoBuilder のテキストブロックや話者行）に合わせて出力する
    expect(ks("scene3.ks")).toBe(
      ['[bg  time="0"  method="crossfade"  storage="room.jpg"  ]', "[tb_start_text mode=1 ]", "# ユイ", "「三つめの場面」[p]", "#", "地の文。[p]", "[_tb_end_text]", '[jump  storage="scene1.ks"  target=""  ]', ""].join("\n"),
    );
  });

  it("サブフォルダの .lim は同じフォルダの .ks に書き戻し、新しいサブフォルダの .lim も .ks にする", async () => {
    const { report, ks } = await backport("subfolder-project", (f) => {
      f.replace("part1/chapter2/scene2.lim", "扉を開けて中に入った。", "扉をそっと開けて中に入った。");
      mkdirSync(join(f.root, "part2"), { recursive: true });
      f.write("part2/epilogue.lim", ["それから一年がたった。", "@jump part1/end"]);
    });
    ok(report);
    expect(report.files.find((x) => x.lim === "part1/chapter2/scene2.lim")).toMatchObject({ ks: "part1/chapter2/scene2.ks", status: "changed" });
    expect(report.files.find((x) => x.lim === "part2/epilogue.lim")).toMatchObject({ ks: "part2/epilogue.ks", status: "new" });
    expect(report.written.sort()).toEqual(["part1/chapter2/scene2.ks", "part2/epilogue.ks"]);
    expect(ks("part1/chapter2/scene2.ks")).toContain("扉をそっと開けて中に入った。[p]");
    expect(ks("part2/epilogue.ks")).toContain('[jump storage="part1/end.ks"]');
  });

  it("書き戻せないもの（@define・@script の書き換え）は報告し、確かめで違いとして出る", async () => {
    const { report, ks } = await backport("backport-project", (f) => {
      f.replace("scene2.lim", "tf.count = 1;", "  tf.count = 2;");
      f.after("scene2.lim", "@wait 500ms", ["@define greet(who: string)", "  ユイ「やあ」", "@end"]);
    });
    expect(report.failed).toBeGreaterThan(0);
    expect(report.verified).toBe(false);
    expect(report.markdown).toContain("## 書き戻せなかった箇所");
    // 未編集の @script は元の [iscript] ブロックのまま維持される
    expect(ks("scene2.ks")).toContain("[iscript]\ntf.count = 1;\n[endscript]");
  });

  it("基準を作ったときから取り込みの変換が変わっていれば、報告で知らせる", async () => {
    const { tmp } = await backport("backport-project", () => {});
    const report = await backportTyrano({
      baseKs: join(fixture("backport-project"), "data/scenario"),
      baseLim: join(tmp, "base/lim"),
      sourceMap: join(tmp, "base/import-sourcemap.json"),
      currentLim: join(tmp, "cur"),
      source: fixture("backport-project"),
      out: join(tmp, "out-drift/scenario"),
      registry,
      // インポート時と異なる [wait] 変換ルールを渡して変換仕様のドリフトを再現
      profile: { ...profile, tags: { wait: () => ({ name: "wait", positional: ["1s"], named: [] }) } },
    });
    expect(report.markdown).toContain("取り込みの変換（エンジン・取り込み設定）が変わっている");
    expect(report.markdown).toContain("scene2.lim");
  });

  it("基準が対応表と合わなければ止める", async () => {
    const { tmp } = await backport("backport-project", () => {});
    writeFileSync(join(tmp, "base/lim/scene1.lim"), "変えた\n");
    await expect(
      backportTyrano({
        baseKs: join(fixture("backport-project"), "data/scenario"),
        baseLim: join(tmp, "base/lim"),
        sourceMap: join(tmp, "base/import-sourcemap.json"),
        currentLim: join(tmp, "cur"),
        source: fixture("backport-project"),
        out: join(tmp, "out2/scenario"),
        registry,
        profile,
      }),
    ).rejects.toThrow(/対応表を作ったときの .lim と違います/);
  });
});

describe("lim backport（作品の基準を作って書き戻す）", () => {
  // インポート処理と git 履歴からベースラインを生成（--make-base）して書き戻すテスト
  it("--make-base で基準を作り、--write は取り込み元が基準のままのファイルだけに書く", { timeout: 60_000 }, async () => {
    const tmp = mkdtempSync(join(tmpdir(), "liminalia-backport-project-"));
    temps.push(tmp);
    const tyrano = join(tmp, "tyrano");
    cpSync(fixture("backport-project"), tyrano, { recursive: true });
    const project = join(tmp, "game");
    mkdirSync(project);
    writeFileSync(join(project, "liminalia.json"), JSON.stringify({ id: "t", title: "t", entry: "scene1", plugins: [] }));
    // プロジェクト側の初期 .lim をインポートで生成（移行時点の状態）
    await importTyrano({
      source: tyrano,
      scenarioOut: join(project, "scenario"),
      dataOut: join(project, "data"),
      castOut: join(project, "cast.json"),
      reportOut: join(project, "import-report.md"),
      registry,
      profile: {},
    });
    const base = join(project, "tyrano-base");
    const made = await makeBackportBase(project, base, tyrano);
    expect(made.same).toBe(true);
    expect(existsSync(join(base, "ks/scene1.ks"))).toBe(true);
    expect(existsSync(join(base, "import-sourcemap.json"))).toBe(true);

    // .lim 側を編集したうえで、インポート元の scene2.ks にも移行後の直接編集が入った状態を再現する
    const lim = join(project, "scenario");
    writeFileSync(join(lim, "scene1.lim"), readFileSync(join(lim, "scene1.lim"), "utf8").replace("北の道を進んだ。", "北の道を歩いた。"));
    writeFileSync(join(lim, "scene2.lim"), readFileSync(join(lim, "scene2.lim"), "utf8").replace("どちらも暗い。", "どちらも明るい。"));
    writeFileSync(join(tyrano, "data/scenario/scene2.ks"), readFileSync(join(tyrano, "data/scenario/scene2.ks"), "utf8") + ";あとで足した\n");

    const r = await backportProject(project, { base, write: true });
    expect(r.report.verified).toBe(true);
    expect(r.copied).toEqual(["scene1.ks"]);
    expect(r.refused).toEqual(["scene2.ks"]);
    expect(readFileSync(join(tyrano, "data/scenario/scene1.ks"), "utf8")).toContain("北の道を歩いた。[p]");
    expect(readFileSync(join(tyrano, "data/scenario/scene2.ks"), "utf8")).not.toContain("明るい");
    expect(existsSync(join(project, ".liminalia/backport/backport-report.md"))).toBe(true);
  });
});

describe("書き戻しの道具", () => {
  it("行の差分（Myers）は、たどると元の並びと新しい並びになる", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let t = 0; t < 200; t++) {
      const a = Array.from({ length: Math.floor(rand() * 30) }, () => String(Math.floor(rand() * 6)));
      const b = Array.from({ length: Math.floor(rand() * 30) }, () => String(Math.floor(rand() * 6)));
      const ops = diffLines(a, b);
      expect(ops.flatMap((o) => (o.op === "insert" ? [] : [a[o.a]]))).toEqual(a);
      expect(ops.flatMap((o) => (o.op === "delete" ? [] : [b[o.b]]))).toEqual(b);
      for (const o of ops) if (o.op === "equal") expect(a[o.a]).toBe(b[o.b]);
    }
  });

  it("タグの引数の書き換えは、元の区切りと引用符を保つ", () => {
    expect(editTagBody('bg  time="1000"  storage="a.jpg"  ', { storage: "b.jpg", time: null, method: "crossfade" })).toBe('bg  storage="b.jpg"  method="crossfade"  ');
    expect(editTagBody("jump storage=a.ks target=*x", { target: "*y z" })).toBe('jump storage=a.ks target="*y z"');
    expect(editTagBody("cm  ", { time: "1" })).toBe('cm  time="1"  ');
  });

  it("一行の中のタグと地の文の範囲は、字句解析と同じ数に分かれる", () => {
    for (const row of ["「[ruby text=ま]町の入り口」[p]", "a\\[b[r]c[l][p]", '[glink text="a]b"  target=*x][s]', "_  字下げ[p]", "@jump storage=a.ks"]) {
      expect(scanKsLine(row).length, row).toBe(lex(row, "t.ks").commands.length);
    }
  });

  it(".lim の式を TyranoScript の式に戻す", () => {
    expect(jsExpression('game.a == "x" && temp.b > 1')).toBe("f.a == 'x' && tf.b > 1");
    expect(jsExpression("system.read.game.x")).toBe("sf.read.game.x");
    // エスケープが必要な文字列は "..." 形式にし、タグ属性値（"..."）の字句解析に合わせて \ と " をエスケープする
    expect(jsExpression('game.a = "x\\ny"')).toBe('f.a = \\"x\\\\ny"');
    // クォートや角括弧（' " ` [ ]）を含みエスケープも必要な文字列は、パーサを問わず安全な String.fromCodePoint(...) に変換する
    // （TyranoScript のタグ外側の切り出しはエスケープを解釈しないため、"..." 内の ' や ] でタグ境界が崩れるのを防ぐ）
    expect(jsExpression('game.a = "it\'s"')).toBe("f.a = String.fromCodePoint(105,116,39,115)");
    expect(jsExpression('game.a = "a\\"b"')).toBe("f.a = String.fromCodePoint(97,34,98)");
    // エスケープ不要で特殊記号のみを含む場合は '...' で囲む（タグ属性 "..." 内の文字として扱われるため境界が崩れない）
    expect(jsExpression('game.a = "x]y"')).toBe("f.a = 'x]y'");
    // オブジェクトリテラルのキーでは算出プロパティ名 [...] にする（関数呼び出しを直接キーに書けないため）。値や添字内はそのまま出力する
    expect(jsExpression('game.d = {"it\'s": 1}')).toBe("f.d = {[String.fromCodePoint(105,116,39,115)]: 1}");
    expect(jsExpression('game.d = {a: "it\'s"}')).toBe("f.d = {a: String.fromCodePoint(105,116,39,115)}");
    expect(jsExpression('game.d["it\'s"]')).toBe("f.d[String.fromCodePoint(105,116,39,115)]");
    // 出力した式を [eval exp="..."] に埋め込んで lex で再パースしても、exp 属性値や後続行が壊れないことを確認
    const emitted = jsExpression('game.a = "it\'s"');
    const { commands, diagnostics } = lex(`[eval exp="${emitted}"]\n本文`, "t.ks");
    expect(diagnostics).toEqual([]);
    expect(commands.find((c) => c.name === "eval")?.pm?.exp).toBe(emitted);
    expect(commands.find((c) => c.name === "text")?.val).toBe("本文");
    // バックポートで出力した String.fromCodePoint(...) も再インポート時に .lim の文字列リテラルへ復元できる
    expect(convertJsAssignments("f.a = String.fromCodePoint(105,116,39,115)")).toEqual(['@set game.a = "it\'s"']);
    expect(convertJsAssignments("f.d = {[String.fromCodePoint(105,116,39,115)]: 1}")).toEqual(['@set game.d = {"it\'s": 1}']);
    expect(convertJsExpression("f.d[String.fromCodePoint(105,116,39,115)]")).toBe('game.d["it\'s"]');
    // 文字列リテラル内の "String.fromCodePoint" は関数呼び出しではないためそのまま維持する
    expect(convertJsAssignments("f.a = 'String.fromCodePoint(65)'")).toEqual(['@set game.a = "String.fromCodePoint(65)"']);
    // 三項演算子の真分岐にある [...] は算出プロパティ名ではなく配列リテラルのため維持する
    expect(convertJsAssignments("f.b = f.c ? [String.fromCodePoint(88)] : f.d")).toEqual(['@set game.b = game.c ? ["X"] : game.d']);
    // 添字文字列に "=" が含まれると .lim の @set パーサで解釈できないため、自動変換せず null を返す
    expect(convertJsAssignments("f.d[String.fromCodePoint(61)] = 1")).toBeNull();
    // 数値リテラル以外の引数は静的に解決できないため、例外を投げず null を返す
    expect(convertJsExpression("String.fromCodePoint(f.x)")).toBeNull();
    expect(convertJsAssignments("f.a = String.fromCodePoint(f.x)")).toBeNull();
  });

  it("@set の引数を TyranoScript の代入文に戻す（添字の文字列・式の中の = では分けない）", () => {
    expect(jsAssignment('game.d["x=y"] = 1')).toBe("f.d['x=y']=1");
    expect(jsAssignment("game.e[game.i == 1] += 2")).toBe("f.e[f.i == 1]+=2");
    expect(jsAssignment("game.a = 1")).toBe("f.a=1");
  });
});

describe("commandKey（書き戻しの行の比べ方）", () => {
  // @layer-text の x, y, size, color は overwrite=true 併用時、デフォルト値と同値でも「その値で上書きする」意味を持つ（ParamSpec.significantIf）
  const layerText: CommandSpec = {
    name: "layer-text",
    summary: "",
    positional: ["text"],
    example: "",
    params: {
      text: { type: { kind: "string" }, doc: "文字" },
      x: { type: { kind: "number" }, default: "0", doc: "位置", significantIf: "overwrite" },
      overwrite: { type: { kind: "bool" }, default: "false", doc: "書き換え" },
    },
  };
  const reg = createRegistry(CORE_COMMANDS, [layerText]);
  const key = (rest: string) => commandKey("layer-text", parseArgs(rest, 1).args, reg);

  it("overwrite=true と一緒に書いた既定値と同じ引数は残す（無い・false の行は省く）", () => {
    expect(key("text x=0 overwrite=true").named.has("x")).toBe(true);
    expect(key("text x=0").named.has("x")).toBe(false);
    expect(key("text x=0 overwrite=false").named.has("x")).toBe(false);
    // デフォルト以外の値や overwrite=true 自体は通常どおりキーに残る
    expect(key("text x=8").named.get("x")).toBe("n:8");
    expect(key("text overwrite=true").named.get("overwrite")).toBe("b:true");
  });

  it("作品の既定値は significantIf の引数が書かれた行では書き足さない（@layer-text overwrite の x）", () => {
    const low = (text: string, params: Record<string, string> = { x: "5" }) =>
      lowerLim(text, "a", { registry: reg, speakers: [], defaults: true, commandDefaults: { "layer-text": params } }).text;
    // overwrite=true の行にデフォルトの x を補完すると「位置の維持」が「位置の上書きリセット」に変わってしまうため補完しない
    expect(low('@layer-text "a" overwrite=true')).toBe('@layer-text "a" overwrite=true');
    // overwrite 未指定または false の行には通常どおりプロジェクトのデフォルト値を補完する
    expect(low('@layer-text "a"')).toBe('@layer-text "a" x=5');
    expect(low('@layer-text "a" overwrite=false')).toBe('@layer-text "a" overwrite=false x=5');
    expect(low('@layer-text "a"', { x: "5", overwrite: "true" })).toBe('@layer-text "a" overwrite=true');
  });
});
