import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import { parseDistribution, type Distribution } from "./app-update.ts";

let cached: Distribution | null = null;

/** パッケージビルド時に package.json へ埋め込まれた配布メタデータ（更新配信 URL、公証・署名有無など）を読み取る（開発時は packages/studio-desktop/package.json を参照）。 */
export function distribution(): Distribution {
  if (cached) return cached;
  try {
    cached = parseDistribution(JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")));
  } catch {
    // package.json の読み取りに失敗した場合は更新 URL・署名情報なしのデフォルト設定で動作させる
    cached = parseDistribution(null);
  }
  return cached;
}
