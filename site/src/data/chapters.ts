/** チュートリアルおよび「Studio の使い方」の各章（src/content 配下の Markdown）を order 順に並べ、URL スラッグを付与する。英語版は src/content/en 配下を読む。 */
import { getCollection, type CollectionEntry } from "astro:content";
import type { Lang } from "../i18n/ui";

export type Section = "tutorial" | "guide";
type Entry = CollectionEntry<"tutorial" | "guide" | "tutorial_en" | "guide_en">;
export interface Chapter {
  slug: string;
  number: number;
  title: string;
  summary: string;
  entry: Entry;
}

/** ファイル名先頭の連番プレフィックス（01- など）を除いた部分をページのスラッグにする。 */
export async function chapters(section: Section, lang: Lang = "ja"): Promise<Chapter[]> {
  const name = lang === "en" ? (`${section}_en` as const) : section;
  const all = (await getCollection(name)) as Entry[];
  return all
    .sort((a, b) => a.data.order - b.data.order)
    .map((entry, i) => ({ slug: entry.id.replace(/^\d+-/, ""), number: i + 1, title: entry.data.title, summary: entry.data.summary, entry }));
}

export const SECTIONS: Record<Section, Record<Lang, { title: string; path: string }>> = {
  tutorial: { ja: { title: "チュートリアル", path: "/tutorial/" }, en: { title: "Tutorial", path: "/en/tutorial/" } },
  guide: { ja: { title: "Studio ガイド", path: "/guide/" }, en: { title: "Studio guide", path: "/en/guide/" } },
};
