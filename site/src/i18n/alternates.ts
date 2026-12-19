/**
 * 同一ページの他言語版 URL パスを解決する（言語切り替えリンクと hreflang 用。Base.astro からビルド時に実行）。
 * - src/pages/en/ 配下の静的 .astro ページ（[slug] などの動的ルートを除く）
 * - 仕様・技術資料: src/data/specs/ の全章（日英対訳データ）
 * - 英語版記事: src/content/en/{tutorial,guide,howto}/
 * - コマンドリファレンス: en/reference/[name].astro が存在する場合は全コマンド
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { SPEC_CHAPTERS } from "../data/specs";
import { localePath, splitLang } from "./ui";

const SITE = process.cwd().endsWith("/site") ? process.cwd() : resolve(process.cwd(), "site");

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

let known: { pages: Set<string>; prefixes: string[] } | null = null;

function englishPages(): { pages: Set<string>; prefixes: string[] } {
  if (known) return known;
  const pages = new Set<string>();
  const prefixes: string[] = [];
  const pagesDir = join(SITE, "src/pages/en");
  for (const f of files(pagesDir)) {
    const rel = relative(pagesDir, f);
    if (!rel.endsWith(".astro") || rel.includes("[") || rel === "404.astro") continue;
    pages.add(`/${rel.replace(/(^|\/)index\.astro$/, "$1").replace(/\.astro$/, "/")}`);
  }
  for (const ch of SPEC_CHAPTERS) {
    pages.add(`/docs/${ch.id}/`);
  }
  if (existsSync(join(pagesDir, "reference/[name].astro"))) prefixes.push("/reference/");
  const content = join(SITE, "src/content/en");
  for (const kind of ["tutorial", "guide", "howto"]) {
    for (const f of files(join(content, kind))) {
      if (!f.endsWith(".md")) continue;
      const id = relative(join(content, kind), f).replace(/\.md$/, "");
      pages.add(`/${kind}/${kind === "tutorial" || kind === "guide" ? id.replace(/^\d+-/, "") : id}/`);
    }
  }
  known = { pages, prefixes };
  return known;
}

/** 指定パスに対応する他言語版の URL パスを返す（存在しない場合は null）。 */
export function alternateOf(pathname: string): string | null {
  const { lang, path } = splitLang(pathname.endsWith("/") ? pathname : `${pathname}/`);
  if (lang === "en") return path;
  const { pages, prefixes } = englishPages();
  return pages.has(path) || prefixes.some((x) => path.startsWith(x)) ? localePath("en", path) : null;
}
