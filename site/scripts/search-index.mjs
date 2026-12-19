/**
 * サイト内検索用のインデックス JSON を生成するスクリプト（`astro build` 後に実行し、出力済み HTML から本文を抽出する）。
 *   node site/scripts/search-index.mjs [ビルド出力ディレクトリ（既定 dist）] [出力先（既定 <dist>/search/index.json）]
 *
 * 日本語テキストは形態素分割せずプレーン文字列として保持し、クライアント側（src/pages/search.astro と src/scripts/search-core.ts）で部分一致検索を行う。
 * 抽出範囲は `<main data-pagefind-body>`（または `data-search-body`）内部のみで、以下の要素は除外する:
 *   data-pagefind-ignore / data-search-ignore 属性付き要素、サイドバー（details[data-side]）、nav（ページャ・リファレンス切替・目次）、
 *   hidden / aria-hidden="true" 要素、script / style / svg、フォーム要素（button / input 等）、ルビの振り仮名（rt / rp）
 * ページタイトルは h1、カテゴリは URL 第 1 セグメントとパンくずリスト（.crumbs）から取得し、h2 / h3 単位でセクション分割して見出し文字列とアンカー ID を記録する。
 *
 * 出力形式（1 行 JSON、サイズ削減のためタプル配列形式）:
 *   { v: 1, pages: [[url, title, category, description, [[sectionHeading, headingId, sectionBody], ...]], ...] }
 *   先頭セクションは最初の見出しより前の導入文（見出しと ID は空文字列）。全ページ共通の既定 meta description は空文字列に正規化する。
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, brotliCompressSync } from "node:zlib";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(process.argv[2] ?? join(site, "dist"));
// 日本語ページの検索インデックス出力先。英語ページ（/en/ 配下）は <dist>/en/search/index.json に分離して出力する
const outFile = resolve(process.argv[3] ?? join(distDir, "search/index.json"));
const outFileEn = join(dirname(dirname(outFile)), "en/search/index.json");

/** URL の第 1 パスセグメントから検索結果に表示するセクション名への対応表。 */
const SECTIONS = {
  "": "トップ",
  start: "はじめての方へ",
  tutorial: "チュートリアル",
  guide: "Studio ガイド",
  howto: "やりたいこと別",
  features: "機能",
  reference: "コマンドリファレンス",
  docs: "仕様と技術資料",
  try: "試し書き",
  download: "ダウンロード",
  migrate: "移行ガイド",
  platforms: "書き出し先とストア",
  "ai-test-play": "AI でテストプレイ",
  vscode: "VS Code 拡張機能",
  plugins: "公式プラグイン",
  showcase: "作品紹介",
  faq: "よくある質問",
  glossary: "用語集",
  license: "ライセンスと利用条件",
  privacy: "プライバシーポリシー",
  about: "Liminalia について",
  contact: "お問い合わせ",
};
const SECTIONS_EN = {
  "": "Home",
  start: "Getting started",
  tutorial: "Tutorial",
  guide: "Studio guide",
  howto: "How-to",
  features: "Features",
  reference: "Command reference",
  docs: "Technical docs",
  try: "Try it",
  download: "Download",
  migrate: "Migration guide",
  platforms: "Export targets and stores",
  "ai-test-play": "AI test play",
  vscode: "VS Code extension",
  plugins: "Official plugins",
  showcase: "Showcase",
  faq: "FAQ",
  glossary: "Glossary",
  license: "License",
  privacy: "Privacy",
  about: "About",
  contact: "Contact",
};

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
/** 子孫テキストを含めて抽出をスキップする HTML 要素。 */
const SKIP = new Set(["script", "style", "svg", "math", "template", "noscript", "nav", "button", "input", "select", "textarea", "iframe", "canvas", "rt", "rp", "dialog"]);
/** ブロック境界として前後に空白を挿入する要素（隣接ブロックのテキストが連結されるのを防ぐ）。 */
const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "br", "caption", "dd", "details", "div", "dl", "dt", "figcaption", "figure",
  "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "ol", "p", "pre", "section", "summary",
  "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);

/** ルビ関連要素（rt / rp は SKIP で除外し、親文字が分断されないよう空白を挟まない）。 */
const RUBY = new Set(["ruby", "rb", "rt", "rp", "rtc"]);

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", hellip: "…", mdash: "—", ndash: "–", laquo: "«", raquo: "»", copy: "©", reg: "®", trade: "™", times: "×", middot: "·" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

const attrsOf = (src) => {
  const out = {};
  for (const m of src.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
};

const squash = (s) => s.replace(/\s+/g, " ").trim();

/** 単一ページの HTML からタイトル、パンくず、概要、セクション配列を抽出する。検索対象マーカーが無いページ（404 や検索画面自身）は null を返す。 */
function extract(html) {
  const title = squash(decode(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "")).replace(/\s*\|\s*Liminalia$/, "");
  const description = decode(html.match(/<meta\s+name="description"\s+content="([^"]*)"/i)?.[1] ?? "");
  const tagRe = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!doctype[^>]*>|<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  /** オープン中の要素スタック（[タグ名, スキップ対象か, 収集先種別]）。 */
  const stack = [];
  let inBody = 0; // data-pagefind-body / data-search-body 要素のネスト深さ（0 なら検索対象外）
  let skip = 0; // スキップ対象要素のネスト深さ
  let h1 = null; // h1 テキスト収集中は文字列パーツ配列
  let h1Text = "";
  let crumbs = null;
  let crumbsText = "";
  let heading = null; // h2 / h3 見出しテキスト収集中は { id, parts }
  const sections = [{ h: "", id: "", parts: [] }];
  let found = false;
  const sink = () => (h1 ?? crumbs ?? heading?.parts ?? sections[sections.length - 1].parts);
  let last = 0;
  // 閉じタグ直後に空白なしで次の要素が続く場合（例: <code>lim mcp</code><span>Claude…）に単語が連結されないよう空白を補うフラグ
  let afterClose = false;
  const text = (s) => {
    if (!s) return;
    afterClose = false;
    if (!inBody || skip) return;
    sink().push(decode(s));
  };
  const gap = () => {
    if (!inBody || skip) return;
    sink().push(" ");
  };
  for (let m; (m = tagRe.exec(html)); ) {
    text(html.slice(last, m.index));
    last = m.index + m[0].length;
    const name = m[1]?.toLowerCase();
    if (!name) continue; // HTML コメント、CDATA、DOCTYPE はスキップ
    const closing = m[0][1] === "/";
    if (!closing) {
      const a = attrsOf(m[2] ?? "");
      const selfClose = /\/\s*>$/.test(m[0]) || VOID.has(name);
      const startsBody = !inBody && ("data-pagefind-body" in a || "data-search-body" in a);
      const skips =
        !!inBody &&
        (SKIP.has(name) || "hidden" in a || a["aria-hidden"] === "true" || "data-pagefind-ignore" in a || "data-search-ignore" in a || (name === "details" && "data-side" in a));
      if (BLOCK.has(name) || (afterClose && !RUBY.has(name))) gap();
      afterClose = false;
      if (selfClose) continue;
      let collect = null;
      if (startsBody) { inBody = 1; found = true; }
      else if (inBody) inBody++;
      if (skips) skip++;
      if (inBody && !skip) {
        if (name === "h1" && !h1Text && !h1) { h1 = []; collect = "h1"; }
        else if (name === "p" && /(^|\s)crumbs(\s|$)/.test(a.class ?? "") && !crumbs) { crumbs = []; collect = "crumbs"; }
        else if ((name === "h2" || name === "h3") && !heading && !h1 && !crumbs) { heading = { id: a.id ?? "", parts: [] }; collect = "heading"; }
      }
      // raw text 要素（script / style / textarea）は内部の "<" をタグと誤認しないよう対応する閉じタグまで一括スキップする
      if (name === "script" || name === "style" || name === "textarea") {
        const end = html.toLowerCase().indexOf(`</${name}`, last);
        last = end < 0 ? html.length : end;
        tagRe.lastIndex = last;
      }
      stack.push([name, skips, collect, startsBody]);
      continue;
    }
    // 閉じタグ: 閉じ忘れがあってもスタックが壊れないよう一致する開始タグまで巻き戻す
    let i = stack.length - 1;
    while (i >= 0 && stack[i][0] !== name) i--;
    if (i < 0) continue;
    while (stack.length > i) {
      const [n, skips, collect, startsBody] = stack.pop();
      if (collect === "h1") { h1Text = squash(h1.join("")); h1 = null; }
      else if (collect === "crumbs") { crumbsText = squash(crumbs.join("")); crumbs = null; }
      else if (collect === "heading") {
        sections.push({ h: squash(heading.parts.join("")), id: heading.id, parts: [] });
        heading = null;
      }
      if (skips) skip--;
      if (inBody) inBody--;
      if (startsBody) inBody = 0;
      if (BLOCK.has(n)) gap();
    }
    afterClose = !RUBY.has(name);
  }
  if (!found) return null;
  return {
    title: h1Text || title,
    crumbs: crumbsText,
    description: squash(description),
    sections: sections
      .map((s) => ({ h: s.h, id: s.id, text: squash(s.parts.join("")) }))
      .filter((s) => s.h || s.text),
  };
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : name.endsWith(".html") ? [p] : [];
  });
}

const urlOf = (file) => {
  const rel = relative(distDir, file).split(sep).join("/");
  if (rel === "index.html") return "/";
  if (rel.endsWith("/index.html")) return `/${rel.slice(0, -"index.html".length)}`;
  return `/${rel.replace(/\.html$/, "")}`;
};

/** URL の第 1 セグメント名にパンくずリスト第 2 階層（例: 「やりたいこと別 / 立ち絵」の「立ち絵」）を組み合わせたカテゴリ名を返す。 */
const categoryOf = (url, crumbs) => {
  const en = url === "/en/" || url.startsWith("/en/");
  const top = (en ? url.slice(3) : url).split("/")[1] ?? "";
  const name = (en ? SECTIONS_EN : SECTIONS)[top] ?? "";
  const sub = crumbs.split(/\s*\/\s*/).slice(1).join(" / ");
  return sub ? `${name} / ${sub}` : name;
};

const pages = [];
for (const file of walk(distDir).sort()) {
  const url = urlOf(file);
  if (url.startsWith("/pagefind/") || url.startsWith("/search/") || url.startsWith("/en/search/")) continue;
  const page = extract(readFileSync(file, "utf8"));
  if (!page) continue;
  pages.push({ url, ...page, category: categoryOf(url, page.crumbs) });
}
// Base.astro のフォールバック description など、4 ページ以上で重複している定型文は検索スニペットから除外する
const seen = new Map();
for (const p of pages) seen.set(p.description, (seen.get(p.description) ?? 0) + 1);
for (const p of pages) if ((seen.get(p.description) ?? 0) > 3) p.description = "";

pages.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
const isEn = (p) => p.url === "/en/" || p.url.startsWith("/en/");
for (const [list, file] of [[pages.filter((p) => !isEn(p)), outFile], [pages.filter(isEn), outFileEn]]) {
  const data = { v: 1, pages: list.map((p) => [p.url, p.title, p.category, p.description, p.sections.map((s) => [s.h, s.id, s.text])]) };
  const json = JSON.stringify(data);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, json);
  const raw = Buffer.from(json);
  console.log(`● サイト内検索の索引: ${list.length} ページ、${kb(raw.length)}（gzip ${kb(gzipSync(raw, { level: 9 }).length)}、brotli ${kb(brotliCompressSync(raw).length)}） → ${relative(process.cwd(), file)}`);
}
