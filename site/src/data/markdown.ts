/**
 * 各ページの Markdown 版エンドポイント（/howto/xxx.md、/docs/xxx.md など）および AI 向けドキュメント（/llms.txt、/llms-full.txt）のレスポンス生成ヘルパー。
 * Markdown 版はコレクションの本文先頭にタイトル（H1）と要約を付与してそのまま返す。
 */

/** サイト内の相対パスを公開用の絶対 URL に変換する（llms.txt 内のリンク出力用）。 */
export function absolute(path: string, site: URL | undefined): string {
  return new URL(path, site ?? "https://liminalia.skyta.dev").href;
}

export function markdownResponse(body: string): Response {
  return new Response(body.endsWith("\n") ? body : `${body}\n`, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
}

export function textResponse(body: string): Response {
  return new Response(body.endsWith("\n") ? body : `${body}\n`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/** frontmatter にタイトルと要約を持つ記事（チュートリアル、Studio の使い方、やりたいこと別）の Markdown レスポンスを生成する。 */
export function markdownPage(title: string, summary: string, body: string | undefined): Response {
  return markdownResponse(`# ${title}\n\n> ${summary}\n\n${(body ?? "").trim()}\n`);
}
