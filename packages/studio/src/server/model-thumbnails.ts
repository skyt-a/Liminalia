import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { containedPath } from "@liminalia/project/contained-path";
import type { Project } from "@liminalia/project";
import { MODEL_THUMBNAIL_LIMIT, isModelThumbnailPng, type ModelThumbnail, type ModelThumbnailAsset } from "../model-thumbnail.ts";
import { writeAtomic } from "./versions.ts";

const CACHE_VERSION = 1;
const digest = /^[a-f0-9]{64}$/;
const folders = new Set(["characters", "images", "others"]);

interface CacheEntry extends ModelThumbnail {
  version: number;
  signature: string;
  stamps: string[];
}

function cacheFile(project: Project, slot: string): string | null {
  if (project.restricted || !digest.test(slot)) return null;
  const path = join(project.root, ".liminalia", "model-thumbnails", `${slot}.json`);
  return containedPath(project.root, path) ? path : null;
}

/** 描画時に実際に読み込まれた全関連ファイル（別フォルダの参照テクスチャ等を含む）の更新時刻を照合する。 */
function stamps(project: Project, assets: ModelThumbnailAsset[], before = Infinity): string[] | null {
  if (!Array.isArray(assets) || assets.length === 0 || assets.length > 512) return null;
  try {
    const files = assets.map((asset) => {
      if (!asset || !folders.has(asset.kind) || typeof asset.path !== "string" || !asset.path || asset.path.length > 2048) throw new Error();
      const folder = join(project.paths.assets, asset.kind);
      const path = resolve(folder, asset.path);
      if (!containedPath(folder, path)) throw new Error();
      return path;
    });
    const stats = [...files, ...project.plugins.map((path) => join(path, "package.json"))].map((path) => statSync(path));
    if (stats.some((stat) => !stat.isFile() || stat.mtimeMs > before || stat.ctimeMs > before)) return null;
    return stats.map((stat) => `${stat.size}/${stat.mtimeMs}/${stat.ctimeMs}`);
  } catch {
    // 関連素材が移動または削除されていればキャッシュ済みサムネイルを無効とする
    return null;
  }
}

export function readModelThumbnail(project: Project, slot: string, signature: string): string | null {
  const path = cacheFile(project, slot);
  if (!path || !digest.test(signature)) return null;
  try {
    if (statSync(path).size > MODEL_THUMBNAIL_LIMIT) return null;
    const entry = JSON.parse(readFileSync(path, "utf8")) as CacheEntry;
    if (entry.version !== CACHE_VERSION || entry.signature !== signature || !isModelThumbnailPng(entry.png)) return null;
    const now = stamps(project, entry.assets);
    return now && Array.isArray(entry.stamps) && now.length === entry.stamps.length && now.every((stamp, i) => stamp === entry.stamps[i]) ? entry.png : null;
  } catch {
    // キャッシュが存在しない、または破損している場合は再生成させる
    return null;
  }
}

export function storeModelThumbnail(project: Project, slot: string, signature: string, started: number, thumbnail: ModelThumbnail): void {
  const path = cacheFile(project, slot);
  if (!path || !digest.test(signature) || !Number.isFinite(started) || started <= 0 || started > Date.now() || !isModelThumbnailPng(thumbnail?.png)) return;
  const observed = stamps(project, thumbnail.assets, started);
  if (!observed) return;
  const entry: CacheEntry = { version: CACHE_VERSION, signature, png: thumbnail.png, assets: thumbnail.assets, stamps: observed };
  writeAtomic(path, JSON.stringify(entry));
}
