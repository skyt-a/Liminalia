import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadProject } from "@liminalia/project";
import { StudioWorkspace } from "../src/server/workspace.ts";
import { listPlugins } from "../src/server/manage.ts";
import { catalogPlugins, installPlugin } from "../src/server/manage-catalog.ts";
import { catalogDir, compareVersions, readLocalCatalog } from "../src/server/catalog.ts";

/** 公式プラグインカタログ（ローカルおよび公開リリースからのインストール）のテスト。カタログとプラグインは一時ディレクトリに作成する。 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let work: string;
let project: string;
let catalog: string;
let ws: StudioWorkspace;

/** カタログディレクトリ配下に配置するダミープラグイン（src、test、node_modules を含む）を作成する。 */
function writePlugin(dir: string, version: string): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  mkdirSync(join(dir, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "liminalia-ai", version, type: "module", exports: { "./studio": "./src/studio.ts", "./studio-server": "./src/studio-server.ts" } }));
  writeFileSync(join(dir, "src", "studio.ts"), `export default { name: "ai", version: "${version}" };\n`);
  writeFileSync(join(dir, "src", "studio-server.ts"), "export default {};\n");
  writeFileSync(join(dir, "test", "a.test.ts"), "");
  writeFileSync(join(dir, "node_modules", "dep", "index.js"), "");
}

function writeCatalog(plugins: unknown[]): void {
  writeFileSync(join(catalog, "catalog.json"), JSON.stringify({ plugins }));
}

const AI = { id: "ai", name: "AI 相談", nameEn: "AI consultation", description: "説明", descriptionEn: "About", folder: "ai" };

beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "liminalia-catalog-"));
  project = join(work, "project");
  catalog = join(work, "catalog");
  cpSync(TEMPLATE, project, { recursive: true });
  mkdirSync(catalog);
  writePlugin(join(catalog, "ai"), "0.1.0");
  writeCatalog([AI]);
  ws = await StudioWorkspace.open(loadProject(project));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(work, { recursive: true, force: true });
});

describe("一覧", () => {
  it("版と入口はフォルダの package.json から求める。入れていなければ installed は null", async () => {
    expect(await catalogPlugins(ws, catalog)).toEqual([
      { id: "ai", name: "AI 相談", nameEn: "AI consultation", description: "説明", descriptionEn: "About", version: "0.1.0", entries: ["studio", "studio-server"], installed: null, added: false, update: false },
    ]);
  });

  it("フォルダが無いものは error を付けて並べる。一覧が無ければ空", async () => {
    writeCatalog([{ ...AI, folder: "missing", folderEnv: "LIMINALIA_TEST_NONE" }]);
    expect((await catalogPlugins(ws, catalog))[0]).toMatchObject({ id: "ai", error: expect.stringMatching(/missing/) });
    expect(await catalogPlugins(ws, join(work, "none"))).toEqual([]);
  });

  it("folderEnv の環境変数があればそのフォルダを使う。id の形が誤っていれば読まない", () => {
    writePlugin(join(work, "elsewhere"), "0.3.0");
    writeCatalog([{ ...AI, folder: "missing", folderEnv: "LIMINALIA_TEST_AI" }]);
    expect(readLocalCatalog(catalog, { LIMINALIA_TEST_AI: join(work, "elsewhere") })[0]).toMatchObject({ dir: join(work, "elsewhere"), version: "0.3.0" });
    writeCatalog([{ ...AI, id: "../x" }]);
    expect(() => readLocalCatalog(catalog)).toThrow(/使えません/);
  });

  it("LIMINALIA_PLUGIN_CATALOG でローカル一覧を選べる", () => {
    expect(catalogDir({ LIMINALIA_PLUGIN_CATALOG: catalog })).toBe(catalog);
    expect(catalogDir({})).toBeNull();
  });

  it("版は数として比べる", () => {
    expect(compareVersions("0.10.0", "0.9.1")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0")).toBe(0);
    expect(compareVersions("0.1.0", "0.2.0")).toBeLessThan(0);
  });
});

describe("入れる", () => {
  it("plugins/<id> に写し（node_modules・test は写さない）、liminalia.json に足す", async () => {
    expect(await installPlugin(project, "ai", catalog)).toEqual({ spec: "./plugins/ai", version: "0.1.0" });
    const dest = join(project, "plugins", "ai");
    expect(readdirSync(dest).sort()).toEqual(["package.json", "src"]);
    expect(JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")).plugins).toEqual(["./plugins/ai"]);
    expect(listPlugins(ws)).toMatchObject([{ spec: "./plugins/ai", name: "liminalia-ai", entries: ["studio", "studio-server"], local: true }]);
    expect((await catalogPlugins(ws, catalog))[0]).toMatchObject({ installed: "0.1.0", added: true, update: false });
  });

  it("新しい版があれば update。入れ直すと前の版を .liminalia/backups/plugins に残し、plugins は重ねない", async () => {
    await installPlugin(project, "ai", catalog);
    writeFileSync(join(project, "plugins", "ai", "mine.txt"), "書き手のメモ");
    writePlugin(join(catalog, "ai"), "0.2.0");
    expect((await catalogPlugins(ws, catalog))[0]).toMatchObject({ version: "0.2.0", installed: "0.1.0", update: true });
    expect((await installPlugin(project, "ai", catalog)).version).toBe("0.2.0");
    expect(readFileSync(join(project, "plugins", "ai", "src", "studio.ts"), "utf8")).toContain("0.2.0");
    expect(existsSync(join(project, "plugins", "ai", "mine.txt"))).toBe(false);
    const backups = readdirSync(join(project, ".liminalia", "backups", "plugins"));
    expect(backups).toHaveLength(1);
    expect(existsSync(join(project, ".liminalia", "backups", "plugins", backups[0]!, "mine.txt"))).toBe(true);
    expect(JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")).plugins).toEqual(["./plugins/ai"]);
    expect((await catalogPlugins(ws, catalog))[0]).toMatchObject({ installed: "0.2.0", update: false });
  });

  it("フォルダはあるが liminalia.json に無ければ added は false。入れると足す", async () => {
    await installPlugin(project, "ai", catalog);
    writeFileSync(join(project, "liminalia.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(project, "liminalia.json"), "utf8")), plugins: undefined }));
    expect((await catalogPlugins(ws, catalog))[0]).toMatchObject({ installed: "0.1.0", added: false });
    await installPlugin(project, "ai", catalog);
    expect((await catalogPlugins(ws, catalog))[0]).toMatchObject({ added: true });
  });

  it("plugins/<id> に別のプラグインがあれば入れない。一覧に無い id も入れない", async () => {
    mkdirSync(join(project, "plugins", "ai"), { recursive: true });
    writeFileSync(join(project, "plugins", "ai", "package.json"), JSON.stringify({ name: "my-ai", version: "1.0.0" }));
    expect((await catalogPlugins(ws, catalog))[0]).toMatchObject({ installed: null, error: expect.stringMatching(/my-ai/) });
    await expect(installPlugin(project, "ai", catalog)).rejects.toThrow(/別のプラグイン/);
    await expect(installPlugin(project, "none", catalog)).rejects.toThrow(/ありません/);
  });
});

it("旧版用の一覧から標準搭載済みの機能を除き、既存の設定は変えない", async () => {
  writeCatalog([AI, { ...AI, id: "std-adventure" }]);
  const config = join(project, "liminalia.json");
  const before = readFileSync(config, "utf8");
  expect((await catalogPlugins(ws, catalog)).map((item) => item.id)).toEqual(["ai"]);
  await expect(installPlugin(project, "std-adventure", catalog)).rejects.toThrow(/ありません/);
  expect(readFileSync(config, "utf8")).toBe(before);
});

it("公開リリースから取得し、ハッシュやパスが不正なダウンロードはプロジェクトに反映しない", async () => {
  const pkg = { name: "liminalia-ai", version: "0.2.0", liminalia: { api: 8 }, exports: { "./studio": "./src/studio.ts" } };
  const payload = (files: Record<string, string>) => JSON.stringify({
    schemaVersion: 1,
    files: Object.entries(files).map(([path, value]) => ({ path, base64: Buffer.from(value).toString("base64") })),
  });
  const source = payload({ "package.json": JSON.stringify(pkg), "src/studio.ts": "export default {};" });
  const badPath = payload({ "../bad.txt": "escape" });
  const manifest = { name: AI.name, packageName: pkg.name, version: pkg.version, entries: ["studio"], api: 8, release: "v0.1.0" };
  const entry = (id: string, published: string) => ({ id, ...manifest, sha256: createHash("sha256").update(published).digest("hex") });
  let served = "invalid";
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("/latest/download/catalog.json")) return Response.json({
      schemaVersion: 1, plugins: [entry("ai", source), entry("std-fx", source), entry("invalid-path", badPath), { ...entry("future", source), api: 999 }],
    });
    if (url.endsWith("/download/v0.1.0/ai.limplugin.json")) return new Response(served);
    if (url.endsWith("/download/v0.1.0/invalid-path.limplugin.json")) return new Response(badPath);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);

  await installPlugin(project, "ai", catalog);
  expect(await catalogPlugins(ws)).toMatchObject([
    { id: "ai", installed: "0.1.0", update: true },
    { id: "invalid-path", installed: null },
    { id: "future", unavailable: true },
  ]);
  await expect(installPlugin(project, "future")).rejects.toThrow(/更新/);
  await expect(installPlugin(project, "ai")).rejects.toThrow(/ダウンロード/);
  await expect(installPlugin(project, "invalid-path")).rejects.toThrow(/ダウンロード/);
  expect(readdirSync(join(project, "plugins"))).toEqual(["ai"]);
  expect(listPlugins(ws)[0]).toMatchObject({ version: "0.1.0" });

  served = source;
  expect(await installPlugin(project, "ai")).toEqual({ spec: "./plugins/ai", version: "0.2.0" });
  expect(listPlugins(ws)[0]).toMatchObject({ version: "0.2.0" });
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("catalog.json"))).toHaveLength(1);
});
