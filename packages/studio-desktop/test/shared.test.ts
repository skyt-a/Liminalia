import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectArg } from "../src/shared/argv.ts";
import { fitScreen, restoreBounds } from "../src/shared/bounds.ts";
import { classifyError } from "../src/shared/engine-protocol.ts";
import { inspectFolder, jsonErrorLine, storyProject } from "../src/shared/folder.ts";
import { engineProblem, folderProblem } from "../src/shared/messages.ts";
import { folderNameFromTitle, projectId, projectIdOf, uniqueFolderName, validProjectId } from "../src/shared/names.ts";
import { projectGamePort, projectPort } from "../src/shared/port.ts";
import { projectSourceLanguage, spellcheckDictionary } from "../src/shared/spellcheck.ts";
import { displayPath, formatOpenedAt, parseRecent, removeRecent, samePath, serializeRecent, touchRecent, type RecentProject } from "../src/shared/recent.ts";

/** デスクトップ版 Studio の Electron 非依存モジュール（プロジェクトフォルダ判定、最近開いた一覧、命名、CLI 引数、ウィンドウ座標、文言）のテスト。 */

let work: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "liminalia-studio-desktop-"));
});
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

function project(dir: string, config: string | object): string {
  mkdirSync(join(dir, "scenario"), { recursive: true });
  writeFileSync(join(dir, "liminalia.json"), typeof config === "string" ? config : JSON.stringify(config));
  return dir;
}

describe("作品のフォルダの判定", () => {
  it("liminalia.json のあるフォルダは作品", () => {
    const root = project(join(work, "a"), { id: "a", title: "星の話", entry: "start", screen: { width: 1920, height: 1080 } });
    expect(inspectFolder(root)).toEqual({ kind: "project", root, title: "星の話", id: "a", screen: { width: 1920, height: 1080 } });
    // liminalia.json 自体を指定してもプロジェクトとして認識し、解像度省略時は 1280×720 を既定とする
    expect(inspectFolder(join(root, "liminalia.json"))).toMatchObject({ kind: "project", root });
    const plain = project(join(work, "a2"), { id: "a2", title: "無題", entry: "start" });
    expect(inspectFolder(plain)).toMatchObject({ screen: { width: 1280, height: 720 } });
  });

  it("作品の中のフォルダを選ぶと、作品のフォルダを教える", () => {
    const root = project(join(work, "b"), { id: "b", title: "夜の話", entry: "start" });
    mkdirSync(join(root, "assets/backgrounds"), { recursive: true });
    expect(inspectFolder(join(root, "scenario"))).toEqual({ kind: "inside", picked: join(root, "scenario"), root, title: "夜の話" });
    expect(inspectFolder(join(root, "assets/backgrounds"))).toMatchObject({ kind: "inside", root });
    const p = folderProblem(inspectFolder(join(root, "scenario")))!;
    expect(p.message).toContain("一つ上の「b」フォルダ");
  });

  it("作品をまとめたフォルダを選ぶと、中の作品を並べる", () => {
    const parent = join(work, "まとめ");
    project(join(parent, "x"), { id: "x", title: "イ", entry: "start" });
    project(join(parent, "y"), { id: "y", title: "ア", entry: "start" });
    mkdirSync(join(parent, "ただのフォルダ"));
    const check = inspectFolder(parent);
    expect(check).toMatchObject({ kind: "contains", projects: [{ title: "ア" }, { title: "イ" }] });
    expect(folderProblem(check)!.message).toContain("プロジェクトが 2 つ");
  });

  it("壊れた設定は、行と足りない項目を言う", () => {
    const broken = project(join(work, "c"), '{\n  "id": "c",\n  "title": "壊れ"\n  "entry": "start"\n}\n');
    const check = inspectFolder(broken);
    expect(check).toMatchObject({ kind: "broken", problem: { type: "json", line: 4 } });
    expect(folderProblem(check)!.title).toBe("プロジェクトの設定ファイルが壊れています");
    const missing = project(join(work, "d"), { id: "d", entry: "start" });
    expect(inspectFolder(missing)).toMatchObject({ kind: "broken", problem: { type: "field", key: "title", label: "タイトル" } });
    expect(folderProblem(inspectFolder(missing))!.next).toContain('"title"');
  });

  it("関係のないフォルダ・見つからない場所", () => {
    const other = join(work, "e");
    mkdirSync(other);
    expect(inspectFolder(other)).toEqual({ kind: "other", picked: other });
    expect(folderProblem(inspectFolder(other))!.message).toContain("liminalia.json");
    expect(inspectFolder(join(work, "無い"))).toMatchObject({ kind: "missing" });
    writeFileSync(join(work, "memo.txt"), "");
    expect(inspectFolder(join(work, "memo.txt"))).toMatchObject({ kind: "other" });
  });

  it("TyranoScript の作品（data/scenario に .ks がある）は、インポートして作れるものとして見分ける（data や data/scenario を選んでも）", () => {
    const tyrano = join(work, "tyrano");
    mkdirSync(join(tyrano, "data/scenario"), { recursive: true });
    mkdirSync(join(tyrano, "data/system"), { recursive: true });
    writeFileSync(join(tyrano, "data/scenario/first.ks"), "[jump storage=scene1.ks]\n");
    writeFileSync(join(tyrano, "data/system/Config.tjs"), ";System.title = 雨の日;\n;scWidth = 1024\n;scHeight = 768\n");
    const want = { kind: "tyrano", root: tyrano, title: "雨の日;", screen: { width: 1024, height: 768 } };
    expect(inspectFolder(tyrano)).toMatchObject({ ...want, picked: tyrano });
    expect(inspectFolder(join(tyrano, "data"))).toMatchObject(want);
    expect(inspectFolder(join(tyrano, "data/scenario"))).toMatchObject(want);
    const p = folderProblem(inspectFolder(tyrano))!;
    expect(p.title).toBe("TyranoScript のプロジェクトです");
    expect(p.next).toContain("インポートして新しいプロジェクトを作る");
    // .ks ファイルを含まない data/scenario は TyranoScript プロジェクトと判定しない
    const empty = join(work, "empty-tyrano");
    mkdirSync(join(empty, "data/scenario"), { recursive: true });
    expect(inspectFolder(empty)).toMatchObject({ kind: "other" });
  });

  it("Ren'Py の作品（game に .rpy がある）は、インポートして作れるものとして見分け、題名、画面の大きさ、原文の言語を読む（game を選んでも）", () => {
    const renpy = join(work, "renpy");
    mkdirSync(join(renpy, "game/scripts"), { recursive: true });
    writeFileSync(join(renpy, "game/options.rpy"), 'define config.name = _("Morning")\n');
    writeFileSync(join(renpy, "game/gui.rpy"), "init python:\n    gui.init(1920, 1080)\n");
    writeFileSync(join(renpy, "game/scripts/script.rpy"), 'label start:\n    "Hello."\n');
    const want = { kind: "renpy", root: renpy, title: "Morning", screen: { width: 1920, height: 1080 }, language: "en" };
    expect(inspectFolder(renpy)).toMatchObject({ ...want, picked: renpy });
    expect(inspectFolder(join(renpy, "game"))).toMatchObject(want);
    const p = folderProblem(inspectFolder(renpy))!;
    expect(p.title).toBe("Ren'Py のプロジェクトです");
    expect(p.next).toContain("インポートして新しいプロジェクトを作る");
    // かなを含むスクリプトは日本語と判定し、init python: 内の config.name と config.screen_width も読み取る
    const ja = join(work, "renpy-ja");
    mkdirSync(join(ja, "game"), { recursive: true });
    writeFileSync(join(ja, "game/script.rpy"), 'init python:\n    config.name = "朝の部屋"\n    config.screen_width = 1024\n    config.screen_height = 600\nlabel start:\n    "おはよう。"\n');
    expect(inspectFolder(ja)).toMatchObject({ kind: "renpy", title: "朝の部屋", screen: { width: 1024, height: 600 }, language: "ja" });
    // 翻訳フォルダ tl/ 配下の .rpy しか無い game は Ren'Py プロジェクトと判定しない
    const tlOnly = join(work, "renpy-tl-only");
    mkdirSync(join(tlOnly, "game/tl/english"), { recursive: true });
    writeFileSync(join(tlOnly, "game/tl/english/script.rpy"), 'translate english start_1:\n    "Hello."\n');
    expect(inspectFolder(tlOnly)).toMatchObject({ kind: "other" });
  });

  it("Ink、Yarn Spinner、Twine はファイルかフォルダで見分け、題名と原文の言語を読む（Library などの中は探さない）", () => {
    const twine = join(work, "story.twee");
    writeFileSync(twine, ":: StoryTitle\n森の小道\n\n:: Start\nはじまり。\n");
    expect(storyProject("twine", twine)).toMatchObject({ root: twine, title: "森の小道", language: "ja" });
    const ink = join(work, "ink-game");
    mkdirSync(join(ink, "Assets"), { recursive: true });
    writeFileSync(join(ink, "Assets/main.ink"), "# title: The Call\nHello.\n");
    expect(storyProject("ink", ink)).toMatchObject({ root: ink, title: "ink-game", language: "en" });
    expect(storyProject("ink", join(ink, "Assets/main.ink"))).toMatchObject({ title: "The Call" });
    const unity = join(work, "unity");
    mkdirSync(join(unity, "Library/PackageCache"), { recursive: true });
    writeFileSync(join(unity, "Library/PackageCache/sample.yarn"), "title: Start\n---\nHi\n===\n");
    expect(storyProject("yarn", unity)).toBeNull();
    expect(storyProject("yarn", twine)).toBeNull();
  });

  it("JSON のエラーの位置を行にする", () => {
    expect(jsonErrorLine("{\n\n x", new SyntaxError("Unexpected token x in JSON at position 4"))).toBe(3);
    expect(jsonErrorLine("", new SyntaxError("Expected ',' (line 7 column 2)"))).toBe(7);
    expect(jsonErrorLine("", new SyntaxError("Unexpected end of JSON input"))).toBeNull();
  });
});

describe("綴りの確認の言語", () => {
  const available = ["af", "de-DE", "en-AU", "en-GB", "en-US", "fr", "pt-BR", "pt-PT"];
  it("作品の原文の言語の辞書を選ぶ（地域の無い言語はその言語の辞書、en は en-US）。日本語は確かめない", () => {
    expect(spellcheckDictionary("en", available)).toBe("en-US");
    expect(spellcheckDictionary("en-GB", available)).toBe("en-GB");
    expect(spellcheckDictionary("de", available)).toBe("de-DE");
    expect(spellcheckDictionary("fr", available)).toBe("fr");
    expect(spellcheckDictionary("pt", available)).toBe("pt-BR");
    expect(spellcheckDictionary("ja", available)).toBeNull();
    expect(spellcheckDictionary("ko", available)).toBeNull();
  });
  it("原文の言語は languages の先頭（書いていなければ日本語）", () => {
    expect(projectSourceLanguage({ languages: ["en", "ja"] })).toBe("en");
    expect(projectSourceLanguage({})).toBe("ja");
    expect(projectSourceLanguage(null)).toBe("ja");
  });
});

describe("最近の作品", () => {
  const at = (root: string, openedAt = "2026-10-01T10:00:00.000Z"): RecentProject => ({ root, title: root, openedAt });

  it("開いた作品を先頭にし、同じフォルダは一つにまとめ、多すぎる分を落とす", () => {
    let list: RecentProject[] = [];
    for (const r of ["/a", "/b", "/c"]) list = touchRecent(list, at(r));
    list = touchRecent(list, at("/A/"));
    expect(list.map((r) => r.root)).toEqual(["/A/", "/c", "/b"]);
    expect(touchRecent(list, at("/d"), 2).map((r) => r.root)).toEqual(["/d", "/A/"]);
    expect(removeRecent(list, "/c").map((r) => r.root)).toEqual(["/A/", "/b"]);
  });

  it("記録のファイルが壊れていても読める", () => {
    const list = [at("/a"), at("/b")];
    expect(parseRecent(JSON.parse(serializeRecent(list)))).toEqual(list);
    expect(parseRecent(undefined)).toEqual([]);
    expect(parseRecent({ projects: [{ root: "/x" }, { root: "/y", openedAt: "壊れ" }, { root: "/z", openedAt: "2026-01-01T00:00:00Z", title: 3 }, "x"] })).toEqual([{ root: "/z", title: "/z", openedAt: "2026-01-01T00:00:00Z" }]);
  });

  it("日時と場所の見せ方", () => {
    const now = new Date(2026, 9, 23, 15, 0);
    expect(formatOpenedAt(new Date(2026, 9, 23, 9, 5).toISOString(), now)).toBe("今日 9:05");
    expect(formatOpenedAt(new Date(2026, 9, 22, 23, 59).toISOString(), now)).toBe("昨日 23:59");
    expect(formatOpenedAt(new Date(2026, 2, 3).toISOString(), now)).toBe("3月3日");
    expect(formatOpenedAt(new Date(2025, 9, 3).toISOString(), now)).toBe("2025年10月3日");
    expect(displayPath("/Users/me/書類/作品", "/Users/me")).toBe("~/書類/作品");
    expect(displayPath("/Users/meta/作品", "/Users/me")).toBe("/Users/meta/作品");
    expect(displayPath("C:\\Users\\me\\作品", "C:\\Users\\me")).toBe("C:\\Users\\me\\作品");
    expect(samePath("/Users/Me/作品/", "/users/me/作品")).toBe(true);
  });
});

describe("新しい作品の名前", () => {
  it("題名からフォルダ名を作る", () => {
    expect(folderNameFromTitle("星を待つ丘")).toBe("星を待つ丘");
    expect(folderNameFromTitle('  雨: 夜/朝?  ')).toBe("雨_ 夜_朝_");
    expect(folderNameFromTitle("終わり...")).toBe("終わり");
    expect(folderNameFromTitle("   ")).toBe("新規プロジェクト");
    expect(folderNameFromTitle("CON")).toBe("新規プロジェクト");
    expect([...folderNameFromTitle("あ".repeat(100))].length).toBe(60);
  });

  it("同じ名前があれば番号を付ける", () => {
    const taken = new Set(["話", "話 2"]);
    expect(uniqueFolderName("話", (n) => taken.has(n))).toBe("話 3");
    expect(uniqueFolderName("新", (n) => taken.has(n))).toBe("新");
  });

  it("id はフォルダ名の英数字とかな（ローマ字にする）から作り、漢字ばかりなら作った日時から作る（どこから作ったかも返す）", () => {
    expect(projectId("My Game 2")).toBe("my_game_2");
    expect(projectId("ＡＢＣ物語")).toBe("abc");
    expect(projectIdOf("ほしのおか")).toEqual({ id: "hoshinooka", from: "title" });
    expect(projectIdOf("はじめての物語")).toEqual({ id: "hajimeteno", from: "partial" });
    const now = new Date(2026, 9, 23, 14, 5, 9);
    expect(projectIdOf("星を待つ丘", now)).toEqual({ id: "work_20261023_140509", from: "date" });
    expect(projectId("第1話", now)).toBe("work_20261023_140509");
    expect(projectId("星を待つ丘", now)).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
  });

  it("新規プロジェクトで入れたプロジェクト ID は、lim new と同じ決まりで確かめる", () => {
    expect(validProjectId("my_game-2")).toBe(true);
    expect(validProjectId("Game")).toBe(true);
    expect(validProjectId("_game")).toBe(false);
    expect(validProjectId("星")).toBe(false);
    expect(validProjectId("a b")).toBe(false);
    expect(validProjectId("a".repeat(41))).toBe(false);
  });
});

describe("起動の引数", () => {
  it("パッケージにしたアプリと開発時で、作品のフォルダを取り出す", () => {
    expect(projectArg(["/A.app/Contents/MacOS/A", "/w/作品"], { defaultApp: false, cwd: "/" })).toBe("/w/作品");
    expect(projectArg(["/A.app/Contents/MacOS/A", "--allow-file-access", "作品"], { defaultApp: false, cwd: "/home" })).toBe("/home/作品");
    expect(projectArg(["electron", "--inspect=0", "packages/studio-desktop", "/w/作品"], { defaultApp: true, cwd: "/" })).toBe("/w/作品");
    expect(projectArg(["electron", "packages/studio-desktop"], { defaultApp: true, cwd: "/" })).toBeNull();
    expect(projectArg(["A.exe"], { defaultApp: false, cwd: "/" })).toBeNull();
    // Windows 版 Rollup が実行ファイルを Node バイナリとみなして起動したケース
    expect(projectArg(["A.exe", "-p", "const r=require('node:process').report;console.log(r)"], { defaultApp: false, cwd: "/" })).toBeNull();
  });
});

describe("ウィンドウの位置", () => {
  const areas = [{ x: 0, y: 25, width: 1440, height: 875 }];
  const min = { width: 900, height: 600 };

  it("見えていればそのまま、小さすぎれば最小に", () => {
    expect(restoreBounds({ x: 100, y: 100, width: 1000, height: 700 }, areas, min)).toEqual({ x: 100, y: 100, width: 1000, height: 700 });
    expect(restoreBounds({ x: 100, y: 100, width: 300, height: 200, maximized: true }, areas, min)).toEqual({ x: 100, y: 100, width: 900, height: 600, maximized: true });
    expect(restoreBounds(undefined, areas, min)).toBeNull();
  });

  it("外したディスプレイの上にあれば、今の画面の中に戻す", () => {
    const r = restoreBounds({ x: 3000, y: 200, width: 1600, height: 1000 }, areas, min)!;
    expect(r).toEqual({ x: 0, y: 25, width: 1440, height: 875 });
    // タイトルバーが画面上端からはみ出した座標も表示領域内へ戻す
    expect(restoreBounds({ x: 100, y: -400, width: 1000, height: 700 }, areas, min)!.y).toBeGreaterThanOrEqual(25);
  });

  it("プレイヤーは作品の画面を縦横比のまま収める", () => {
    expect(fitScreen({ width: 1280, height: 720 }, { width: 2560, height: 1440 })).toEqual({ width: 1280, height: 720 });
    expect(fitScreen({ width: 1920, height: 1080 }, { width: 1440, height: 875 })).toEqual({ width: 1152, height: 648 });
  });
});

describe("エンジンの側のエラーと文言", () => {
  it("分類する", () => {
    expect(classifyError(Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" }), "serve").code).toBe("port");
    expect(classifyError(new SyntaxError("Unexpected token } in JSON at position 3"), "serve").code).toBe("config-broken");
    expect(classifyError(new Error("liminalia.json に title がありません"), "serve").code).toBe("config-field");
    expect(classifyError(new Error("なにか"), "serve").code).toBe("server");
    expect(classifyError(new Error("空ではありません"), "new").code).toBe("create");
  });

  it("どの文言にも、何が起きたかと次にすることがあり、生の内部エラーを画面に出さない", () => {
    for (const code of ["config-broken", "config-field", "port", "plugin", "server", "create", "unknown"] as const) {
      const p = engineProblem({ code, message: "RAW_INTERNAL_DETAIL", plugin: "my-plugin" });
      expect(p.title, code).not.toBe("");
      expect(p.message, code).not.toBe("");
      expect(p.next, code).not.toBe("");
      if (code === "config-field") expect(p.message, code).toContain("RAW_INTERNAL_DETAIL");
      else expect(p.message, code).not.toContain("RAW_INTERNAL_DETAIL");
    }
    expect(engineProblem({ code: "plugin", message: "x", plugin: "my-plugin" }).message).toContain("「my-plugin」");
  });
});

describe("作品ごとの番号", () => {
  it("同じ作品ならいつも同じ番号で、範囲に収まる", () => {
    expect(projectPort("/作品/風の駅")).toBe(projectPort("/作品/風の駅"));
    for (const root of ["/a", "/b", "C:\\作品\\c", "/作品/風の駅"]) {
      expect(projectPort(root)).toBeGreaterThanOrEqual(20000);
      expect(projectPort(root)).toBeLessThan(30000);
    }
  });

  it("ゲームのページの番号は、どの作品の制作画面の番号とも重ならない範囲にある（重なると、ほかの作品の制作画面と同じオリジンになる）", () => {
    for (const root of ["/a", "/b", "C:\\作品\\c", "/作品/風の駅"]) {
      expect(projectGamePort(root)).toBe(projectGamePort(root));
      expect(projectGamePort(root)).toBeGreaterThanOrEqual(10000);
      expect(projectGamePort(root)).toBeLessThan(20000);
    }
  });

  it("別の作品なら別の番号になる", () => {
    expect(projectPort("/作品/一")).not.toBe(projectPort("/作品/二"));
  });
});
