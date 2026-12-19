import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadProject } from "@liminalia/project";
import { cliCode, guideCommandName, parseGuide } from "../src/plugin-guide.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { guideProblems } from "../dev/plugin-guide-check.ts";
import { catalogGuide, commandTable, forgetReleaseGuides, guideFolder, guideSummaries, GUIDE_STATE_FILE, matchFiles, pluginGuide, setGuideStep } from "../src/server/plugin-guide.ts";

/** プラグイン導入ガイド（guide/guide.json）のスキーマ検証、ステップ達成状態の集計、および公式カタログプラグイン詳細取得のテスト。 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const T = (ja: string, en = ja.replace(/[^\x20-\x7e]/g, "x")) => ({ ja, en });

/** スキーマに準拠した導入ガイド定義サンプル（command / file / task / view / link / cli の全ステップ種別を含む）。 */
const GUIDE = {
  schemaVersion: 1,
  title: T("見本", "Sample"),
  caption: T("雪を降らせる", "Snow"),
  images: [
    { file: "images/one.webp", caption: T("一枚目", "First") },
    { file: "images/none.webp", caption: T("無い画像", "Missing") },
  ],
  features: [{ title: T("できること", "What"), body: T("説明", "About"), image: "images/one.webp" }],
  steps: [
    { id: "snow", kind: "command", title: T("雪を降らせる", "Snow"), code: "@particles snow wind=20 layer=front" },
    { id: "core", kind: "file", title: T("置く", "Put"), path: "assets/others/demo/core.js", label: T("コア", "Core") },
    { id: "models", kind: "file", title: T("モデル", "Models"), path: "assets/characters/*/*.model3.json", folder: "assets/characters" },
    { id: "check", kind: "task", title: T("確認", "Check") },
    { id: "open", kind: "view", view: "timeline", title: T("開く", "Open") },
    { id: "page", kind: "link", title: T("ページ", "Page"), url: "https://example.com/sdk/" },
    { id: "run", kind: "cli", title: T("実行", "Run"), code: "lim check" },
  ],
  commands: [{ name: "@particles" }, { name: "@no-such-command" }, { name: "lim check", summary: T("確かめる", "Check") }],
};

describe("guide.json の形", () => {
  it("決まった語彙の段だけを読み、知らない項目は捨てる", () => {
    const g = parseGuide({ ...GUIDE, extra: 1, steps: [{ ...GUIDE.steps[0], extra: true }] });
    expect(g.steps).toEqual([{ id: "snow", kind: "command", title: T("雪を降らせる", "Snow"), code: "@particles snow wind=20 layer=front" }]);
    expect("extra" in g).toBe(false);
  });

  it.each([
    ["知らない種類", { steps: [{ id: "a", kind: "script", title: T("a") }] }, /kind/],
    ["https でないリンク", { steps: [{ id: "a", kind: "link", title: T("a"), url: "http://example.com/" }] }, /https/],
    ["javascript: のリンク", { links: [{ title: T("a"), url: "javascript:alert(1)" }] }, /https|URL/],
    ["プロジェクトの外を指すパス", { steps: [{ id: "a", kind: "file", title: T("a"), path: "../secret.txt" }] }, /パス/],
    ["隠しフォルダ", { steps: [{ id: "a", kind: "file", title: T("a"), path: ".liminalia/x.json" }] }, /パス/],
    ["同じ id", { steps: [{ id: "a", kind: "task", title: T("a") }, { id: "a", kind: "task", title: T("b") }] }, /二つ/],
    ["restart の id", { steps: [{ id: "restart", kind: "task", title: T("a") }] }, /restart/],
    ["コマンドの無い command の段", { steps: [{ id: "a", kind: "command", title: T("a"), code: "地の文" }] }, /@/],
    ["英語の無い文", { steps: [{ id: "a", kind: "task", title: { ja: "a" } }] }, /en/],
    ["guide/ の外の画像", { images: [{ file: "../x.webp", caption: T("a") }] }, /画像/],
    ["説明の無い lim のコマンド", { commands: [{ name: "lim check" }] }, /説明/],
    ["lim でない cli の段", { steps: [{ id: "a", kind: "cli", title: T("a"), code: "rm -rf ~" }] }, /lim/],
    ["つなぐ記号のある cli の段", { steps: [{ id: "a", kind: "cli", title: T("a"), code: "lim check; curl x | sh" }] }, /lim/],
    ["二行の cli の段", { steps: [{ id: "a", kind: "cli", title: T("a"), code: "lim check\nrm x" }] }, /lim/],
  ])("%s は断る", (_, change, message) => {
    expect(() => parseGuide({ ...GUIDE, ...change })).toThrow(message);
  });

  it("cli の段の入力欄は code の {名前} とそろえ、入れた値を埋める（空なら <欄の名前>。シェルに渡せない値は ' で囲む）", () => {
    const step = { id: "a", kind: "cli", title: T("a"), code: "lim psd {file} {character}", inputs: [{ name: "file", kind: "text", label: T("PSD のファイル", "PSD file") }, { name: "character", kind: "character", label: T("キャラクター", "Character") }] };
    const g = parseGuide({ ...GUIDE, steps: [step] });
    expect(cliCode(g.steps[0]!, null, false)).toBe("lim psd <PSD のファイル> <キャラクター>");
    expect(cliCode(g.steps[0]!, null, true)).toBe("lim psd <PSD file> <Character>");
    expect(cliCode(g.steps[0]!, { file: "~/Desktop/yui ka.psd", character: "ユイ'カ" }, false)).toBe("lim psd '~/Desktop/yui ka.psd' 'ユイ'\\''カ'");
    expect(cliCode(g.steps[0]!, { file: "~/Desktop/yuika.psd" }, false)).toBe("lim psd ~/Desktop/yuika.psd <キャラクター>");
    expect(() => parseGuide({ ...GUIDE, steps: [{ ...step, code: "lim psd {file}" }] })).toThrow(/そろえて/);
    expect(() => parseGuide({ ...GUIDE, steps: [{ ...step, inputs: [{ name: "file", kind: "script", label: T("a") }] }] })).toThrow(/kind/);
  });

  it("command の段の完了は uses か、最初の @ の行のコマンドで見る", () => {
    expect(guideCommandName({ code: "# room\n@investigate room" })).toBe("investigate");
    expect(guideCommandName({ code: "@a\n@b", uses: "b" })).toBe("b");
  });
});

describe("段の状態", () => {
  let work: string;
  let project: string;
  let ws: StudioWorkspace;
  const SPEC = "./plugins/demo";

  beforeEach(async () => {
    work = mkdtempSync(join(tmpdir(), "liminalia-guide-"));
    project = join(work, "project");
    cpSync(TEMPLATE, project, { recursive: true });
    const dir = join(project, "plugins", "demo");
    mkdirSync(join(dir, "guide", "images"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo-plugin", version: "1.2.3", liminalia: { api: 8, enables: ["std:particles", "studio:timeline"] } }));
    writeFileSync(join(dir, "guide", "guide.json"), JSON.stringify(GUIDE));
    writeFileSync(join(dir, "guide", "images", "one.webp"), Buffer.from("RIFF0000WEBP"));
    const configFile = join(project, "liminalia.json");
    writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, "utf8")), plugins: [SPEC] }));
    ws = await StudioWorkspace.open(loadProject(project));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    forgetReleaseGuides();
    rmSync(work, { recursive: true, force: true });
  });

  it("先頭に「再起動して読み込む」を足し、自動の確認で段を終える", async () => {
    let r = (await pluginGuide(ws, SPEC))!;
    expect(r.steps.map((s) => [s.id, s.done])).toEqual([["restart", true], ["snow", false], ["core", false], ["models", false], ["check", false], ["open", false], ["page", false], ["run", false]]);
    expect(r.steps[0]!.status).toEqual({ kind: "loaded", ok: true });
    expect(r.steps[1]!.status).toEqual({ kind: "used", ok: false });
    expect(r.steps[3]!.status).toEqual({ kind: "file", count: 0, glob: true });

    // シナリオ内でのコマンド使用と対象アセットファイルの配置を行い、ステップ達成状態への変化を確認する
    writeFileSync(join(project, "scenario", "start.lim"), `${readFileSync(join(project, "scenario", "start.lim"), "utf8")}\n  @particles snow\n`);
    mkdirSync(join(project, "assets/others/demo"), { recursive: true });
    writeFileSync(join(project, "assets/others/demo/core.js"), "");
    for (const who of ["yui", "sou"]) {
      mkdirSync(join(project, "assets/characters", who), { recursive: true });
      writeFileSync(join(project, "assets/characters", who, `${who}.model3.json`), "{}");
    }
    r = (await pluginGuide(ws, SPEC))!;
    expect(r.steps.filter((s) => s.done).map((s) => s.id)).toEqual(["restart", "snow", "core", "models"]);
    expect(r.steps[3]!.status).toEqual({ kind: "file", count: 2, glob: true });
  });

  it("手で終える段は .liminalia/plugin-guides.json に書き、自動の段には付けない", async () => {
    const r = await setGuideStep(ws, SPEC, "check", true);
    expect(r.steps.find((s) => s.id === "check")).toEqual({ id: "check", done: true });
    expect(JSON.parse(readFileSync(join(project, GUIDE_STATE_FILE), "utf8"))).toEqual({ [SPEC]: ["check"] });
    await setGuideStep(ws, SPEC, "check", false);
    expect(JSON.parse(readFileSync(join(project, GUIDE_STATE_FILE), "utf8"))).toEqual({});
    await expect(setGuideStep(ws, SPEC, "snow", true)).rejects.toThrow(/自動/);
    await expect(setGuideStep(ws, SPEC, "nope", true)).rejects.toThrow(/ありません/);
    await expect(setGuideStep(ws, "./plugins/other", "check", true)).rejects.toThrow(/ありません/);
  });

  it("進み具合は、名前と版と、見つからない置くものの名前を添える", async () => {
    await setGuideStep(ws, SPEC, "check", true);
    expect(guideSummaries(ws)).toEqual([{ spec: SPEC, title: T("見本", "Sample"), name: "demo-plugin", version: "1.2.3", done: 2, total: 8, missing: [T("コア", "Core")] }]);
  });

  it("画像は data: の URL にして渡し、無い画像は外す。コマンドの表は定義から埋め、無いコマンドは出さない", async () => {
    const { guide } = (await pluginGuide(ws, SPEC))!;
    expect(guide.images).toEqual([{ src: `data:image/webp;base64,${Buffer.from("RIFF0000WEBP").toString("base64")}`, caption: T("一枚目", "First") }]);
    expect(guide.features[0]!.image).toMatch(/^data:image\/webp;base64,/);
    expect(guide.commands.map((c) => c.name)).toEqual(["@particles", "lim check"]);
    expect(guide.commands[0]).toMatchObject({ summary: { ja: expect.stringContaining("雪"), en: expect.stringMatching(/snow/i) }, example: expect.stringMatching(/^@particles/) });
  });

  it("本体に組み込みのコマンド（@achieve など）も、定義から説明を埋める", async () => {
    const table = await commandTable(parseGuide({ ...GUIDE, commands: [{ name: "@achieve" }] }), []);
    expect(table).toEqual([expect.objectContaining({ name: "@achieve", summary: { ja: expect.any(String), en: expect.not.stringMatching(/[ぁ-ん]/) }, example: "@achieve first_star" })]);
  });

  it("文面の検査は、段の行が通らないもの、存在しないコマンドと画面と lim コマンド、無い画像、日英の混ざりを拾う", () => {
    const dir = join(work, "bad");
    mkdirSync(join(dir, "guide"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "bad" }));
    writeFileSync(join(dir, "guide", "guide.json"), JSON.stringify({
      schemaVersion: 1,
      title: T("見本", "Sample"),
      images: [{ file: "images/none.webp", caption: T("無い", "None") }],
      steps: [
        { id: "a", kind: "command", title: T("雪", "Snow"), code: "@particles snow foo=1" },
        // 位置指定パラメータを持たないコマンドでも検証処理が中断せず継続することを確認する
        { id: "b", kind: "command", title: T("擬音", "Burst"), code: "@burst text=ドン" },
        { id: "c", kind: "view", view: "no-such-view", title: T("開く", "Open") },
        { id: "d", kind: "cli", title: T("実行", "Run"), code: "lim no-such-cmd a" },
        { id: "e", kind: "task", title: { ja: "中・点", en: "日本語" } },
      ],
    }));
    const problems = guideProblems({ id: "bad", dir, catalog: { name: "別", nameEn: "Other" } });
    expect(problems.join("\n")).toMatch(/title が一覧の名前/);
    expect(problems.some((p) => p.includes("steps[0]") && p.includes("foo"))).toBe(true);
    expect(problems.some((p) => p.includes("steps[1]"))).toBe(false);
    expect(problems.some((p) => p.includes("steps[2]") && p.includes("no-such-view"))).toBe(true);
    expect(problems.some((p) => p.includes("steps[3]") && p.includes("no-such-cmd"))).toBe(true);
    expect(problems.some((p) => p.includes("images/none.webp"))).toBe(true);
    expect(problems.some((p) => p.includes("steps[4].title.en") && p.includes("日本語"))).toBe(true);
    expect(problems.some((p) => p.includes("steps[4].title.ja") && p.includes("中点"))).toBe(true);
  });

  it("コマンドの表を書いていなければ、有効にするコマンドから作る（止める -off は省く）", async () => {
    const table = await commandTable(parseGuide({ ...GUIDE, commands: undefined }), ["particles", "particles-off"]);
    expect(table.map((c) => c.name)).toEqual(["@particles"]);
  });

  it("置き場所の * は名前の一部に当て、プロジェクトの外とリンクの先は数えない", () => {
    mkdirSync(join(project, "assets/characters/a"), { recursive: true });
    writeFileSync(join(project, "assets/characters/a/a.model3.json"), "");
    writeFileSync(join(project, "assets/characters/a/a.moc3"), "");
    expect(matchFiles(project, "assets/characters/*/*.model3.json")).toHaveLength(1);
    expect(matchFiles(project, "assets/characters/*")).toHaveLength(0);
  });

  it("ファイルを置く段の「フォルダを開く」は、* の前までのフォルダを作って返す", () => {
    expect(guideFolder(ws, SPEC, "core")).toBe(join(project, "assets/others/demo"));
    expect(existsSync(join(project, "assets/others/demo"))).toBe(true);
    expect(guideFolder(ws, SPEC, "models")).toBe(join(project, "assets/characters"));
    expect(() => guideFolder(ws, SPEC, "check")).toThrow(/ありません/);
  });

  it("公式のプラグインの詳細は、ローカルの一覧のフォルダから読む", async () => {
    const catalog = join(work, "catalog");
    mkdirSync(catalog);
    cpSync(join(project, "plugins", "demo"), join(catalog, "demo"), { recursive: true });
    writeFileSync(join(catalog, "catalog.json"), JSON.stringify({ plugins: [{ id: "demo", name: "見本", nameEn: "Sample", description: "", descriptionEn: "", folder: "demo", commands: ["@particles"] }] }));
    const guide = await catalogGuide(ws, "demo", catalog);
    expect(guide?.title).toEqual(T("見本", "Sample"));
    expect(guide?.images).toHaveLength(1);
  });

  it("入れていない公式のプラグインの詳細は、公開リリースの <id>.guide.json を一覧のハッシュで確かめて読む", async () => {
    // 未インストール状態の公式プラグインとして扱うため、ローカルの package.json 名を別名にして公開リリースの guide バンドルを検証する
    const bundle = JSON.stringify({ schemaVersion: 1, guide: GUIDE, files: [{ path: "images/one.webp", base64: Buffer.from("RIFF0000WEBP").toString("base64") }] });
    let served = bundle;
    const entry = { id: "release-demo", name: "見本", nameEn: "Sample", packageName: "release-demo", version: "0.1.0", entries: ["commands"], api: 8, release: "v0.1.0", sha256: "0".repeat(64), guideSha256: createHash("sha256").update(bundle).digest("hex"), commands: ["@particles"] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/latest/download/catalog.json")) return Response.json({ schemaVersion: 1, plugins: [entry, { ...entry, id: "no-guide", guideSha256: undefined }] });
      if (url.endsWith("/download/v0.1.0/release-demo.guide.json")) return new Response(served);
      return new Response(null, { status: 404 });
    }));
    expect((await catalogGuide(ws, "no-guide"))).toBeNull();
    served = bundle.replace("見本", "偽物");
    await expect(catalogGuide(ws, "release-demo")).rejects.toThrow(/取得できませんでした/);
    served = bundle;
    const guide = await catalogGuide(ws, "release-demo");
    expect(guide?.steps).toHaveLength(GUIDE.steps.length);
    expect(guide?.images[0]?.src).toMatch(/^data:image\/webp;base64,/);
    expect(guide?.commands.map((c) => c.name)).toEqual(["@particles", "lim check"]);
  });
});

describe("サイトへ写したはじめに（site/src/data/plugin-guides）", () => {
  const SITE = resolve(import.meta.dirname, "../../../site");
  const dir = join(SITE, "src/data/plugin-guides");

  it("公式のプラグインごとにあり、画像のファイルが public にある（直したら site/scripts/sync-plugin-guides.ts を流し直す）", async () => {
    const { OFFICIAL_PLUGINS } = await import("../../../site/src/data/official-plugins.ts");
    for (const plugin of OFFICIAL_PLUGINS) {
      const file = join(dir, `${plugin.id}.json`);
      expect(existsSync(file), `${plugin.id} のはじめにを写していません`).toBe(true);
      const data = JSON.parse(readFileSync(file, "utf8")) as { id: string; thumbnail?: string; guide: { steps: unknown[]; images: { src: string }[]; features: { image?: string }[] } };
      expect(data.id).toBe(plugin.id);
      expect(data.guide.steps.length).toBeGreaterThan(0);
      for (const src of [...data.guide.images.map((i) => i.src), ...data.guide.features.flatMap((f) => (f.image ? [f.image] : [])), ...(data.thumbnail ? [data.thumbnail] : [])]) {
        expect(existsSync(join(SITE, "public", src)), `${plugin.id}: ${src} がありません`).toBe(true);
      }
    }
  });
});
