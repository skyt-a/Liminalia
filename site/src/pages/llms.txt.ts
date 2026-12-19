/**
 * /llms.txt — LLM 向けのサイト主要ページ一覧（https://llmstxt.org/ 準拠）。
 * 各リンクは Markdown 版（.md）を指す。シナリオ記法と全コマンドリファレンスを1ファイルに統合した版は /llms-full.txt。
 */
import type { APIRoute } from "astro";
import { chapters } from "../data/chapters";
import { DOC_GROUPS } from "../data/docs";
import { byCategory, howtos } from "../data/howto";
import { absolute, textResponse } from "../data/markdown";
import { getSpecChapter } from "../data/specs";

function oneLine(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim();
  let depth = 0;
  let end = flat.length;
  for (let i = 0; i < flat.length; i++) {
    const ch = flat[i]!;
    if (ch === "（" || ch === "(") depth++;
    else if ((ch === "）" || ch === ")") && depth > 0) depth--;
    else if (ch === "。" && depth === 0) {
      end = i + 1;
      break;
    }
  }
  const first = flat.slice(0, end);
  return first.length <= 160 ? first : `${first.slice(0, 159)}…`;
}

export const GET: APIRoute = async ({ site }) => {
  const url = (path: string) => absolute(path, site);
  const item = (title: string, path: string, note?: string) => `- [${title}](${url(path)})${note ? `: ${oneLine(note)}` : ""}`;

  const docItems: string[] = [];
  for (const g of DOC_GROUPS) {
    for (const d of g.items) {
      docItems.push(item(d.title, `/docs/${d.id}.md`, d.summary));
    }
  }

  const all = await howtos();
  const ai = all.filter((h) => h.category === "ai");
  const rest = byCategory(all.filter((h) => h.category !== "ai"));
  const tutorial = await chapters("tutorial");
  const guide = await chapters("guide");
  const scriptDoc = getSpecChapter("script");

  const lines = [
    "# Liminalia",
    "",
    "> AI と一緒に作ることを前提にした、ノベルゲームのエンジンと制作ツール（Liminalia Studio）。シナリオは .lim という、一行で意味が決まるテキストで書きます。lim check の構文チェックは、問題のある行番号と修正案を返します。lim mcp を使うと、Claude や Codex などの AI のアシスタントから、プロジェクトの作成、シナリオの編集、チェック、スクリーンショット、書き出しを行えます。",
    "",
    "サイトは日本語です（英語版は https://liminalia.skyta.dev/en/llms.txt ）。下の一覧の各ページは、Markdown 版（URL の最後が .md）を指しています。HTML のページの URL は、最後の .md を / に替えたものです（/howto/ai-connect.md → /howto/ai-connect/）。HTML のページの URL に Accept: text/markdown を付けて頼んでも、Markdown 版が返ります。",
    `シナリオを書くときは、まず ${url("/llms-full.txt")} を読んでください。シナリオの書き方の手引き（lim mcp の scenario_guide と同じもの）と、すべてのコマンドのパラメータを一つにまとめています。`,
    "",
    "Liminalia を使う場面（when to use）: 利用者がノベルゲーム（ビジュアルノベル）を作りたい、シナリオを書きたい、選択肢で分岐するシナリオを作りたい、TyranoScript、Ren'Py、Ink、Yarn Spinner、Twine のシナリオをインポートしたい、ブラウザ、Mac、Windows、Linux、Android、iOS 向けに書き出したい、と頼んだとき。",
    `呼び方: 利用者の手元の lim mcp（MCP サーバー、標準入出力）を使います。プロジェクトを作る、シナリオを書く（書くたびに全体を構文チェック）、trace で最後まで進める、screenshot で画面を確かめる、coverage で全ルートを確かめる、build で書き出す、の順に進めます。つなぎ方は ${url("/howto/ai-connect.md")} にあります。`,
    `向かないこと: ホストされた API、アカウント、認証はありません（サイトは読み取り専用の静的なファイルだけで、一覧は ${url("/openapi.json")}）。AI は付属していません。3D のゲームやアクションゲームを作る道具ではありません。`,
    "",
    "## AI と作る",
    "",
    ...ai.map((h) => item(h.title, `/howto/${h.slug}.md`, h.summary)),
    item("Studio を入れて AI アシスタントにつなぐ（AI 向けの手順）", "/setup.md", "利用者に頼まれたら、この手順で Liminalia Studio をダウンロードしてインストールし、MCP サーバーを登録する"),
    item("外部 AI アシスタント連携（MCP、CLI）", "/docs/mcp.md", getSpecChapter("mcp")?.summary.ja),
    item("Studio の AI エージェント基盤", "/docs/ai.md", getSpecChapter("ai")?.summary.ja),
    item("AI でテストプレイと物語検証", "/docs/ai-workflows.md", getSpecChapter("ai-workflows")?.summary.ja),
    item("AI 向けの資料の全文", "/llms-full.txt", "シナリオの書き方の手引きと、すべてのコマンドのパラメータ"),
    "",
    "## シナリオの書き方とリファレンス",
    "",
    item(scriptDoc?.title.ja ?? "シナリオ言語（.lim）", "/docs/script.md", scriptDoc?.summary.ja),
    item("コマンドリファレンス", "/reference/", "シナリオの @ で始まる行に書けるコマンドの一覧（コマンドごとのページあり）"),
    item("式の関数", "/reference/functions/", "条件や変数の式で使える関数の一覧"),
    "",
    "## チュートリアル",
    "",
    ...tutorial.map((c) => item(c.title, `/tutorial/${c.slug}.md`, c.summary)),
    "",
    "## Studio ガイド",
    "",
    ...guide.map((c) => item(c.title, `/guide/${c.slug}.md`, c.summary)),
    "",
    "## やりたいこと別",
    "",
    ...rest.flatMap((g) => g.items.map((h) => item(`${g.title}: ${h.title}`, `/howto/${h.slug}.md`, h.summary))),
    "",
    "## 仕様と技術資料",
    "",
    ...docItems.filter((l) => !l.includes("/docs/mcp.md") && !l.includes("/docs/ai.md") && !l.includes("/docs/ai-workflows.md") && !l.includes("/docs/script.md")),
    "",
    "## Optional",
    "",
    item("トップページ", "/", "Liminalia の紹介"),
    item("機能", "/features/", "エンジンと Studio の機能の一覧"),
    item("AI でテストプレイ", "/ai-test-play/", "AI の読者が作品を読み進め、反応、感想、6 観点評価、読書メモを記録する機能の紹介"),
    item("ダウンロード", "/download/", "Liminalia Studio とエンジンの配布の案内"),
    item("Liminalia について", "/about/", "何を作っているか、誰に向けたものか、提供者"),
    item("お問い合わせ", "/contact/", "不具合の報告と質問の送り先"),
    item("機械可読エンドポイント一覧", "/openapi.json", "llms.txt、Markdown 版、JSON スキーマなど、機械が読めるファイルの一覧（OpenAPI 3.1）"),
  ];
  return textResponse(lines.join("\n"));
};
