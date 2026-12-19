/** 仕様と技術資料の機械可読 Markdown 版（/docs/<id>.md）。構造化データから自動生成する。 */
import type { APIRoute } from "astro";
import { markdownResponse } from "../../data/markdown";
import { SPEC_CHAPTERS, specToMarkdown, type SpecChapter } from "../../data/specs";

export function getStaticPaths() {
  return SPEC_CHAPTERS.map((chapter) => ({
    params: { id: chapter.id },
    props: { chapter },
  }));
}

export const GET: APIRoute = ({ props }) => {
  const { chapter } = props as { chapter: SpecChapter };
  return markdownResponse(specToMarkdown(chapter, "ja"));
};
