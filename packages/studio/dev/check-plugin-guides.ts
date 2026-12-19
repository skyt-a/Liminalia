/**
 * 公式プラグインの「はじめに」ガイド（liminalia-plugin リポジトリの plugins/<id>/guide/guide.json）を検証する CLI スクリプト。
 *   npx tsx packages/studio/dev/check-plugin-guides.ts [liminalia-plugin のディレクトリ（既定は ../liminalia-plugin）] [id…]
 * 検証ロジックは plugin-guide-check.ts にあり、不備があれば1行ずつ出力して終了コード 1 で終了する。
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { guideProblems } from "./plugin-guide-check.ts";

const root = resolve(process.argv[2] ?? join(import.meta.dirname, "../../../../liminalia-plugin"));
const only = new Set(process.argv.slice(3));
const catalog = JSON.parse(readFileSync(join(root, "catalog.json"), "utf8")) as { plugins: { id: string; name: string; nameEn: string }[] };
const problems: string[] = [];
let checked = 0;
for (const entry of catalog.plugins) {
  if (only.size > 0 && !only.has(entry.id)) continue;
  checked++;
  problems.push(...guideProblems({ id: entry.id, dir: join(root, "plugins", entry.id), catalog: entry }));
}
for (const p of problems) console.log(p);
console.log(problems.length === 0 ? `${checked} 本のはじめにに問題はありません` : `${problems.length} 件の問題`);
process.exit(problems.length === 0 ? 0 : 1);
