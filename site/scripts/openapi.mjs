/**
 * ビルド済みサイト（dist/）から機械可読なエンドポイント仕様を生成するスクリプト（`astro build` 後に実行）。
 * - dist/openapi.json: OpenAPI 3.1 仕様書。ステートフルな API は存在せず、読み取り専用の静的リソースとトップページの `?mode=agent` のみを定義する。
 *   各ドキュメントの Markdown 版パスは dist/ 上に実在するファイルから列挙する。
 * - dist/agent.json: トップページの `?mode=agent` が返す AI エージェント向けインデックス（worker/index.ts から配信）。
 * 認証は不要。エラー時は RFC 9457 の application/problem+json を返す（Accept: application/json 指定時または .json 等のパス）。
 */
import { studioVersion as version, RELEASES as releases } from "../src/data/version.ts";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "https://liminalia.skyta.dev";
const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "../dist");

/** dir 配下の全 .md ファイルを走査し、dir からの拡張子なし相対パス配列をソートして返す。 */
const mdUnder = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith(".md")) out.push(relative(join(dist, dir), p).replace(/\.md$/, ""));
    }
  };
  walk(join(dist, dir));
  return out.sort();
};
const uniq = (xs) => [...new Set(xs)].sort();

const problem = { $ref: "#/components/responses/NotFound" };
const text = (type, description, schema = { type: "string" }) => ({ description, content: { [type]: { schema } } });

function op(operationId, summary, description, ok, params = []) {
  return {
    get: {
      operationId,
      summary,
      description,
      tags: [ok.tag],
      parameters: params,
      responses: { 200: ok.response, 404: problem, 405: { $ref: "#/components/responses/MethodNotAllowed" } },
    },
  };
}
const slugParam = (name, values, description) => ({ name, in: "path", required: true, description, schema: { type: "string", enum: values } });

const paths = {};
const md = text("text/markdown", "Markdown の本文（先頭は題の見出し）");

// トップページ（HTML、または ?mode=agent 指定時の JSON）
for (const [prefix, en] of [["", false], ["/en", true]]) {
  paths[`${prefix}/`] = {
    get: {
      operationId: en ? "getHomeEn" : "getHome",
      summary: en ? "Home page (English), or the agent view with ?mode=agent" : "トップページ。?mode=agent で、エージェント向けの JSON",
      description: "mode=agent を付けると、マーケティングの HTML ではなく、このサイトでできること、読み取り用の道筋、認証が無いこと、MCP サーバー（lim mcp）の案内を JSON で返す。Accept: text/markdown を付けると llms.txt を返す。",
      tags: ["agent"],
      parameters: [{ name: "mode", in: "query", required: false, description: "agent を渡すと JSON の案内を返す", schema: { type: "string", enum: ["agent"] } }],
      responses: {
        200: {
          description: "mode=agent なら JSON の案内、それ以外は HTML のページ",
          content: { "application/json": { schema: { $ref: "#/components/schemas/AgentView" } }, "text/html": { schema: { type: "string" } }, "text/markdown": { schema: { type: "string" } } },
        },
        405: { $ref: "#/components/responses/MethodNotAllowed" },
      },
    },
  };
}

// AI エージェント向けインデックス（llms.txt）
for (const [prefix, en] of [["", false], ["/en", true]]) {
  const sfx = en ? "En" : "";
  paths[`${prefix}/llms.txt`] = op(`getLlmsTxt${sfx}`, en ? "llms.txt (English)" : "llms.txt", "llms.txt の形式（https://llmstxt.org/）のサイトの案内。使う場面、呼び方、主なページの Markdown 版の一覧。", { tag: "llms", response: text("text/plain", "Markdown で書いた案内") });
  paths[`${prefix}/llms-full.txt`] = op(`getLlmsFullTxt${sfx}`, en ? "Full text for AI (English)" : "AI 向けの資料の全文", "シナリオ（.lim）の書き方の手引きと、すべてのコマンドのパラメータを一つにまとめたもの。", { tag: "llms", response: text("text/plain", "Markdown で書いた全文") });
}

// 各ドキュメントページの Markdown 版
const sections = [
  ["howto", "Howto", "やりたいこと別のページ"],
  ["guide", "Guide", "Studio ガイドの章"],
  ["tutorial", "Tutorial", "チュートリアルの章"],
];
for (const [prefix, en] of [["", false], ["/en", true]]) {
  const sfx = en ? "En" : "";
  for (const [dir, name, label] of sections) {
    const slugs = mdUnder(`${prefix.slice(1) ? "en/" : ""}${dir}`);
    paths[`${prefix}/${dir}/{slug}.md`] = op(`get${name}Markdown${sfx}`, `${label}の Markdown 版${en ? "（英語）" : ""}`, `HTML のページ ${prefix}/${dir}/{slug}/ と同じ内容の Markdown。`, { tag: "markdown", response: md }, [slugParam("slug", slugs, "ページの名前")]);
  }
  const docs = mdUnder(`${en ? "en/" : ""}docs`).map((p) => p.split("/"));
  const d1 = docs.filter((p) => p.length === 1);
  const d2 = docs.filter((p) => p.length === 2);
  const d3 = docs.filter((p) => p.length === 3);
  paths[`${prefix}/docs/{slug}.md`] = op(`getDocMarkdown${sfx}`, `仕様と技術資料の Markdown 版${en ? "（英語）" : ""}`, "仕様と技術資料の一つの資料。", { tag: "markdown", response: md }, [slugParam("slug", uniq(d1.map((p) => p[0])), "資料の名前")]);
  if (d2.length > 0) paths[`${prefix}/docs/{group}/{slug}.md`] = op(`getDocGroupMarkdown${sfx}`, `仕様と技術資料の Markdown 版（グループ内の資料）${en ? "（英語）" : ""}`, "group と slug の組み合わせは llms.txt の一覧にあるものだけが在る。", { tag: "markdown", response: md }, [slugParam("group", uniq(d2.map((p) => p[0])), "グループの名前"), slugParam("slug", uniq(d2.map((p) => p[1])), "資料の名前")]);
  if (d3.length > 0) paths[`${prefix}/docs/{group}/{doc}/{part}.md`] = op(`getDocPartMarkdown${sfx}`, `仕様と技術資料の章の Markdown 版${en ? "（英語）" : ""}`, "章に分けた資料の一つの章。", { tag: "markdown", response: md }, [slugParam("group", uniq(d3.map((p) => p[0])), "グループの名前"), slugParam("doc", uniq(d3.map((p) => p[1])), "資料の名前"), slugParam("part", uniq(d3.map((p) => p[2])), "章の名前")]);
}

// JSON Schema とエージェント向けインデックス JSON
const schemas = readdirSync(join(dist, "schemas")).filter((n) => n.endsWith(".schema.json")).map((n) => n.replace(/\.schema\.json$/, "")).sort();
paths["/schemas/{name}.schema.json"] = op("getJsonSchema", "プロジェクトのファイルの JSON Schema", "liminalia.json（プロジェクト設定）、cast.json（キャラクター）、lang（言語ごとの翻訳）の JSON Schema。エディタの補完と構文チェックに使える。", { tag: "schemas", response: text("application/json", "JSON Schema", { type: "object" }) }, [slugParam("name", schemas, "スキーマの名前")]);
paths["/agent.json"] = op("getAgentView", "エージェント向けの案内", "トップの ?mode=agent と同じ JSON。", { tag: "agent", response: { description: "エージェント向けの案内", content: { "application/json": { schema: { $ref: "#/components/schemas/AgentView" } } } } });
paths["/openapi.json"] = op("getOpenApi", "この一覧（OpenAPI 3.1）", "読み取り用の道筋の一覧。", { tag: "agent", response: text("application/json", "OpenAPI 3.1 の文書", { type: "object" }) });
paths["/sitemap.xml"] = op("getSitemap", "サイトマップ", "検索エンジン向けのページの一覧（https://www.sitemaps.org/）。", { tag: "site", response: text("application/xml", "sitemap の XML") });
paths["/robots.txt"] = op("getRobotsTxt", "robots.txt", "クローラー向けの決まり（RFC 9309）と Content-Signal。", { tag: "site", response: text("text/plain", "robots.txt") });

const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Liminalia サイトの読み取り用の道筋",
    version,
    summary: "ノベルゲームのエンジン Liminalia の資料を、機械が読める形で取るための道筋",
    description:
      "このサイトにホストされた API はありません。ここに並ぶのは、読み取り専用の静的なファイル（llms.txt、ページの Markdown 版、JSON Schema など）と、トップの ?mode=agent だけです。認証は要りません。" +
      "ゲームを作る操作（プロジェクトの作成、シナリオの編集、構文チェック、スクリーンショット、書き出し）は、利用者の手元で動く MCP サーバー lim mcp で行います（" + SITE + "/docs/mcp/）。" +
      "見つからないときは、Accept: application/json を付けた要求か .json などの道筋に、RFC 9457 の problem+json で答えます。",
    contact: { name: "skyta", url: `${SITE}/contact/` },
    license: { name: "ライセンスと利用条件", url: `${SITE}/license/` },
  },
  externalDocs: { description: "AI のアシスタントから使う（MCP）", url: `${SITE}/docs/mcp/` },
  servers: [{ url: SITE }],
  security: [],
  tags: [
    { name: "agent", description: "エージェント向けの案内" },
    { name: "llms", description: "llms.txt と AI 向けの資料" },
    { name: "markdown", description: "ページの Markdown 版（HTML のページに Accept: text/markdown を付けても同じものが返る）" },
    { name: "schemas", description: "プロジェクトのファイルの JSON Schema" },
    { name: "site", description: "クローラー向けのファイル" },
  ],
  paths,
  components: {
    schemas: {
      Problem: {
        type: "object",
        description: "RFC 9457 の problem details（application/problem+json）。code と hint は拡張のメンバー。",
        required: ["type", "title", "status", "code"],
        properties: {
          type: { type: "string", format: "uri-reference", description: "誤りの種類を示す URI" },
          title: { type: "string", description: "誤りの短い説明" },
          status: { type: "integer", description: "HTTP の状態コード" },
          detail: { type: "string", description: "この要求についての説明" },
          instance: { type: "string", format: "uri-reference", description: "要求された道筋" },
          code: { type: "string", enum: ["not_found", "method_not_allowed"], description: "機械向けの誤りの名前" },
          hint: { type: "string", description: "どうすればよいか" },
        },
      },
      AgentView: {
        type: "object",
        required: ["name", "description", "api", "authentication", "capabilities", "endpoints"],
        properties: {
          name: { type: "string" },
          description: { type: "string" },
          url: { type: "string", format: "uri" },
          api: { type: "object", description: "ホストされた API の有無と、読み取り用の道筋の一覧" },
          authentication: { type: "object", description: "認証の要否" },
          mcp: { type: "object", description: "利用者の手元で動く MCP サーバー" },
          capabilities: { type: "array", items: { type: "string" } },
          whenToUse: { type: "array", items: { type: "string" } },
          endpoints: { type: "array", items: { type: "object", properties: { method: { type: "string" }, path: { type: "string" }, description: { type: "string" } } } },
          links: { type: "object", additionalProperties: { type: "string", format: "uri" } },
        },
      },
    },
    responses: {
      MethodNotAllowed: {
        description: "GET と HEAD 以外の要求。読み取り専用なので受け付けない。",
        headers: { Allow: { description: "使える方法", schema: { type: "string", const: "GET, HEAD" } } },
        content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } },
      },
      NotFound: {
        description: "道筋が無い。Accept: application/json の要求と .json などの道筋には problem+json、Accept: text/markdown の要求には Markdown、それ以外は HTML の 404 ページで答える。",
        content: {
          "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } },
          "text/markdown": { schema: { type: "string" } },
          "text/html": { schema: { type: "string" } },
        },
      },
    },
  },
};

const agent = {
  name: "Liminalia",
  description: "AI と一緒に作ることを前提にした、ノベルゲーム（ビジュアルノベル）のエンジンと制作ツール Liminalia Studio。A visual novel engine and authoring tool designed to be used with AI assistants.",
  url: `${SITE}/`,
  version,
  provider: { name: "skyta", contact: `${SITE}/contact/` },
  api: {
    hosted: false,
    note: "ホストされた API はありません。このサイトは読み取り専用の静的なファイルだけを配ります。ゲームを作る操作は、利用者の手元の MCP サーバー lim mcp で行います。",
    openapi: `${SITE}/openapi.json`,
  },
  authentication: { required: false, type: "none" },
  mcp: { command: "lim mcp", transport: "stdio", docs: `${SITE}/docs/mcp/`, setup: `${SITE}/howto/ai-connect/` },
  capabilities: [
    "プロジェクトの作成（lim mcp）",
    "シナリオ（.lim）を読んで書き換える操作と、書くたびの全体の構文チェック",
    "trace で画面を出さずに最後まで進める",
    "screenshot で画面を撮って確かめる",
    "coverage で全ルートをテストし、未到達の行を報告する",
    "build でブラウザ、Mac、Windows、Linux、Android、iOS 向けに書き出す",
    "TyranoScript、Ren'Py、Ink、Yarn Spinner、Twine からのインポート",
  ],
  whenToUse: [
    "ノベルゲーム（ビジュアルノベル）を作りたいと頼まれたとき",
    "選択肢で分かれる物語を組みたいとき",
    "ほかのノベルゲームのエンジンの作品を移したいとき",
  ],
  endpoints: [
    { method: "GET", path: "/llms.txt", description: "サイトの案内（日本語）" },
    { method: "GET", path: "/en/llms.txt", description: "サイトの案内（英語）" },
    { method: "GET", path: "/llms-full.txt", description: "シナリオの書き方とすべてのコマンドのパラメータ" },
    { method: "GET", path: "/{section}/{slug}.md", description: "ページの Markdown 版（HTML のページに Accept: text/markdown でも可）" },
    { method: "GET", path: "/schemas/{name}.schema.json", description: "プロジェクトのファイルの JSON Schema" },
    { method: "GET", path: "/openapi.json", description: "読み取り用の道筋の一覧（OpenAPI 3.1）" },
  ],
  links: {
    llms: `${SITE}/llms.txt`,
    llmsFull: `${SITE}/llms-full.txt`,
    openapi: `${SITE}/openapi.json`,
    mcp: `${SITE}/docs/mcp/`,
    download: `${SITE}/download/`,
    about: `${SITE}/about/`,
    contact: `${SITE}/contact/`,
    releases: `${releases}/releases`,
    github: "https://github.com/skyt-a",
  },
};

writeFileSync(join(dist, "openapi.json"), `${JSON.stringify(openapi, null, 2)}\n`);
writeFileSync(join(dist, "agent.json"), `${JSON.stringify(agent, null, 2)}\n`);
const ops = Object.values(paths).length;
console.log(`openapi.json: ${ops} 個の道筋、agent.json`);
