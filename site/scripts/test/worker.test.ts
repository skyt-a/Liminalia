import { describe, expect, it } from "vitest";
import worker, { acceptsJson, acceptsMarkdown, legacyDocRedirect, markdownPath } from "../../worker/index";

const files: Record<string, string> = {
  "/docs/mcp/": "<!doctype html>mcp",
  "/docs/mcp.md": "# MCP",
  "/faq/": "<!doctype html>faq",
  "/": "<!doctype html>top",
  "/llms.txt": "# Liminalia",
  "/agent.json": '{"name":"Liminalia"}',
  "/openapi.json": '{"openapi":"3.1.0"}',
};
const env = {
  ASSETS: {
    async fetch(input: Request | string) {
      const path = new URL(typeof input === "string" ? input : input.url).pathname;
      const body = files[path];
      return body === undefined ? new Response("<!doctype html>404", { status: 404, headers: { "Content-Type": "text/html" } }) : new Response(body, { headers: { "Content-Type": path.endsWith(".md") ? "text/markdown" : path.endsWith(".txt") ? "text/plain" : "text/html" } });
    },
  },
};
const get = (path: string, accept?: string, method = "GET") => worker.fetch(new Request(`https://liminalia.skyta.dev${path}`, { method, headers: accept ? { Accept: accept } : {} }), env);

describe("サイトの Worker", () => {
  it("Accept の text/markdown を読む（q=0 は断り）", () => {
    expect(acceptsMarkdown("text/markdown")).toBe(true);
    expect(acceptsMarkdown("text/html, text/markdown;q=0.9")).toBe(true);
    expect(acceptsMarkdown("text/markdown;q=0, text/html")).toBe(false);
    expect(acceptsMarkdown("text/html,*/*")).toBe(false);
    expect(acceptsMarkdown(null)).toBe(false);
  });
  it("ページの道筋から Markdown 版の道筋を決める", () => {
    expect(markdownPath("/docs/mcp/")).toBe("/docs/mcp.md");
    expect(markdownPath("/")).toBe("/llms.txt");
    expect(markdownPath("/en/")).toBe("/en/llms.txt");
    expect(markdownPath("/og.png")).toBeNull();
  });
  it("Markdown を頼まれたら同じ URL で Markdown 版を返す", async () => {
    const r = await get("/docs/mcp/", "text/markdown");
    expect(r.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
    expect(r.headers.get("Vary")).toBe("Accept");
    expect(r.headers.get("Link")).toContain('<https://liminalia.skyta.dev/docs/mcp/>; rel="canonical"');
    expect(await r.text()).toBe("# MCP");
  });
  it("トップは llms.txt を Markdown として返す", async () => {
    expect(await (await get("/", "text/markdown")).text()).toBe("# Liminalia");
  });
  it("Markdown 版の無いページは HTML のまま、無い URL は Markdown の 404", async () => {
    const faq = await get("/faq/", "text/markdown");
    expect(faq.headers.get("Content-Type")).toBe("text/html");
    expect(faq.headers.get("Vary")).toBe("Accept");
    const missing = await get("/nope/", "text/markdown");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
  });
  it("ふつうの HTML の応答に Vary と案内の Link を付ける", async () => {
    const r = await get("/docs/mcp/");
    expect(await r.text()).toBe("<!doctype html>mcp");
    expect(r.headers.get("Vary")).toBe("Accept");
    expect(r.headers.get("Link")).toContain('</docs/mcp.md>; rel="alternate"; type="text/markdown"');
    expect((await get("/")).headers.get("Link")).not.toContain("text/markdown");
  });

  it("Accept の application/json を読む", () => {
    expect(acceptsJson("application/json")).toBe(true);
    expect(acceptsJson("application/problem+json")).toBe(true);
    expect(acceptsJson("application/json;q=0, text/html")).toBe(false);
    expect(acceptsJson("text/html,*/*")).toBe(false);
  });
  it("トップの ?mode=agent はエージェント向けの JSON を返し、検索には載せない", async () => {
    for (const path of ["/?mode=agent", "/en/?mode=agent"]) {
      const r = await get(path);
      expect(r.status).toBe(200);
      expect(r.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
      expect(r.headers.get("X-Robots-Tag")).toBe("noindex");
      expect(r.headers.get("Link")).toContain('rel="service-desc"');
      expect(JSON.parse(await r.text()).name).toBe("Liminalia");
    }
    expect((await get("/?mode=other")).headers.get("Content-Type")).toBe("text/html");
  });
  it("無い道筋は、JSON を求める要求と機械向けのファイルに problem+json で答える", async () => {
    for (const [path, accept] of [["/nope/", "application/json"], ["/nope.json", undefined], ["/docs/nope.md", undefined]] as const) {
      const r = await get(path, accept);
      expect(r.status).toBe(404);
      expect(r.headers.get("Content-Type")).toBe("application/problem+json; charset=utf-8");
      const body = JSON.parse(await r.text());
      expect(body).toMatchObject({ status: 404, code: "not_found", instance: path });
      expect(body.hint).toContain("openapi.json");
    }
    // ブラウザには今までどおり HTML の 404
    const html = await get("/nope/");
    expect(html.status).toBe(404);
    expect(html.headers.get("Content-Type")).toBe("text/html");
  });
  it("在るファイルはそのまま返す", async () => {
    const r = await get("/openapi.json");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('{"openapi":"3.1.0"}');
  });
  it("旧技術資料の URL は新構成の章 URL へ 301 リダイレクトする", async () => {
    expect(legacyDocRedirect("/docs/design/format/")).toBe("/docs/script/");
    expect(legacyDocRedirect("/en/docs/design/format/check/")).toBe("/en/docs/check/");
    expect(legacyDocRedirect("/docs/studio/agents/")).toBe("/docs/ai/");
    expect(legacyDocRedirect("/docs/tyrano-import.md")).toBe("/docs/import.md");
    expect(legacyDocRedirect("/docs/script/")).toBeNull();
    const r = await get("/docs/design/format/");
    expect(r.status).toBe(301);
    expect(r.headers.get("Location")).toBe("https://" + "liminalia.skyta.dev" + "/docs/script/");
  });
  it("GET と HEAD 以外は、JSON を求める要求と機械向けのファイルに 405 の problem+json で答える", async () => {
    const r = await get("/openapi.json", undefined, "POST");
    expect(r.status).toBe(405);
    expect(r.headers.get("Allow")).toBe("GET, HEAD");
    expect(JSON.parse(await r.text()).code).toBe("method_not_allowed");
    expect((await get("/", "application/json", "DELETE")).status).toBe(405);
  });
});
