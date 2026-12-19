import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, normalize, sep } from "node:path";
import type { Project } from "@liminalia/project";
import { STUDIO_PAGE } from "../protocol.ts";

/**
 * 未作成画像のプレースホルダー SVG 配信（開発サーバーのプレビュー・テストプレイ専用）。
 * シナリオやキャスト定義で参照している画像ファイルが未配置でも執筆を止めないよう、プレイヤーからの `/assets/<カテゴリ>/<パス>` リクエストが 404 の場合に素材パスを描画した SVG を返す（背景は画面解像度、立ち絵は人物シルエット高）。
 * 本番ビルド（`lim build`）では従来どおり未存在素材をエラーとする。また Studio 本体 UI（素材一覧サムネイルやキャラクター管理画面）からのリクエストには返さず未存在のまま扱う。
 */

/** プレースホルダー SVG の対象とする素材カテゴリフォルダと画像拡張子。 */
const FOLDERS = new Set(["backgrounds", "characters", "images"]);
const IMAGE = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;

/** プレイヤーからの未存在画像リクエストであればプレースホルダー SVG を応答して `true` を返す。 */
export function servePlaceholder(project: Project, req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const url = new URL(req.url ?? "/", "http://localhost");
  if (!url.pathname.startsWith("/assets/")) return false;
  // Studio クライアント画面（サムネイル表示など）からのリクエストにはプレースホルダーを返さない
  const referer = req.headers.referer ? new URL(req.headers.referer, "http://localhost").pathname : "";
  if (referer.startsWith(STUDIO_PAGE)) return false;
  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname.slice("/assets/".length));
  } catch {
    return false;
  }
  const [folder = "", ...rest] = rel.split("/");
  const path = rest.join("/");
  if (!FOLDERS.has(folder) || !IMAGE.test(path) || rest.some((p) => p === ".." || p === "")) return false;
  const file = normalize(join(project.paths.assets, folder, ...rest));
  if (!file.startsWith(project.paths.assets + sep) || existsSync(file)) return false;
  const svg = placeholderSvg(folder, path.replace(/^@[^/]+\//, ""), project.screen, project.config.languages?.[0] === "en" ? "en" : "ja");
  res.statusCode = 200;
  res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
  // 実画像が配置された直後に即座に反映されるようブラウザキャッシュを無効化する
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Liminalia-Placeholder", "1");
  res.end(req.method === "HEAD" ? undefined : svg);
  return true;
}

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** プレースホルダー SVG を生成する（背景は画面全体サイズ、立ち絵は画面高 90% のシルエット枠、一般画像は 16:9 枠）。 */
export function placeholderSvg(folder: string, path: string, screen: { width: number; height: number }, language: "ja" | "en"): string {
  const note = language === "en" ? "Missing asset" : "素材がありません";
  const name = `${folder}/${path}`;
  const font = "font-family=\"system-ui, -apple-system, 'Hiragino Sans', 'Yu Gothic', sans-serif\"";
  if (folder === "characters") {
    const h = Math.round(screen.height * 0.9);
    const w = Math.round(h * 0.5);
    const size = Math.max(14, Math.round(h / 36));
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<g fill="rgba(201,196,212,0.55)" stroke="rgba(143,136,158,0.9)" stroke-width="${Math.max(2, h / 300)}" stroke-dasharray="${size / 2} ${size / 3}">
<ellipse cx="${w / 2}" cy="${h * 0.13}" rx="${w * 0.16}" ry="${h * 0.095}"/>
<path d="M ${w * 0.14} ${h * 0.33} Q ${w * 0.14} ${h * 0.27} ${w * 0.3} ${h * 0.27} L ${w * 0.7} ${h * 0.27} Q ${w * 0.86} ${h * 0.27} ${w * 0.86} ${h * 0.33} L ${w * 0.94} ${h} L ${w * 0.06} ${h} Z"/>
</g>
<g ${font} text-anchor="middle" fill="#1d1b22">
<text x="${w / 2}" y="${h * 0.5}" font-size="${size}" font-weight="700">${escape(path)}</text>
<text x="${w / 2}" y="${h * 0.5 + size * 1.6}" font-size="${Math.round(size * 0.8)}">${escape(note)}</text>
</g>
</svg>`;
  }
  const [w, h] = folder === "backgrounds" ? [screen.width, screen.height] : [480, 270];
  const size = Math.max(14, Math.round(h / 20));
  const inset = Math.round(size / 2);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="${w}" height="${h}" fill="#3a3f4a"/>
<rect x="${inset}" y="${inset}" width="${w - inset * 2}" height="${h - inset * 2}" fill="none" stroke="#8a93a3" stroke-width="2" stroke-dasharray="${size} ${size / 2}"/>
<g ${font} text-anchor="middle" fill="#e8eaf0">
<text x="${w / 2}" y="${h / 2}" font-size="${size}" font-weight="700">${escape(name)}</text>
<text x="${w / 2}" y="${h / 2 + size * 1.6}" font-size="${Math.round(size * 0.75)}">${escape(note)}</text>
</g>
</svg>`;
}
