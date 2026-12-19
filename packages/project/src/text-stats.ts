import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { findVariants, mergeVariantDictionaries, textStats, textUnits, type Script, type TextStats, type VariantDictionary, type VariantGroup, type VoiceLock } from "@liminalia/lang";
import type { ProjectConfig } from "./index.ts";

/** ローカル環境専用の表記ゆれ辞書パス（liminalia.json の stats.variants と同形式。.liminalia/ 配下のためバージョン管理対象外）。 */
export const LOCAL_VARIANTS_FILE = ".liminalia/variants.json";

/** 表記ゆれ辞書を構築する（liminalia.json の stats.variants に .liminalia/variants.json をマージ。読み取れないファイルは無視）。 */
export function variantDictionary(root: string, config: ProjectConfig): VariantDictionary {
  let local: VariantDictionary | null = null;
  const path = join(root, LOCAL_VARIANTS_FILE);
  if (existsSync(path)) {
    try {
      local = JSON.parse(readFileSync(path, "utf8")) as VariantDictionary;
    } catch {
      // ローカル辞書が読み取れない場合はプロジェクト設定の辞書のみを使用する
      local = null;
    }
  }
  return mergeVariantDictionaries(config.stats?.variants, local);
}

export interface ProjectTextReport {
  stats: TextStats;
  variants: VariantGroup[];
}

/** 文字数統計と表記ゆれ候補を集計する（lim stats および Studio のチェック画面用）。scripts はファイル名順にソート済みのマップを渡す。 */
export function projectTextReport(o: { root: string; config: ProjectConfig; scripts: ReadonlyMap<string, Script>; speakers: readonly string[]; lock: VoiceLock | null }): ProjectTextReport {
  return {
    stats: textStats(o.scripts, o.lock),
    variants: findVariants(textUnits(o.scripts), { speakers: o.speakers, dictionary: variantDictionary(o.root, o.config), glossary: o.config.extra?.glossary ?? [] }),
  };
}
