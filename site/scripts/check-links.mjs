/**
 * ビルド済みサイト（dist/）内の内部リンク切れを検査するスクリプト。
 * リンク先の HTML ページ、画像ファイル、およびページ内アンカー（#id）が存在しない場合は一覧を表示してエラー終了する。
 * 外部サイトへのリンクおよび埋め込みデモプレイヤー（/play*）配下は検査対象外とする。
 */
import { parse } from "parse5";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const pages = new Map();
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name;
    const p = join(dir, name);
    if (entry.isDirectory() || (entry.isSymbolicLink() && statSync(p).isDirectory())) walk(p);
    else if (name.endsWith(".html")) {
      const ids = new Set();
      const links = [];
      const visit = (node) => {
        for (const { name, value } of node.attrs ?? []) {
          if (name === "id") ids.add(value);
          if (name === "href" || name === "src" || name === "poster") links.push(value);
          if (name === "srcset") links.push(...value.split(",").map((part) => part.trim().split(/\s+/)[0]));
        }
        for (const child of node.childNodes ?? []) visit(child);
        if (node.content) visit(node.content);
      };
      visit(parse(readFileSync(p, "utf8")));
      pages.set(p, { ids, links });
    }
  }
};
walk(dist);

// 共通ナビゲーションは何百ページでも同じ場所を指す。アンカーはリンクごとに検査する。
const targets = new Map();
function resolveTarget(href, base) {
  const url = new URL(href, base);
  const path = decodeURIComponent(url.pathname);
  if (!targets.has(path)) {
    const candidates = [join(dist, path), join(dist, path + ".html"), join(dist, path, "index.html")];
    targets.set(path, candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null);
  }
  const file = targets.get(path);
  return { file, hash: file ? decodeURIComponent(url.hash.slice(1)) : "" };
}

const bad = [];
let count = 0;
for (const [file, { links }] of pages) {
  const rel = "/" + posix.relative(dist, file).replace(/\\/g, "/");
  if (/^\/play[^/]*\//.test(rel)) continue;
  const base = "https://x" + rel;
  for (const href of links) {
    if (!href || /^(https?:|mailto:|data:|javascript:|#$)/.test(href)) continue;
    count++;
    const { file: target, hash } = resolveTarget(href, base);
    if (!target) bad.push(`${rel}: ${href}（ありません）`);
    else if (hash && target.endsWith(".html") && !pages.get(target)?.ids.has(hash)) bad.push(`${rel}: ${href}（見出しがありません）`);
  }
}
console.log(`リンク ${count} 本を確かめました`);
if (bad.length > 0) {
  console.error(`切れているリンク ${bad.length} 本:`);
  for (const b of [...new Set(bad)]) console.error(`  ${b}`);
  process.exit(1);
}
