import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/** lim import-ink / import-yarn / import-renpy / import-twine を実プロセスで実行し、変換結果を lim check で検証する。 */

const LIM = resolve(import.meta.dirname, "../bin/lim.mjs");
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const FIXTURES = resolve(import.meta.dirname, "../../story-import/test/fixtures");

/** lim check --json の診断結果を取得する（変換シナリオが参照するアセット自体は未配置のため missing-asset のみ許容される）。 */
function checkDiagnostics(dir: string): string[] {
  const r = lim(["check", dir, "--json"]);
  return (JSON.parse(r.out) as { diagnostics: { file: string; line: number; code: string; message: string }[] }).diagnostics.map((d) => `${d.file}:${d.line} ${d.code} ${d.message}`);
}

function lim(args: string[]) {
  const r = spawnSync(process.execPath, [LIM, ...args], { encoding: "utf8", timeout: 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const work = mkdtempSync(join(tmpdir(), "liminalia-import-story-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("lim import-ink / import-yarn / import-renpy / import-twine", { timeout: 60_000 }, () => {
  it("Ink を取り込み、lim check で出るのは無い素材だけ", () => {
    const dir = join(work, "ink");
    cpSync(TEMPLATE, dir, { recursive: true });
    const r = lim(["import-ink", dir, join(FIXTURES, "lighthouse.ink")]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toContain("書き出したファイル: lighthouse.lim");
    expect(existsSync(join(dir, "scenario/lighthouse.lim"))).toBe(true);
    expect(existsSync(join(dir, "ink-import-report.md"))).toBe(true);
    expect(checkDiagnostics(dir)).toEqual([
      "lighthouse:3 missing-asset 素材 backgrounds/shore_evening.png がありません",
      "lighthouse:8 missing-asset 素材 bgm/waves.ogg がありません",
      "lighthouse:9 missing-asset 素材 voice/keeper/001.ogg がありません",
    ]);
    const trace = lim(["trace", dir, "lighthouse", "--choose", "1"]);
    expect(trace.out).toContain("灯台守「はじめまして。」");
  });

  it("Yarn Spinner のフォルダを取り込み、lim check で出るのは無い素材だけ（対応表に無いコマンドがあれば 1 で終わる）", () => {
    const dir = join(work, "yarn");
    cpSync(TEMPLATE, dir, { recursive: true });
    const r = lim(["import-yarn", dir, FIXTURES, "--end", "stop"]);
    expect(r.code, r.out + r.err).toBe(1);
    expect(r.out).toContain("| generic | 1 |");
    expect(readFileSync(join(dir, "scenario/ending.lim"), "utf8")).toContain("@stop");
    // 背景付きの market から遷移する ending の冒頭に背景指定がない場合は info 診断（scene-start-no-bg）が出る
    expect(checkDiagnostics(dir)).toEqual(["ending:3 scene-start-no-bg シーン Ending の初めに背景を決めるコマンドがありません（ほかのファイル market から飛んできます）。前のファイルの画面のまま始まり、途中から再生したときと画面が変わります", "market:4 missing-asset 素材 backgrounds/market.png がありません"]);
  });

  it("Ren'Py を取り込み、lim check で出るのは無い素材だけ", () => {
    const dir = join(work, "renpy");
    cpSync(TEMPLATE, dir, { recursive: true });
    const r = lim(["import-renpy", dir, join(FIXTURES, "cafe.rpy")]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toContain("書き出したファイル: cafe.lim");
    expect(existsSync(join(dir, "renpy-import-report.md"))).toBe(true);
    expect(checkDiagnostics(dir).every((d) => d.includes("missing-asset")), checkDiagnostics(dir).join("\n")).toBe(true);
    const trace = lim(["trace", dir, "cafe", "--choose", "3"]);
    expect(trace.out).toContain("エイル「何にする？」");
  });

  it("Ren'Py の game/ を取り込み、使う画像と音を写して名前の対応表を作り、tl/ の translate を lang/<言語>.json にする", () => {
    const dir = join(work, "renpy-game");
    cpSync(TEMPLATE, dir, { recursive: true });
    const r = lim(["import-renpy", dir, join(FIXTURES, "renpy-game/game")]);
    expect(r.code, r.out + r.err).toBe(0);
    // tl/ 配下の翻訳専用ファイルはシナリオファイルとして出力しない
    expect(r.out).toContain("書き出したファイル: script.lim");
    expect(r.out).toContain("素材 4 件をコピーしました");
    const lim0 = readFileSync(join(dir, "scenario/script.lim"), "utf8");
    // Ren'Py の自動命名画像は実ファイル名に解決し、クォートなしの音声識別子（audio.*）は game/audio 配下のファイルに解決する
    expect(lim0).toContain('@bg "bg room.png" time=1s');
    expect(lim0).toContain('@bgm "main theme.ogg" time=1s');
    expect(lim0).toContain("@se bell.ogg");
    for (const f of ["backgrounds/bg room.png", "characters/eileen happy.png", "bgm/main theme.ogg", "se/bell.ogg"]) expect(existsSync(join(dir, "assets", f)), f).toBe(true);
    // シナリオから参照されていない画像ファイルはコピーしない
    expect(existsSync(join(dir, "assets/backgrounds/unused picture.png"))).toBe(false);
    const report = readFileSync(join(dir, "renpy-import-report.md"), "utf8");
    expect(report).toContain("| eileen happy | characters/eileen happy.png |");
    expect(report).toContain("english → lang/en.json");
    // 翻訳の取り込み: 台詞・地の文・選択肢・話者名に加え、選択肢前の問いかけ行の {noclick} も維持する
    const en = JSON.parse(readFileSync(join(dir, "lang/en.json"), "utf8")) as { speakers?: Record<string, string>; lines: Record<string, { source: string; text: string }> };
    const texts = Object.fromEntries(Object.values(en.lines).map((l) => [l.source, l.text]));
    expect(texts["部屋は静かだった。"]).toBe("The room was quiet.");
    expect(texts["「おはよう。」"]).toBe('"Good morning."');
    expect(texts["「どうする？」{noclick}"]).toBe('"What should we do?"{noclick}');
    expect(texts["出かける"]).toBe("Go out");
    expect(en.speakers?.["エイル"]).toBe("Eil");
    expect((JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { languages?: string[] }).languages).toEqual(["ja", "en"]);
    expect(checkDiagnostics(dir).filter((d) => !d.includes("untranslated")), checkDiagnostics(dir).join("\n")).toEqual([]);
  });

  it("Ren'Py の訳は、UTF-8 で読めない台本があれば化けた原文で書かずに、取り込まなかった理由を報告に出す（lim i18n と同じ）", () => {
    const dir = join(work, "renpy-game-sjis");
    cpSync(TEMPLATE, dir, { recursive: true });
    writeFileSync(join(dir, "scenario/old.lim"), Buffer.concat([Buffer.from("# old\n"), Buffer.from([0x82, 0xa0]), Buffer.from("\n@stop\n")]));
    const r = lim(["import-renpy", dir, join(FIXTURES, "renpy-game/game")]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(readFileSync(join(dir, "renpy-import-report.md"), "utf8")).toContain("english: UTF-8 で読めないシナリオファイルがあるので、訳を取り込みませんでした（old.lim）");
    expect(existsSync(join(dir, "lang/en.json"))).toBe(false);
  });

  it("Ren'Py の --no-assets は素材を写さず、使う名前だけを報告に出す", () => {
    const dir = join(work, "renpy-no-assets");
    cpSync(TEMPLATE, dir, { recursive: true });
    const r = lim(["import-renpy", dir, join(FIXTURES, "renpy-game/game"), "--no-assets"]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(existsSync(join(dir, "assets/characters/eileen happy.png"))).toBe(false);
    expect(readFileSync(join(dir, "renpy-import-report.md"), "utf8")).toContain("eileen happy → characters/eileen happy.png");
  });

  it("Twine（Twee 3）を取り込み、lim check のエラーも警告も無い", () => {
    const dir = join(work, "twine");
    cpSync(TEMPLATE, dir, { recursive: true });
    const r = lim(["import-twine", dir, join(FIXTURES, "station.twee")]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(existsSync(join(dir, "scenario/station.lim"))).toBe(true);
    expect(checkDiagnostics(dir)).toEqual([]);
  });

  it("引数の誤りは使い方を示して止まる", () => {
    const dir = join(work, "bad");
    cpSync(TEMPLATE, dir, { recursive: true });
    expect(lim(["import-ink", dir]).err).toContain("取り込む .ink のファイルを指定してください");
    expect(lim(["import-yarn", dir, FIXTURES, "--end", "later"]).err).toContain("--end には");
  });
});

describe("lim new --from-renpy", { timeout: 60_000 }, () => {
  it("Ren'Py の作品から、題名と画面の大きさと原文の言語を読んで作り、シナリオ、素材、訳を取り込み、「はじめから」を label start にする", () => {
    const game = join(work, "renpy-source");
    cpSync(join(FIXTURES, "renpy-game"), game, { recursive: true });
    writeFileSync(join(game, "game/options.rpy"), 'init python:\n    config.name = "Morning Room"\n    config.screen_width = 1024\n    config.screen_height = 768\n');
    writeFileSync(join(game, "game/prologue.rpy"), 'label prologue:\n    "前の話。"\n    return\n');
    const dir = join(work, "from-renpy");
    // プロジェクトルートではなく game/ サブディレクトリを指定しても新規プロジェクトを生成できる
    const r = lim(["new", dir, "--from-renpy", join(game, "game")]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toContain("「はじめから」: script");
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { title: string; entry: string; screen: { width: number; height: number }; languages: string[] };
    expect(config.title).toBe("Morning Room");
    expect(config.entry).toBe("script");
    expect(config.screen).toEqual({ width: 1024, height: 768 });
    expect(config.languages).toEqual(["ja", "en"]);
    // テンプレートの空の start.lim は削除する（Ren'Py のラベルは全ファイル共通名前空間のため # start が重複するのを防ぐ）
    expect(existsSync(join(dir, "scenario/start.lim"))).toBe(false);
    expect(existsSync(join(dir, "scenario/prologue.lim"))).toBe(true);
    expect(existsSync(join(dir, "assets/backgrounds/bg room.png"))).toBe(true);
    expect(existsSync(join(dir, "lang/en.json"))).toBe(true);
    expect(readFileSync(join(dir, "renpy-import-report.md"), "utf8")).toContain("## 新しいプロジェクト");
    expect(checkDiagnostics(dir).filter((d) => !d.includes("untranslated"))).toEqual([]);
  });

  it("label start がファイルの最初のラベルでなければ、「はじめから」をそのラベルにする。かなの無い作品は英語の作品にする", () => {
    const game = join(work, "renpy-english");
    cpSync(join(FIXTURES, "renpy-game"), game, { recursive: true });
    rmSync(join(game, "game/tl"), { recursive: true });
    writeFileSync(join(game, "game/script.rpy"), 'define e = Character("Eileen")\n\nlabel intro:\n    e "Hello."\n    return\n\nlabel start:\n    e "Good morning."\n    return\n');
    const dir = join(work, "from-renpy-english");
    const r = lim(["new", dir, "--from-renpy", game, "--ci"]);
    expect(r.code, r.out + r.err).toBe(0);
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { title: string; entry: string; languages: string[] };
    expect(config.entry).toBe("script#start");
    expect(config.title).toBe("renpy-english");
    expect(config.languages).toEqual(["en"]);
    expect(checkDiagnostics(dir)).toEqual([]);
    // --ci で生成される通し実行テストはエントリの label start から実行される（未参照の label intro は通らない）
    const t = lim(["test", dir]);
    expect(t.code, t.out + t.err).toBe(0);
    expect(t.out).toContain("（1 ページ）");
  });

  it("Ren'Py の作品でなければ止まり、--from-tyrano と一緒には使えない", () => {
    expect(lim(["new", join(work, "not-renpy"), "--from-renpy", TEMPLATE]).err).toContain("Ren'Py のプロジェクトフォルダではありません");
    expect(existsSync(join(work, "not-renpy"))).toBe(false);
    expect(lim(["new", join(work, "both"), "--from-renpy", FIXTURES, "--from-tyrano", FIXTURES]).err).toContain("一つだけ指定します");
  });
});

describe("lim new --from-ink / --from-yarn / --from-twine", { timeout: 60_000 }, () => {
  it("Ink はフォルダを選ぶと INCLUDE されていない始まりのファイルから作り、「はじめから」をそのファイルにする", () => {
    const src = join(work, "ink-source");
    cpSync(join(FIXTURES, "lighthouse.ink"), join(src, "lighthouse.ink"));
    cpSync(join(FIXTURES, "parts"), join(src, "parts"), { recursive: true });
    const dir = join(work, "from-ink");
    const r = lim(["new", dir, "--from-ink", src]);
    expect(r.out + r.err).toContain("「はじめから」: lighthouse");
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { title: string; entry: string; languages: string[] };
    expect(config).toMatchObject({ title: "ink-source", entry: "lighthouse" });
    expect(existsSync(join(dir, "scenario/start.lim"))).toBe(false);
    expect(readFileSync(join(dir, "ink-import-report.md"), "utf8")).toContain("## 新しいプロジェクト");
  });

  it("Yarn Spinner は Start のノードのあるファイルを「はじめから」にする", () => {
    const src = join(work, "yarn-source");
    cpSync(join(FIXTURES, "ending.yarn"), join(src, "a-ending.yarn"));
    cpSync(join(FIXTURES, "market.yarn"), join(src, "b-market.yarn"));
    const dir = join(work, "from-yarn");
    const r = lim(["new", dir, "--from-yarn", src]);
    expect(r.out + r.err).toContain("「はじめから」: b-market");
    expect(JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8"))).toMatchObject({ title: "yarn-source", entry: "b-market" });
  });

  it("Twine は StoryTitle を題名にし、ファイルを「はじめから」にする。lim check のエラーも警告も無い", () => {
    const dir = join(work, "from-twine");
    const r = lim(["new", dir, "--from-twine", join(FIXTURES, "forest.twee")]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8"))).toMatchObject({ title: "森の小道", entry: "forest" });
    expect(checkDiagnostics(dir)).toEqual([]);
  });

  it("その形式のファイルが無ければ止まる", () => {
    expect(lim(["new", join(work, "no-ink"), "--from-ink", TEMPLATE]).err).toContain("Ink のファイル（.ink）がありません");
    expect(existsSync(join(work, "no-ink"))).toBe(false);
  });
});
