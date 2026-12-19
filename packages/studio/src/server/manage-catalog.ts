import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@liminalia/lang";
import { containedPath } from "@liminalia/project/contained-path";
import type { CatalogInstallResult, CatalogPluginInfo } from "../protocol.ts";
import { compareVersions, readCatalog, stagePlugin, type CatalogItem } from "./catalog.ts";
import { writeConfigText } from "./manage-shared.ts";
import { BACKUP_DIR, compareVersionIds, versionStamp, versionTime } from "./versions.ts";
import { HISTORY_DIR, StudioError, type StudioWorkspace } from "./workspace.ts";

const PLUGIN_BACKUP_KEEP = 3;

function installedCatalogPlugin(root: string, item: CatalogItem): { version: string | null; other?: string } {
  const dest = join(root, "plugins", item.entry.id);
  const stat = lstatSync(dest, { throwIfNoEntry: false });
  if (!stat) return { version: null };
  if (!stat.isDirectory() || !containedPath(root, join(dest, "package.json"))) return { version: null, other: item.entry.id };
  try {
    const pkg = JSON.parse(readFileSync(join(dest, "package.json"), "utf8")) as { name?: string; version?: string };
    return pkg.name === item.packageName ? { version: pkg.version ?? "" } : { version: null, other: pkg.name ?? item.entry.id };
  } catch {
    // package.json を読み取れない既存フォルダは別プラグインとみなして上書きを回避する
    return { version: null, other: item.entry.id };
  }
}

function unavailableReason(item: CatalogItem): string | undefined {
  if (item.download && item.download.api > PLUGIN_API_VERSION) return "このプラグインをインストールするには Liminalia の更新が必要です";
  if (item.dir || item.download) return undefined;
  const { folder } = item.entry;
  return `プラグインのフォルダ（${folder}）が見つかりません`;
}

export async function catalogPlugins(ws: StudioWorkspace, catalog?: string): Promise<CatalogPluginInfo[]> {
  const items = await readCatalog(catalog);
  const specs = ws.readConfig().plugins ?? [];
  return items.map((item) => {
    const { entry } = item;
    const installed = installedCatalogPlugin(ws.project.root, item);
    const unavailable = unavailableReason(item);
    const error = unavailable ?? (installed.other ? `plugins/${entry.id} に別のプラグイン（${installed.other}）があるためインストールできません` : undefined);
    return {
      id: entry.id,
      name: entry.name,
      nameEn: entry.nameEn,
      description: entry.description,
      descriptionEn: entry.descriptionEn,
      ...(entry.category ? { category: entry.category } : {}),
      ...(entry.scope ? { scope: entry.scope } : {}),
      ...(entry.tags ? { tags: entry.tags } : {}),
      ...(entry.commands ? { commands: entry.commands } : {}),
      version: item.version,
      entries: item.entries,
      installed: installed.version,
      added: specs.includes(`./plugins/${entry.id}`),
      update: installed.version !== null && item.version !== "" && compareVersions(item.version, installed.version) > 0,
      ...(error ? { error } : {}),
      ...(unavailable ? { unavailable: true as const } : {}),
    };
  });
}

/** プラグインの取得と検証が完了してから既存バージョンを退避し、`liminalia.json` の plugins に登録する。 */
export async function installPlugin(root: string, id: string, catalog?: string): Promise<CatalogInstallResult> {
  const item = (await readCatalog(catalog)).find((i) => i.entry.id === id);
  if (!item) throw new StudioError(404, `公式のプラグイン ${id} はありません`);
  const unavailable = unavailableReason(item);
  if (unavailable) throw new StudioError(409, unavailable);
  const parent = join(root, "plugins");
  const dest = join(parent, id);
  const backups = join(root, BACKUP_DIR, "plugins");
  const spec = `./plugins/${id}`;
  const configFile = join(root, "liminalia.json");
  const checkDestination = () => {
    if (![parent, backups, configFile, join(root, HISTORY_DIR, "@config")].every((path) => containedPath(root, path))) {
      throw new StudioError(409, "プラグインの保存先がプロジェクトの外を指しています");
    }
    const { other } = installedCatalogPlugin(root, item);
    if (other) throw new StudioError(409, `plugins/${id} に別のプラグイン（${other}）があります。フォルダの名前を変更してからインストールしてください`);
  };
  checkDestination();
  mkdirSync(parent, { recursive: true });
  const staged = join(parent, `.install-${randomUUID()}`);
  mkdirSync(staged);
  try {
    await stagePlugin(item, staged);
    checkDestination();
    let backup: string | undefined;
    let moved = false;
    try {
      if (existsSync(dest)) {
        mkdirSync(backups, { recursive: true });
        const stamp = versionStamp(new Date());
        backup = join(backups, `${id}-${stamp}`);
        for (let n = 1; lstatSync(backup, { throwIfNoEntry: false }); n++) backup = join(backups, `${id}-${stamp}-${n}`);
        renameSync(dest, backup);
      }
      renameSync(staged, dest);
      moved = true;
      const config = JSON.parse(readFileSync(configFile, "utf8")) as { plugins?: string[] };
      const specs = config.plugins ?? [];
      if (!specs.includes(spec)) writeConfigText({ project: { root } }, `${JSON.stringify({ ...config, plugins: [...specs, spec] }, null, 2)}\n`);
    } catch (error) {
      if (moved) rmSync(dest, { recursive: true, force: true });
      if (backup && existsSync(backup)) renameSync(backup, dest);
      throw error;
    }
    if (backup) {
      try {
        const prefix = `${id}-`;
        const ids = readdirSync(backups)
          .filter((name) => name.startsWith(prefix))
          .map((name) => name.slice(prefix.length))
          .filter((stamp) => versionTime(stamp) !== null)
          .sort((a, b) => compareVersionIds(b, a));
        for (const stamp of ids.slice(PLUGIN_BACKUP_KEEP)) rmSync(join(backups, prefix + stamp), { recursive: true, force: true });
      } catch (error) {
        console.warn(`[プラグイン] 公式のプラグイン ${id} の古いバックアップを整理できませんでした`, error);
      }
    }
    return { spec, version: item.version };
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}
