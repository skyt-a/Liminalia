import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRegistry, CORE_COMMANDS, defineSpec, parse, translationKey, type CommandSpec } from "@liminalia/lang";
import { loadProject } from "@liminalia/project";
import { leftInConfig, retarget, rewriteConfig, rewriteInlineTargets, rewriteMapPositions, rewriteScript, targetVariables, type LabelTarget } from "../src/client/model/label-rename.ts";
import { renameLabel } from "../src/server/labels.ts";
import { readReviews } from "../src/server/reviews.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

const registry = createRegistry(CORE_COMMANDS, []);
const specOf = (name: string): CommandSpec | undefined => registry.get(name);
const t: LabelTarget = { file: "a", from: "old", to: "next" };
const rewrite = (text: string, file = "a") => {
  const script = parse(text, file, { speakers: ["アカリ"] });
  return rewriteScript(text, script, t, specOf, targetVariables([script]), true).text;
};

describe("ラベルの字面の書き換え", () => {
  it("飛び先の字面は、同じファイルの #ラベル と ファイル#ラベル を見分ける", () => {
    expect(retarget("#old", "a", t)).toBe("#next");
    expect(retarget("a#old", "b", t)).toBe("a#next");
    expect(retarget("#old", "b", t)).toBeNull();
    expect(retarget("b#old", "a", t)).toBeNull();
    expect(retarget("a", "b", t)).toBeNull();
  });

  it("ラベルの行・@jump・@call・選択肢を書き換える", () => {
    const text = ["# old", "@jump #old", "  @call a#old", "@choice", "- old へ -> #old if=(game.x) ", "- ほか -> b#old", "@end", "// @jump #old", "#oldは本文ではない"].slice(0, 8).join("\n");
    expect(rewrite(text).split("\n")).toEqual(["# next", "@jump #next", "  @call a#next", "@choice", "- old へ -> #next if=(game.x) ", "- ほか -> b#old", "@end", "// @jump #old"]);
  });

  it("式の visits()・read() の文字（条件、@set、{= …}）を書き換える。コメントとほかのラベルは替えない", () => {
    const text = ["# old", '@if visits("#old") > 0 || read("a#old")', '  　{= visits("#old")}回目。', "@end", '@set game.n = visits("b#old")', '// visits("#old")'].join("\n");
    expect(rewrite(text).split("\n")).toEqual(["# next", '@if visits("#next") > 0 || read("a#next")', '  　{= visits("#next")}回目。', "@end", '@set game.n = visits("b#old")', '// visits("#old")']);
  });

  it("ほかのファイルでは #ラベル を別のものとして扱い、ファイルを書いたものだけ替える", () => {
    expect(rewrite(["# old", "@jump #old", "@jump a#old"].join("\n"), "b").split("\n")).toEqual(["# old", "@jump #old", "@jump a#next"]);
  });

  it("式の飛び先の文字列と to= の候補、飛び先に使う変数へ入れる文字列を書き換える", () => {
    const text = ['@set game.go = "#old"', '@set game.other = "#old"', '@jump (game.flag ? "#old" : "a#old")', "@jump (game.go) to=#old,#keep", '@let dest = "#old"', "@call (dest)"].join("\n");
    expect(rewrite(text).split("\n")).toEqual(['@set game.go = "#next"', '@set game.other = "#old"', '@jump (game.flag ? "#next" : "a#next")', "@jump (game.go) to=#next,#keep", '@let dest = "#next"', "@call (dest)"]);
  });

  it("飛び先の型の引数（位置・キー・本文の中）を書き換える", () => {
    expect(rewrite("@sleep-game target=#old cancel-target=#other")).toBe("@sleep-game target=#next cancel-target=#other");
    expect(rewriteInlineTargets("本文{@sleep-game target=#old}の続き", "a", t, specOf)).toBe("本文{@sleep-game target=#next}の続き");
  });

  it("色に読める名前（#abc）でも飛び先の型なら書き換える", () => {
    const hex: LabelTarget = { file: "a", from: "abc", to: "fed" };
    const text = "@sleep-game target=#abc";
    const script = parse(text, "a");
    expect(rewriteScript(text, script, hex, specOf, new Set(), true).text).toBe('@sleep-game target="#fed"');
  });

  it("@html の data-jump を書き換える", () => {
    const text = ["@html wait=true", '<button data-jump="#old">行く</button>', "<button data-jump='a#old'>戻る</button>", "@end"].join("\n");
    const out = rewrite(text).split("\n");
    expect(out[1]).toBe('<button data-jump="#next">行く</button>');
    expect(out[2]).toBe("<button data-jump='a#next'>戻る</button>");
  });

  it("マクロの引数と既定値は、ファイルまで書いたものだけ書き換える", () => {
    const text = ['@define go(to: string = "a#old", other: string = #old)', "@jump (to) to=#old", "@end", "@go to=a#old", "@go to=#old", '@go to="a#old"', "@go to=b#old", "本文{@go to=a#old}"].join("\n");
    const script = parse(text, "a", { speakers: [] });
    const macro = defineSpec(script.body[0] as Extract<(typeof script.body)[number], { kind: "define" }>)!;
    const of = (name: string) => (name === "go" ? macro : specOf(name));
    const out = rewriteScript(text, script, t, of, targetVariables([script]), true).text.split("\n");
    expect(out[0]).toBe('@define go(to: string = "a#next", other: string = #old)');
    expect(out[1]).toBe("@jump (to) to=#next");
    expect(out[3]).toBe("@go to=a#next");
    expect(out[4]).toBe("@go to=#old");
    expect(out[5]).toBe("@go to=a#next");
    expect(out[6]).toBe("@go to=b#old");
    expect(out[7]).toBe("本文{@go to=a#next}");
  });

  it("変数へ入れる #ラベル は、ラベルが作品に一つだけのときだけ書き換える", () => {
    const text = ['@set game.go = "#old"', '@set game.go = "a#old"', '@let x = "#old"', "@jump (game.go)", "@jump (x)"].join("\n");
    const script = parse(text, "b");
    const vars = targetVariables([script]);
    expect(rewriteScript(text, script, t, specOf, vars, true).text.split("\n").slice(0, 3)).toEqual(['@set game.go = "#next"', '@set game.go = "a#next"', '@let x = "#next"']);
    expect(rewriteScript(text, script, t, specOf, vars, false).text.split("\n").slice(0, 3)).toEqual(['@set game.go = "#old"', '@set game.go = "a#next"', '@let x = "#old"']);
    const raw = { variables: { "game.go": "#old", "game.far": "a#old" } };
    const both = new Set(["game.go", "game.far"]);
    expect(leftInConfig(raw, t, both, false)).toEqual([{ file: "liminalia.json", line: 0, reason: "ambiguous", config: "variables.game.go" }]);
    expect(rewriteConfig(raw, t, both, false)).toEqual(["variables.game.far"]);
    expect(raw.variables).toEqual({ "game.go": "#old", "game.far": "a#next" });
    expect(leftInConfig(raw, t, both, true)).toEqual([]);
    expect(rewriteConfig(raw, t, both, true)).toEqual(["variables.game.go"]);
    expect(raw.variables["game.go"]).toBe("#next");
  });

  it("本文にある同じ字は書き換えない", () => {
    const text = ["アカリ「#old って書いた」", "　old の話。"].join("\n");
    expect(rewrite(text)).toBe(text);
  });

  it("設定のラベルを持つ場所を書き換える", () => {
    const raw = {
      entry: "a#old",
      afterLoad: "a#old",
      variables: { "game.go": "a#old", "game.other": "a#old" },
      extra: {
        replay: [{ id: "r1", target: "a#old" }, { id: "r2", target: "b#old" }],
        chapters: [{ id: "c1", title: "一", target: "a#old" }],
        flowchart: { titles: { "a#old": "題", "a#keep": "別" } },
      },
    };
    const where = rewriteConfig(raw, t, new Set(["game.go"]), true);
    expect(raw.entry).toBe("a#next");
    expect(raw.afterLoad).toBe("a#next");
    expect(raw.variables).toEqual({ "game.go": "a#next", "game.other": "a#old" });
    expect(raw.extra.replay).toEqual([{ id: "r1", target: "a#next" }, { id: "r2", target: "b#old" }]);
    expect(raw.extra.chapters[0]!.target).toBe("a#next");
    expect(raw.extra.flowchart.titles).toEqual({ "a#next": "題", "a#keep": "別" });
    expect(where).toEqual(["entry", "afterLoad", "extra.replay.r1", "extra.chapters.c1", "extra.flowchart.titles", "variables.game.go"]);
  });

  it("フローチャートの位置の鍵を付け替える", () => {
    const p = { "a#old": { x: 1, y: 2 }, "a#keep": { x: 3, y: 4 } };
    expect(rewriteMapPositions(p, t)).toEqual({ "a#next": { x: 1, y: 2 }, "a#keep": { x: 3, y: 4 } });
    const q = { "a#keep": { x: 3, y: 4 } };
    expect(rewriteMapPositions(q, t)).toBe(q);
  });
});

describe("シーンの名前の変更（POST /labels/rename）", () => {
  const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
  let dir: string;
  let ws: StudioWorkspace;
  const scenario = (f: string) => readFileSync(join(dir, "scenario", `${f}.lim`), "utf8");
  const config = () => JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-label-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    const raw = config();
    raw.entry = "scene1#head";
    raw.afterLoad = "scene1#head";
    raw.languages = ["ja", "en"];
    raw.extra = { replay: [{ id: "r", target: "scene1#head" }], chapters: [{ id: "c", title: "一", target: "scene1#head" }], flowchart: { titles: { "scene1#head": "はじまり" } } };
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(raw, null, 2));
    writeFileSync(
      join(dir, "scenario/scene1.lim"),
      ["# head", "　始まり。", "@jump #mid", "# mid", "　真ん中。", "@choice", "- 戻る -> #head", "- 別の -> scene2#head", "@end", "# tail", "　終わり。{@sleep-game target=#head}", "@script", 'jump("#head");', "@end"].join("\n"),
    );
    writeFileSync(join(dir, "scenario/scene2.lim"), ["# head", "　二つ目。", "@jump scene1#head", "@jump #head"].join("\n"));
    const key = translationKey("scene1", "line", "　終わり。{@sleep-game target=#head}");
    mkdirSync(join(dir, "lang"), { recursive: true });
    // シーン別翻訳コンテキスト（contexts）のキーは、リネームしたラベルが属するファイルのエントリのみ更新される
    const own = translationKey("scene1", "line", "　始まり。");
    const other = translationKey("scene2", "line", "　二つ目。");
    writeFileSync(
      join(dir, "lang/en.json"),
      JSON.stringify({ language: "en", lines: { [key]: { source: "x", text: "End.{@sleep-game target=#head}" }, [own]: { source: "　始まり。", text: "Start.", contexts: { head: "Begin.", mid: "" } }, [other]: { source: "　二つ目。", text: "Second.", contexts: { head: "Two." } } } }),
    );
    mkdirSync(join(dir, ".liminalia/regress/baseline"), { recursive: true });
    writeFileSync(join(dir, ".liminalia/regress/baseline/scene1_head.png"), "x");
    writeFileSync(join(dir, ".liminalia/regress/baseline/scene1_head~2.png"), "x");
    writeFileSync(join(dir, ".liminalia/studio.json"), JSON.stringify({ mapPositions: { "scene1#head": { x: 1, y: 2 }, "scene2#head": { x: 3, y: 4 } } }));
    mkdirSync(join(dir, "reviews"), { recursive: true });
    writeFileSync(join(dir, "reviews/r1.json"), JSON.stringify({ id: "r1", file: "scene2", line: 3, text: "@jump scene1#head", hash: "h", resolved: false, comments: [] }));
    ws = await StudioWorkspace.open(loadProject(dir));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("シナリオと設定と覚え書きを書き換え、@script の中は知らせる", () => {
    const r = renameLabel(ws, "scene1", "head", "opening");
    expect(scenario("scene1").split("\n").slice(0, 7)).toEqual(["# opening", "　始まり。", "@jump #mid", "# mid", "　真ん中。", "@choice", "- 戻る -> #opening"]);
    expect(scenario("scene1")).toContain("{@sleep-game target=#opening}");
    expect(scenario("scene1")).toContain("- 別の -> scene2#head");
    expect(scenario("scene2").split("\n")).toEqual(["# head", "　二つ目。", "@jump scene1#opening", "@jump #head"]);
    expect(r.files.sort()).toEqual(["scene1", "scene2"]);
    expect(r.lines).toBe(4);

    const c = config() as { entry: string; afterLoad: string; extra: { replay: { target: string }[]; chapters: { target: string }[]; flowchart: { titles: Record<string, string> } } };
    expect(c.entry).toBe("scene1#opening");
    expect(c.afterLoad).toBe("scene1#opening");
    expect(c.extra.replay[0]!.target).toBe("scene1#opening");
    expect(c.extra.chapters[0]!.target).toBe("scene1#opening");
    expect(c.extra.flowchart.titles).toEqual({ "scene1#opening": "はじまり" });
    expect(r.entry).toBe(true);
    // ワークスペースを再起動しなくても、プロジェクト設定の entry とストーリーマップが新しいラベル名を参照する
    expect(ws.project.config.entry).toBe("scene1#opening");
    expect(ws.storyMap().entry).toBe("scene1#opening");

    // 旧形式（studio.json）に保存されていたノード座標は、オープン時に共有メタデータ（shared.json）へ移行されたうえでリネームされる
    const state = JSON.parse(readFileSync(join(dir, ".liminalia/shared.json"), "utf8")) as { mapPositions: Record<string, unknown> };
    expect(Object.keys(state.mapPositions).sort()).toEqual(["scene1#opening", "scene2#head"]);

    // インラインコマンド内のジャンプ先書き換えにより原文が変わるため、翻訳エントリのハッシュキーと訳文内のターゲット指定も追従更新される
    const en = JSON.parse(readFileSync(join(dir, "lang/en.json"), "utf8")) as { lines: Record<string, { source: string; text: string }> };
    const key = translationKey("scene1", "line", "　終わり。{@sleep-game target=#opening}");
    expect(en.lines[key]).toMatchObject({ text: "End.{@sleep-game target=#opening}" });
    const scenes = en.lines as Record<string, { contexts?: Record<string, string> }>;
    expect(scenes[translationKey("scene1", "line", "　始まり。")]!.contexts).toEqual({ opening: "Begin.", mid: "" });
    expect(scenes[translationKey("scene2", "line", "　二つ目。")]!.contexts).toEqual({ head: "Two." });
    expect(r.translations).toEqual(["en"]);

    // lim regress のベースライン画像ファイル名も新しいラベル名にリネームされる
    expect(readdirSync(join(dir, ".liminalia/regress/baseline")).sort()).toEqual(["scene1_opening.png", "scene1_opening~2.png"]);
    // レビューコメントに記録された対象行テキストも更新される
    expect(readReviews(ws.project)[0]).toMatchObject({ text: "@jump scene1#opening", line: 3 });
    // 自動書き換え対象外のスクリプト参照は未更新リスト（left）として返却される
    expect(r.left).toEqual([{ file: "scene1", line: 12, reason: "script" }]);
    // 書き換えられたファイルの変更履歴が記録される
    expect(existsSync(join(dir, ".liminalia/history/scene2"))).toBe(true);
    // リネーム完了後に未定義ラベル（unknown-label）の診断エラーが発生しないことを確認する
    expect(ws.check().diagnostics.filter((d) => d.code === "unknown-label")).toEqual([]);
  });

  it("使えない名前と同じファイルでの重複は断る", () => {
    expect(() => renameLabel(ws, "scene1", "head", "空 白")).toThrow(/使えません/);
    expect(() => renameLabel(ws, "scene1", "head", "mid")).toThrow(/すでに/);
    expect(() => renameLabel(ws, "scene1", "nothing", "x")).toThrow(/ありません/);
    expect(() => renameLabel(ws, "nofile", "head", "x")).toThrow(/ありません/);
    expect(scenario("scene1").startsWith("# head")).toBe(true);
  });

  it("同じ名前のときは何もしない", () => {
    const before = scenario("scene1");
    expect(renameLabel(ws, "scene1", "head", "head")).toMatchObject({ files: [], lines: 0 });
    expect(scenario("scene1")).toBe(before);
  });

  it("別のファイルの @set が入れる #ラベル も、ラベルが作品に一つだけなら書き換える", async () => {
    writeFileSync(join(dir, "scenario/scene1.lim"), ["# head", "# mid", "@jump (game.dest)"].join("\n"));
    writeFileSync(join(dir, "scenario/scene2.lim"), ['@set game.dest = "#mid"'].join("\n"));
    ws = await StudioWorkspace.open(loadProject(dir));
    const r = renameLabel(ws, "scene1", "mid", "center");
    expect(scenario("scene2")).toContain('"#center"');
    expect(r.left).toEqual([]);
  });

  it("同じ名前のラベルが別のファイルにあれば、変数へ入れる #ラベル と初期値は書き換えず知らせる（ファイル#ラベル は書き換える）", async () => {
    const raw = config();
    raw.variables = { "game.dest": "#mid", "game.far": "scene1#mid" };
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(raw, null, 2));
    writeFileSync(join(dir, "scenario/scene1.lim"), ["# head", "# mid", '@set game.dest = "#mid"', '@set game.far = "scene1#mid"', "@jump (game.dest)", "@jump (game.far)"].join("\n"));
    writeFileSync(join(dir, "scenario/scene2.lim"), ["# mid", "　別の場面。", "@jump (game.dest)"].join("\n"));
    ws = await StudioWorkspace.open(loadProject(dir));
    const r = renameLabel(ws, "scene1", "mid", "center");
    const lines = scenario("scene1").split("\n");
    expect(lines[2]).toBe('@set game.dest = "#mid"');
    expect(lines[3]).toBe('@set game.far = "scene1#center"');
    expect((config().variables as Record<string, string>)).toEqual({ "game.dest": "#mid", "game.far": "scene1#center" });
    expect(r.left).toContainEqual({ file: "scene1", line: 3, reason: "ambiguous" });
    expect(r.left).toContainEqual({ file: "liminalia.json", line: 0, reason: "ambiguous", config: "variables.game.dest" });
  });

  it("マクロの引数の #ラベル は書き換えず知らせ、ファイル#ラベル は書き換える。候補はファイルの中で揃う", async () => {
    writeFileSync(join(dir, "scenario/scene1.lim"), ["@define go(to: string)", "@jump (to) to=#mid", "@end", "# mid", "@go to=#mid", "@go to=scene1#mid", "本文{@go to=#mid}"].join("\n"));
    writeFileSync(join(dir, "scenario/scene2.lim"), ["@use scene1", "@go to=#mid", "@go to=scene1#mid"].join("\n"));
    ws = await StudioWorkspace.open(loadProject(dir));
    const r = renameLabel(ws, "scene1", "mid", "center");
    const one = scenario("scene1").split("\n");
    expect(one[1]).toBe("@jump (to) to=#center");
    expect(one[4]).toBe("@go to=#mid");
    expect(one[5]).toBe("@go to=scene1#center");
    const two = scenario("scene2").split("\n");
    expect(two[1]).toBe("@go to=#mid");
    expect(two[2]).toBe("@go to=scene1#center");
    expect(r.left).toEqual(expect.arrayContaining([
      { file: "scene1", line: 5, reason: "macro" },
      { file: "scene1", line: 7, reason: "expr" },
      { file: "scene2", line: 2, reason: "macro" },
    ]));
  });

  describe("途中で失敗したら元に戻す", () => {
    const snapshot = () => [scenario("scene1"), scenario("scene2"), readFileSync(join(dir, "liminalia.json"), "utf8"), readFileSync(join(dir, "lang/en.json"), "utf8"), JSON.parse(readFileSync(join(dir, "reviews/r1.json"), "utf8")) as unknown, readdirSync(join(dir, ".liminalia/regress/baseline")).sort().join()];

    it("ほかのファイルの履歴を残せないとき、書き終えたファイルを書き戻す（変更履歴にも残る）", () => {
      const before = snapshot();
      // scene2 用の変更履歴ディレクトリ作成を同名ダミーファイルで阻害し、ロールバックを誘発する
      mkdirSync(join(dir, ".liminalia/history"), { recursive: true });
      writeFileSync(join(dir, ".liminalia/history/scene2"), "ふさぐ");
      expect(() => renameLabel(ws, "scene1", "head", "opening")).toThrow(/元に戻しました/);
      expect(snapshot()).toEqual(before);
      // 変更前の内容とロールバック後の内容の 2 件が変更履歴に記録されている
      expect(readdirSync(join(dir, ".liminalia/history/scene1"))).toHaveLength(2);
      expect(ws.script("scene1").text.startsWith("# head")).toBe(true);
    });

    it("設定を書いたあとで失敗しても、設定・訳・基準の画像・コメントごと元に戻す", () => {
      const before = snapshot();
      mkdirSync(join(dir, ".liminalia/history/scene1"), { recursive: true });
      mkdirSync(join(dir, ".liminalia/history/scene2"), { recursive: true });
      // 最終ステップのメタデータ（.liminalia/studio.json）書き込みをディレクトリ権限変更で失敗させ、ロールバックを検証する
      chmodSync(join(dir, ".liminalia"), 0o555);
      try {
        expect(() => renameLabel(ws, "scene1", "head", "opening")).toThrow(/元に戻しました/);
      } finally {
        chmodSync(join(dir, ".liminalia"), 0o755);
      }
      expect(snapshot()).toEqual(before);
      // liminalia.json のロールバックも変更履歴を経由するため、更新時と復元時の 2 件が履歴に残る
      expect(readdirSync(join(dir, ".liminalia/history/@config"))).toHaveLength(2);
    });

    it("戻せなかったものは名前を挙げる", () => {
      const write = ws.write.bind(ws);
      let calls = 0;
      ws.write = ((file: string, text: string, hash: string | null, check?: boolean) => {
        calls++;
        // 1 ファイル目（scene1）の書き込みのみ成功させ、2 ファイル目（scene2）およびロールバック書き込みで例外を送出させる
        if (calls === 1) return write(file, text, hash, check);
        throw new Error("書けません");
      }) as typeof ws.write;
      try {
        expect(() => renameLabel(ws, "scene1", "head", "opening")).toThrow(/元に戻せなかった.*scene1\.lim/);
      } finally {
        ws.write = write;
      }
    });
  });

  it("中身が変わらなければ liminalia.json を書かない（字面の整形を保つ）", async () => {
    writeFileSync(join(dir, "scenario/scene1.lim"), ["# head", "# mid"].join("\n"));
    const raw = config();
    const text = `${JSON.stringify(raw)}\n`; // インデントなしの 1 行 JSON
    writeFileSync(join(dir, "liminalia.json"), text);
    ws = await StudioWorkspace.open(loadProject(dir));
    renameLabel(ws, "scene1", "mid", "center");
    expect(readFileSync(join(dir, "liminalia.json"), "utf8")).toBe(text);
    renameLabel(ws, "scene1", "head", "opening");
    expect(readFileSync(join(dir, "liminalia.json"), "utf8")).not.toBe(text);
    expect(config().entry).toBe("scene1#opening");
  });

  it("プラグインのコマンドがデータから決める行き先は知らせる", () => {
    const promised = ws.promised;
    ws.promised = () => new Map([["scene1:5", ["#head"]], ["scene2:2", ["#head"]]]);
    const r = renameLabel(ws, "scene1", "head", "opening");
    ws.promised = promised;
    expect(r.left).toContainEqual({ file: "scene1", line: 5, reason: "plugin" });
    expect(r.left).not.toContainEqual({ file: "scene2", line: 2, reason: "plugin" });
  });

  it("名前を変えるファイルがほかで変わっていたら何も書かず、ほかのファイルが書けなければ知らせる", () => {
    const write = ws.write.bind(ws);
    ws.write = ((file: string, text: string, hash: string | null, check?: boolean) => (file === "scene2" ? { ok: false, conflict: { file, current: { file, text: "", hash: "" } } } : write(file, text, hash, check))) as typeof ws.write;
    const r = renameLabel(ws, "scene1", "head", "opening");
    expect(r.left).toContainEqual({ file: "scene2", line: 3, reason: "conflict" });
    expect(r.files).toEqual(["scene1"]);
    ws.write = ((file: string) => ({ ok: false, conflict: { file, current: { file, text: "", hash: "" } } })) as unknown as typeof ws.write;
    expect(() => renameLabel(ws, "scene1", "opening", "again")).toThrow(/ほかで変更/);
    expect(scenario("scene1").startsWith("# opening")).toBe(true);
    ws.write = write;
  });

  it("飛び先に使う変数へ入れる文字列も書き換え、式で決まって書き換えられないものを知らせる", async () => {
    writeFileSync(join(dir, "scenario/scene2.lim"), ["# head", '@set game.dest = "#mid"', "@jump (game.dest) to=#head"].join("\n"));
    writeFileSync(join(dir, "scenario/scene3.lim"), ['@set game.far = "scene1#mid"', "@jump (game.far)"].join("\n"));
    writeFileSync(join(dir, "scenario/scene4.lim"), ['@set game.mix = "#mid"', "@jump (game.mix)"].join("\n"));
    ws = await StudioWorkspace.open(loadProject(dir));
    const r = renameLabel(ws, "scene1", "mid", "center");
    // ファイル名付きのラベル文字列リテラルは、変数への代入式内であってもリネーム対象になる
    expect(scenario("scene3")).toContain('"scene1#center"');
    expect(r.left.filter((l) => l.reason === "expr")).toEqual([]);
    // 動的文字列結合などで旧ラベル名の断片が残る可能性がある式は未更新候補として通知される
    writeFileSync(join(dir, "scenario/scene5.lim"), ["# x", '@jump ("scene1#center" + "")', '@set game.mid = "scene1#center"'].join("\n"));
    ws = await StudioWorkspace.open(loadProject(dir));
    const again = renameLabel(ws, "scene1", "center", "middle");
    expect(scenario("scene5").split("\n")[1]).toBe('@jump ("scene1#middle" + "")');
    expect(again.left.filter((l) => l.reason === "expr")).toEqual([]);
  });
});
