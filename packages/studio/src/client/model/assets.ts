import { assetReferences, missingAssetHint, type Diagnostic, type Registry, type Script } from "@liminalia/lang";
import type { AssetFolderListing, AssetIndex } from "../../protocol.ts";
import { mediaOf } from "./asset-kind.ts";

/**
 * エディタ補完用の素材候補構築、大容量（「重い素材」）判定、およびクライアント側の素材欠落チェック（素材一覧は `/project` の `assets` を使用）。
 */

const IMAGE = /\.(png|jpe?g|webp|gif|avif|svg|bmp)$/i;

/** サムネイル表示可能な画像拡張子か判定する。 */
export function isImage(path: string): boolean {
  return IMAGE.test(path);
}

/** 画像ファイルを「重い素材」と判定するファイルサイズ閾値（5 MB）。 */
export const HEAVY_IMAGE_BYTES = 5 * 1024 * 1024;
/** 画像ファイルを「重い素材」と判定する解像度倍率閾値（ゲーム画面解像度の 3 倍超）。 */
export const HEAVY_IMAGE_SCALE = 3;
/** BGM ファイルを「重い素材」と判定するファイルサイズ閾値（30 MB）。 */
export const HEAVY_BGM_BYTES = 30 * 1024 * 1024;
/** 効果音・ボイス等を「重い素材」と判定するファイルサイズ閾値（5 MB）。 */
export const HEAVY_SOUND_BYTES = 5 * 1024 * 1024;

/** 画面の説明文に埋め込む閾値数値配列（画像 MB・画像倍率・BGM MB・効果音 MB）。 */
export const HEAVY_LIMITS = [HEAVY_IMAGE_BYTES / 1024 / 1024, HEAVY_IMAGE_SCALE, HEAVY_BGM_BYTES / 1024 / 1024, HEAVY_SOUND_BYTES / 1024 / 1024] as const;

/** 「重い素材」と判定された理由（`"bytes"`: ファイルサイズ超過、`"pixels"`: 画像解像度超過）。 */
export type HeavyReason = "bytes" | "pixels";

/**
 * 指定素材が「重い素材」に該当するか判定する（`lim check` のエラーではなく Studio 上の最適化案内用）。
 * 画像は 5 MB 超または辺長がゲーム画面の 3 倍超、BGM は 30 MB 超、効果音等は 5 MB 超で該当とし、動画は対象外とする。
 */
export function heavyReason(kind: string, file: AssetFolderListing["files"][number], screen: { width: number; height: number }): HeavyReason | null {
  const media = mediaOf(file.path);
  if (media === "image") {
    if (file.bytes > HEAVY_IMAGE_BYTES) return "bytes";
    if ((file.width ?? 0) > screen.width * HEAVY_IMAGE_SCALE || (file.height ?? 0) > screen.height * HEAVY_IMAGE_SCALE) return "pixels";
    return null;
  }
  if (media !== "audio") return null;
  if (kind === "bgm") return file.bytes > HEAVY_BGM_BYTES ? "bytes" : null;
  if (kind === "se") return file.bytes > HEAVY_SOUND_BYTES ? "bytes" : null;
  return null;
}

/** 全カテゴリフォルダから「重い素材」に該当するファイルを抽出して一覧順で返す。 */
export function heavyAssets(listing: readonly AssetFolderListing[], screen: { width: number; height: number }): { kind: string; path: string; bytes: number; reason: HeavyReason }[] {
  const out: { kind: string; path: string; bytes: number; reason: HeavyReason }[] = [];
  for (const folder of listing) {
    for (const file of folder.files) {
      const reason = heavyReason(folder.kind, file, screen);
      if (reason) out.push({ kind: folder.kind, path: file.path, bytes: file.bytes, reason });
    }
  }
  return out;
}

export interface AssetCandidate {
  path: string;
  /** 現在のシナリオファイル内の同一コマンド・同一引数ですでに使用されているパスか。 */
  used: boolean;
  /** 素材フォルダ上に実在するファイルか。 */
  exists: boolean;
}

/** オートコンプリート用の素材候補リストを構築する（ファイル内既出パスを先頭に置き、続けてフォルダ内の他ファイルを名前順に並べる）。 */
export function assetCandidates(assets: AssetIndex, folder: string, used: readonly string[]): AssetCandidate[] {
  const files = assets[folder] ?? [];
  const have = new Set(files);
  const seen = new Set(used);
  return [...used.map((path) => ({ path, used: true, exists: have.has(path) })), ...files.filter((f) => !seen.has(f)).map((path) => ({ path, used: false, exists: true }))];
}

/** クエリ文字列で素材候補を絞り込み、ファイル名先頭一致 → 部分一致の優先順で最大 `limit` 件返す。 */
export function filterCandidates(list: readonly AssetCandidate[], query: string, limit: number): AssetCandidate[] {
  const q = query.trim().toLowerCase();
  if (q === "") return list.slice(0, limit);
  const scored: { c: AssetCandidate; score: number }[] = [];
  for (const c of list) {
    const p = c.path.toLowerCase();
    const at = p.indexOf(q);
    if (at < 0) continue;
    const name = p.slice(p.lastIndexOf("/") + 1);
    scored.push({ c, score: (name.startsWith(q) ? 0 : at === 0 ? 1 : 2) * 2 + (c.used ? 0 : 1) });
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((s) => s.c);
}

const sets = new WeakMap<AssetIndex, Map<string, Set<string>>>();

/** 指定フォルダに素材が存在するか判定する（インデックス対象外のカスタムフォルダは検証不能なため存在するものとして扱う）。 */
export function assetExists(assets: AssetIndex, folder: string, path: string): boolean {
  let bySet = sets.get(assets);
  if (!bySet) sets.set(assets, (bySet = new Map()));
  let set = bySet.get(folder);
  if (!set) {
    const files = assets[folder];
    if (!files) return true;
    bySet.set(folder, (set = new Set(files)));
  }
  return set.has(path);
}

/** シナリオ内の未存在素材参照を検査する（開発サーバーの `lim check` と同じ診断メッセージおよび類似ファイル名への置換フィックスを生成）。 */
export function missingAssets(script: Script, registry: Registry, assets: AssetIndex): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const r of assetReferences(script, registry)) {
    if (!assetExists(assets, r.folder, r.path)) {
      // 大文字・小文字のみが異なる同名ファイルが存在する場合は lim check と同じく asset-case-mismatch として報告する
      const lower = r.path.toLowerCase();
      const actual = assets[r.folder]?.find((f) => f.toLowerCase() === lower);
      if (actual !== undefined) {
        out.push({ severity: "error", code: "asset-case-mismatch", message: `素材 ${r.folder}/${r.path} は、ファイルの名前と大文字と小文字が違います（ファイルは ${actual}。Web 公開時やスマホでは読み込めません）`, file: script.file, line: r.line, ...(r.column !== undefined ? { column: r.column } : {}), hint: `${actual} と書きます`, fix: { kind: "replace", find: r.path, with: actual } });
        continue;
      }
      out.push({ severity: "error", code: "missing-asset", message: `素材 ${r.folder}/${r.path} がありません`, file: script.file, line: r.line, ...(r.column !== undefined ? { column: r.column } : {}), ...missingAssetHint(r.path, assets[r.folder], true) });
    }
  }
  return out;
}
