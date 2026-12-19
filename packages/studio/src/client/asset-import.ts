import {
  folderOf,
  initialFrameAlone,
  initialFrameFromReference,
  normalizeKey,
  opaqueBounds,
  referenceVariantKey,
  sanitizeFileBase,
  uniqueKey,
  type Cast,
  type CastEntry,
  type CastFrame,
  type CastVariant,
  type ImageInfo,
} from "@liminalia/lang";
import type { Api } from "./api.ts";
import { S } from "./strings.ts";
import { askConfirm } from "./confirm-dialog.tsx";

/**
 * 素材および立ち絵のインポート共通ユーティリティ（キャラクター画面・ファイルドロップ確認ダイアログ・フォームの「ファイルから追加」で共用）。
 * 画像サイズと不透明領域の計測、上書き確認付きアップロード、差分立ち絵の配置枠推定、`cast.json` の読み書きを担う。
 */

/** 立ち絵位置調整（Caster）用開発サーバー API エンドポイント（`packages/web/src/caster/server.ts`）。`cast.json` の読み書きはすべてここを経由する。 */
export const CAST_API = "/__liminalia/api/cast";

export interface CastFile {
  speakers: string[];
  cast: Cast;
}

export interface CastState {
  file: CastFile;
  version: string;
  project: { screen: { width: number; height: number } };
}

/** 立ち絵として使用可能なラスタ画像ファイルの拡張子パターン。 */
export const SPRITE_FILE = /\.(png|jpe?g|webp|gif)$/i;
/** レイヤー合成立ち絵として取り込む PSD / PSB ファイルの拡張子パターン。 */
export const LAYERED_FILE = /\.(psd|psb)$/i;

export async function fetchCastState(): Promise<CastState> {
  const res = await fetch(CAST_API + "?compact=1");
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `${res.status}`);
  return (await res.json()) as CastState;
}

/** `cast.json` 更新 API のレスポンス。ステータス `409` は外部更新による競合を表す。 */
export interface CastPostResult {
  status: number;
  version?: string;
  notes?: string[];
  /** 書き込み失敗時のエラーメッセージ（`409` 以外のエラー）。 */
  error?: string;
}

export async function postCast(file: CastFile, version: string): Promise<CastPostResult> {
  const res = await fetch(CAST_API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cast: file.cast, speakers: file.speakers, version }) });
  const data = (await res.json().catch(() => ({}))) as { version?: string; notes?: string[]; error?: string; problems?: { message: string }[] };
  return {
    status: res.status,
    ...(data.version ? { version: data.version } : {}),
    ...(data.notes ? { notes: data.notes } : {}),
    ...(!res.ok && res.status !== 409 ? { error: data.problems?.map((p) => p.message).join(S.listSep) ?? data.error ?? `${res.status}` } : {}),
  };
}

// ---- Undo（⌘Z）履歴用の cast.json アダプタ（edit-undo.ts の仮想ファイル "@cast"） ----

/** Undo ステップで `cast.json` を識別する仮想ファイル名。 */
export const CAST_PART = "@cast";

/** Undo 比較用に `cast.json` の `speakers` と `cast` を正規化した JSON 文字列を返す。 */
export function castPartText(file: CastFile): string {
  return JSON.stringify({ speakers: file.speakers, cast: file.cast });
}

/** 現在の `cast.json` の正規化テキストと競合検出用ハッシュを取得する。 */
export async function readCastPart(): Promise<{ text: string; hash: string }> {
  const state = await fetchCastState();
  return { text: castPartText(state.file), hash: state.version };
}

/** 現在のハッシュが `hash` と一致する場合に限り `cast.json` を `text` の内容で更新する。成功時は `true`。 */
export async function writeCastPart(text: string, hash: string): Promise<boolean> {
  const file = JSON.parse(text) as CastFile;
  const r = await postCast(file, hash);
  if (r.error) throw new Error(r.error);
  return r.status === 200;
}

/**
 * 現在の `cast.json` を読み込んで `mutate` で編集し保存する。`409` 競合時は最新を再取得して1回だけリトライする。
 * Caster 画面を持たない箇所（ファイルドロップ取り込み確認など）から使用し、保存後の通知メモ（`notes`）を返す。
 */
export async function updateCast(mutate: (file: CastFile) => void): Promise<string[]> {
  for (let tries = 0; ; tries++) {
    const state = await fetchCastState();
    const next = structuredClone(state.file);
    mutate(next);
    const r = await postCast(next, state.version);
    if (r.status === 409 && tries === 0) continue;
    if (r.status === 409) throw new Error(S.cast.conflict);
    if (r.error) throw new Error(r.error);
    return r.notes ?? [];
  }
}

/**
 * 画像を読み込んで `HTMLImageElement` を返す（失敗時は `null`）。
 * `img.decode()` はウィンドウ非表示中（デスクトップ版が背面に隠れている場合など）に解決されないことがあるため、`load` イベントで待機する。
 */
export function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/** 画像の寸法と不透明ピクセル領域の外接矩形を計算する（読み込み失敗時は `null`）。 */
export async function imageInfo(url: string): Promise<ImageInfo | null> {
  const img = await loadImage(url);
  if (!img) return null;
  if (!img.naturalWidth || !img.naturalHeight) return null;
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(img, 0, 0);
  return { width: canvas.width, height: canvas.height, bbox: opaqueBounds(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height) };
}

/**
 * 素材ファイルをアップロードする。同名ファイルが存在する場合は上書き確認ダイアログを出し、保存先パスを返す（キャンセル時は `null`）。
 * 上書きした場合はキャッシュバスター付与のために `overwritten: true` を返す。
 */
export async function uploadAsset(api: Api, kind: string, path: string, file: Blob): Promise<{ path: string; overwritten: boolean } | null> {
  let r = await api.uploadAsset(kind, path, file);
  let overwritten = false;
  if (!r.ok) {
    if (!(await askConfirm(S.assets.overwrite(`${kind}/${path}`)))) return null;
    r = await api.uploadAsset(kind, path, file, true);
    overwritten = true;
  }
  return r.ok ? { path: r.path, overwritten } : null;
}

/** 指定キャストの立ち絵画像を配置する `characters/` 配下のサブフォルダを返す（既存差分のフォルダを優先し、なければキャスト名）。 */
export function castFolder(key: string, entry: CastEntry): string {
  for (const a of Object.values(entry.appearances)) for (const v of Object.values(a.variants)) return folderOf(v.image);
  return sanitizeFileBase(key);
}

/** アップロードする立ち絵画像のファイル名を正規化する（拡張子は小文字に統一）。 */
export const spriteFileName = (file: File) => `${sanitizeFileBase(file.name)}${/\.[^.]+$/.exec(file.name)?.[0]?.toLowerCase() ?? ".png"}`;

/** 立ち絵画像のプレビュー URL を生成する（差し替え時は `cacheKey` を付与して古いキャッシュ表示を防ぐ）。 */
export const spriteUrl = (assetUrl: (kind: string, path: string) => string, path: string, v?: CastVariant) => assetUrl("characters", path) + (v?.cacheKey ? `?v=${encodeURIComponent(v.cacheKey)}` : "");

export interface VariantsInput {
  api: Api;
  assetUrl(kind: string, path: string): string;
  /** 現在の `cast.json` のキャスト定義マップ（対象 `key` と立ち絵セット `app` が存在すること）。 */
  cast: Cast;
  screen: { width: number; height: number };
  key: string;
  app: string;
  /** 取り込む画像ファイル一覧（立ち絵非対応の形式はスキップ）。 */
  files: File[];
  /** アップロード途中でエラーが発生した際の通知コールバック（それまでに保存できた分は結果として返す）。 */
  fail(e: unknown): void;
}

/**
 * 画像群を `characters/` 配下のキャストフォルダへアップロードし、立ち絵セットへ追加する差分エントリを生成する（`cast.json` への保存はまだ行わない）。
 * 配置枠は既存の基準差分（同一立ち絵セット内、なければ他セット）に合わせ、基準がない場合は画面内に収まる枠を計算する。
 * 差分名はファイル名から生成し、既存名と重複する場合は `_2` 等の連番を付与する。
 */
export async function prepareVariants(o: VariantsInput): Promise<{ key: string; variant: CastVariant }[]> {
  const images = o.files.filter((f) => SPRITE_FILE.test(f.name));
  const entry = o.cast[o.key];
  if (!entry?.appearances[o.app] || images.length === 0) return [];
  const dir = castFolder(o.key, entry);
  const added: { key: string; variant: CastVariant }[] = [];
  try {
    const make = await variantMaker(o);
    for (const file of images) {
      const written = await uploadAsset(o.api, "characters", dir ? `${dir}/${spriteFileName(file)}` : spriteFileName(file), file);
      if (!written) continue;
      added.push(await make(written.path, file.name));
    }
  } catch (e) {
    o.fail(e);
  }
  return added;
}

/**
 * すでに `characters/` 配下にある画像パス群（`paths`）から、指定キャストの立ち絵セットへ追加する差分エントリを生成する（`cast.json` は未保存）。
 * 配置枠の推定と差分名の重複回避ルールは `prepareVariants` と共通。
 */
export async function variantsFromImages(o: Omit<VariantsInput, "api" | "files" | "fail"> & { paths: readonly string[] }): Promise<{ key: string; variant: CastVariant }[]> {
  if (!o.cast[o.key]?.appearances[o.app]) return [];
  const make = await variantMaker(o);
  const out: { key: string; variant: CastVariant }[] = [];
  for (const path of o.paths) out.push(await make(path, path.slice(path.lastIndexOf("/") + 1)));
  return out;
}

/** 1枚分の差分エントリを生成するクロージャを返す（基準差分の枠と画像サイズは初回のみ計測し、生成済み差分名の重複を防ぐ）。 */
async function variantMaker(o: Pick<VariantsInput, "assetUrl" | "cast" | "screen" | "key" | "app">): Promise<(path: string, fileName: string) => Promise<{ key: string; variant: CastVariant }>> {
  const entry = o.cast[o.key]!;
  const appearance = entry.appearances[o.app]!;
  let reference: CastVariant | undefined;
  const refKey = referenceVariantKey(appearance);
  if (refKey) reference = appearance.variants[refKey];
  else for (const a of Object.values(entry.appearances)) reference ??= a.variants[referenceVariantKey(a) ?? ""];
  const refInfo = reference ? await imageInfo(spriteUrl(o.assetUrl, reference.image, reference)) : null;
  const taken: Record<string, unknown> = { ...appearance.variants };
  return async (path, fileName) => {
    const info = await imageInfo(`${o.assetUrl("characters", path)}?v=${Date.now().toString(36)}`);
    let frame: CastFrame | undefined;
    if (reference?.frame) frame = initialFrameFromReference({ frame: reference.frame, info: refInfo }, info);
    else if (!reference) frame = initialFrameAlone(info ?? o.screen, o.screen);
    const name = uniqueKey(taken, normalizeKey(fileName.replace(/\.[^.]+$/, "")) || "variant");
    taken[name] = true;
    return { key: name, variant: { image: path, ...(frame ? { frame } : {}) } };
  };
}
