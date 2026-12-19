/**
 * 英語版の 404 ページ（dist/en/404/index.html）を dist/en/404.html へ移動するビルド後処理スクリプト（`astro build` 後に実行）。
 * Astro がフラットな 404.html として出力するのはルートの /404 のみで、サブパス配下は en/404/index.html になる。
 * Cloudflare Workers Assets（not_found_handling: "404-page"）はリクエストパスに最も近い階層の 404.html を返すため、これで /en/* 配下が英語の 404 ページになる。
 */
import { existsSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const from = join(dist, "en/404/index.html");
if (existsSync(from)) {
  renameSync(from, join(dist, "en/404.html"));
  rmSync(join(dist, "en/404"), { recursive: true, force: true });
  console.log("英語の 404: dist/en/404.html");
}
