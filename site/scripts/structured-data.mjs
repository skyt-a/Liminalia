/**
 * ビルド済みサイト（dist/）の各 HTML の <head> に検索エンジンおよび AI クローラ向けのメタデータを注入する（astro build 後、sitemap.mjs 前に実行）。
 * - JSON-LD 構造化データ: トップページに WebSite / Organization / SoftwareApplication、ダウンロードページに SoftwareApplication、
 *   パンくずリストのあるページに BreadcrumbList、FAQ ページに FAQPage を出力する。
 *   パンくずと FAQ は出力済み HTML 本文から抽出するため、表示テキストと乖離しない。
 * - Markdown 版が存在するページには <link rel="alternate" type="text/markdown"> を追加する。
 * noindex ページや埋め込みゲームプレイヤー（play*）は対象外とする。
 */
import { studioVersion as version, RELEASES as releases } from "../src/data/version.ts";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "https://liminalia.skyta.dev";
const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "../dist");
const skip = /^(play|play-tutorial[^/]*|play-ref|play-examples|pagefind|_astro|studio-mock|try\/play|en\/try\/play)\//;


const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|#39|apos|nbsp);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "#39" || k === "apos") return "'";
    if (k === "nbsp") return " ";
    return String.fromCodePoint(k.startsWith("#x") ? parseInt(k.slice(2), 16) : Number(k.slice(1)));
  });
/** HTML タグを除去してプレーンテキスト化する（<wbr> 等は削除し、ブロック要素の境界は空白に置換する）。 */
const text = (html) =>
  decode(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<\/(p|li|h\d|dd|dt|div)>/gi, " ").replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
const meta = (html, name) => decode(html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`))?.[1] ?? "");

/** トップページの JSON-LD keywords に設定する主要語句（表示テキスト中に実際に含まれる語のみ。後続テストで検証する）。 */
const KEYWORDS = {
  ja: ["ノベルゲーム", "制作ツール", "Liminalia Studio", "lim mcp", "MCP", "Claude", "Codex"],
  en: ["visual novel", "Liminalia Studio", "lim mcp", "MCP", "Claude", "Codex"],
};

const top = (lang) => `${SITE}${lang === "en" ? "/en/" : "/"}`;

function software(lang, description) {
  return {
    "@type": "SoftwareApplication",
    "@id": `${top(lang)}#studio`,
    name: "Liminalia Studio",
    applicationCategory: "DeveloperApplication",
    applicationSubCategory: lang === "en" ? "Visual novel engine and editor" : "ノベルゲームのエンジンと制作ツール",
    operatingSystem: "macOS, Windows",
    softwareVersion: version,
    description,
    url: `${SITE}${lang === "en" ? "/en/" : "/"}`,
    downloadUrl: `${SITE}${lang === "en" ? "/en/download/" : "/download/"}`,
    releaseNotes: `${releases}/releases`,
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "JPY" },
    publisher: { "@id": `${SITE}/#org` },
    inLanguage: ["ja", "en"],
    keywords: KEYWORDS[lang],
  };
}

function home(lang, description) {
  return [
    {
      "@type": "WebSite",
      "@id": `${top(lang)}#website`,
      name: "Liminalia",
      url: top(lang),
      description,
      inLanguage: lang,
      keywords: KEYWORDS[lang],
      publisher: { "@id": `${SITE}/#org` },
    },
    {
      "@type": "Organization",
      "@id": `${SITE}/#org`,
      name: "Liminalia",
      url: `${SITE}/`,
      logo: `${SITE}/brand/icon-180.png`,
      description: lang === "en" ? "Liminalia is a visual novel engine and authoring tool by skyta, an independent developer." : "Liminalia は、個人の開発者 skyta が提供するノベルゲームのエンジンと制作ツール。",
      founder: { "@type": "Person", name: "skyta" },
      // 連絡先は X と GitHub の Issues だけ（電話、メール、住所は公開していない）
      contactPoint: [
        { "@type": "ContactPoint", contactType: "customer support", url: `${SITE}${lang === "en" ? "/en/contact/" : "/contact/"}`, availableLanguage: ["Japanese", "English"] },
        { "@type": "ContactPoint", contactType: "technical support", url: `${releases}/issues`, availableLanguage: ["Japanese", "English"] },
      ],
      sameAs: [releases, "https://github.com/skyt-a", "https://x.com/skyt_a"],
    },
    software(lang, description),
  ];
}

function breadcrumbs(html, url) {
  const nav = html.match(/<nav class="crumbs"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1];
  if (!nav || !h1) return null;
  const items = [...nav.matchAll(/<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(([, href, label]) => ({ url: new URL(href, SITE).href, name: text(label) }));
  if (!items.length) return null;
  items.push({ url, name: text(h1) });
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: it.url })),
  };
}

function faq(html, lang) {
  const qas = [...html.matchAll(/<div class="qa" id="[^"]+"[^>]*>([\s\S]*?)<\/div>/g)].map(([, body]) => {
    const q = body.match(/<h3[^>]*>([\s\S]*?)<\/h3>/)?.[1];
    const a = body.replace(/<h3[\s\S]*?<\/h3>/, "").replace(/<p class="more-link"[\s\S]*?<\/p>/g, "");
    return q ? { q: text(q), a: text(a) } : null;
  });
  if (!qas.length || qas.includes(null)) throw new Error("よくある質問の問いと答えを読めませんでした");
  // 回答本文内にネストした <div> があると最初の </div> で正規表現マッチが途切れるため、件数と空文字をチェックする
  if (qas.length !== html.split('class="qa"').length - 1 || qas.some(({ a }) => !a)) throw new Error("よくある質問の答えを最後まで読めませんでした（答えの中に div があるかもしれません）");
  return {
    "@type": "FAQPage",
    inLanguage: lang,
    mainEntity: qas.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  };
}

let counts = { ld: 0, md: 0 };
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const rel = relative(dist, p);
    if (skip.test(rel + "/")) continue;
    if (statSync(p).isDirectory()) {
      walk(p);
      continue;
    }
    if (!name.endsWith(".html") || name === "404.html") continue;
    let html = readFileSync(p, "utf8");
    if (/<meta name="robots" content="noindex"/.test(html) || html.includes('type="application/ld+json"')) continue;
    const path = "/" + rel.replace(/index\.html$/, "").replace(/\.html$/, "/");
    const url = SITE + path;
    const lang = path.startsWith("/en/") || path === "/en/" ? "en" : "ja";
    const page = path.replace(/^\/en\//, "/");
    const description = meta(html, "description");

    const graph = [];
    if (page === "/") graph.push(...home(lang, description));
    if (page === "/download/") graph.push(software(lang, description));
    if (page === "/faq/") graph.push(faq(html, lang));
    if (page === "/about/") graph.push({ "@type": "AboutPage", url, name: text(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? ""), inLanguage: lang, about: { "@id": `${SITE}/#org` } });
    if (page === "/contact/") graph.push({ "@type": "ContactPage", url, name: text(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? ""), inLanguage: lang, about: { "@id": `${SITE}/#org` } });
    if (page === "/") {
      const visible = text(html.replace(/<head[\s\S]*?<\/head>/, ""));
      const missing = KEYWORDS[lang].filter((k) => !visible.toLowerCase().includes(k.toLowerCase()));
      if (missing.length) throw new Error(`トップの keywords がページの文に見つかりません: ${missing.join(", ")}`);
    }
    const crumbs = breadcrumbs(html, url);
    if (crumbs) graph.push(crumbs);

    const add = [];
    if (graph.length) {
      const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c");
      add.push(`<script type="application/ld+json">${json}</script>`);
      counts.ld++;
    }
    const md = path.length > 1 ? path.replace(/\/$/, ".md") : null;
    if (md && existsSync(join(dist, md))) {
      add.push(`<link rel="alternate" type="text/markdown" href="${md}">`);
      counts.md++;
    }
    if (!add.length) continue;
    html = html.replace("</head>", `${add.join("")}</head>`);
    writeFileSync(p, html);
  }
};
walk(dist);
console.log(`構造化データ: ${counts.ld} ページ、Markdown 版の案内: ${counts.md} ページ`);
