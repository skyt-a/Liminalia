/**
 * docs/design/format.md の診断コード一覧表から、lim explain 用の診断ドキュメント（src/diagnostic-docs.ts）を再生成するスクリプト。
 *   npx tsx packages/cli/scripts/diagnostic-docs.ts
 * ドキュメントの表を更新したあとに実行する（差分があると test/explain.test.ts で検出される）。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { diagnosticDocsFromMarkdown, renderDiagnosticDocs } from "../src/diagnostic-docs-source.ts";

const root = new URL("../../../", import.meta.url);
const docs = diagnosticDocsFromMarkdown(readFileSync(new URL("docs/design/format.md", root), "utf8"));
writeFileSync(new URL("packages/cli/src/diagnostic-docs.ts", root), renderDiagnosticDocs(docs));
console.log(`packages/cli/src/diagnostic-docs.ts: ${Object.keys(docs).length}`);
