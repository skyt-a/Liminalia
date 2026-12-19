/** やりたいこと別ガイド（英語版）の各記事を Markdown 形式で返すエンドポイント（/en/howto/<slug>.md）。 */
import type { APIRoute } from "astro";
import { getCollection, type CollectionEntry } from "astro:content";
import { markdownPage } from "../../../data/markdown";

export async function getStaticPaths() {
  return (await getCollection("howto_en")).map((entry) => ({ params: { slug: entry.id }, props: { entry } }));
}

export const GET: APIRoute = ({ props }) => {
  const { entry } = props as { entry: CollectionEntry<"howto_en"> };
  return markdownPage(entry.data.title, entry.data.summary, entry.body);
};
