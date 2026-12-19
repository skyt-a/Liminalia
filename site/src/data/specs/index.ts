import { AI_CHAPTERS } from "./ai";
import { EXTEND_CHAPTERS } from "./extend";
import { LANGUAGE_CHAPTERS } from "./language";
import { RELEASE_CHAPTERS } from "./release";
import { RUNTIME_CHAPTERS } from "./runtime";
import { TOOLS_CHAPTERS } from "./tools";
import { bi, type SpecChapter, type SpecGroup } from "./types";

export * from "./types";

export const SPEC_GROUPS: readonly SpecGroup[] = [
  { id: "language", title: bi("言語とプロジェクト", "Language and project"), chapters: LANGUAGE_CHAPTERS },
  { id: "runtime", title: bi("ランタイムと画面", "Runtime and screens"), chapters: RUNTIME_CHAPTERS },
  { id: "tools", title: bi("制作環境とツール", "Authoring tools"), chapters: TOOLS_CHAPTERS },
  { id: "ai", title: bi("AI とエージェント連携", "AI and agent integration"), chapters: AI_CHAPTERS },
  { id: "extend", title: bi("拡張と移行", "Extensions and migration"), chapters: EXTEND_CHAPTERS },
  { id: "release", title: bi("書き出しと配布", "Builds and distribution"), chapters: RELEASE_CHAPTERS },
];

export const SPEC_CHAPTERS: readonly SpecChapter[] = SPEC_GROUPS.flatMap((g) => g.chapters);

const BY_ID = new Map<string, SpecChapter>(SPEC_CHAPTERS.map((c) => [c.id, c]));

export function getSpecChapter(id: string): SpecChapter | undefined {
  return BY_ID.get(id);
}

/** 各章を実装するデータファイルのパス（sitemap の lastmod 用）。 */
export const SPEC_SOURCE_FILES: Readonly<Record<string, string>> = Object.fromEntries(
  SPEC_GROUPS.flatMap((g) => g.chapters.map((c) => [c.id, `site/src/data/specs/${g.id}.ts`])),
);
