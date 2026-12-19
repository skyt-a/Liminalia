/**
 * /llms-full.txt — AI アシスタントが Liminalia のシナリオを執筆するために必要な仕様を 1 ファイルに統合したドキュメント。
 * 1. シナリオ執筆ガイド（lim mcp の scenario_guide と同一内容。scripts/scenario-guide.ts が src/data/scenario-guide.md を生成）
 * 2. 全コマンドのパラメータ一覧（コマンドリファレンスと共通の reference.json から生成）
 * 3. 外部 AI アシスタント連携（MCP / CLI）の仕様
 */
import type { APIRoute } from "astro";
import { byCategory, CHOICE_OPTION, typeText, type Command } from "../data/commands";
import { absolute, textResponse } from "../data/markdown";
import { getSpecChapter, specToMarkdown } from "../data/specs";

const generated = import.meta.glob("../data/scenario-guide.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

function command(c: Command, heading = `### @${c.name}`): string[] {
  const facts = [c.source === "std" ? "標準コマンド" : "組み込み", ...(c.waits ? ["終わるまで待つ"] : [])].join("、");
  const params = Object.entries(c.params).map(([name, p]) => {
    const at = c.positional.indexOf(name);
    const head = at >= 0 ? `${name}（${at + 1} 番目。名前を書かずに値だけを書く）` : `${name}=`;
    const flags = [p.required ? "必須" : "", p.default !== undefined ? `既定 ${p.default}` : ""].filter(Boolean).join("、");
    return `- ${head} ${typeText(p.type)}${flags ? `（${flags}）` : ""}${p.doc ? `: ${p.doc}` : ""}`;
  });
  const example = !c.example ? [] : c.example.includes("\n") ? ["", "例:", "", "```", c.example, "```"] : ["", `例: \`${c.example}\``];
  return [heading, "", `${c.summary}（${facts}）`, ...example, "", ...(params.length ? params : ["パラメータはありません。"]), ""];
}

export const GET: APIRoute = async ({ site }) => {
  const url = (path: string) => absolute(path, site);
  const scriptMd = specToMarkdown(getSpecChapter("script")!, "ja").trim();
  const mcpMd = specToMarkdown(getSpecChapter("mcp")!, "ja").trim();
  const guide = Object.values(generated)[0]?.trim() || scriptMd;

  const choice = CHOICE_OPTION
    ? command({ ...CHOICE_OPTION, name: "choice", source: "core" }, "### @choice の選択肢の行（- テキスト -> #ジャンプ先 のあとに書くパラメータ）")
    : [];
  const commands = byCategory().flatMap((cat) => [`## ${cat.title}`, "", ...cat.commands.flatMap((c) => command(c))]);

  const lines = [
    "# Liminalia: AI 向けの資料（全文）",
    "",
    "> Liminalia はノベルゲームのエンジンと制作ツールです。このファイルは、AI のアシスタントがシナリオ（.lim）を書くのに要るものを一つにまとめたものです。",
    "",
    `サイトのページの一覧は ${url("/llms.txt")}、AI のアシスタントにつなぐ手順は ${url("/howto/ai-connect.md")} にあります。`,
    "lim mcp につながっているなら、下の 1 と同じものを scenario_guide で、下の 2 を command_reference で引けます。command_reference は、やりたいことの言葉（「揺らす」「暗転」など）でも絞れます。書いたら check_text か check で構文チェックをしてください。",
    "",
    "1. シナリオ（.lim）の書き方の手引き",
    "2. コマンドリファレンス（すべてのコマンドとパラメータ）",
    "3. 外部 AI アシスタント連携（MCP、CLI）",
    "",
    "---",
    "",
    guide,
    "",
    "---",
    "",
    "# コマンドリファレンス",
    "",
    `シナリオの @ で始まる行に書くコマンドです。書き方は \`@名前 名前なしのパラメータ… 名前=値 …\` です。名前なしのパラメータは、名前を付けて書くとエラーになります。既定値と同じ値は書きません。HTML 版は ${url("/reference/")} にあります。`,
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
