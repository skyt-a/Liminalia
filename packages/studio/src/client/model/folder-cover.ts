import type { Cast, CastVariant } from "@liminalia/lang";
import { isImage } from "./assets.ts";

/**
 * 素材一覧のフォルダカードに表示する代表サムネイル（カバー画像）を選出する。
 *
 * 1. `characters` カテゴリで `cast.json` 定義がある場合、そのフォルダ配下の画像を使用するキャストの既定立ち絵セットの通常差分（`normal` / `default` 等）を優先する。
 * 2. それ以外のフォルダ（背景・画像・`cast.json` 未登録の立ち絵フォルダ等）でも、配下に画像があれば代表ファイル名（`normal` / `default` / `cover` / `thumb` / `icon` 等）→ 浅い階層 → 名前順で1枚選ぶ。
 * 3. 配下に画像が存在しないフォルダ（音声のみ・動画のみ・空フォルダ）は除外し、標準フォルダアイコンを表示させる。
 */

const EXACT_COVER_STEMS = new Set(["normal", "default", "cover", "thumb", "thumbnail", "icon"]);
const PREFIX_COVER_RE = /^(?:normal|default)(?:[_\-\s\d]|$)/i;
const CONTAINS_COVER_RE = /(?:normal|standing|base)/i;

function stemOf(path: string): string {
  const slash = path.lastIndexOf("/");
  const file = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = file.lastIndexOf(".");
  return (dot > 0 ? file.slice(0, dot) : file).toLowerCase();
}

function variantRank(name: string): number {
  const low = name.toLowerCase();
  if (low === "normal" || low === "default") return 0;
  if (PREFIX_COVER_RE.test(low)) return 1;
  if (low.includes("normal")) return 2;
  return 3;
}

function pickVariantInDir(
  variants: Readonly<Record<string, CastVariant>>,
  prefix: string,
  pathSet: ReadonlySet<string>,
): string | null {
  let bestPath: string | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const [name, variant] of Object.entries(variants)) {
    const img = variant?.image;
    if (typeof img !== "string" || !img.startsWith(prefix) || !isImage(img) || !pathSet.has(img)) continue;
    const rank = variantRank(name);
    if (rank < bestRank) {
      bestRank = rank;
      bestPath = img;
      if (rank === 0) break;
    }
  }
  return bestPath;
}

function pickFromCast(dir: string, cast: Cast, pathSet: ReadonlySet<string>): string | null {
  const prefix = `${dir}/`;
  let fallback: string | null = null;
  for (const entry of Object.values(cast)) {
    const apps = entry?.appearances;
    if (!apps) continue;
    const defaultApp = apps.default ?? Object.values(apps)[0];
    if (defaultApp?.variants) {
      const hit = pickVariantInDir(defaultApp.variants, prefix, pathSet);
      if (hit) return hit;
    }
    if (!fallback) {
      for (const app of Object.values(apps)) {
        if (!app?.variants) continue;
        const hit = pickVariantInDir(app.variants, prefix, pathSet);
        if (hit) {
          fallback = hit;
          break;
        }
      }
    }
  }
  return fallback;
}

function fileScore(rel: string): [number, number, string] {
  const stem = stemOf(rel);
  const nameScore = EXACT_COVER_STEMS.has(stem) ? 0 : PREFIX_COVER_RE.test(stem) ? 1 : CONTAINS_COVER_RE.test(stem) ? 2 : 3;
  let depth = 0;
  for (let i = 0; i < rel.length; i++) if (rel.charCodeAt(i) === 47) depth++;
  return [nameScore, depth, rel];
}

function compareScore(a: readonly [number, number, string], b: readonly [number, number, string]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0;
}

export function resolveFolderCovers(
  kind: string,
  dirs: readonly string[],
  paths: readonly string[],
  cast?: Cast | null,
): Map<string, string> {
  const covers = new Map<string, string>();
  if (dirs.length === 0 || paths.length === 0) return covers;

  const dirSet = new Set(dirs);
  const pathSet = new Set<string>();
  const bestByDir = new Map<string, { path: string; score: [number, number, string] }>();

  for (const path of paths) {
    if (!isImage(path)) continue;
    pathSet.add(path);
    let slash = path.indexOf("/");
    while (slash !== -1) {
      const d = path.slice(0, slash);
      if (dirSet.has(d)) {
        const rel = path.slice(slash + 1);
        const score = fileScore(rel);
        const prev = bestByDir.get(d);
        if (!prev || compareScore(score, prev.score) < 0) {
          bestByDir.set(d, { path, score });
        }
      }
      slash = path.indexOf("/", slash + 1);
    }
  }

  for (const dir of dirs) {
    if (kind === "characters" && cast) {
      const fromCast = pickFromCast(dir, cast, pathSet);
      if (fromCast) {
        covers.set(dir, fromCast);
        continue;
      }
    }
    const best = bestByDir.get(dir);
    if (best) covers.set(dir, best.path);
  }
  return covers;
}
