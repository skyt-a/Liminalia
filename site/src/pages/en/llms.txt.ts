/**
 * /en/llms.txt — LLM 向けの英語版サイトページ一覧（日本語版 /llms.txt と同構成、https://llmstxt.org/ 準拠）。
 * 各リンクは Markdown 版（.md）を指す。シナリオ記法と全コマンドリファレンスを1ファイルに統合した版は /en/llms-full.txt。
 */
import type { APIRoute } from "astro";
import { chapters } from "../../data/chapters";
import { DOC_GROUPS } from "../../data/docs";
import { byCategoryEn, howtosEn } from "../../data/howto-en";
import { absolute, textResponse } from "../../data/markdown";
import { getSpecChapter } from "../../data/specs";

function oneLine(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim();
  const m = flat.match(/^.*?[.!?](?=\s|$)/);
  const first = m && m[0].length >= 30 ? m[0] : flat;
  return first.length <= 160 ? first : `${first.slice(0, 159)}…`;
}

export const GET: APIRoute = async ({ site }) => {
  const url = (path: string) => absolute(path, site);
  const item = (title: string, path: string, note?: string) => `- [${title}](${url(path)})${note ? `: ${oneLine(note)}` : ""}`;

  const docItems: string[] = [];
  for (const g of DOC_GROUPS) {
    for (const d of g.items) {
      docItems.push(item(d.titleEn, `/en/docs/${d.id}.md`, d.summaryEn));
    }
  }

  const all = await howtosEn();
  const ai = all.filter((h) => h.category === "ai");
  const rest = byCategoryEn(all.filter((h) => h.category !== "ai"));
  const tutorial = await chapters("tutorial", "en");
  const guide = await chapters("guide", "en");
  const scriptDoc = getSpecChapter("script");

  const lines = [
    "# Liminalia",
    "",
    "> A visual novel engine and editor (Liminalia Studio) designed to be used together with AI. Scenarios are written in .lim, a text format where each line has one meaning. The lim check syntax check returns the position of each problem line, most with a suggested fix. With lim mcp, AI assistants such as Claude and Codex can create projects, read and write scenarios, run checks, take screenshots and export.",
    "",
    "This is the English version of the site (the Japanese version is at the site root). Each page below points to its Markdown version (the URL ends in .md). The HTML page's URL is the same with the final .md replaced by / (/en/howto/ai-connect.md → /en/howto/ai-connect/). Requesting an HTML page URL with Accept: text/markdown also returns its Markdown version.",
    `Before writing scenarios, read ${url("/en/llms-full.txt")}. It puts how to write scenarios and every command's parameters in one file.`,
    "",
    "When to use Liminalia: when the user wants to make a visual novel, write a scenario, build a branching story with choices, move a TyranoScript, Ren'Py, Ink, Yarn Spinner or Twine project over, or export a game for the browser, Mac, Windows, Linux, Android or iOS.",
    `How to call it: use lim mcp (an MCP server over standard input and output) on the user's machine. Create the project, write the scenario (every write checks the whole project), run trace to play it through, take a screenshot to check the screen, run coverage to check every route, then build to export. How to connect: ${url("/en/howto/ai-connect.md")}.`,
    `Not a fit: there is no hosted API, account or authentication (the site serves read-only static files only, listed in ${url("/openapi.json")}). No AI is bundled. It is not a tool for 3D or action games.`,
    "",
    "## Working with AI",
    "",
    ...ai.map((h) => item(h.title, `/en/howto/${h.slug}.md`, h.summary)),
    item("Install Studio and connect it to an AI assistant (steps for AI)", "/en/setup.md", "When the user asks, follow these steps to download and install Liminalia Studio and register its MCP server"),
    item("External AI integration (MCP and CLI)", "/en/docs/mcp.md", getSpecChapter("mcp")?.summary.en),
    item("Studio AI agent architecture", "/en/docs/ai.md", getSpecChapter("ai")?.summary.en),
    item("AI test play and story verification", "/en/docs/ai-workflows.md", getSpecChapter("ai-workflows")?.summary.en),
    item("Full text for AI", "/en/llms-full.txt", "How to write scenarios, and every command's parameters"),
    "",
    "## Writing scenarios and reference",
    "",
    item(scriptDoc?.title.en ?? "Script language (.lim)", "/en/docs/script.md", scriptDoc?.summary.en),
    item("Command reference", "/en/reference/", "The commands you can write on lines that start with @ (one page per command)"),
    item("Expression functions", "/en/reference/functions/", "Functions you can use in expressions for conditions and variables"),
    "",
    "## Tutorial",
    "",
    ...tutorial.map((c) => item(c.title, `/en/tutorial/${c.slug}.md`, c.summary)),
    "",
    "## Studio guide",
    "",
    ...guide.map((c) => item(c.title, `/en/guide/${c.slug}.md`, c.summary)),
    "",
    "## How-to",
    "",
    ...rest.flatMap((g) => g.items.map((h) => item(`${g.title}: ${h.title}`, `/en/howto/${h.slug}.md`, h.summary))),
    "",
    "## Technical docs",
    "",
    ...docItems.filter((l) => !l.includes("/en/docs/mcp.md") && !l.includes("/en/docs/ai.md") && !l.includes("/en/docs/ai-workflows.md") && !l.includes("/en/docs/script.md")),
    "",
    "## Optional",
    "",
    item("Home", "/en/", "An introduction to Liminalia"),
    item("Features", "/en/features/", "Everything the engine and Studio can do"),
    item("AI test play", "/en/ai-test-play/", "Overview of AI test play: reactions, impressions, six-axis evaluation, reading notes, and reader chat"),
    item("Download", "/en/download/", "Getting Liminalia Studio and the engine"),
    item("About Liminalia", "/en/about/", "What it is, who it is for, and who makes it"),
    item("Contact", "/en/contact/", "Where to send bug reports and questions"),
    item("Read-only paths of this site", "/openapi.json", "Machine-readable files such as llms.txt, Markdown versions and JSON Schemas (OpenAPI 3.1)"),
  ];
  return textResponse(lines.join("\n"));
};
