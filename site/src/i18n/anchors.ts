/**
 * 英語版の Markdown ページ（やりたいこと別、チュートリアル、Studio ガイド）内の見出しアンカーリンクを、
 * 日本語原文と同じ位置にある英語見出しのスラッグに変換する。仕様・技術資料（/docs/）は日英共通の英語 ID を持つためそのまま返す。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import GithubSlugger from "github-slugger";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";

type Kind = "docs" | "howto" | "tutorial" | "guide";

const SITE = process.cwd().endsWith("/site") ? process.cwd() : resolve(process.cwd(), "site");

function sourceOf(kind: Kind, lang: "ja" | "en", id: string): string | undefined {
  if (kind === "docs") return undefined;
  const dir = join(SITE, "src/content", lang === "en" ? "en" : "", kind);
  if (kind === "howto") return join(dir, `${id}.md`);
  if (!existsSync(dir)) return undefined;
  const file = readdirSync(dir).find((f) => f.replace(/^\d+-/, "").replace(/\.md$/, "") === id);
  return file ? join(dir, file) : undefined;
}

const cache = new Map<string, { depth: number; slug: string }[] | null>();

function slugs(kind: Kind, lang: "ja" | "en", id: string): string[] | null {
  return headingsOf(kind, lang, id)?.map((h) => h.slug) ?? null;
}

export function headingsOf(kind: Kind, lang: "ja" | "en", id: string): { depth: number; slug: string }[] | null {
  if (kind === "docs") return null;
  const key = `${kind}:${lang}:${id}`;
  if (cache.has(key)) return cache.get(key)!;
  const file = sourceOf(kind, lang, id);
  let out: { depth: number; slug: string }[] | null = null;
  if (file && existsSync(file)) {
    const body = readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
    const tree = fromMarkdown(body);
    const slugger = new GithubSlugger();
    out = [];
    for (const node of tree.children) {
      if (node.type !== "heading") continue;
      out.push({ depth: node.depth, slug: slugger.slug(toString(node)) });
    }
  }
  cache.set(key, out);
  return out;
}

export function englishAnchor(kind: Kind, id: string, hash: string): string {
  if (kind === "docs") return hash;
  let raw = hash;
  try {
    raw = decodeURIComponent(hash);
  } catch {
    // 不正なパーセントエンコーディングの場合は元の hash をそのまま使う
  }
  const ja = slugs(kind, "ja", id);
  const en = slugs(kind, "en", id);
  if (!ja || !en) return hash;
  if (en.includes(raw)) return raw;
  const at = ja.indexOf(raw);
  return at >= 0 && en[at] ? en[at]! : hash;
}

export function englishHref(href: string): string {
  const m = href.match(/^\/en\/(docs|howto|tutorial|guide)\/(.+?)\/?#(.+)$/);
  if (!m) return href;
  const [, kind, id, hash] = m as unknown as [string, Kind, string, string];
  if (kind === "docs") return href;
  const anchor = englishAnchor(kind, id, hash);
  return `/en/${kind}/${id}/#${anchor}`;
}
