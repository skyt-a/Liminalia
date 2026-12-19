/**
 * 標準システム画面のクラス一覧表（src/system/screen-catalog.ts）とテンプレート対応画面一覧表（src/system/screens/table.ts）を、
 * docs/screens.md のマーカー区間に自動反映するスクリプト。
 * 画面構成やクラス定義を変更した際に実行する（npx tsx packages/web/scripts/screen-catalog.ts）。未更新時は test/screen-catalog.test.ts が失敗する。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { withScreenCatalog } from "../src/system/screen-catalog.ts";
import { withScreenTemplates } from "../src/system/screens/table.ts";

const repo = resolve(import.meta.dirname, "../../..");

/** カタログ表を埋め込む対象ドキュメント（リポジトリルートからの相対パス）と言語の一覧。 */
export const SCREEN_CATALOG_DOCS = [
  { file: "docs/screens.md", lang: "ja" },
] as const;

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  for (const { file, lang } of SCREEN_CATALOG_DOCS) {
    const path = resolve(repo, file);
    const next = withScreenCatalog(readFileSync(path, "utf8"), lang);
    if (next === null) throw new Error(`${file} に表の印（<!-- screen-catalog:start --> と end）がありません`);
    const withTemplates = withScreenTemplates(next, lang);
    if (withTemplates === null) throw new Error(`${file} に表の印（<!-- screen-templates:start --> と end）がありません`);
    writeFileSync(path, withTemplates);
    console.log(`${file} の表を書き直しました`);
  }
}
