/**
 * ビルド済みのサイト（dist/）内の HTML から sitemap.xml を生成する（astro build の後に実行する）。
 * noindex 指定ページ、404 ページ、埋め込みサンプルプレイヤーは除外する。
 * 単一の Markdown ファイルから生成されるページのみ git 履歴から lastmod を付与する（scripts/lastmod.mjs）。
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lastmodFor, readGit } from "./lastmod.mjs";

const SITE = "https://liminalia.skyta.dev";
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const git = readGit(resolve(dist, "../.."));
// 埋め込みゲームプレイヤーやビルド内部アセット（robots.txt の除外対象）はスキップする。/play-source/ は通常ページなので含める
const skip = /^(play|play-tutorial[^/]*|play-ref|play-examples|pagefind|_astro|studio-mock|try\/play|en\/try\/play)\//;

const urls = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const rel = relative(dist, p);
    if (skip.test(rel + "/")) continue;
    if (statSync(p).isDirectory()) walk(p);
    else if (name === "index.html" || (name.endsWith(".html") && name !== "404.html")) {
      const html = readFileSync(p, "utf8");
      if (/<meta name="robots" content="noindex"/.test(html)) continue;
      const path = "/" + rel.replace(/index\.html$/, "").replace(/\.html$/, "/");
      urls.push(path);
    }
  }
};
walk(dist);
urls.sort();
let dated = 0;
const entry = (u) => {
  const lastmod = git ? lastmodFor(u, git) : undefined;
  if (lastmod) dated++;
  return `  <url><loc>${SITE}${encodeURI(u)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`;
};
const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(entry).join("\n")}\n</urlset>\n`;
writeFileSync(join(dist, "sitemap.xml"), xml);
console.log(`sitemap.xml: ${urls.length} ページ（lastmod ${git ? `${dated} ページ` : "なし。git の記録を読めない"}）`);
