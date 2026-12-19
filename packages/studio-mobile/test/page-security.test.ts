import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CSP_EXEMPT, distHtmlProblems, injectPageCsp, PAGE_CSP, PLAYER_CSP, pageCspProblems, STUDIO_CSP } from "../scripts/page-csp.ts";
import { precacheFiles } from "../scripts/precache.ts";

/**
 * ブラウザ版ビルド成果物のセキュリティ設定テスト（監査 W-3）。
 *   - dist 配下の HTML への <meta> CSP 埋め込み（外部プロジェクトの画面テンプレートを同一オリジンで描画するため、サニタイズ漏れ時のスクリプト実行を防ぐ）
 *   - 静的ファイル用レスポンスヘッダー（public/_headers、Cloudflare Pages が dist 直下の _headers として参照）
 *   - HTTP 配信されない _headers を Service Worker のプリキャッシュ一覧から除外（含まれると install が 404 で失敗する）
 */
const root = resolve(import.meta.dirname, "..");
const directives = (csp: string) => new Map(csp.split(";").map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k!, v]));

describe("ページの CSP の値", () => {
  it("プレイヤーは同一オリジンのコードとローカル素材だけを読み、外部 CSS・素材を読み込まない", () => {
    const d = directives(PLAYER_CSP);
    expect(d.get("script-src")).toEqual(["'self'"]);
    expect(d.get("default-src")).toEqual(["'self'"]);
    expect(d.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    for (const k of ["img-src", "media-src", "font-src", "connect-src"]) expect(d.get(k)).toEqual(["'self'", "data:", "blob:"]);
    expect(d.get("script-src-attr")).toEqual(["'none'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'none'"]);
  });

  it("制作画面の側は自分のファイルと wasm（esbuild-wasm）と blob の Worker だけを許す", () => {
    const d = directives(STUDIO_CSP);
    expect(d.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(d.get("script-src-attr")).toEqual(["'none'"]);
    expect(d.get("worker-src")).toEqual(["'self'", "blob:"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'none'"]);
    // 外部 CSS（jsDelivr）、プロジェクト画像、インライン style 属性を妨げないよう default-src や style-src は設定しない
    expect(d.has("default-src")).toBe(false);
    expect(d.has("style-src")).toBe(false);
    expect(d.get("script-src")).not.toContain("'unsafe-eval'");
    expect(d.get("script-src")).not.toContain("'unsafe-inline'");
  });

  it("ページごとの割り当て。書き出すゲームのページは書き出しのときに入れるので対象外", () => {
    expect(PAGE_CSP).toEqual({ "index.html": STUDIO_CSP, "app/index.html": STUDIO_CSP, "studio.html": STUDIO_CSP, "caster.html": STUDIO_CSP, "player.html": PLAYER_CSP });
    expect(CSP_EXEMPT).toEqual(["export-player/index.html"]);
  });
});

describe("injectPageCsp と pageCspProblems", () => {
  const page = `<!doctype html>\n<html>\n  <head>\n    <meta charset="utf-8" />\n    <title>x</title>\n    <script type="module" crossorigin src="/m/a.js"></script>\n    <link rel="modulepreload" href="/m/b.js">\n  </head>\n  <body></body>\n</html>`;

  it("<meta charset> のすぐ後、スクリプトより前に入れ、検査を通る", () => {
    const out = injectPageCsp(page, "studio.html");
    expect(out).toContain(`<meta charset="utf-8" />\n    <meta http-equiv="Content-Security-Policy" content="${STUDIO_CSP}" />`);
    expect(out.indexOf("Content-Security-Policy")).toBeLessThan(out.indexOf("<script"));
    expect(pageCspProblems(out, "studio.html")).toEqual([]);
    expect(pageCspProblems(injectPageCsp(page, "player.html"), "player.html")).toEqual([]);
  });

  it("前の CSP があれば置き換える", () => {
    const twice = injectPageCsp(injectPageCsp(page, "player.html"), "studio.html");
    expect(twice.match(/Content-Security-Policy/g)).toHaveLength(1);
    expect(twice).toContain(STUDIO_CSP);
  });

  it("表に無いページ、<meta charset> の無いページ、インラインのスクリプトがある制作画面は止める", () => {
    expect(() => injectPageCsp(page, "other.html")).toThrow(/other\.html/);
    expect(() => injectPageCsp("<html><head></head></html>", "studio.html")).toThrow(/charset/);
    const inline = page.replace("</head>", "<script>alert(1)</script></head>");
    expect(() => injectPageCsp(inline, "studio.html")).toThrow(/インライン/);
    // プレイヤーもビルド成果物へのインライン <script> 混入を禁止する。
    expect(() => injectPageCsp(inline, "player.html")).toThrow(/インライン/);
  });

  it("CSP が無い、値が違う、スクリプトより後ろにある、属性のスクリプトがある HTML を見つける", () => {
    expect(pageCspProblems(page, "studio.html").join()).toMatch(/CSP がありません/);
    expect(pageCspProblems(injectPageCsp(page, "player.html"), "studio.html").join()).toMatch(/値が違います/);
    const late = page.replace("</head>", `<meta http-equiv="Content-Security-Policy" content="${STUDIO_CSP}" /></head>`);
    expect(pageCspProblems(late, "studio.html").join()).toMatch(/前に/);
    const attr = injectPageCsp(page, "studio.html").replace("<body>", `<body onload="x()">`);
    expect(pageCspProblems(attr, "studio.html").join()).toMatch(/onload/);
  });
});

describe("先読みの一覧", () => {
  const files = ["/index.html", "/app/index.html", "/studio.html", "/sw.js", "/_headers", "/THIRD-PARTY-NOTICES.txt", "/m/a.js", "/m/f.woff2", "/m/f.woff", "/esbuild.wasm", "/template/default/x.lim", "/precache.json"];

  it("_headers は配られないので入れない（入ると Service Worker の導入が 404 で失敗する）", () => {
    expect(precacheFiles(files)).not.toContain("/_headers");
  });

  it("これまでの絞り込みはそのまま。ライセンスの一覧は電波が無くても開けるよう入れる", () => {
    expect(precacheFiles(files)).toEqual(["/app/", "/studio.html", "/sw.js", "/THIRD-PARTY-NOTICES.txt", "/m/a.js", "/precache.json"]);
  });
});

describe("public/_headers（Cloudflare の静的ファイルの応答ヘッダー）", () => {
  const file = join(root, "public/_headers");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const rules = new Map<string, Map<string, string>>();
  let current: Map<string, string> | undefined;
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(line)) rules.set(line.trim(), (current = new Map()));
    else {
      const at = line.indexOf(":");
      current?.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
    }
  }

  it("すべての応答に nosniff、同じオリジンだけの referrer、自分の枠だけの埋め込みを付ける", () => {
    const all = rules.get("/*");
    expect(all?.get("x-content-type-options")).toBe("nosniff");
    expect(all?.get("referrer-policy")).toBe("same-origin");
    expect(all?.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(all?.get("content-security-policy")).toBe("frame-ancestors 'self'");
  });

  it("ヘッダーの CSP は frame-ancestors だけ（/sw.js にも付き Service Worker のポリシーになるので、script-src などを入れると同意済みプラグインの命令が止まる）", () => {
    for (const [path, headers] of rules) {
      const csp = headers.get("content-security-policy");
      if (csp === undefined) continue;
      expect([...directives(csp).keys()], path).toEqual(["frame-ancestors"]);
    }
  });

  it("第三者のライセンスの一覧は日本語を含むので UTF-8 の文字として返す", () => {
    expect(rules.get("/THIRD-PARTY-NOTICES.txt")?.get("content-type")).toBe("text/plain; charset=utf-8");
  });
});

// ビルド済みの dist/ が存在する場合は実ファイルの検証も行う（npx tsx packages/studio-mobile/scripts/build.ts 実行後）
describe.skipIf(!existsSync(join(root, "dist/sw.js")))("組み立てた dist", () => {
  const dist = join(root, "dist");

  it("HTML はどれも CSP を持ち、インラインのスクリプトが無い", () => {
    expect(distHtmlProblems(dist)).toEqual([]);
  });

  it("_headers と THIRD-PARTY-NOTICES.txt が直下に出て、_headers は先読みの一覧に入らない", () => {
    expect(existsSync(join(dist, "_headers"))).toBe(true);
    expect(existsSync(join(dist, "THIRD-PARTY-NOTICES.txt"))).toBe(true);
    const precache = JSON.parse(readFileSync(join(dist, "precache.json"), "utf8")) as string[];
    expect(precache).not.toContain("/_headers");
    expect(precache).toContain("/THIRD-PARTY-NOTICES.txt");
    expect(readFileSync(join(dist, "sw.js"), "utf8")).not.toContain('"/_headers"');
  });

  it("Service Worker が返すページの写し（__PINNED_FILES__）にも CSP が入っている", () => {
    const sw = readFileSync(join(dist, "sw.js"), "utf8");
    expect(sw).toContain(STUDIO_CSP);
    expect(sw).toContain(PLAYER_CSP);
  });
});

describe("wrangler.jsonc（監査 W-9）", () => {
  it("独自ドメインだけで出し、workers.dev の名前と版ごとのプレビューの URL では出さない", () => {
    const text = readFileSync(join(root, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    const config = JSON.parse(text) as { workers_dev?: boolean; preview_urls?: boolean; routes?: { pattern: string; custom_domain?: boolean }[] };
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.routes).toEqual([{ pattern: "editor.example.invalid", custom_domain: true }]);
    const live = JSON.parse(text).env.production;
    expect(live.routes).toEqual([{ pattern: "liminalia-studio.skyta.dev", custom_domain: true }]);
    expect(live.workers_dev).toBe(false);
    expect(live.preview_urls).toBe(false);
    expect(live.assets).toEqual(JSON.parse(text).assets);
  });
});
