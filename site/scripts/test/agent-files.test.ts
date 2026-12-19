/**
 * ビルド出力されたエージェント・クローラ向けファイル（openapi.json、agent.json、JSON-LD、llms.txt）の整合性を検証する。
 * dist/ が未生成の場合はスキップする（pnpm run build 後に実行する想定）。
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const dist = resolve(__dirname, "../../dist");
const has = existsSync(join(dist, "openapi.json"));
const read = (p: string) => readFileSync(join(dist, p), "utf8");
const ld = (p: string) => JSON.parse(read(p).match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)![1])["@graph"];
const mainText = (p: string) => read(p).match(/<main[\s\S]*?<\/main>/)![0].replace(/<[^>]+>/g, "").replace(/\s+/g, "");

describe.skipIf(!has)("機械向けのファイル", () => {
  it("openapi.json は 3.1 で、どの操作にも一意の operationId と説明と型付きの応答がある", () => {
    const spec = JSON.parse(read("openapi.json"));
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.security).toEqual([]);
    const ids = new Set<string>();
    for (const [path, item] of Object.entries<any>(spec.paths)) {
      const op = item.get;
      expect(op.operationId, path).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/);
      expect(ids.has(op.operationId), path).toBe(false);
      ids.add(op.operationId);
      expect(op.description, path).toBeTruthy();
      expect(op.responses["200"].content, path).toBeTruthy();
      for (const p of op.parameters) expect(p.schema.type, `${path} ${p.name}`).toBe("string");
      // パステンプレート内の {名前} プレースホルダと path パラメータ定義が一致することを確認する
      const names = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      expect(op.parameters.filter((p: any) => p.in === "path").map((p: any) => p.name)).toEqual(names);
    }
  });
  it("agent.json は API が無いこと、認証が要らないこと、できることを書く", () => {
    const a = JSON.parse(read("agent.json"));
    expect(a.api.hosted).toBe(false);
    expect(a.authentication.required).toBe(false);
    expect(a.capabilities.length).toBeGreaterThan(3);
    expect(a.links.openapi).toBe("https://liminalia.skyta.dev/openapi.json");
  });
  it("トップの Organization に連絡先と sameAs があり、keywords は見えている文に出てくる", () => {
    for (const [page, lang] of [["index.html", "ja"], ["en/index.html", "en"]]) {
      const g = ld(page);
      const org = g.find((x: any) => x["@type"] === "Organization");
      expect(org.contactPoint.every((c: any) => c["@type"] === "ContactPoint" && c.contactType && c.url)).toBe(true);
      expect(org.sameAs).toContain("https://github.com/skyt-a");
      const site = g.find((x: any) => x["@type"] === "WebSite");
      const visible = read(page).replace(/<head[\s\S]*?<\/head>/, "").replace(/<[^>]+>/g, "").toLowerCase();
      for (const k of site.keywords) expect(visible, `${lang} ${k}`).toContain(k.toLowerCase());
    }
  });
  it("about、contact、privacy は日英とも本文が 500 字を超える", () => {
    for (const p of ["about", "contact", "privacy", "en/about", "en/contact", "en/privacy"]) expect(mainText(`${p}/index.html`).length, p).toBeGreaterThan(500);
  });
  it("llms.txt に使う場面の案内がある", () => {
    expect(read("llms.txt")).toContain("Liminalia を使う場面（when to use）");
    expect(read("en/llms.txt")).toContain("When to use Liminalia");
  });
});
