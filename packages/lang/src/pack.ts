import type { ExtraConfig } from "./extra.ts";

/**
 * 追加コンテンツ・パッチ用のパック定義（DLC / アップデートパック）。書き出し済みゲームの `packs/<id>/` に配置すると起動時に自動読み込みされる。
 * - シナリオ、データ、素材: 本体と同名のファイルがあれば本体より優先して差し替え（パッチ用途）、新規ファイルは追加する
 * - `extra`（CG、回想、音楽、実績、用語集、章など）: 本体の一覧の末尾に追加する
 * - 導入済みパックはシナリオの式から `system.packs`（`id → version`）で参照できる（例: `@if (system.packs.dlc1)`）
 * プロジェクトの `packs/<id>/pack.json` にメタデータ（`id`, `title`, `version`, `requires`, `order`, `extra`）を記述し、`lim pack` が `files`（収録ファイル一覧）を付与して出力する。
 */
export interface PackManifest {
  id: string;
  title?: string;
  version?: string;
  /** 要求する本体バージョン（`liminalia.json` の `version` と一致しない場合は読み込まず通知する）。 */
  requires?: string;
  /** 読み込み順序（昇順、同値の場合は `id` の辞書順）。後から読み込まれたパックが前のパックや本体の同名ファイルを上書きする。 */
  order?: number;
  extra?: ExtraConfig;
  /**
   * パック内の収録ファイル一覧（`lim pack` が自動生成）。`scenario` は拡張子なしのシナリオ名、`data` は `data` フォルダからの相対パス、`assets` は `"フォルダ/パス"`。
   * `cast` が true の場合は `cast.json` 全体を差し替え、`lang` は差し替え対象の翻訳言語コード一覧（`lang/<言語>.json`）を表す。
   */
  files?: { scenario: string[]; data: string[]; assets: string[]; cast?: boolean; lang?: string[] };
}

/** パック側の `extra` 項目を本体の `extra` の末尾にマージする（`cgAuto` や `flowchart` などの単一設定は本体の値を維持する）。 */
export function mergePackExtra(base: ExtraConfig | undefined, packs: readonly PackManifest[]): ExtraConfig | undefined {
  const lists = ["cg", "replay", "music", "movies", "characters", "achievements", "glossary", "chapters"] as const;
  if (!packs.some((p) => p.extra)) return base;
  const out: ExtraConfig = { ...(base ?? {}) };
  for (const key of lists) {
    const items = [...((base?.[key] as unknown[] | undefined) ?? []), ...packs.flatMap((p) => (p.extra?.[key] as unknown[] | undefined) ?? [])];
    if (items.length > 0) (out as Record<string, unknown>)[key] = items;
  }
  return out;
}

/** パック配列を読み込み順（`order` 昇順 → `id` 辞書順）にソートして返す。 */
export function sortPacks<T extends PackManifest>(packs: readonly T[]): T[] {
  return [...packs].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}
