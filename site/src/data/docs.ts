/**
 * 仕様と技術資料の目次データ。
 * 単一の定義元は TypeScript の構造化章データ（src/data/specs/）とし、Markdown ファイル集合には依存しない。
 */
import { SPEC_GROUPS } from "./specs";

export interface DocItem {
  id: string;
  title: string;
  titleEn: string;
  summary: string;
  summaryEn: string;
}

export const DOC_GROUPS: { title: string; titleEn: string; items: DocItem[] }[] = SPEC_GROUPS.map((g) => ({
  title: g.title.ja,
  titleEn: g.title.en,
  items: g.chapters.map((ch) => ({
    id: ch.id,
    title: ch.title.ja,
    titleEn: ch.title.en,
    summary: ch.summary.ja,
    summaryEn: ch.summary.en,
  })),
}));
