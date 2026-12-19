/**
 * プロジェクト設定ファイルの JSON Schema（packages/project/schemas/）をサイトの public/schemas/ へコピーするスクリプト（scripts/prepare.mjs から呼ばれる）。
 * `lim new` が生成する liminalia.json 等の "$schema" は `https://liminalia.skyta.dev/schemas/<name>.schema.json` を参照する（packages/cli/src/schema-url.ts）。
 *
 *   node site/scripts/prepare-schemas.mjs [出力先ディレクトリ]     省略時は site/public/schemas
 */
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const from = resolve(site, "../packages/project/schemas");
const to = resolve(process.argv[2] ?? join(site, "public/schemas"));
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
for (const name of readdirSync(from)) if (name.endsWith(".schema.json")) copyFileSync(join(from, name), join(to, name));
