import type { DataField } from "@liminalia/lang";

/**
 * スキーマ宣言されたデータフォーム（`data-form.tsx`）における素材フィールドの候補収集とフォルダ解決。
 * 素材フィールドは主フォルダ `folder` に加えて旧配置フォルダ `also` も検索対象とするため、選択肢には両方を統合し、プレビュー画像は実在する側のフォルダから読み込む。
 */

type AssetField = Extract<DataField, { kind: "asset" }>;

/** 素材を検索する対象フォルダ一覧を優先順（`folder` → `also`）で返す。 */
export const assetFolders = (f: AssetField): string[] => [f.folder, ...(f.also ?? []).filter((x) => x !== f.folder)];

/** 選択可能な素材パス一覧を返す（`folder` 内の素材の後ろに、`folder` に存在しない `also` 内の素材を重複なしで追加）。 */
export function assetChoices(f: AssetField, assets: Readonly<Record<string, readonly string[]>>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const folder of assetFolders(f)) {
    for (const p of assets[folder] ?? []) {
      if (seen.has(p)) continue;
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

/** 指定した素材パスが実際に存在するフォルダ名を返す（`folder` を優先し、なければ `also` の該当フォルダ、いずれにもなければ `folder`）。 */
export function assetFolderOf(f: AssetField, path: string, assets: Readonly<Record<string, readonly string[]>>): string {
  return assetFolders(f).find((folder) => (assets[folder] ?? []).includes(path)) ?? f.folder;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 内側から外側へ順に並べた親レコード値とそのフィールド宣言のスタック。 */
type Records = readonly { value: Record<string, unknown>; field: Extract<DataField, { kind: "record" }> }[];

/**
 * 矩形（`rect`）や座標点（`point`）フィールドの背景画像 URL を解決する（`image` プロパティで指定された素材フィールドを参照）。
 * 同一レコードまたは親レコード内の素材フィールドを探し、`ref欄>素材欄`（例: `category>map`）形式の場合は参照先レコードの素材フィールドを辿る。見つからなければ `null`。
 */
export function fieldImage(image: string | undefined, records: Records, root: { value: unknown; field: DataField }, assets: Readonly<Record<string, readonly string[]>>): { folder: string; path: string } | null {
  if (!image) return null;
  const found = (fd: DataField | undefined, v: unknown) => (fd?.kind === "asset" && typeof v === "string" && v !== "" ? { folder: assetFolderOf(fd, v, assets), path: v } : null);
  const [refKey, assetKey] = image.split(">");
  if (assetKey === undefined) {
    for (const r of records) {
      const hit = found(r.field.fields[image], r.value[image]);
      if (hit) return hit;
    }
    return null;
  }
  for (const r of records) {
    const ref = r.field.fields[refKey!];
    const id = r.value[refKey!];
    if (ref?.kind !== "ref" || typeof id !== "string" || id === "") continue;
    // ref の参照先パス（例: `/categories`）をスキーマ宣言と実データの双方でルートから辿る
    let field: DataField | undefined = root.field;
    let value: unknown = root.value;
    for (const part of ref.to.split("/").filter((p) => p !== "")) {
      field = field?.kind === "record" ? field.fields[part] : undefined;
      value = isRecord(value) ? value[part] : undefined;
    }
    if (field?.kind !== "list" && field?.kind !== "map") return null;
    const item = Array.isArray(value) ? value.find((x) => isRecord(x) && x.id === id) : isRecord(value) ? value[id] : undefined;
    if (field.of.kind !== "record" || !isRecord(item)) return null;
    return found(field.of.fields[assetKey], item[assetKey]);
  }
  return null;
}
