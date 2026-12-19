import { readFileSync } from "node:fs";

/**
 * エンジンのバージョン文字列（@liminalia/cli の package.json の version）を返す。
 * 全エンジンパッケージのバージョンはルート package.json を単一ソースとして統一されており（pnpm run engine-version で同期、詳細は docs/versioning.md）、
 * デスクトップ版 Studio のビルド時にもアプリ本体と内蔵エンジンのバージョンが一致するよう揃えられる。
 */
let cached: string | null = null;
export function engineVersion(): string {
  cached ??= (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string }).version ?? "0.0.0";
  return cached;
}
