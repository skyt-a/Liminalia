/**
 * ビルド済みサイト（dist/）の sitemap.xml に掲載された全ページについて、meta description と lastmod の品質を検証するスクリプト。
 * 以下の不備があれば一覧出力してエラー終了する:
 * - HTML 文字実体参照の二重エスケープ残存（例: `&#x3C;out>` がそのまま検索スニペットに出る問題）
 * - 括弧の対応崩れ（括弧内の句点で切り詰められて閉じ括弧が欠落する問題）
 * - 日本語の句読点直後の不要な半角スペース（段落内改行の連結漏れ）
 * - 他ページとの description 重複（章ページが親ページと同じ説明文になる問題）
 * - 章ページの description の極端な短さ（断片的な一文のみになる問題）
 * - lastmod の ISO 日時形式違反、または全ページ同一タイムスタンプ（ビルド時刻で一括埋めされた状態の検出）
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lastmodFor, readGit } from "./lastmod.mjs";

const SITE = "https://liminalia.skyta.dev";
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const xml = readFileSync(join(dist, "sitemap.xml"), "utf8");
const entries = [...xml.matchAll(/<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?<\/url>/g)].map((m) => ({ path: decodeURI(m[1]).slice(SITE.length), lastmod: m[2] }));

/** HTML 属性値のエスケープを 1 段階デコードし、検索結果に実際表示される文字列を復元する。 */
const unescape = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");

const PAIRS = [
  ["（", "）"],
  ["「", "」"],
  ["『", "』"],
  ["(", ")"],
];
function balanced(text) {
  const stack = [];
  for (const c of text) {
    const open = PAIRS.find(([o]) => o === c);
    if (open) stack.push(open[1]);
    else if (PAIRS.some(([, cl]) => cl === c) && stack.pop() !== c) return false;
  }
  return stack.length === 0;
}

const problems = [];
const seen = new Map();
for (const { path } of entries) {
  const file = join(dist, path, "index.html");
  if (!existsSync(file)) continue;
  const html = readFileSync(file, "utf8");
  const raw = html.match(/<meta name="description" content="([^"]*)"/)?.[1];
  if (raw === undefined) {
    problems.push(`${path}: 説明がない`);
    continue;
  }
  const desc = unescape(raw);
  // 末尾が「…」で省略された description は括弧が途中で切れる場合があるため、省略されていない場合のみ括弧の対応を検証する
  if (/&(#x?[0-9a-f]+|[a-z]+);/i.test(desc)) problems.push(`${path}: 実体参照が残っている「${desc}」`);
  if (!desc.endsWith("…") && !balanced(desc)) problems.push(`${path}: 括弧が閉じていない「${desc}」`);
  if (/[、。] /.test(desc)) problems.push(`${path}: 句読点の後に空白がある「${desc}」`);
  if (seen.has(desc)) problems.push(`${path}: ${seen.get(desc)} と同じ説明「${desc}」`);
  else seen.set(desc, path);
  // ドキュメントの個別章ページ（親ページの index.html が目次 .doc-outline を持つ階層）は最低文字数も検証する
  const parent = join(dist, dirname(path), "index.html");
  if (path.split("/").filter(Boolean).length >= 3 && /\/docs\//.test(path) && existsSync(parent) && readFileSync(parent, "utf8").includes("doc-outline")) {
    const min = path.startsWith("/en/") ? 40 : 30;
    if ([...desc].length < min) problems.push(`${path}: 章の説明が ${min} 字より短い「${desc}」`);
  }
}

const dates = entries.map((e) => e.lastmod).filter(Boolean);
for (const d of dates) if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(d)) problems.push(`lastmod の形が違う: ${d}`);
if (dates.length >= 10 && new Set(dates).size === 1) {
  // 初回取り込み後の更新が一括編集の1コミットだけなら、全件が同じ日時でも正しい。
  const git = readGit(resolve(dist, "../.."));
  if (!git || entries.some(({ path, lastmod }) => lastmod !== lastmodFor(path, git))) {
    problems.push(`lastmod が ${dates.length} ページすべて同じ ${dates[0]}（書き出した日時で埋めていないか）`);
  }
}

if (problems.length) {
  console.error(`説明と lastmod の崩れ: ${problems.length} 件`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`説明と lastmod: ${entries.length} ページ、lastmod ${dates.length} ページ、崩れなし`);
