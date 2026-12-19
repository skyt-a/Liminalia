/** チュートリアル（英語版）の各章を Markdown 形式で返すエンドポイント（/en/tutorial/<slug>.md）。 */
import type { APIRoute } from "astro";
import { chapters, type Chapter } from "../../../data/chapters";
import { markdownPage } from "../../../data/markdown";

export async function getStaticPaths() {
  return (await chapters("tutorial", "en")).map((c) => ({ params: { slug: c.slug }, props: { c } }));
}

export const GET: APIRoute = ({ props }) => {
  const { c } = props as { c: Chapter };
  return markdownPage(c.title, c.summary, c.entry.body);
};
