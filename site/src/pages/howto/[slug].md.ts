/** やりたいこと別ガイドの各記事を Markdown 形式で返すエンドポイント（/howto/<slug>.md）。 */
import type { APIRoute } from "astro";
import { howtos, type Howto } from "../../data/howto";
import { markdownPage } from "../../data/markdown";

export async function getStaticPaths() {
  return (await howtos()).map((h) => ({ params: { slug: h.slug }, props: { h } }));
}

export const GET: APIRoute = ({ props }) => {
  const { h } = props as { h: Howto };
  return markdownPage(h.title, h.summary, h.entry.body);
};
