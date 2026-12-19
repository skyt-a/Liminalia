import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { hashText, StudioWorkspace } from "../src/server/workspace.ts";
import { HISTORY_RECENT } from "../src/server/versions.ts";

/** Studio 開発サーバーのワークスペース管理（StudioWorkspace）のテスト。デフォルトテンプレートを一時ディレクトリにコピーして検証する。 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let dir: string;
let ws: StudioWorkspace;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-studio-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  ws = await StudioWorkspace.open(loadProject(dir));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const scenario = (file: string) => join(dir, "scenario", `${file}.lim`);
const disk = (file: string) => readFileSync(scenario(file), "utf8");

describe("読む口", () => {
  it("作品の情報: ファイル・ラベル・話者・キャスト・命令", () => {
    const info = ws.projectInfo();
    expect(info).toMatchObject({ id: "hoshi_wo_matsu_oka", title: "星を待つ丘", entry: "start", screen: { width: 1280, height: 720 }, importManaged: false });
    expect(info.files.map((f) => f.file)).toEqual(["epilogue", "start"]);
    const start = info.files.find((f) => f.file === "start")!;
    expect(start.speakerCounts).toBeDefined();
    expect(Object.values(start.speakerCounts!).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(start.hash).toBe(hashText(disk("start")));
    expect(start.lines).toBe(disk("start").split("\n").length);
    expect(start.labels.slice(0, 3)).toEqual([
      { name: "start", line: 15 },
      { name: "night", line: 43 },
      { name: "menu", line: 51 },
    ]);
    expect(info.speakers).toEqual(["アカリ", "ソウ", "ラジオ"]);
    expect(Object.keys(info.cast)).toEqual(["アカリ", "ソウ"]);
    const names = info.commands.map((c) => c.name);
    expect(names).toContain("bg"); // コア組み込みコマンド
    expect(names).toContain("image"); // 標準ライブラリコマンド
  });

  it("素材の一覧: 決まったフォルダと命令の探し先ごとのパス（. で始まるものは入れない）", () => {
    writeFileSync(join(dir, "assets", "backgrounds", ".DS_Store"), "");
    const { assets } = ws.projectInfo();
    expect(Object.keys(assets).sort()).toEqual(["backgrounds", "bgm", "characters", "images", "others", "se", "video", "voice"]);
    expect(assets.backgrounds).toEqual(["hill_dusk.webp", "hill_morning.webp", "hill_night.webp"]);
    expect(assets.characters!.every((p) => p.includes("/"))).toBe(true);
    expect(assets.images).toEqual([]);
    // アセット追加時は変更イベントを返し一覧キャッシュを更新する。対象外ファイルの場合は null を返す
    writeFileSync(join(dir, "assets", "backgrounds", "sea.png"), "");
    expect(ws.assetsChanged(join(dir, "assets", "backgrounds", "sea.png"))).toEqual({ type: "assets-changed" });
    expect(ws.projectInfo().assets.backgrounds).toContain("sea.png");
    expect(ws.assetsChanged(join(dir, "assets", "readme.txt"))).toBeNull();
    expect(ws.assetsChanged(join(dir, "assets", "backgrounds", ".DS_Store"))).toBeNull();
    expect(ws.assetsChanged(join(dir, "scenario", "start.lim"))).toBeNull();
  });

  it("取り込みで作る作品なら importManaged", async () => {
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, import: { tyrano: { source: "../tyrano" } } }));
    expect((await StudioWorkspace.open(loadProject(dir))).projectInfo().importManaged).toBe(true);
  });

  it("ファイルの名前はシナリオのフォルダの中だけ", () => {
    for (const bad of ["../liminalia", "/etc/passwd", "a/../../b", ".hidden", "a\\b", ""]) expect(() => ws.fileText(bad), bad).toThrow();
    expect(() => ws.fileText("nothing")).toThrow("nothing.lim がありません");
  });

  it("フォルダの中の .lim も part/name の名前で読む", () => {
    writeFileSync(join(dir, "scenario", "x.tmp"), "");
    cpSync(scenario("epilogue"), join(dir, "scenario", "part1", "after.lim"));
    expect(ws.files()).toEqual(["epilogue", "part1/after", "start"]);
    expect(ws.fileText("part1/after").text).toBe(disk("epilogue"));
  });
});

describe("書き込み口", () => {
  it("base が合えば書き、前の版を履歴に残し、そのファイルの検査を返す", () => {
    const before = ws.fileText("epilogue");
    const text = before.text.replace("気がつくと", "目を開けると");
    const r = ws.write("epilogue", text, before.hash);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result).toMatchObject({ file: "epilogue", hash: hashText(text), diagnostics: [] });
    expect(disk("epilogue")).toBe(text);
    // アトミック書き込み用の一時ファイルが残らないことを確認する
    expect(readdirSync(join(dir, "scenario")).sort()).toEqual(["epilogue.lim", "start.lim"]);
    const history = ws.history("epilogue");
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ id: r.result.history, bytes: Buffer.byteLength(before.text) });
    expect(ws.historyItem("epilogue", r.result.history!)).toEqual(before);
    expect(existsSync(join(dir, ".liminalia/history/epilogue", `${r.result.history}.lim`))).toBe(true);
  });

  it("ディスクが base と違えば書かずに 409 の中身（今の内容）を返す", () => {
    const base = ws.fileText("epilogue");
    writeFileSync(scenario("epilogue"), base.text + "\n外で書き足した行。\n");
    const r = ws.write("epilogue", base.text.replace("夜明け", "朝"), base.hash);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.conflict.current.text).toContain("外で書き足した行。");
    expect(r.conflict.current.hash).toBe(hashText(disk("epilogue")));
    expect(disk("epilogue")).toContain("外で書き足した行。");
    expect(ws.history("epilogue")).toEqual([]);
  });

  it("内容が同じなら書かず、履歴も作らない", () => {
    const base = ws.fileText("start");
    const r = ws.write("start", base.text, base.hash);
    expect(r.ok && r.result.history).toBe(null);
    expect(ws.history("start")).toEqual([]);
  });

  it("新しいファイルは baseHash を null にして作る。あるファイルに null なら 409", () => {
    const created = ws.write("part2/side", "寄り道。\n", null);
    expect(created.ok && created.result.history).toBe(null);
    expect(readFileSync(join(dir, "scenario/part2/side.lim"), "utf8")).toBe("寄り道。\n");
    expect(ws.write("start", "上書き", null).ok).toBe(false);
    expect(() => ws.write("gone", "x", "0123456789abcdef")).toThrow("ありません");
  });

  it("書いたあとの検査は一度だけ行い、そのファイルの診断と全体を返す", () => {
    const start = ws.fileText("start");
    expect(ws.write("start", `${start.text}\n@nosuch-start\n`, start.hash, false)).toMatchObject({ ok: true, result: { diagnostics: [] } });
    const base = ws.fileText("epilogue");
    const r = ws.write("epilogue", `${base.text}\n@nosuch\n`, base.hash);
    if (!r.ok) throw new Error("conflict");
    expect(r.result.diagnostics.map((d) => [d.code, d.file])).toEqual([["unknown-command", "epilogue"]]);
    // 保存レスポンスにプロジェクト全体のチェック結果（POST /check 相当）も同梱し、クライアント側の再チェックを不要にする
    expect(r.result.check!.diagnostics.map((d) => [d.code, d.file, d.category])).toEqual(ws.check().diagnostics.map((d) => [d.code, d.file, d.category]));
    // start.lim 末尾の未到達行（severity: "info"）を除いた警告・エラー対象ファイルを確認する
    expect(r.result.check!.diagnostics.filter((d) => d.severity !== "info").map((d) => d.file).sort()).toEqual(["epilogue", "start"]);
    expect(r.result.check!.counts.command).toBe(2);
  });

  it("liminalia.json は字面が変わったときだけ読み直す", () => {
    const first = ws.readConfig();
    expect(ws.readConfig()).toBe(first);
    expect(ws.readUi()).toBe(first.ui);
    const path = join(dir, "liminalia.json");
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...raw, variables: { "game.x": 3 } }));
    expect(ws.readConfig()).not.toBe(first);
    expect(ws.readVariables()).toEqual({ "game.x": 3 });
    writeFileSync(path, "{ 読めない");
    expect(ws.readConfig()).toBe(ws.project.config);
  });

  it(`続けて書いた履歴は、新しい ${HISTORY_RECENT} 件のほかは 1 分に一つまで間引く`, () => {
    let base = ws.fileText("epilogue").hash;
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const r = ws.write("epilogue", `版 ${i}\n`, base);
      if (!r.ok) throw new Error("conflict");
      base = r.result.hash;
      ids.push(r.result.history!);
    }
    const history = ws.history("epilogue");
    // 保存中に分の境界をまたいだ場合、直前の分の最終履歴も間引かれずに保持される
    expect(history.length).toBeGreaterThanOrEqual(HISTORY_RECENT + 1);
    expect(history.length).toBeLessThanOrEqual(HISTORY_RECENT + 2);
    expect(history.slice(0, HISTORY_RECENT).map((h) => h.id)).toEqual(ids.slice(-HISTORY_RECENT).reverse());
    expect(readdirSync(join(dir, ".liminalia/history/epilogue"))).toHaveLength(history.length);
    expect(ws.historyItem("epilogue", history[0]!.id).text).toBe("版 18\n");
    expect(Date.parse(history[0]!.time)).toBeGreaterThan(Date.now() - 60_000);
    expect(() => ws.historyItem("epilogue", "../start")).toThrow();
    expect(ws.history("start")).toEqual([]);
  });
});

describe("外の変更", () => {
  it("自分の書き込みは知らせず、外の変更・追加・削除・cast.json の変更を知らせる", () => {
    const base = ws.fileText("epilogue");
    const r = ws.write("epilogue", base.text + "\n書き足し。\n", base.hash);
    expect(r.ok).toBe(true);
    expect(ws.changed(scenario("epilogue"))).toBeNull();

    writeFileSync(scenario("epilogue"), "外で書いた。\n");
    expect(ws.changed(scenario("epilogue"))).toEqual({ type: "file-changed", file: "epilogue", hash: hashText("外で書いた。\n") });
    // 同一内容に対するファイル変更通知が重複しても 1 回のみイベントを発火する
    expect(ws.changed(scenario("epilogue"))).toBeNull();

    writeFileSync(scenario("extra"), "足した。\n");
    expect(ws.changed(scenario("extra"))).toEqual({ type: "file-added", file: "extra" });
    unlinkSync(scenario("extra"));
    expect(ws.changed(scenario("extra"))).toEqual({ type: "file-removed", file: "extra" });

    expect(ws.changed(join(dir, "cast.json"))).toEqual({ type: "cast-changed" });
    expect(ws.changed(join(dir, "scenario", "note.txt"))).toBeNull();
    expect(ws.changed(join(dir, "other.lim"))).toBeNull();
  });
});

describe("点検", () => {
  it("ひな形は検査で何も出ない", () => {
    const r = ws.check();
    expect(r.diagnostics).toEqual([]);
    expect(r.counts).toEqual({ syntax: 0, command: 0, cast: 0, target: 0, asset: 0, plugin: 0 });
  });

  it("文法・命令・キャスト・飛び先・素材に分ける", () => {
    writeFileSync(
      scenario("broken"),
      ["{r 閉じない", "@nosuch", "@bg (1 +", "@chara ダレ normal", "@chara アカリ nosuch", "@jump start#nowhere", "@jump nofile", "@bg missing.png", "@choice", "- 画像 -> #a image=nosuch.png", "@end", "# a"].join("\n"),
    );
    const r = ws.check();
    expect(r.diagnostics.every((d) => d.file === "broken")).toBe(true);
    expect(r.counts.syntax).toBe(2); // { と ( の閉じ忘れ
    expect(r.counts.command).toBe(2); // 未定義コマンドと式構文エラーによる必須パラメータ欠落
    expect(r.counts.cast).toBe(2);
    expect(r.counts.target).toBe(3); // 未定義ラベル、存在しないファイル、および @jump 直後の未到達行
    expect(r.counts.asset).toBe(2);
    expect(r.counts.plugin).toBe(0);
    // 各診断エントリが category を持ち、カテゴリ別集計（counts）と一致する
    for (const k of ["syntax", "command", "cast", "target", "asset", "plugin"] as const) expect(r.diagnostics.filter((d) => d.category === k).length, k).toBe(r.counts[k]);
    expect(r.diagnostics.find((d) => d.code === "unknown-label")?.category).toBe("target");
    expect(r.diagnostics.filter((d) => d.code === "missing-asset").map((d) => [d.line, d.message])).toEqual([
      [8, "素材 backgrounds/missing.png がありません"],
      [10, "素材 images/nosuch.png がありません"],
    ]);
  });

  it("キャストの定義の立ち絵が無ければ素材の欠け、形の誤りはキャスト", () => {
    const cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { cast: Record<string, { appearances: Record<string, { variants: Record<string, { image: string }> }> }> };
    cast.cast["アカリ"]!.appearances.default!.variants.normal!.image = "akari/none.png";
    (cast.cast as Record<string, unknown>)["ソウ"] = { outfits: {} };
    writeFileSync(join(dir, "cast.json"), JSON.stringify(cast));
    ws.changed(join(dir, "cast.json"));
    const r = ws.check();
    // スキーマにない未知プロパティ（outfits）は lim check と同様に unknown-config-key としても報告される
    expect(r.diagnostics.filter((d) => d.file === "cast.json").map((d) => d.code).sort()).toEqual(["bad-cast", "missing-asset", "unknown-config-key"]);
    expect(r.counts.asset).toBe(1);
    expect(r.counts.cast).toBeGreaterThanOrEqual(1);
  });

  it("画面なしで流した網羅（lim coverage と同じ）", async () => {
    const r = await ws.coverage();
    expect(r.files.map((f) => f.file)).toEqual(["epilogue", "start"]);
    const start = r.files.find((f) => f.file === "start")!;
    expect(start.reached).toBe(start.lines - start.unreached.length);
    expect(start.reached / start.lines).toBeGreaterThan(0.9);
    expect(r.diagnostics).toEqual([]);
  });

  it("作品の開始ラベルから状態を引き継ぎ、ファイル単独の結果と区別する", async () => {
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...ws.readConfig(), entry: "start#entry" }));
    writeFileSync(scenario("start"), "@stop\n# entry\n@set game.key = true\n@jump epilogue");
    writeFileSync(scenario("epilogue"), "@if game.key\n鍵を持っている。\n@else\n鍵を持っていない。\n@end");
    const r = await ws.coverage();
    expect(r.route).toEqual({ entry: "start#entry", runs: 1, complete: true });
    expect(r.files.find((file) => file.file === "epilogue")?.unreached).toEqual([4]);
    expect(r.fileCheck?.files.find((file) => file.file === "epilogue")?.unreached).toEqual([2]);
  });

  it("覚えた全ルートテストの結果は、エンジンの版か設定が変わっていれば古い結果として返す", async () => {
    const path = join(dir, ".liminalia", "coverage.json");
    const r = await ws.coverage();
    expect(r.engine).toBe(JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8")).version);
    expect(ws.lastCoverage()).toEqual(r);
    expect(ws.lastCoverage()!.outdated).toBeUndefined();
    // エンジンバージョン記録前の旧フォーマット結果（engine 欠落）や別バージョンの結果は outdated: "engine" として扱う
    const { engine: _, ...old } = r;
    writeFileSync(path, JSON.stringify(old));
    expect(ws.lastCoverage()).toMatchObject({ at: r.at, outdated: "engine" });
    writeFileSync(path, JSON.stringify({ ...r, engine: "0.0.1" }));
    expect(ws.lastCoverage()!.outdated).toBe("engine");
    const { route: _route, fileCheck: _fileCheck, ...withoutRoute } = r;
    writeFileSync(path, JSON.stringify(withoutRoute));
    expect(ws.lastCoverage()!.outdated).toBe("scope");
    // ファイルに記録された outdated 値は信用せず、現在のプロジェクト状態と再比較して判定する
    writeFileSync(path, JSON.stringify({ ...r, outdated: "engine" }));
    expect(ws.lastCoverage()!.outdated).toBeUndefined();
    // カバレッジ計測後に cast.json、liminalia.json、または data/ 配下が変更された場合は outdated: "settings" になる
    writeFileSync(path, JSON.stringify(r));
    const castText = readFileSync(join(dir, "cast.json"), "utf8");
    writeFileSync(join(dir, "cast.json"), castText.replace("{", '{ "speakers": ["ほかの人"],'));
    expect(ws.lastCoverage()!.outdated).toBe("settings");
    writeFileSync(join(dir, "cast.json"), castText);
    expect(ws.lastCoverage()!.outdated).toBeUndefined();
    const config = readFileSync(join(dir, "liminalia.json"), "utf8");
    writeFileSync(join(dir, "liminalia.json"), config.replace("{", '{ "variables": { "game.外": 1 },'));
    expect(ws.lastCoverage()!.outdated).toBe("settings");
    writeFileSync(join(dir, "liminalia.json"), config);
    mkdirSync(join(dir, "data", "places"), { recursive: true });
    writeFileSync(join(dir, "data", "places", "room.json"), "{}");
    expect(ws.lastCoverage()!.outdated).toBe("settings");
    // カバレッジを再実行すれば最新の有効な結果に更新される
    const again = await ws.coverage();
    expect(ws.lastCoverage()).toEqual(again);
  });

  it("全ルートテストは、分岐の見本（選択肢の入れ子、合流、変数で分かれる結末）の本文をすべて通る", async () => {
    // packages/runtime/test/fixtures/branching を使用（全選択肢で固定インデックスを選び続ける単純実行では両方のエンディング行に到達できない構成）
    const own = mkdtempSync(join(tmpdir(), "liminalia-studio-branching-"));
    try {
      cpSync(resolve(import.meta.dirname, "../../runtime/test/fixtures/branching"), own, { recursive: true });
      const branching = await StudioWorkspace.open(loadProject(own));
      const routeProgress: number[] = [];
      const fileProgress: number[] = [];
      const r = await branching.coverage(undefined, (p) => (p.phase === "route" ? routeProgress : fileProgress).push(p.done));
      expect(r.files.map((f) => [f.file, f.reached, f.lines, f.unreached])).toEqual([
        ["epilogue", 1, 1, []],
        ["start", 11, 11, []],
      ]);
      expect(r.diagnostics).toEqual([]);
      // 全分岐パターンを網羅した時点でファイルごとの上限（8 回）を待たずに終了し（epilogue は 1 回、start は 7 回）、進捗カウンタは上限値まで進める
      expect(r.route).toMatchObject({ runs: 7, complete: true });
      expect(routeProgress).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(fileProgress).toHaveLength(8);
      expect(fileProgress.every((d, i) => i === 0 || d > fileProgress[i - 1]!)).toBe(true);
      expect(fileProgress.at(-1)).toBeLessThanOrEqual(16);
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  });
});

describe("現在地", () => {
  it("覚えておき、.lim が変わったら作り直す", async () => {
    const a = await ws.sweep("start");
    const b = await ws.sweep("start");
    expect(b.sweep).toBe(a.sweep);
    expect(a.sweep.hash).toBe(hashText(disk("start")));
    expect(JSON.parse(a.json)).toEqual(JSON.parse(JSON.stringify(a.sweep)));
    expect((await a.gz()).subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));

    const base = ws.fileText("epilogue");
    ws.write("epilogue", base.text + "\n書き足し。\n", base.hash);
    const c = await ws.sweep("start");
    expect(c.sweep).not.toBe(a.sweep);
    expect(c.sweep.hash).toBe(a.sweep.hash);

    writeFileSync(scenario("start"), disk("start").replace("小さな天文台がある。", "古い天文台がある。"));
    ws.changed(scenario("start"));
    const d = await ws.sweep("start");
    expect(d.sweep.hash).not.toBe(a.sweep.hash);
  });

  it("持続の帯は現在地から抜き出し、現在地と一緒に覚えておく", async () => {
    const t = await ws.stageTrack("start");
    expect(t.hash).toBe(hashText(disk("start")));
    expect(await ws.stageTrack("start")).toBe(t);
    const { sweep } = await ws.sweep("start");
    expect(Object.keys(t.lines)).toEqual(Object.keys(sweep.lines));
    expect(t.states[t.lines[23]!]!.background).toBe("hill_dusk.webp");
    writeFileSync(scenario("start"), disk("start").replace("小さな天文台がある。", "古い天文台がある。"));
    ws.changed(scenario("start"));
    const u = await ws.stageTrack("start");
    expect(u).not.toBe(t);
    expect(u.hash).toBe(hashText(disk("start")));
  });

  it("liminalia.json の autoLayout を書き換えると、作品の情報と現在地と持続の帯の立ち位置が新しい並べ方になる", async () => {
    writeFileSync(scenario("al"), "@chara アカリ normal auto-layout\n@chara ソウ normal auto-layout\n本文。\n");
    ws.changed(scenario("al"));
    const at = async () => {
      const t = await ws.stageTrack("al");
      return Object.fromEntries(Object.entries(t.states[t.lines[3]!]!.sprites).map(([who, m]) => [who, m.at]));
    };
    expect(await at()).toEqual({ アカリ: "left", ソウ: "right" });
    expect(ws.projectInfo().autoLayout).toBeUndefined();
    const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8"));
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, autoLayout: { positions: { "2": ["30%", "70%"] }, enter: "start" } }));
    expect(ws.variablesChanged()).toBe(true);
    expect(ws.variablesChanged()).toBe(false);
    expect(ws.projectInfo().autoLayout).toEqual({ positions: { "2": ["30%", "70%"] }, enter: "start" });
    // enter: "start"（左端から挿入）のため、後から登場したソウが左側（30%）に配置される
    expect(await at()).toEqual({ アカリ: "70%", ソウ: "30%" });
  });

  it("同時に頼まれても一つずつ作る", async () => {
    const [a, b] = await Promise.all([ws.sweep("epilogue"), ws.sweep("epilogue")]);
    expect(a.sweep).toBe(b.sweep);
    expect(a.sweep.route.length).toBeGreaterThan(0);
  });
});

describe("台本のフォルダの外へのリンク（2026-11-20 の S19）", () => {
  it("台本の下のフォルダが作品の外へのリンクなら、その先へ書かない", async () => {
    const victim = mkdtempSync(join(tmpdir(), "liminalia-victim-"));
    try {
      symlinkSync(victim, join(dir, "scenario", "part"), "dir");
      const fresh = await StudioWorkspace.open(loadProject(dir));
      expect(() => fresh.write("part/start", "書かれては困る。\n", null)).toThrow(/リンクの先/);
      expect(readdirSync(victim)).toEqual([]);
      // プロジェクト内の通常ファイルには問題なく書き込める
      expect(fresh.write("extra", "ふつうの台本。\n", null).ok).toBe(true);
    } finally {
      rmSync(victim, { recursive: true, force: true });
    }
  });

  it("台本のフォルダそのものが作品の外へのリンクなら、その先へ書かない", async () => {
    const victim = mkdtempSync(join(tmpdir(), "liminalia-victim-"));
    try {
      rmSync(join(dir, "scenario"), { recursive: true, force: true });
      symlinkSync(victim, join(dir, "scenario"), "dir");
      const fresh = await StudioWorkspace.open(loadProject(dir));
      expect(() => fresh.write("start", "書かれては困る。\n", null)).toThrow(/リンクの先/);
      expect(readdirSync(victim)).toEqual([]);
    } finally {
      rmSync(victim, { recursive: true, force: true });
    }
  });
});

describe("現在地の控えの数（2026-11-20 の P7）", () => {
  it("覚えるファイルの数に上限があり、古く使ったものから捨てて、頼まれたら作り直す", async () => {
    for (let i = 0; i < 10; i++) writeFileSync(scenario(`p${i}`), `ページ${i}。\n`);
    const fresh = await StudioWorkspace.open(loadProject(dir));
    const first = await fresh.sweep("p0");
    for (let i = 1; i < 10; i++) await fresh.sweep(`p${i}`);
    const cache = (fresh as unknown as { sweeps: Map<string, unknown> }).sweeps;
    expect(cache.size).toBe(8);
    expect(cache.has("p0")).toBe(false);
    // キャッシュ上限で破棄されたエントリも再要求時に同じ結果で再計算される
    expect((await fresh.sweep("p0")).json).toBe(first.json);
    // 直近でアクセスされたエントリは LRU キャッシュに残る
    await fresh.sweep("p9");
    await fresh.sweep("p1");
    expect(cache.has("p9")).toBe(true);
  });
});

it("履歴を書けなければシナリオを上書きしない", () => {
  const before = ws.fileText("start");
  const area = join(dir, ".liminalia", "history");
  mkdirSync(area, { recursive: true });
  writeFileSync(join(area, "start"), "既存のファイル");
  expect(() => ws.write("start", "新しい本文", before.hash)).toThrow();
  expect(disk("start")).toBe(before.text);
  expect(readFileSync(join(area, "start"), "utf8")).toBe("既存のファイル");
});

it("履歴保存直後に外部編集で競合した場合、余分な履歴を残さず既存の古い履歴も間引かない", () => {
  const before = ws.fileText("start");
  const histDir = join(dir, ".liminalia", "history", "start");
  mkdirSync(histDir, { recursive: true });
  // HISTORY_KEEP (50) 件の既存履歴（各 1 日間隔の異なる日バケット）を埋めておく
  const baseMs = Date.UTC(2026, 0, 1, 12, 0, 0);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp = (d: Date) =>
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`;
  const initialNames: string[] = [];
  for (let i = 0; i < 50; i++) {
    const name = `${stamp(new Date(baseMs + i * 86_400_000))}.lim`;
    initialNames.push(name);
    writeFileSync(join(histDir, name), `old-${i}\n`);
  }
  const oldest = initialNames[0]!;
  // keepHistory の直後（replaceFile 実行前）に外部エディタがディスクを書き換えるレースを再現
  const origKeep = (ws as unknown as { keepHistory: (...args: unknown[]) => unknown }).keepHistory.bind(ws);
  (ws as unknown as { keepHistory: (...args: unknown[]) => unknown }).keepHistory = (...args: unknown[]) => {
    const r = origKeep(...args);
    writeFileSync(scenario("start"), "外部エディタの編集\n");
    return r;
  };

  const result = ws.write("start", "Studio からの保存\n", before.hash);
  expect(result.ok).toBe(false);
  expect(disk("start")).toBe("外部エディタの編集\n");
  const afterNames = readdirSync(histDir).sort();
  expect(afterNames).toContain(oldest);
  expect(afterNames).toEqual(initialNames.sort());
});
