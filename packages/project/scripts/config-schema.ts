/**
 * 設定ファイル用の JSON Schema（packages/project/schemas および packages/vscode/schemas）を TypeScript 型定義（ProjectConfig, CastEntry, TranslationFile）から再生成するスクリプト。
 *   npx tsx packages/project/scripts/config-schema.ts
 * 型定義を更新した際に実行すること（未更新時の差分は packages/project/test/config-schema.test.ts で検出される）。
 * lim check の未知プロパティ警告および VS Code 拡張の jsonValidation による入力補完・ホバー説明で使用される。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generateConfigSchemas, SCHEMA_OUTPUTS, VSCODE_SCHEMA_DIR, vscodeOnlySchemas } from "./config-schema-gen.ts";

const root = new URL("../../../", import.meta.url);
const schemas = generateConfigSchemas(fileURLToPath(root));
for (const dir of SCHEMA_OUTPUTS) {
  mkdirSync(new URL(dir, root), { recursive: true });
  for (const [name, schema] of Object.entries(schemas)) writeFileSync(new URL(`${dir}/${name}`, root), `${JSON.stringify(schema, null, 2)}\n`);
}
// VS Code 拡張専用スキーマ（lang/*.json のうち Liminalia 翻訳ファイルの構造を持つもののみを検証する条件付きスキーマ）も出力する
const vscode = vscodeOnlySchemas(schemas);
for (const [name, schema] of Object.entries(vscode)) writeFileSync(new URL(`${VSCODE_SCHEMA_DIR}/${name}`, root), `${JSON.stringify(schema, null, 2)}\n`);
console.log(`${Object.keys(schemas).join("、")} → ${SCHEMA_OUTPUTS.join("、")}。${Object.keys(vscode).join("、")} → ${VSCODE_SCHEMA_DIR}`);
