/**
 * 静的アセット配信の前段で動作する Cloudflare Worker（wrangler.jsonc の run_worker_first に指定されたパスのみ通過）。
 * - 旧 /docs/ パス（/docs/design/format/ など）を新構成の章 URL へ 301 リダイレクトする。
 * - Accept: text/markdown リクエストに対し、同一 URL で対応する Markdown 版（例: /docs/mcp/ → /docs/mcp.md）を返す。
 *   トップ（/ と /en/）は llms.txt を返し、Markdown 版が存在しないページは HTML にフォールバック、存在しない URL は Markdown の 404 を返す。
 * - ページ応答には Vary: Accept とディスカバリ用の Link ヘッダー（sitemap、llms.txt、Markdown 版など）を付与する。
 * - トップページの ?mode=agent リクエストにはエージェント向けマニフェスト（agent.json）を返す。
 * - 存在しないパスへの Accept: application/json リクエストや .json / .md / .txt / .xml パスには RFC 9457 の problem+json で 404 を返す。
 */

import { recordDownload, type DownloadStats } from "./downloads";

export interface Env {
  DOWNLOAD_STATS?: DownloadStats;
  ASSETS: { fetch(input: Request | string, init?: RequestInit): Promise<Response> };
}

const MARKDOWN = "text/markdown; charset=utf-8";
const PROBLEM = "application/problem+json; charset=utf-8";

const LEGACY_DOC_MAP: Readonly<Record<string, string>> = {
  "design/format": "script",
  "design/format/concepts": "script",
  "design/format/lines": "script",
  "design/format/inline": "script",
  "design/format/vertical": "script",
  "design/format/commands": "script",
  "design/format/effects": "script",
  "design/format/logic": "script",
  "design/format/sprites": "project",
  "design/format/voice": "player",
  "design/format/project": "project",
  "design/format/game-data": "project",
  "design/format/languages": "project",
  "design/format/check": "check",
  "design/format/check-list": "check",
  "design/format/check-settings": "check",
  "design/format/tyrano": "import",
  "design/format/cli": "start",
  "design/screen-templates": "screens",
  "text-stats": "check",
  ci: "check",
  "studio-record-video": "studio",
  "cast-editor": "studio",
  "studio-mobile": "studio",
  "live2d-spine": "models",
  "tyrano-import": "import",
  "tyrano-backport": "import",
  "ink-yarn-import": "import",
};

const CURRENT_CHAPTERS = new Set([
  "script", "project", "check", "player", "screens",
  "start", "studio", "vscode", "ai", "ai-workflows", "mcp",
  "plugins", "models", "import", "distribution", "versioning",
]);

export function legacyDocRedirect(pathname: string): string | null {
  const m = pathname.match(/^(\/en)?\/docs\/(.+?)(\.md|\/)?$/);
  if (!m) return null;
  const prefix = m[1] ?? "";
  const raw = m[2]!;
  const isMd = m[3] === ".md";
  if (CURRENT_CHAPTERS.has(raw)) return null;

  const exact = LEGACY_DOC_MAP[raw];
  if (exact) return `${prefix}/docs/${exact}${isMd ? ".md" : "/"}`;

  const parts = raw.split("/");
  if (parts[0] === "studio" && parts[1] === "agents") {
    return `${prefix}/docs/ai${isMd ? ".md" : "/"}`;
  }
  const two = parts.slice(0, 2).join("/");
  if (LEGACY_DOC_MAP[two]) {
    return `${prefix}/docs/${LEGACY_DOC_MAP[two]}${isMd ? ".md" : "/"}`;
  }
  if (CURRENT_CHAPTERS.has(parts[0]!)) {
    return `${prefix}/docs/${parts[0]}${isMd ? ".md" : "/"}`;
  }
  return null;
}

export function acceptsJson(accept: string | null): boolean {
  return acceptsType(accept, "application/json") || acceptsType(accept, "application/problem+json");
}

function acceptsType(accept: string | null, want: string): boolean {
  if (!accept) return false;
  return accept.split(",").some((part) => {
    const [type, ...params] = part.trim().split(";").map((s) => s.trim());
    if (type?.toLowerCase() !== want) return false;
    const q = params.find((p) => p.toLowerCase().startsWith("q="));
    return !q || Number(q.slice(2)) > 0;
  });
}

const MACHINE_FILE = /\.(json|md|txt|xml)$/i;

export function problem(status: 404 | 405, instance: string, method = "GET"): Response {
  const body =
    status === 404
      ? { type: "https://liminalia.skyta.dev/openapi.json#/components/responses/NotFound", title: "Not Found", status, code: "not_found", detail: `${instance} はありません。`, instance, hint: "読み取れる道筋は https://liminalia.skyta.dev/openapi.json 、ページの一覧は https://liminalia.skyta.dev/llms.txt にあります。" }
      : { type: "https://liminalia.skyta.dev/openapi.json", title: "Method Not Allowed", status, code: "method_not_allowed", detail: `${method} は使えません。`, instance, hint: "このサイトは読み取り専用です。GET か HEAD で取ってください。" };
  return new Response(method === "HEAD" ? null : `${JSON.stringify(body)}\n`, { status, headers: { "Content-Type": PROBLEM, Vary: "Accept", ...(status === 405 ? { Allow: "GET, HEAD" } : {}) } });
}

export function acceptsMarkdown(accept: string | null): boolean {
  return acceptsType(accept, "text/markdown");
}

export function markdownPath(pathname: string): string | null {
  if (pathname === "/") return "/llms.txt";
  if (pathname === "/en/" || pathname === "/en") return "/en/llms.txt";
  if (pathname.endsWith(".md") || /\.[a-z0-9]+$/i.test(pathname)) return null;
  const base = pathname.replace(/\/$/, "");
  return base ? `${base}.md` : null;
}

const notFoundMarkdown = (en: boolean) =>
  en
    ? "# Page not found\n\nThere is no page at the requested URL.\n\n- [Home](https://liminalia.skyta.dev/en/)\n- [Sitemap](https://liminalia.skyta.dev/sitemap.xml)\n- [llms.txt](https://liminalia.skyta.dev/en/llms.txt)\n"
    : "# ページが見つかりません\n\n要求された URL のページはありません。\n\n- [トップ](https://liminalia.skyta.dev/)\n- [サイトマップ](https://liminalia.skyta.dev/sitemap.xml)\n- [llms.txt](https://liminalia.skyta.dev/llms.txt)\n";

function withHeaders(res: Response, set: Record<string, string>, append: Record<string, string> = {}): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(set)) out.headers.set(k, v);
  for (const [k, v] of Object.entries(append)) out.headers.append(k, v);
  return out;
}

function links(pathname: string, md: string | null): string {
  const en = pathname.startsWith("/en/") || pathname === "/en";
  const list = [`</sitemap.xml>; rel="sitemap"; type="application/xml"`, `<${en ? "/en/llms.txt" : "/llms.txt"}>; rel="describedby"; type="text/plain"`, `</openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json;version=3.1"`];
  if (md) list.push(`<${md}>; rel="alternate"; type="text/markdown"`);
  return list.join(", ");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    if (pathname.startsWith("/_metrics/studio/")) {
      return recordDownload(request, url, env.DOWNLOAD_STATS);
    }
    const accept = request.headers.get("Accept");
    if (request.method !== "GET" && request.method !== "HEAD") {
      return acceptsJson(accept) || MACHINE_FILE.test(pathname) ? problem(405, pathname, request.method) : env.ASSETS.fetch(request);
    }

    const redirected = legacyDocRedirect(pathname);
    if (redirected) {
      return Response.redirect(new URL(redirected, url.origin).href, 301);
    }

    if ((pathname === "/" || pathname === "/en/") && url.searchParams.get("mode") === "agent") {
      const r = await env.ASSETS.fetch(new Request(new URL("/agent.json", url), request));
      return withHeaders(r, { "Content-Type": "application/json; charset=utf-8", "X-Robots-Tag": "noindex", Link: `<${url.origin}${pathname}>; rel="canonical", </openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json;version=3.1", ${links(pathname, null)}` });
    }

    if (MACHINE_FILE.test(pathname)) {
      const r = await env.ASSETS.fetch(request);
      if (r.status === 404 && !acceptsMarkdown(accept)) return problem(404, pathname, request.method);
      return r;
    }
    const candidate = markdownPath(pathname);
    let mdRes: Response | null = null;
    if (candidate) {
      const r = await env.ASSETS.fetch(new Request(new URL(candidate, url), request));
      mdRes = r.status === 200 || r.status === 304 ? r : null;
    }
    const md = mdRes && candidate?.endsWith(".md") ? candidate : null;

    if (acceptsJson(accept) && !acceptsMarkdown(accept)) {
      const r = await env.ASSETS.fetch(request);
      if (r.status === 404) return problem(404, pathname, request.method);
      return withHeaders(r, { Vary: "Accept" });
    }

    if (acceptsMarkdown(accept)) {
      if (mdRes) {
        return withHeaders(mdRes, { "Content-Type": MARKDOWN, Vary: "Accept", Link: `<${url.origin}${pathname}>; rel="canonical", ${links(pathname, null)}` });
      }
      const html = await env.ASSETS.fetch(request);
      if (html.status === 404) {
        return new Response(request.method === "HEAD" ? null : notFoundMarkdown(pathname.startsWith("/en/")), { status: 404, headers: { "Content-Type": MARKDOWN, Vary: "Accept" } });
      }
      return withHeaders(html, { Vary: "Accept" });
    }

    const res = await env.ASSETS.fetch(request);
    return withHeaders(res, { Vary: "Accept" }, res.status < 300 ? { Link: links(pathname, md) } : {});
  },
};
