import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CORE_COMMANDS, createRegistry, ENDINGS_KEY, endingKinds, parse, parseExpr, parseScenarioTests, projectTextKey, translationKey, type TranslationFile } from "@liminalia/lang";
import { loadProject, projectFlow } from "@liminalia/project";
import { HeadlessHost, Runtime, runScenarioTest } from "@liminalia/runtime";
import { listEndings } from "../../studio/src/client/model/endings.ts";
import { createTranslator } from "../../web/src/system/translation.ts";
import { endingSites, runCoverage } from "../src/commands/coverage.ts";
import { McpServer } from "../src/commands/mcp.ts";
import { loadContext, runtimeOptionsOf } from "../src/context.ts";
import { projectEndingTraps, projectStoryMap } from "../src/playtest-avoid.ts";

/**
 * エンディングの集計・検索を行う全箇所の横断テスト。
 * いずれも ending= の種別で照合し（種別名以外は title= の部分一致）、翻訳済みプロジェクト（title を翻訳して英語で実行する場合）でも
 * 同一のエンディングとして一貫して扱われることを検証する。参照箇所を追加した場合はここにも追加すること。
 *
 * - 動画撮影（lim shot --video）および lim playtest の回避指定（--avoid-ending / playtest.avoidEndings / playtest-avoid.ts の endingTraps）
 * - lim coverage と全ルートテストの集計（種別ごとの件数と到達したエンディング名）
 * - シナリオテストの expect ending
 * - フローチャートおよびエクストラ画面のエンディング一覧（プレイヤー画面が参照する終端ノード）
 * - Studio のエンディング一覧（model/endings.ts）
 * - MCP の story_map ツール
 * - 実績解除条件（extra.achievements の endings）および組み込み関数 endings()
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

const SCRIPT = [
  "@choice",
  "- 眠る -> #sleep",
  "- 待つ -> #wait",
  "- 雨宿り -> #rain",
  "@end",
  "",
  "# sleep",
  "　眠った。",
  '@title-screen ending=bad title="沈黙"',
  "",
  "# wait",
  "　朝になった。",
  '@title-screen ending=good title="朝"',
  "",
  "# rain",
  "　雨が止んだ。",
  '@title-screen ending=other title="通り雨"',
  "",
].join("\n");

/** 選択肢インデックス → 到達するエンディング名（原文）。 */
const ROUTES = ["沈黙", "朝", "通り雨"] as const;
/** シーン ID → エンディング名（原文）。 */
const SCENES: Record<string, string> = { "start#sleep": "沈黙", "start#wait": "朝", "start#rain": "通り雨" };

const root = mkdtempSync(join(tmpdir(), "liminalia-endings-"));
/** テスト用プロジェクトを生成する（translated: true の場合は英語翻訳ファイルと英語の種別ラベル設定を追加する）。 */
function makeProject(name: string, translated: boolean): string {
  const dir = join(root, name);
  cpSync(TEMPLATE, dir, { recursive: true });
  rmSync(join(dir, "scenario"), { recursive: true, force: true });
  rmSync(join(dir, "tests"), { recursive: true, force: true });
  mkdirSync(join(dir, "scenario"));
  writeFileSync(join(dir, "scenario", "start.lim"), SCRIPT);
  const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
  Object.assign(config, {
    format: 3,
    playtest: { avoidEndings: ["bad"] },
    extra: { endings: true, achievements: [{ id: "bad_once", title: "眠りの果て", endings: "bad", goal: 1 }] },
    ...(translated ? { languages: ["ja", "en"] } : {}),
  });
  writeFileSync(join(dir, "liminalia.json"), JSON.stringify(config, null, 2));
  if (translated) {
    mkdirSync(join(dir, "lang"));
    const file: TranslationFile = {
      language: "en",
      lines: {
        [translationKey("start", "arg", "沈黙")]: { source: "沈黙", text: "Silence" },
        [translationKey("start", "arg", "朝")]: { source: "朝", text: "Morning" },
        [translationKey("start", "arg", "通り雨")]: { source: "通り雨", text: "Passing Shower" },
        [projectTextKey("眠りの果て")]: { source: "眠りの果て", text: "End of Sleep" },
      },
      ui: { "ending.kinds.bad": "Bad Ending" },
    };
    writeFileSync(join(dir, "lang", "en.json"), JSON.stringify(file, null, 2));
  }
  return dir;
}

let plain: string;
let translated: string;
const server = new McpServer([root]);
beforeAll(() => {
  plain = makeProject("plain", false);
  translated = makeProject("translated", true);
});
afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

async function quiet<T>(run: () => Promise<T>): Promise<{ value: T; out: string }> {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const value = await run();
    return { value, out: log.mock.calls.map((c) => String(c[0])).join("\n") };
  } finally {
    log.mockRestore();
  }
}

/** 翻訳済みプロジェクトの場合、Runtime に英語の Translator を設定する（エンディングの title を翻訳させるため）。 */
function english(dir: string, runtime: Runtime): void {
  if (dir !== translated) return;
  runtime.translator = createTranslator(JSON.parse(readFileSync(join(dir, "lang", "en.json"), "utf8")) as TranslationFile);
  runtime.language = "en";
}

let mcpId = 0;
/** 各参照箇所ごとに、query に一致したエンディング名（原文）の一覧を返す。 */
const SITES: Record<string, (dir: string, query: string) => Promise<string[]>> = {
  "録画と lim playtest の避ける指定": async (dir, q) => (await projectEndingTraps(loadProject(dir), [q])).map((s) => SCENES[s]!).filter(Boolean),
  "lim coverage の届いたエンディング": async (dir, q) => {
    const report = JSON.parse((await quiet(() => runCoverage(dir, 4, 1, 8, { json: true }))).out) as { route: { endings: Record<string, number>; kinds: Record<string, { reached: number; total: number }> } };
    // 種別ごとの到達数と、エンディング名から集計した件数が一致すること
    const names = Object.keys(report.route.endings).filter((n) => n.startsWith(`${q}「`));
    expect(report.route.kinds[q]?.reached ?? 0).toBe(names.length);
    return names.map((n) => /「(.+)」/.exec(n)![1]!);
  },
  "台本のテストの expect ending": async (dir, q) => {
    const ctx = await loadContext(dir);
    const text = ROUTES.map((_, i) => `# r${i}\nchoose ${i + 1}\nexpect ending ${q}\n`).join("\n");
    const out: string[] = [];
    for (const [i, test] of parseScenarioTests(text, "t.limtest").tests.entries()) {
      const r = await runScenarioTest(test, { entry: "start", loadSource: async (f) => readFileSync(join(dir, "scenario", `${f}.lim`), "utf8"), runtime: runtimeOptionsOf(ctx) });
      if (r.ok) out.push(ROUTES[i]!);
    }
    return out;
  },
  "フローチャートとおまけのエンディングの一覧": async (dir, q) => (await projectFlow(loadProject(dir))).scenes.flatMap((s) => (s.end?.ending === q ? [s.end.title ?? ""] : [])),
  "制作画面のエンディングの一覧": async (dir, q) => listEndings(await projectStoryMap(loadProject(dir)), null).flatMap((e) => (e.ending?.kind === q ? [e.ending.title ?? ""] : [])),
  "MCP の story_map": async (dir, q) => {
    const r = (await server.handle({ id: ++mcpId, method: "tools/call", params: { name: "story_map", arguments: { project: basename(dir) } } })) as { result: { content: { text?: string }[] } };
    const text = r.result.content.map((c) => c.text ?? "").join("\n");
    return [...text.matchAll(new RegExp(`エンディング ${q}「([^」]+)」`, "g"))].map((m) => m[1]!);
  },
  "実績と endings()": async (dir, q) => {
    const ctx = await loadContext(dir);
    let system = {};
    const out: string[] = [];
    let before = 0;
    for (const [i, title] of ROUTES.entries()) {
      const host = new HeadlessHost({ loadSource: async (f) => readFileSync(join(dir, "scenario", `${f}.lim`), "utf8"), choices: [i] });
      const runtime = new Runtime(host, runtimeOptionsOf(ctx));
      runtime.system = system;
      english(dir, runtime);
      await runtime.start("start");
      system = runtime.system;
      const now = runtime.eval(parseExpr(`endings(${JSON.stringify(q)})`)) as number;
      if (now > before) out.push(title);
      before = now;
      // 到達数に応じた実績解除の検証（bad エンディングに 1 回到達で bad_once が解除される）
      if (q === "bad") expect(Object.keys((system as { achievements?: object }).achievements ?? {}), title).toEqual(now > 0 ? ["bad_once"] : []);
    }
    expect(Object.keys((system as Record<string, object>)[ENDINGS_KEY] ?? {})).toHaveLength(3);
    return out;
  },
};

describe("エンディングを引く所", () => {
  for (const [site, find] of Object.entries(SITES)) {
    it(`${site}: 種類で引き、訳した作品でも同じ`, async () => {
      for (const dir of [plain, translated]) {
        const label = dir === plain ? "原文の作品" : "訳した作品";
        expect(await find(dir, "bad"), label).toEqual(["沈黙"]);
        expect(await find(dir, "good"), label).toEqual(["朝"]);
        expect(await find(dir, "other"), label).toEqual(["通り雨"]);
        expect(await find(dir, "true"), label).toEqual([]);
      }
    }, 120_000);
  }

  it("@define の中に書いた終わる命令もエンディングに数える", () => {
    const src = ["@define end-roll()", '  @title-screen ending=bad title="沈黙"', "@end", "", "# start", "　始まり。", "@with end-roll", "@end"].join("\n");
    const registry = createRegistry(CORE_COMMANDS);
    const sites = endingSites(new Map([["start", { script: parse(src, "start") }]]), registry, endingKinds(undefined));
    expect([...sites.keys()]).toEqual(["start:2"]);
    expect(sites.get("start:2")?.ref?.kind).toBe("bad");
  });

  it("下書き（// lim: draft）の終わる命令は数えない", () => {
    const draft = ["// lim: draft", '@title-screen ending=bad title="草案"'].join("\n");
    const registry = createRegistry(CORE_COMMANDS);
    const sites = endingSites(new Map([["start", { script: parse("# start\n　始まり。", "start") }], ["draft", { script: parse(draft, "draft") }]]), registry, endingKinds(undefined));
    expect([...sites.keys()]).toEqual([]);
  });

  it("組み込みと同じ名前の @define があると、その名前の命令はエンディングに数えない（実行時はマクロが優先。@use したファイルのマクロも同じ）", () => {
    const registry = createRegistry(CORE_COMMANDS);
    const shadowed = parse(["@define title-screen()", "　マクロの中。", "@end", "", "# start", "　始まり。", "@title-screen"].join("\n"), "start");
    expect([...endingSites(new Map([["start", { script: shadowed }]]), registry, endingKinds(undefined)).keys()]).toEqual([]);
    const common = parse("@define title-screen()\n　中。\n@end", "common");
    const used = parse("@use common\n\n# start\n　始まり。\n@title-screen", "start");
    expect([...endingSites(new Map([["common", { script: common }], ["start", { script: used }]]), registry, endingKinds(undefined)).keys()]).toEqual([]);
  });

  it("避ける指定は、種類の文言（BAD END）と名前に含む文字でも引ける（訳ではなく原文）", async () => {
    for (const dir of [plain, translated]) {
      const traps = (q: string) => SITES["録画と lim playtest の避ける指定"]!(dir, q);
      expect(await traps("BAD END")).toEqual(["沈黙"]);
      expect(await traps("通り")).toEqual(["通り雨"]);
      expect(await traps("Silence")).toEqual([]);
    }
  });
});
