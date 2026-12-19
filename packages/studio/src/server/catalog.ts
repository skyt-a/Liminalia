import { RETIRED_BUILTIN_PLUGINS } from "@liminalia/project";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { PluginCategory, PluginScope } from "../protocol.ts";

export const RELEASES = "https://github.com/skyt-a/liminalia-plugin/releases";
const RELEASE = /^v[0-9]+\.[0-9]+\.[0-9]+$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_CATALOG_BYTES = 256 * 1024;
const MAX_PLUGIN_BYTES = 8 * 1024 * 1024;
const CACHE_MS = 60_000;

export const CATALOG_ENV = "LIMINALIA_PLUGIN_CATALOG";
const CATALOG_FILE = "catalog.json";
/** プラグインコピー時に除外するディレクトリ・ファイル名（導入先プロジェクトでは不要なもの）。 */
const CATALOG_SKIP = new Set(["node_modules", ".git", "test", "tests", "__tests__", ".DS_Store"]);
/** プラグインのエントリポイント種別一覧。 */
const ENTRIES = ["commands", "web", "import", "studio", "studio-server", "cli", "build"] as const;
/** プラグインカテゴリの許容値セット。 */
const CATEGORIES = new Set<PluginCategory>(["effects", "gameplay", "studio", "import", "publishing", "ai", "motion"]);
/** プラグイン適用スコープの許容値セット。 */
const SCOPES = new Set<PluginScope>(["project", "tool"]);
/** プラグイン ID の許容パターン（そのまま `plugins/<id>` ディレクトリ名になる）。 */
const ID = /^[a-z][a-z0-9-]*$/;

export interface CatalogEntry {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  category?: PluginCategory;
  scope?: PluginScope;
  tags?: string[];
  commands?: string[];
  version?: string;
  folder?: string;
  folderEnv?: string;
  entries?: string[];
}

function optionalCategory(v: unknown): PluginCategory | undefined {
  return typeof v === "string" && CATEGORIES.has(v as PluginCategory) ? (v as PluginCategory) : undefined;
}

function optionalScope(v: unknown): PluginScope | undefined {
  return typeof v === "string" && SCOPES.has(v as PluginScope) ? (v as PluginScope) : undefined;
}

function optionalStrings(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const list = v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
  return list.length > 0 ? list : undefined;
}

/** 読み込んだカタログの 1 項目。dir はローカルコピー元ディレクトリ（リモート配布の場合は null）。 */
export interface CatalogItem {
  entry: CatalogEntry;
  dir: string | null;
  download?: { release: string; sha256: string; api: number; guideSha256?: string };
  /** コピー元パッケージの package.json 上の name（未指定時は id）。 */
  packageName: string;
  version: string;
  entries: string[];
}

/** 開発・テスト時にローカルのプラグインカタログディレクトリを参照する場合のパスを環境変数から解決する。 */
export function catalogDir(env: Record<string, string | undefined> = process.env): string | null {
  const given = env[CATALOG_ENV]?.trim();
  const dir = given ? resolve(given) : null;
  return dir && existsSync(join(dir, CATALOG_FILE)) ? dir : null;
}

/** ローカルカタログを読み込む。ディレクトリや catalog.json が存在しなければ空配列を返し、スキーマ不正なら例外を投げる。 */
export function readLocalCatalog(dir: string | null, env: Record<string, string | undefined> = process.env): CatalogItem[] {
  if (!dir) return [];
  const file = resolve(dir, CATALOG_FILE);
  if (!existsSync(file)) return [];
  const raw = JSON.parse(readFileSync(file, "utf8")) as { plugins?: unknown };
  if (!Array.isArray(raw.plugins)) throw new Error(`${file} に plugins の配列がありません`);
  const seen = new Set<string>();
  return raw.plugins.map((p: Partial<CatalogEntry>) => {
    if (typeof p.id !== "string" || !ID.test(p.id)) throw new Error(`${file} の id ${String(p.id)} は使えません（英小文字で始め、英小文字、数字、- だけ）`);
    if (seen.has(p.id)) throw new Error(`${file} に id ${p.id} が二つあります`);
    seen.add(p.id);
    const defaultFolder = existsSync(resolve(dir, "plugins", p.id, "package.json")) ? `plugins/${p.id}` : p.id;
    const rawFolder = typeof p.folder === "string" && p.folder ? p.folder : defaultFolder;
    const category = optionalCategory(p.category);
    const scope = optionalScope(p.scope);
    const tags = optionalStrings(p.tags);
    const commands = optionalStrings(p.commands);
    const entry: CatalogEntry = {
      id: p.id,
      name: String(p.name ?? p.id),
      nameEn: String(p.nameEn ?? p.name ?? p.id),
      description: String(p.description ?? ""),
      descriptionEn: String(p.descriptionEn ?? p.description ?? ""),
      folder: rawFolder,
      ...(category ? { category } : {}),
      ...(scope ? { scope } : {}),
      ...(tags ? { tags } : {}),
      ...(commands ? { commands } : {}),
      ...(typeof p.version === "string" ? { version: p.version } : {}),
      ...(typeof p.folderEnv === "string" ? { folderEnv: p.folderEnv } : {}),
      ...(Array.isArray(p.entries) ? { entries: p.entries.map(String) } : {}),
    };
    const fromEnv = entry.folderEnv ? env[entry.folderEnv]?.trim() : undefined;
    const folder = fromEnv ? resolve(fromEnv) : isAbsolute(rawFolder) ? rawFolder : resolve(dir, rawFolder);
    const pkgFile = resolve(folder, "package.json");
    if (!existsSync(pkgFile)) return { entry, dir: null, packageName: entry.id, version: entry.version ?? "", entries: entry.entries ?? [] };
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as { name?: string; version?: string; exports?: Record<string, unknown> };
    return {
      entry,
      dir: folder,
      packageName: pkg.name ?? entry.id,
      version: entry.version ?? pkg.version ?? "",
      entries: ENTRIES.filter((e) => pkg.exports?.[`./${e}`] !== undefined),
    };
  });
}

let officialCatalog: { until: number; items: Promise<CatalogItem[]> } | undefined;

/** 公式プラグインカタログを取得する（リモート取得結果は画面往復時に短時間キャッシュして再利用する）。 */
export async function readCatalog(dir = catalogDir()): Promise<CatalogItem[]> {
  if (dir) return readLocalCatalog(dir).filter((item) => !RETIRED_BUILTIN_PLUGINS.has(item.entry.id));
  if (officialCatalog && officialCatalog.until > Date.now()) return officialCatalog.items;
  const items = fetchBytes(`${RELEASES}/latest/download/catalog.json`, MAX_CATALOG_BYTES)
    .then((bytes) => parseOfficialCatalog(JSON.parse(bytes.toString("utf8"))))
    // 旧バージョン向けにカタログへ残っている本体統合済みプラグインは現行バージョンの導入候補から除外する
    .then((items) => items.filter((item) => !RETIRED_BUILTIN_PLUGINS.has(item.entry.id)))
    .catch((error: unknown) => {
      if (officialCatalog?.items === items) officialCatalog = undefined;
      throw new Error("公式のプラグイン一覧を取得できませんでした", { cause: error });
    });
  officialCatalog = { until: Date.now() + CACHE_MS, items };
  return items;
}

function parseOfficialCatalog(raw: { schemaVersion?: unknown; plugins?: unknown }): CatalogItem[] {
  if (raw?.schemaVersion !== 1 || !Array.isArray(raw.plugins)) throw new Error("Invalid plugin catalog");
  const seen = new Set<string>();
  return raw.plugins.map((p) => {
    if (!p || typeof p.id !== "string" || !ID.test(p.id) || seen.has(p.id)
      || typeof p.packageName !== "string" || !p.packageName
      || typeof p.version !== "string" || !RELEASE.test(`v${p.version}`)
      || typeof p.release !== "string" || !RELEASE.test(p.release)
      || typeof p.sha256 !== "string" || !SHA256.test(p.sha256)
      || !Number.isSafeInteger(p.api) || p.api < 1
      || !Array.isArray(p.entries) || !p.entries.length || !p.entries.every((e: unknown) => (ENTRIES as readonly unknown[]).includes(e))) {
      throw new Error("Invalid plugin catalog entry");
    }
    seen.add(p.id);
    const category = optionalCategory(p.category);
    const scope = optionalScope(p.scope);
    const tags = optionalStrings(p.tags);
    const commands = optionalStrings(p.commands);
    return {
      entry: {
        id: p.id,
        name: String(p.name ?? p.id),
        nameEn: String(p.nameEn ?? p.name ?? p.id),
        description: String(p.description ?? ""),
        descriptionEn: String(p.descriptionEn ?? p.description ?? ""),
        ...(category ? { category } : {}),
        ...(scope ? { scope } : {}),
        ...(tags ? { tags } : {}),
        ...(commands ? { commands } : {}),
      },
      packageName: p.packageName,
      version: p.version,
      entries: p.entries,
      dir: null,
      download: { release: p.release, sha256: p.sha256, api: p.api, ...(typeof p.guideSha256 === "string" && SHA256.test(p.guideSha256) ? { guideSha256: p.guideSha256 } : {}) },
    };
  });
}

export async function fetchBytes(url: string, limit: number): Promise<Buffer> {
  const controller = new AbortController();
  try {
    const response = await fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) throw new Error(`Download failed (HTTP ${response.status})`);
    const chunks: Uint8Array[] = [];
    let length = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw new Error("Download too large");
      chunks.push(value);
    }
    return Buffer.concat(chunks, length);
  } finally {
    controller.abort();
  }
}

/** プラグイン本体を取得・検証し、指定された一時ステージングディレクトリへ展開する。 */
export async function stagePlugin(item: CatalogItem, dir: string): Promise<void> {
  if (item.dir) {
    copyPluginFolder(item.dir, dir);
    return;
  }
  if (!item.download) throw new Error(`公式のプラグイン ${item.entry.id} のフォルダが見つかりません`);
  try {
    const bytes = await fetchBytes(`${RELEASES}/download/${item.download.release}/${item.entry.id}.limplugin.json`, MAX_PLUGIN_BYTES);
    if (createHash("sha256").update(bytes).digest("hex") !== item.download.sha256) throw new Error("Plugin checksum mismatch");
    const bundle = JSON.parse(bytes.toString("utf8")) as { schemaVersion?: unknown; files?: unknown };
    if (bundle?.schemaVersion !== 1 || !Array.isArray(bundle.files)) throw new Error("Invalid plugin download");
    for (const file of bundle.files) {
      if (!file || typeof file.path !== "string" || !file.path.split("/").every(safeFileName) || typeof file.base64 !== "string") throw new Error("Invalid plugin file");
      const content = Buffer.from(file.base64, "base64");
      if (content.toString("base64") !== file.base64) throw new Error("Invalid plugin file content");
      const dest = join(dir, file.path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, { flag: "wx" });
    }
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (pkg.name !== item.packageName || pkg.version !== item.version || pkg.liminalia?.api !== item.download.api
      || Object.keys(pkg.dependencies ?? {}).length || Object.keys(pkg.optionalDependencies ?? {}).length) throw new Error("Plugin manifest mismatch");
    const entries = ENTRIES.filter((e) => pkg.exports?.[`./${e}`] !== undefined);
    if (entries.length !== item.entries.length || !entries.every((e) => {
      const path = pkg.exports[`./${e}`];
      return item.entries.includes(e) && typeof path === "string" && path.startsWith("./")
        && path.slice(2).split("/").every(safeFileName) && existsSync(join(dir, path));
    })) throw new Error("Plugin exports mismatch");
  } catch (error) {
    throw new Error(`公式のプラグイン ${item.entry.id} をダウンロードできませんでした`, { cause: error });
  }
}

function safeFileName(name: string): boolean {
  return /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(name) && !name.endsWith(".")
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) && !CATALOG_SKIP.has(name.toLowerCase());
}

/** ローカルプラグインディレクトリをコピーする（node_modules・.git・test 等は除外）。 */
function copyPluginFolder(from: string, to: string): void {
  cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter: (src) => src === from || !CATALOG_SKIP.has(basename(src)),
  });
}

/** バージョン文字列を数値セグメント列として比較する（a の方が新しければ正の値を返す）。 */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}
