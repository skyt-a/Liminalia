import type { CatalogPluginInfo, PluginCategory, PluginScope } from "./protocol.ts";

/** 公式プラグインの検索・絞り込み条件。 */
export interface PluginSearchFilter {
  /** 検索キーワード（空白区切りで AND 検索）。 */
  query?: string;
  /** カテゴリ（空文字または "all" で全件）。 */
  category?: PluginCategory | "all" | "";
  /** 適用スコープ（空文字または "all" で全件）。 */
  scope?: PluginScope | "all" | "";
}

/** カテゴリの表示順（UI の絞り込みボタンや一覧で統一する）。 */
export const PLUGIN_CATEGORIES: readonly PluginCategory[] = [
  "effects",
  "gameplay",
  "studio",
  "import",
  "publishing",
  "ai",
  "motion",
];

/** 検索対象テキスト（ID・日英の名前と説明・タグ・提供コマンド・エントリポイント）を小文字で結合する。 */
function searchableText(item: Pick<CatalogPluginInfo, "id" | "name" | "nameEn" | "description" | "descriptionEn" | "tags" | "commands" | "entries">): string {
  return [
    item.id,
    item.name,
    item.nameEn,
    item.description,
    item.descriptionEn,
    ...(item.tags ?? []),
    ...(item.commands ?? []),
    ...(item.entries ?? []),
  ]
    .join(" ")
    .toLowerCase();
}

/** 公式プラグイン一覧を検索キーワード・カテゴリ・適用スコープで絞り込む。 */
export function filterCatalogPlugins<T extends Pick<CatalogPluginInfo, "id" | "name" | "nameEn" | "description" | "descriptionEn" | "category" | "scope" | "tags" | "commands" | "entries">>(
  items: readonly T[],
  filter: PluginSearchFilter,
): T[] {
  const terms = (filter.query ?? "")
    .trim()
    .toLowerCase()
    .split(/[\s\u3000]+/)
    .filter(Boolean);
  const category = filter.category && filter.category !== "all" ? filter.category : null;
  const scope = filter.scope && filter.scope !== "all" ? filter.scope : null;

  return items.filter((item) => {
    if (category && item.category !== category) return false;
    if (scope && item.scope !== scope) return false;
    if (terms.length === 0) return true;
    const hay = searchableText(item);
    return terms.every((term) => hay.includes(term));
  });
}
