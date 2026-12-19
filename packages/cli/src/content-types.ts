import { extname } from "node:path";
import { MEDIA_TYPES } from "@liminalia/lang/media";

/**
 * ビルド済みブラウザ版をローカル HTTP サーバーで配信する際（lim playtest やビルド後の起動検証）の拡張子 → Content-Type マップ。
 * アセット用の MIME タイプはビルド・開発サーバーと共通の定義（@liminalia/lang の MEDIA_TYPES）を使用し、ここでは HTML / JS / CSS 等のエンジン配信用エントリを追加する。
 */
export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".lim": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
  ...MEDIA_TYPES,
};

/** ファイルパス（拡張子）に対応する Content-Type を返す（未定義の拡張子は application/octet-stream）。 */
export function contentTypeOf(file: string): string {
  return CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
}
