// ブラウザ向けビルドのエンジンバンドル（engine/*.js）のサイズ内訳を、ソースマップから元ファイル別に集計して表示する。
// 使い方: LIMINALIA_BUILD_SOURCEMAP=1 を付けて lim build <project> browser を実行したあと、
//   node scripts/bundle-breakdown.mjs <ビルド出力先の engine ディレクトリ> [表示件数]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SourceMapConsumer } from "source-map-js";

const dir = process.argv[2];
const top = Number(process.argv[3] ?? 40);
if (!dir) {
  console.error("使い方: node scripts/bundle-breakdown.mjs <engine のフォルダ> [件数]");
  process.exit(2);
}
const bySource = new Map();
for (const file of readdirSync(dir).filter((f) => f.endsWith(".js"))) {
  const code = readFileSync(join(dir, file), "utf8");
  const map = new SourceMapConsumer(JSON.parse(readFileSync(join(dir, `${file}.map`), "utf8")));
  const lines = code.split("\n");
  const marks = [];
  map.eachMapping((m) => marks.push(m));
  marks.sort((a, b) => a.generatedLine - b.generatedLine || a.generatedColumn - b.generatedColumn);
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i];
    const next = marks[i + 1];
    const end = next && next.generatedLine === m.generatedLine ? next.generatedColumn : (lines[m.generatedLine - 1] ?? "").length;
    const source = (m.source ?? "(なし)").replace(/^.*?\/packages\//, "packages/").replace(/^.*?\/node_modules\//, "node_modules/");
    bySource.set(source, (bySource.get(source) ?? 0) + Math.max(0, end - m.generatedColumn));
  }
}
const rows = [...bySource].sort((a, b) => b[1] - a[1]);
const total = rows.reduce((n, [, v]) => n + v, 0);
const byPackage = new Map();
for (const [s, v] of rows) {
  const key = s.startsWith("packages/") ? s.split("/").slice(0, 2).join("/") : s.startsWith("node_modules/") ? s.split("/").slice(0, s.split("/")[1].startsWith("@") ? 3 : 2).join("/") : s;
  byPackage.set(key, (byPackage.get(key) ?? 0) + v);
}
console.log(`合計 ${(total / 1024).toFixed(1)} KB（縮める前の文字数。gzip ではない）`);
console.log("\n# パッケージごと");
for (const [k, v] of [...byPackage].sort((a, b) => b[1] - a[1])) console.log(`${(v / 1024).toFixed(1).padStart(8)} KB  ${k}`);
console.log(`\n# ファイルごと（上から ${top} 件）`);
for (const [s, v] of rows.slice(0, top)) console.log(`${(v / 1024).toFixed(1).padStart(8)} KB  ${s}`);
