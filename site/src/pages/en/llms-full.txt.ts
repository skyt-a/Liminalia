/**
 * /en/llms-full.txt — English full reference for AI assistants writing Liminalia (.lim) scripts.
 */
import type { APIRoute } from "astro";
import { byCategory, CHOICE_OPTION, typeText, type Command } from "../../data/commands";
import { absolute, textResponse } from "../../data/markdown";
import { getSpecChapter, specToMarkdown } from "../../data/specs";

function command(c: Command, heading = `### @${c.name}`): string[] {
  const facts = [c.source === "std" ? "standard command" : "built-in", ...(c.waits ? ["waits until it finishes"] : [])].join(", ");
  const params = Object.entries(c.params).map(([name, p]) => {
    const at = c.positional.indexOf(name);
    const head = at >= 0 ? `${name} (position ${at + 1}; write only the value, without the name)` : `${name}=`;
    const flags = [p.required ? "required" : "", p.default !== undefined ? `default ${p.default}` : ""].filter(Boolean).join(", ");
    const doc = p.docEn ?? p.doc;
    return `- ${head} ${typeText(p.type, "en")}${flags ? ` (${flags})` : ""}${doc ? `: ${doc}` : ""}`;
  });
  const ex = c.exampleEn ?? c.example;
  const example = !ex ? [] : ex.includes("\n") ? ["", "Example:", "", "```", ex, "```"] : ["", `Example: \`${ex}\``];
  return [heading, "", `${c.summaryEn ?? c.summary} (${facts})`, ...example, "", ...(params.length ? params : ["No parameters."]), ""];
}

export const GET: APIRoute = async ({ site }) => {
  const url = (path: string) => absolute(path, site);
  const scriptMd = specToMarkdown(getSpecChapter("script")!, "en").trim();
  const mcpMd = specToMarkdown(getSpecChapter("mcp")!, "en").trim();

  const choice = CHOICE_OPTION
    ? command({ ...CHOICE_OPTION, name: "choice", source: "core" }, "### Choice lines of @choice (parameters written after - text -> #target)")
    : [];
  const commands = byCategory().flatMap((cat) => [`## ${cat.titleEn}`, "", ...cat.commands.flatMap((c) => command(c))]);

  const lines = [
    "# Liminalia: full text for AI",
    "",
    "> Liminalia is a visual novel engine and editor. This file puts what an AI assistant needs to write scenarios (.lim) in one place.",
    "",
    `The list of site pages is at ${url("/en/llms.txt")}, and the steps to connect an AI assistant are at ${url("/en/howto/ai-connect.md")}.`,
    "If you're connected to lim mcp, command_reference returns each command's parameters and can be narrowed down by a command name or by words for what you want to do (English words work too). After writing, run the syntax check with check_text or check.",
    "",
    "1. Script language (.lim)",
    "2. Command reference (every command and parameter)",
    "3. External AI integration (MCP and CLI)",
    "",
    "---",
    "",
    scriptMd,
    "",
    "---",
    "",
    "# Command reference",
    "",
    `These are the commands written on lines that start with @. Write them as \`@name positional-parameters… name=value …\`. Writing a positional parameter with its name is an error. Don't write values that match the default. The HTML version is at ${url("/en/reference/")}.`,
    "",
    ...commands,
    ...choice,
    "---",
    "",
    mcpMd,
    "",
  ];
  return textResponse(lines.join("\n"));
};
