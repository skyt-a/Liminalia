/**
 * 英語ページのソース（src/pages/en/ 配下の .astro および src/data/*.en.ts）に含まれるドキュメント見出しアンカー
 * （/en/docs/.../#... や /en/howto/.../#... など）に日本語見出しのスラッグが残っている場合、対応する英語見出しのスラッグへ書き換えるスクリプト。
 * Markdown コンテンツ内のリンクはビルド時に rehype-doc-links が自動変換するため、ここでは .astro と .ts のみを対象とする。
 *
 *   npx tsx site/scripts/en-anchors.ts          対象ファイルを書き換える
 *   npx tsx site/scripts/en-anchors.ts --dry    変更箇所のみ一覧表示する（書き込みなし）
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(site);
const { englishHref } = await import("../src/i18n/anchors.ts");

const dry = process.argv.includes("--dry");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

const targets = [
  ...files(join(site, "src/pages/en")).filter((f) => f.endsWith(".astro") || f.endsWith(".ts")),
  ...files(join(site, "src/data")).filter((f) => f.endsWith(".en.ts")),
];

let count = 0;
for (const file of targets) {
  const before = readFileSync(file, "utf8");
  const after = before.replace(/\/en\/(?:docs|howto|tutorial|guide)\/[^\s"'`)#]+\/#[^\s"'`)]+/g, (href) => {
    const next = englishHref(href);
    if (next !== href) {
      count++;
      console.log(`${relative(site, file)}: ${href} → ${next}`);
    }
    return next;
  });
  if (!dry && after !== before) writeFileSync(file, after);
}
console.log(`${dry ? "書き換える所" : "書き換えた所"}: ${count} か所`);
