/** Machine-readable Markdown endpoints (/en/docs/<id>.md) serialized from structured specs. */
import type { APIRoute } from "astro";
import { markdownResponse } from "../../../data/markdown";
import { SPEC_CHAPTERS, specToMarkdown, type SpecChapter } from "../../../data/specs";

export function getStaticPaths() {
  return SPEC_CHAPTERS.map((chapter) => ({
    params: { id: chapter.id },
    props: { chapter },
  }));
}

export const GET: APIRoute = ({ props }) => {
  const { chapter } = props as { chapter: SpecChapter };
  return markdownResponse(specToMarkdown(chapter, "en"));
};
