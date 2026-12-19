/**
 * 英語版ドキュメント・ページが日本語の原文より古くなっていないか検査する（pnpm run check から呼ばれ、差分があっても終了コードは 0 のまま警告のみ出す）。
 *
 * 各英訳ファイルの翻訳時点における原文の Git blob ハッシュを src/content/en/sources.json に記録しておき、
 * 現在の原文ハッシュと異なれば更新が必要な箇所として一覧表示する。原文との対応関係:
 *   src/content/en/docs/<名前>.md          ← docs/<名前>.md（エンジンの技術資料）
 *   src/content/en/{tutorial,guide,howto}/  ← src/content/{tutorial,guide,howto}/ の同名ファイル
 *   src/pages/en/<パス>.astro               ← src/pages/<パス>.astro
 *
 *   node scripts/translations.mjs                     原文が更新された英訳と未記録の英訳を一覧表示する
 *   node scripts/translations.mjs --diff <英訳>        記録時点から現在までの原文の diff を表示する
 *   node scripts/translations.mjs --stamp [英訳 ...]   現在の原文ハッシュを記録する（省略時は未記録のファイルすべて）
 *   node scripts/translations.mjs --stamp --at <commit> [英訳 ...]  指定コミット時点の原文ハッシュを記録する
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(site, "..");
const manifestPath = join(site, "src/content/en/sources.json");
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};

const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

/** 英訳ファイル（site/ からの相対パス）に対応する原文ファイル（リポジトリルートからの相対パス）を返す。対応外は null。 */
function sourceOf(en) {
  let m;
  m = en.match(/^src\/content\/en\/(tutorial|guide|howto)\/(.+\.md)$/);
  if (m) return `site/src/content/${m[1]}/${m[2]}`;
  m = en.match(/^src\/pages\/en\/(.+\.astro)$/);
  if (m) return `site/src/pages/${m[1]}`;
  return null;
}

function translations() {
  const list = [
    ...files(join(site, "src/content/en")).filter((f) => f.endsWith(".md")),
    ...files(join(site, "src/pages/en")).filter((f) => f.endsWith(".astro") && !f.includes("[")),
  ].map((f) => relative(site, f));
  return list.filter((en) => {
    const src = sourceOf(en);
    return src && existsSync(join(repo, src));
  });
}

// Git の属性・改行変換をそのまま使い、一件ごとの起動を省く。引数の長さが増えすぎない単位で分ける。
function hashesNow(sources) {
  const result = new Map();
  const files = [...new Set(sources)];
  for (let i = 0; i < files.length; i += 100) {
    const batch = files.slice(i, i + 100);
    const hashes = git("hash-object", "--", ...batch).split(/\r?\n/);
    if (hashes.length !== batch.length) throw new Error("原文の版を取得できませんでした");
    batch.forEach((file, j) => result.set(file, hashes[j]));
  }
  return result;
}
const hashAt = (commit, src) => git("rev-parse", `${commit}:${src}`);

const args = process.argv.slice(2);
if (args[0] === "--stamp") {
  let rest = args.slice(1);
  let at = null;
  if (rest[0] === "--at") {
    at = rest[1];
    rest = rest.slice(2);
  }
  const targets = rest.length > 0 ? rest.map((f) => relative(site, resolve(process.cwd(), f))) : translations().filter((en) => !manifest[en]);
  const pairs = targets.map((en) => {
    const src = sourceOf(en);
    if (!src) throw new Error(`原文の分からない英訳です: ${en}`);
    return [en, src];
  });
  const now = at ? null : hashesNow(pairs.map(([, src]) => src));
  for (const [en, src] of pairs) manifest[en] = { source: src, hash: at ? hashAt(at, src) : now.get(src) };
  const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(manifestPath, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`原文の版を記録しました: ${targets.length} 件`);
} else if (args[0] === "--diff") {
  const en = relative(site, resolve(process.cwd(), args[1]));
  const entry = manifest[en];
  if (!entry) throw new Error(`記録がありません: ${en}`);
  const before = join(tmpdir(), `liminalia-translation-${process.pid}.md`);
  writeFileSync(before, execFileSync("git", ["cat-file", "blob", entry.hash], { cwd: repo }));
  try {
    execFileSync("git", ["diff", "--no-index", "--", before, join(repo, entry.source)], { cwd: repo, stdio: "inherit" });
  } catch {
    /* 差分がある場合 git diff --no-index は終了コード 1 を返すため無視する */
  } finally {
    execFileSync("rm", [before]);
  }
} else {
  const stale = [];
  const unknown = [];
  const files = translations();
  const now = hashesNow(files.filter((en) => manifest[en]).map((en) => manifest[en].source));
  for (const en of files) {
    const entry = manifest[en];
    if (!entry) unknown.push(en);
    else if (entry.hash !== now.get(entry.source)) stale.push(`${en}（原文 ${entry.source}）`);
  }
  if (stale.length === 0 && unknown.length === 0) console.log("英訳: どれも原文の今の版から訳したものです");
  if (stale.length > 0) console.log(`英訳: 原文が変わったもの ${stale.length} 件（node scripts/translations.mjs --diff <英訳> で変わり目を見て直し、--stamp で記録する）\n${stale.map((s) => `  ${s}`).join("\n")}`);
  if (unknown.length > 0) console.log(`英訳: 原文の版の記録が無いもの ${unknown.length} 件（--stamp で記録する）\n${unknown.map((s) => `  ${s}`).join("\n")}`);
}
