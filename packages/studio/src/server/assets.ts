import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { assetReferences, castAssetReferences, extraAssetReferences, itemAssetReferences, projectMacros, uiAssetReferences } from "@liminalia/lang";
import { assetAlwaysUsed, assetTextFiles, type CastFile, type ProjectConfig } from "@liminalia/project";
import type { AssetFolderListing, AssetUsage, AssetUse } from "../protocol.ts";
import { moreAssetUses, textAssetUses } from "./asset-uses.ts";
import { imageHeadSize } from "./image-head.ts";
import type { StudioWorkspace } from "./workspace.ts";

/** 書き込み直後のファイル（ファイルシステムの mtime 解像度内で再変更され得るもの）でキャッシュをバイパスする閾値（ミリ秒）。 */
const RACY_MS = 50;

const listCache = new WeakMap<StudioWorkspace, { rev: number; listing: AssetFolderListing[]; json?: string }>();
const usageCache = new WeakMap<StudioWorkspace, { cast: CastFile; config: ProjectConfig; stamp: string; usage: AssetUsage; json?: string }>();

/** 素材カテゴリフォルダ一覧（シナリオコマンドが参照する標準フォルダと、実際に素材ディレクトリ内に存在するフォルダの和集合）を返す。 */
export function assetKinds(ws: StudioWorkspace): string[] {
  const root = ws.project.paths.assets;
  const kinds = new Set(ws.assetFolders());
  if (existsSync(root)) for (const e of readdirSync(root, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".")) kinds.add(e.name);
  return [...kinds];
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 同期チェックと非同期 HTTP 一覧取得で共用する素材ディレクトリスキャナ。HTTP 配信時は途中でイベントループへ制御を譲り画像配信等をブロックしない。 */
function* scanAssets(ws: StudioWorkspace): Generator<void, AssetFolderListing[]> {
  const listing: AssetFolderListing[] = [];
  // 非同期の走査中に素材が変わっても、古い一覧に新しい変更番号を付けない。
  const revision = ws.assetListCacheEnabled ? ws.assetRevision : undefined;
  let entries = 0;
  for (const kind of assetKinds(ws)) {
    const root = join(ws.project.paths.assets, kind);
    const files: AssetFolderListing["files"] = [];
    const dirs: string[] = [];
    function* walk(dir: string, prefix: string): Generator<void> {
      if (prefix ? !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() : !existsSync(dir)) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name.startsWith(".")) continue;
        const p = join(dir, e.name);
        const rel = prefix + e.name;
        if (e.isDirectory()) {
          dirs.push(rel);
          yield* walk(p, rel + "/");
        } else if (e.isFile()) {
          const st = lstatSync(p, { throwIfNoEntry: false });
          if (st?.isFile()) {
            const size = imageHeadSize(p, st.mtimeMs, st.size, st);
            files.push({ path: rel, bytes: st.size, mtime: Math.trunc(st.mtimeMs), ...(size ?? {}) });
          }
        }
        if (++entries % 32 === 0) yield;
      }
    }
    yield* walk(root, "");
    listing.push({ kind, ...(revision !== undefined ? { revision } : {}), files: files.sort((a, b) => byName(a.path, b.path)), dirs: dirs.sort(byName) });
  }
  return listing;
}

function cachedListing(ws: StudioWorkspace) {
  const hit = ws.assetListCacheEnabled ? listCache.get(ws) : undefined;
  return hit?.rev === ws.assetRevision ? hit : undefined;
}

export function listAssets(ws: StudioWorkspace): AssetFolderListing[] {
  const hit = cachedListing(ws);
  if (hit) return hit.listing;
  const scan = scanAssets(ws);
  let chunk = scan.next();
  while (!chunk.done) chunk = scan.next();
  if (ws.assetListCacheEnabled) listCache.set(ws, { rev: ws.assetRevision, listing: chunk.value });
  return chunk.value;
}

const pendingLists = new WeakMap<StudioWorkspace, { rev: number; json: Promise<string> }>();

/** 初回の大規模素材一覧構築中もサムネイル配信や他 API の HTTP 応答をブロックしないよう非同期で JSON を組み立てる。 */
async function readListingJson(ws: StudioWorkspace, rev: number): Promise<string> {
  const scan = scanAssets(ws);
  let deadline = performance.now() + 6;
  let chunk = scan.next();
  while (!chunk.done) {
    if (performance.now() >= deadline) {
      await new Promise<void>((resume) => setTimeout(resume, 0));
      deadline = performance.now() + 6;
    }
    chunk = scan.next();
  }
  const listing = chunk.value;
  const json = JSON.stringify(listing);
  if (ws.assetListCacheEnabled && ws.assetRevision === rev) listCache.set(ws, { rev, listing, json });
  return json;
}

export async function listAssetsJson(ws: StudioWorkspace): Promise<string> {
  const hit = cachedListing(ws);
  if (hit) return hit.json ??= JSON.stringify(hit.listing);
  const rev = ws.assetRevision;
  if (!ws.assetListCacheEnabled) return readListingJson(ws, rev);
  const pending = pendingLists.get(ws);
  if (pending?.rev === rev) return pending.json;
  const json = readListingJson(ws, rev);
  pendingLists.set(ws, { rev, json });
  try {
    return await json;
  } finally {
    if (pendingLists.get(ws)?.json === json) pendingLists.delete(ws);
  }
}

/** ファイル群の mtime とサイズからキャッシュ検証用スタンプを生成する。直前に書き込まれたばかりのファイルがあれば null（キャッシュ不使用）を返す。 */
function statStamp(paths: readonly string[], now: number): string | null {
  const parts: string[] = [];
  for (const p of paths) {
    try {
      const st = statSync(p);
      if (now - st.mtimeMs < RACY_MS) return null;
      parts.push(`${p}\0${st.size}\0${Math.trunc(st.mtimeMs)}`);
    } catch {
      // 存在しない、または読み取れないファイルは未存在マーカーを記録する
      parts.push(`${p}\0-`);
    }
  }
  return parts.join("\n");
}

const directCache = new WeakMap<StudioWorkspace, { key: string; config: ProjectConfig; usage: AssetUsage }>();

type ParsedScripts = (readonly [string, ReturnType<StudioWorkspace["script"]>])[];

/** シナリオ構文・キャスト定義・設定から直接特定できる素材使用箇所を収集する。テキスト全文検索はここで見つからなかった素材に対してのみ実行する。 */
function directReferences(ws: StudioWorkspace, listing: AssetFolderListing[], config: ProjectConfig, cast: CastFile, parsedScripts: ParsedScripts): AssetUsage {
  const out: AssetUsage = {};
  const add = (folder: string, path: string, use: AssetUse) => (out[`${folder}/${path}`] ??= []).push(use);
  // マクロ定義（@define）の素材型引数およびインラインコマンド（`{@se …}`）からの参照も集計する（lim unused と同一基準）
  const scripts = parsedScripts.map(([file, s]) => [file, s.script] as const);
  const macros = projectMacros(scripts);
  for (const [file, script] of scripts) for (const r of assetReferences(script, ws.commands, macros)) add(r.folder, r.path, { in: "script", file, line: r.line });
  const seen = new Set<string>();
  for (const r of castAssetReferences(cast.cast)) {
    const folder = r.folder ?? "characters";
    if (seen.has(`${r.who}\0${folder}/${r.path}`)) continue;
    seen.add(`${r.who}\0${folder}/${r.path}`);
    add(folder, r.path, { in: "cast", who: r.who });
  }
  for (const r of extraAssetReferences(config.extra)) add(r.folder, r.path, { in: "config", where: r.where });
  for (const r of itemAssetReferences(config.items)) add(r.folder, r.path, { in: "config", where: r.where });
  const ui = config.ui;
  for (const r of uiAssetReferences(ui)) add(r.folder, r.path, { in: "config", where: r.where });
  for (const r of moreAssetUses(ws, parsedScripts)) add(r.folder, r.path, r.use);
  // 適用中テーマがコピーした画像素材（`images/themes/<id>/`）はそのテーマからの使用として記録する（lim unused と同一基準）
  const imageFolder = listing.find((f) => f.kind === "images");
  if (imageFolder) {
    for (const file of imageFolder.files) if (assetAlwaysUsed("images", file.path, ui)) add("images", file.path, { in: "config", where: "ui.system.preset" });
  }
  return out;
}

/** 素材ごとの使用箇所マップ（`"カテゴリ/パス"` → 使用箇所一覧）を返す。 */
export function assetUsage(ws: StudioWorkspace, wanted?: readonly string[]): AssetUsage {
  const config = ws.readConfig();
  const lock = statStamp([ws.project.paths.voiceLock], Date.now());
  const directKey = ws.assetListCacheEnabled && lock !== null ? `${ws.scenarioRevision}/${ws.assetRevision}/${lock}` : null;
  const previous = directCache.get(ws);
  const cached = previous && previous.config === config && previous.key === directKey ? previous.usage : undefined;
  if (cached && wanted?.every(path => cached[path])) return cached;
  const listing = listAssets(ws);
  const cast = ws.castFile;
  const scriptFiles = ws.files();
  const parsedScripts = scriptFiles.map((file) => [file, ws.script(file)] as const);
  let directUsage = wanted ? cached : undefined;
  const direct = () => {
    if (!directUsage) {
      directUsage = directReferences(ws, listing, config, cast, parsedScripts);
      if (directKey !== null) directCache.set(ws, { key: directKey, config, usage: directUsage });
    }
    return directUsage;
  };
  if (wanted) {
    const known = direct();
    if (wanted.every(path => known[path])) return known;
  }
  const now = Date.now();
  const otherTextPaths = assetTextFiles({ ...ws.project, config })
    .filter((t) => t.source !== "scenario")
    .map((t) => t.file);
  const filesStamp = statStamp([ws.project.paths.voiceLock, ...otherTextPaths], now);
  const stamp =
    filesStamp === null
      ? null
      : [
          parsedScripts.map(([file, s]) => `${file}\0${s.hash}`).join("\n"),
          listing.map((f) => `${f.kind}\0${f.files.map((x) => x.path).join("\0")}`).join("\n"),
          filesStamp,
        ].join("\n--\n");
  const hit = stamp !== null ? usageCache.get(ws) : undefined;
  if (hit && hit.cast === cast && hit.config === config && hit.stamp === stamp) return hit.usage;

  const out = { ...direct() };
  const unused = listing.flatMap((f) => f.files.flatMap((file) => (out[`${f.kind}/${file.path}`] ? [] : [{ folder: f.kind, path: file.path }])));
  for (const r of textAssetUses(ws, unused, parsedScripts)) (out[`${r.folder}/${r.path}`] ??= []).push(r.use);
  if (stamp !== null) usageCache.set(ws, { cast, config, stamp, usage: out });
  return out;
}

/** assetUsage の JSON シリアライズ結果キャッシュ付き版（GET /assets/usage のたびに JSON.stringify を繰り返さない）。 */
export function assetUsageJson(ws: StudioWorkspace): string {
  const usage = assetUsage(ws);
  const hit = usageCache.get(ws);
  if (hit && hit.usage === usage) {
    hit.json ??= JSON.stringify(usage);
    return hit.json;
  }
  return JSON.stringify(usage);
}
