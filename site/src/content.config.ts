import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";

/** チュートリアル（Studio で1作作りながら学ぶ）と Studio の使い方（画面別ガイド）。仕様と技術資料は src/data/specs/ の TypeScript データで管理する。 */
const chapter = z.object({ title: z.string(), order: z.number(), summary: z.string() });
const tutorial = defineCollection({ loader: glob({ pattern: "*.md", base: "src/content/tutorial" }), schema: chapter });
const guide = defineCollection({ loader: glob({ pattern: "*.md", base: "src/content/guide" }), schema: chapter });

/** やりたいこと別ガイド（機能別の実践手順）。category は data/howto.ts のカテゴリ ID に対応する。 */
const howto = defineCollection({
  loader: glob({ pattern: "*.md", base: "src/content/howto" }),
  schema: z.object({ title: z.string(), category: z.string(), order: z.number(), summary: z.string() }),
});

/** 英語版コレクション（/en/ 配下）。スラッグ（ファイル名）は日本語版と同一に揃える。 */
const tutorial_en = defineCollection({ loader: glob({ pattern: "*.md", base: "src/content/en/tutorial" }), schema: chapter });
const guide_en = defineCollection({ loader: glob({ pattern: "*.md", base: "src/content/en/guide" }), schema: chapter });
const howto_en = defineCollection({
  loader: glob({ pattern: "*.md", base: "src/content/en/howto" }),
  schema: z.object({ title: z.string(), category: z.string(), order: z.number(), summary: z.string() }),
});

export const collections = { tutorial, guide, howto, tutorial_en, guide_en, howto_en };
