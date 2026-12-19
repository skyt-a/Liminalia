import { normalizeKey, uniqueKey, type CastAppearance, type CastVariant } from "@liminalia/lang";
import { S } from "../strings.ts";

/**
 * パーツ合成立ち絵の編集モデル（立ち絵セットの layers と各差分の parts を更新する UI 非依存の純粋操作）。
 * データ構造と解決ルールは @liminalia/lang の cast.ts（CastLayer / variantLayers / resolveVariant）に準拠し、layers 配列は先頭が最背面となる。
 * 差分の parts で未指定のレイヤーはそのレイヤーの default 画像を使用し、空文字 "" 指定時は該当レイヤーを非表示にする。
 */

/** 新しいレイヤーを最前面（配列末尾）に追加し、正規化後のレイヤー名を返す。 */
export function addLayer(set: CastAppearance, raw: string): string {
  const name = normalizeKey(raw);
  if (name === "") throw new Error(S.errors.badName(raw));
  const layers = (set.layers ??= []);
  if (layers.some((l) => l.name === name)) throw new Error(S.errors.exists(name));
  layers.push({ name, options: {} });
  return name;
}

/** 指定レイヤーを配列の to 番目（0 が最背面）へ移動する。 */
export function moveLayer(set: CastAppearance, name: string, to: number): void {
  const layers = set.layers ?? [];
  const from = layers.findIndex((l) => l.name === name);
  if (from < 0) return;
  const [layer] = layers.splice(from, 1);
  layers.splice(Math.max(0, Math.min(to, layers.length)), 0, layer!);
}

/** レイヤー名を変更する（全差分の parts オブジェクト内の対応キーも連動して更新する）。 */
export function renameLayer(set: CastAppearance, from: string, raw: string): string {
  const to = normalizeKey(raw);
  const layer = set.layers?.find((l) => l.name === from);
  if (!layer || to === from) return from;
  if (to === "") throw new Error(S.errors.badName(raw));
  if (set.layers!.some((l) => l.name === to)) throw new Error(S.errors.exists(to));
  layer.name = to;
  for (const v of Object.values(set.variants)) {
    if (!v.parts || !Object.hasOwn(v.parts, from)) continue;
    // キー順序を維持したままレイヤー名キーのみ置換する
    v.parts = Object.fromEntries(Object.entries(v.parts).map(([k, pick]) => [k === from ? to : k, pick]));
  }
  return to;
}

/** レイヤー定義を削除する（全差分の parts からも該当キーを除去する。画像ファイル自体は削除しない）。 */
export function removeLayer(set: CastAppearance, name: string): void {
  set.layers = (set.layers ?? []).filter((l) => l.name !== name);
  for (const v of Object.values(set.variants)) if (v.parts) delete v.parts[name];
}

/** レイヤーにパーツ画像候補を追加し（同名衝突時は _2 等を連番付与）、追加された候補名配列を返す。 */
export function addOptions(set: CastAppearance, layer: string, images: { name: string; path: string }[]): string[] {
  const l = set.layers?.find((x) => x.name === layer);
  if (!l) throw new Error(S.errors.noLayer(layer));
  const added: string[] = [];
  for (const img of images) {
    const name = uniqueKey(l.options, normalizeKey(img.name) || "part");
    l.options[name] = img.path;
    added.push(name);
  }
  return added;
}

/** レイヤーからパーツ画像候補を削除する。default や各差分の parts で選択されていた場合は指定を解除する。 */
export function removeOption(set: CastAppearance, layer: string, option: string): void {
  const l = set.layers?.find((x) => x.name === layer);
  if (!l) return;
  delete l.options[option];
  if (l.default === option) delete l.default;
  for (const v of Object.values(set.variants)) if (v.parts?.[layer] === option) delete v.parts[layer];
}

/** レイヤーの既定画像（default）を設定する（null 指定時は既定なしにする）。 */
export function setDefaultOption(set: CastAppearance, layer: string, option: string | null): void {
  const l = set.layers?.find((x) => x.name === layer);
  if (!l) return;
  if (option === null || !Object.hasOwn(l.options, option)) delete l.default;
  else l.default = option;
}

/** 差分における特定レイヤーの画像候補を設定する（undefined は既定値に委ねるためキー削除、"" はレイヤー非表示）。 */
export function setPart(variant: CastVariant, layer: string, pick: string | undefined): void {
  const parts = (variant.parts ??= {});
  if (pick === undefined) delete parts[layer];
  else parts[layer] = pick;
}

/**
 * パーツ合成用の新規差分を追加し、正規化後の差分名を返す。from 指定時はその parts 構成と frame 設定を引き継ぐ。
 * 単一画像パス（image）は空文字とする（サムネイルや基準寸法には最背面レイヤーの画像が使われる）。
 */
export function addPartsVariant(set: CastAppearance, raw: string, from?: CastVariant): string {
  const name = normalizeKey(raw);
  if (name === "") throw new Error(S.errors.badName(raw));
  if (set.variants[name]) throw new Error(S.errors.exists(name));
  const variant: CastVariant = { image: "", parts: { ...(from?.parts ?? {}) } };
  if (from?.frame) variant.frame = structuredClone(from.frame);
  set.variants[name] = variant;
  return name;
}

/** 指定差分の特定レイヤーで実際に表示される画像候補名を返す（明示指定またはレイヤー既定値、非表示時は ""）。 */
export function partOf(set: CastAppearance, variant: CastVariant, layer: string): string {
  const l = set.layers?.find((x) => x.name === layer);
  if (!l) return "";
  const pick = variant.parts && Object.hasOwn(variant.parts, layer) ? variant.parts[layer]! : (l.default ?? "");
  return Object.hasOwn(l.options, pick) ? pick : "";
}
