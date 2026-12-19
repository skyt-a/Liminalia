/**
 * やりたいこと別ガイドの英語版データ取得ヘルパー（src/content/en/howto）。
 * スラッグ・カテゴリ・並び順は日本語版と共通にし、未翻訳の記事は英語版の一覧から除外する。
 */
import { getCollection, type CollectionEntry } from "astro:content";
import { HOWTO_CATEGORIES, howtos } from "./howto";

/** カテゴリの英語表示名（data/howto.ts の HOWTO_CATEGORIES と同じ ID に対応）。 */
export const HOWTO_CATEGORY_EN: Record<string, string> = {
  ai: "Working with AI",
  chara: "Sprites",
  stage: "Backgrounds and staging",
  text: "Text",
  sound: "Sound",
  flow: "Branching and variables",
  system: "Title and system screens",
  work: "Working faster",
  release: "Export and distribution",
};

export interface HowtoEn {
  slug: string;
  title: string;
  summary: string;
  category: string;
  entry: CollectionEntry<"howto_en">;
}

/** 翻訳済みの英語版 How-to 記事一覧を日本語版と同じ並び順で返す。 */
export async function howtosEn(): Promise<HowtoEn[]> {
  const en = new Map((await getCollection("howto_en")).map((e) => [e.id, e]));
  return (await howtos())
    .filter((h) => en.has(h.slug))
    .map((h) => {
      const e = en.get(h.slug)!;
      return { slug: h.slug, title: e.data.title, summary: e.data.summary, category: h.category, entry: e };
    });
}

/** カテゴリ別に記事をまとめる（翻訳済み記事が0件のカテゴリは除外する）。 */
export function byCategoryEn(list: HowtoEn[]): { id: string; title: string; items: HowtoEn[] }[] {
  return HOWTO_CATEGORIES.map((c) => ({ id: c.id, title: HOWTO_CATEGORY_EN[c.id] ?? c.id, items: list.filter((h) => h.category === c.id) })).filter((c) => c.items.length > 0);
}

export interface HowtoGroupEn {
  id: string;
  title: string;
  /** 英語版が存在する記事一覧（/en/howto/...）。 */
  english: { slug: string; title: string; summary: string }[];
  /** 未翻訳（日本語版のみ）の記事数。 */
  japanese: number;
}

/** カテゴリごとの英語版記事一覧と未翻訳件数を返す（英語版トップページとガイド目次で使用）。 */
export async function howtoGroupsEn(): Promise<{ groups: HowtoGroupEn[]; total: number }> {
  const all = await howtos();
  const en = await howtosEn();
  const groups = HOWTO_CATEGORIES.map((c) => {
    const english = en.filter((h) => h.category === c.id).map(({ slug, title, summary }) => ({ slug, title, summary }));
    return { id: c.id, title: HOWTO_CATEGORY_EN[c.id] ?? c.id, english, japanese: all.filter((h) => h.category === c.id).length - english.length };
  }).filter((g) => g.english.length + g.japanese > 0);
  return { groups, total: all.length };
}
