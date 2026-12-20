import { createHash } from "node:crypto";
import { EXPORT_PLAYER } from "../src/protocol.ts";

/** dist に出力されるが HTTP 配信されないファイル（Cloudflare Pages 用のヘッダー設定）。プリキャッシュ対象に含めると Service Worker の install が 404 で失敗する。 */
export const NOT_SERVED: readonly string[] = ["/_headers"];

/**
 * Service Worker のインストール時にプリキャッシュするファイル一覧（dist からの `/` 始まりパス）を返す。
 * リダイレクト用の /index.html、ファイル数の多いフォントや大容量の esbuild.wasm（使用時にオンデマンドキャッシュ）、新規作成時に取得するテンプレートは除外し、
 * /app/index.html は正規化パス /app/ として登録する。
 */
export function precacheFiles(files: readonly string[]): string[] {
  return files
    .filter((f) => f !== "/index.html" && !NOT_SERVED.includes(f) && !/\.(?:woff2?|wasm)$/.test(f) && !f.startsWith("/template/"))
    .map((f) => (f === "/app/index.html" ? "/app/" : f));
}

/**
 * Service Worker 内に SHA-256 ハッシュを埋め込んでキャッシュ整合性を検証する対象パスかどうかを判定する（src/sw/integrity.ts）。
 * 対象は実行コードやスタイル（.js、.css、esbuild.wasm）およびエクスポート ZIP に同梱する全ファイル（export-player/ 配下）。
 * サンプルの全ファイルも照合する。通常のフォントと画像は除外し、HTML や Service Worker 内に本文を固定保持するファイル（pinned）も固定データを正とするため除外する
 * （HTML は Cloudflare 等の配信基盤で書き換えられる場合があり、バイト一致検証を行うとインストール失敗の原因になるため）。
 */
export function hashedFile(path: string, pinned: ReadonlySet<string> = new Set()): boolean {
  if (path === "/sw.js" || path.endsWith(".html") || pinned.has(path) || NOT_SERVED.includes(path)) return false;
  if (path.startsWith(`/${EXPORT_PLAYER}/`) || path.startsWith("/template/")) return true;
  return /\.(?:m?js|css|wasm)$/.test(path);
}

/** dist からのパス（`/` 始まり、URL エンコードなし）→ ファイル内容の SHA-256 ハッシュ（16進文字列）のマップを生成する。 */
export function fileHashes(files: readonly string[], read: (path: string) => Uint8Array, pinned: Iterable<string> = []): Record<string, string> {
  const skip = new Set(pinned);
  return Object.fromEntries(files.filter((f) => hashedFile(f, skip)).sort().map((f) => [f, createHash("sha256").update(read(f)).digest("hex")]));
}
