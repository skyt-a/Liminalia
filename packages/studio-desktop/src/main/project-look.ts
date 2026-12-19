import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { nativeImage } from "electron";
import { chooseCover, storyLineAt, type StoryLine } from "@liminalia/studio/project-look";
import type { RecentLook } from "../shared/welcome-api.ts";
import { readJsonFile } from "./store.ts";

/**
 * スタート画面のプロジェクト一覧に表示するサムネイル画像と冒頭テキストをプロジェクトフォルダから抽出する。
 * スタート画面からローカルファイルを直接参照させないよう、画像は data URL に変換して返す。
 * カバー画像は liminalia.json の ui.title.background を優先し、未設定なら assets/backgrounds 配下から選択する。
 */

const COVER_WIDTH = 1280;
const RAW_LIMIT = 6 * 1024 * 1024;
const LIST_LIMIT = 5000;

interface ProjectConfig {
  entry?: unknown;
  paths?: { assets?: unknown; scenario?: unknown };
  ui?: { title?: { background?: unknown } };
}

const covers = new Map<string, { mtime: number; url: string | null }>();

function inside(root: string, path: string): string | null {
  const full = resolve(root, path);
  return full.startsWith(`${root}${sep}`) ? full : null;
}

function listImages(dir: string, depth = 3, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    // 読み取れないディレクトリはスキップする（スタート画面用のカバー画像候補探索のみのため）
    return out;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (out.length >= LIST_LIMIT) break;
    if (e.name.startsWith(".")) continue;
    if (e.isFile()) out.push(join(dir, e.name));
    else if (e.isDirectory() && depth > 0) listImages(join(dir, e.name), depth - 1, out);
  }
  return out;
}

function coverFile(root: string, config: ProjectConfig): string | null {
  const assets = inside(root, typeof config.paths?.assets === "string" ? config.paths.assets : "assets");
  if (!assets) return null;
  const backgrounds = join(assets, "backgrounds");
  const named = config.ui?.title?.background;
  if (typeof named === "string") {
    const full = resolve(backgrounds, named);
    if (full.startsWith(`${root}${sep}`) && existsSync(full)) return full;
  }
  const chosen = chooseCover(listImages(backgrounds).map((f) => relative(backgrounds, f)));
  return chosen ? join(backgrounds, chosen) : null;
}

/** PNG / JPEG 画像は縮小して JPEG の data URL に変換する。nativeImage が未対応の形式（WebP 等）はそのまま data URL 化する。 */
function coverUrl(file: string): string | null {
  const stat = statSync(file);
  const known = covers.get(file);
  if (known?.mtime === stat.mtimeMs) return known.url;
  const ext = extname(file).slice(1).toLowerCase();
  let url: string | null = null;
  if (ext === "png" || ext === "jpg" || ext === "jpeg") {
    const image = nativeImage.createFromPath(file);
    if (!image.isEmpty()) {
      const small = image.getSize().width > COVER_WIDTH ? image.resize({ width: COVER_WIDTH, quality: "good" }) : image;
      url = `data:image/jpeg;base64,${small.toJPEG(84).toString("base64")}`;
    }
  } else if (stat.size <= RAW_LIMIT) {
    url = `data:image/${ext};base64,${readFileSync(file).toString("base64")}`;
  }
  covers.set(file, { mtime: stat.mtimeMs, url });
  return url;
}

/** 前回開いていた行（.liminalia/studio.json の lastOpen）、なければエントリポイント先頭の最初の本文行を抽出する。 */
function storyLine(root: string, config: ProjectConfig): StoryLine | null {
  const scenario = inside(root, typeof config.paths?.scenario === "string" ? config.paths.scenario : "scenario");
  if (!scenario) return null;
  const read = (file: string, line: number, resume: boolean): StoryLine | null => {
    const path = resolve(scenario, file.endsWith(".lim") ? file : `${file}.lim`);
    if (!path.startsWith(`${scenario}${sep}`) || !existsSync(path)) return null;
    return storyLineAt(readFileSync(path, "utf8"), line, file, resume);
  };
  const last = (readJsonFile(join(root, ".liminalia/studio.json")) as { lastOpen?: { file?: unknown; line?: unknown } } | undefined)?.lastOpen;
  const resumed = typeof last?.file === "string" && typeof last.line === "number" ? read(last.file, last.line, true) : null;
  if (resumed) return resumed;
  return read(typeof config.entry === "string" ? config.entry : "start", 1, false);
}

export function projectLook(root: string): RecentLook {
  try {
    const config = readJsonFile(join(root, "liminalia.json")) as ProjectConfig | undefined;
    if (!config) return { cover: null, story: null };
    const file = coverFile(root, config);
    return { cover: file ? coverUrl(file) : null, story: storyLine(root, config) };
  } catch {
    // プレビュー情報の抽出に失敗してもスタート画面自体の表示は妨げない
    return { cover: null, story: null };
  }
}
