/** やりたいこと別ガイドのカテゴリ定義（表示順。AI 連携は任意機能のため通常制作カテゴリの後に配置）と記事取得ヘルパー。 */
import { getCollection, type CollectionEntry } from "astro:content";

export const HOWTO_CATEGORIES = [
  { id: "chara", title: "立ち絵" },
  { id: "stage", title: "背景と演出" },
  { id: "text", title: "文章" },
  { id: "sound", title: "音" },
  { id: "flow", title: "分岐と変数" },
  { id: "system", title: "タイトルとシステム画面" },
  { id: "work", title: "作業を楽にする" },
  { id: "ai", title: "AI と作る" },
  { id: "release", title: "書き出しと配布" },
] as const;

export interface Howto {
  slug: string;
  title: string;
  summary: string;
  category: string;
  entry: CollectionEntry<"howto">;
}

export async function howtos(): Promise<Howto[]> {
  const order = (c: string) => HOWTO_CATEGORIES.findIndex((x) => x.id === c);
  return (await getCollection("howto"))
    .map((entry) => ({ slug: entry.id, title: entry.data.title, summary: entry.data.summary, category: entry.data.category, entry }))
    .sort((a, b) => order(a.category) - order(b.category) || a.entry.data.order - b.entry.data.order);
}

/** カテゴリ別に記事をまとめる（記事が0件のカテゴリは除外する）。 */
export function byCategory(list: Howto[]): { id: string; title: string; items: Howto[] }[] {
  return HOWTO_CATEGORIES.map((c) => ({ ...c, items: list.filter((h) => h.category === c.id) })).filter((c) => c.items.length > 0);
}
