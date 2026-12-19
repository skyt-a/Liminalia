import { readFileSync } from "node:fs";
import type { JsonSchema } from "@liminalia/lang";

/**
 * 設定ファイル用の JSON Schema（`packages/project/schemas`、`scripts/config-schema.ts` で型定義から生成）を読み込んでキャッシュする。
 * モバイル版 Studio の Service Worker 環境ではファイルシステムから読み込めないため（`import.meta.url` が `file:///sw.js` になる）、
 * バンドル時にスキーマ JSON をインライン埋め込みしたモジュールへ差し替える（`packages/studio-mobile/scripts/sw-options.ts`）。
 */
const cache = new Map<string, JsonSchema>();

export function configSchema(name: "liminalia" | "cast" | "lang"): JsonSchema {
  let schema = cache.get(name);
  if (!schema) {
    schema = JSON.parse(readFileSync(new URL(`../schemas/${name}.schema.json`, import.meta.url), "utf8")) as JsonSchema;
    cache.set(name, schema);
  }
  return schema;
}
