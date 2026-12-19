/**
 * ブラウザ版の各ページ（dist 配下の HTML）に <meta http-equiv="Content-Security-Policy"> で CSP を埋め込む。
 * HTTP レスポンスヘッダー（public/_headers）だけに頼らないのは、インストール済み Service Worker が自身の固定キャッシュ（__PINNED_FILES__）から
 * HTML を返す際には配信サーバーの _headers が付与されないため。meta タグであれば固定キャッシュ内の HTML にも常に含まれる。
 *
 * このオリジンでは外部プロジェクトの画面テンプレートやカスタム CSS を Studio と同一オリジン上で描画するため、
 * サニタイズ漏れがあっても任意スクリプト実行に繋がらないようイベントハンドラ属性（onclick= など）、<object>、<base> を禁止する。
 *   - プレイヤー（player.html）: 同意済みプラグインとブラウザ内の素材を読み、外部のスクリプト・CSS・画像・フォント等を読み込まない。
 *   - Studio 側ページ: スクリプトは同一オリジンのみ許可（同意済みプラグインの /__mobile/plugins/studio.js も同一オリジン）。
 *     'wasm-unsafe-eval' は esbuild-wasm（src/app/plugins.ts）の WebAssembly 実行に必要。esbuild-wasm は worker: true で blob: Worker を起動し、
 *     その Worker がページの CSP を継承するため Worker 内の WebAssembly もこれで許可される
 * Studio 側の default-src・style-src・img-src は制限しない（制作画面の拡張とインライン style 属性のため）。
 * frame-ancestors は meta タグでは無効なため、レスポンスヘッダー（public/_headers）側で設定する。
 * export-player/index.html（配布ゲーム用 HTML）はエクスポート時にプロジェクト設定に応じた CSP を挿入する（packages/cli/src/csp.ts の injectCsp）ため、ここでは対象外とする。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Plugin } from "vite";
import { inlineScripts } from "../../cli/src/csp.ts";

export const PLAYER_CSP = "default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'";
export const STUDIO_CSP = "script-src 'self' 'wasm-unsafe-eval'; script-src-attr 'none'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'";

/** dist からの相対パス → 適用する CSP 文字列のマップ。未登録の HTML が検出された場合はビルドを中断する。 */
export const PAGE_CSP: Readonly<Record<string, string>> = {
  "index.html": STUDIO_CSP,
  "app/index.html": STUDIO_CSP,
  "studio.html": STUDIO_CSP,
  "caster.html": STUDIO_CSP,
  "player.html": PLAYER_CSP,
};

/** ビルド時の CSP 埋め込み対象外とする HTML（理由はファイル先頭のコメントを参照）。 */
export const CSP_EXEMPT: readonly string[] = ["export-player/index.html"];

const META = /\s*<meta http-equiv="Content-Security-Policy"[^>]*>/gi;
const CHARSET = /<meta charset="[^"]*"\s*\/?>/i;
/** インラインイベントハンドラ属性（<body onload=…> など）の検出パターン。 */
const HANDLER_ATTR = /<[a-z][^>]*\s(on[a-z]+)\s*=/gi;

function policyOf(page: string): string {
  const csp = PAGE_CSP[page];
  if (csp === undefined) throw new Error(`${page} の CSP が決まっていません（scripts/page-csp.ts の PAGE_CSP に足すか、CSP_EXEMPT に理由とともに足してください）`);
  return csp;
}

/** page（dist からの相対パス）の HTML に対し、<meta charset> の直後に CSP meta タグを挿入する（既存の CSP は置換し、インラインスクリプト等があればエラーにする）。 */
export function injectPageCsp(html: string, page: string): string {
  const csp = policyOf(page);
  const without = html.replace(META, "");
  if (inlineScripts(without).length > 0) throw new Error(`${page} にインラインの <script> があります。CSP（script-src 'self'）で止まるので、外のファイルに出してください`);
  const charset = CHARSET.exec(without);
  if (!charset) throw new Error(`${page} に <meta charset> が見つかりません`);
  return without.replace(charset[0], `${charset[0]}\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
}

/** page の HTML における CSP 設定の不備（未挿入、ポリシー不一致、<script> より後ろへの配置、インラインスクリプトやイベントハンドラ属性の混入）を検出する。 */
export function pageCspProblems(html: string, page: string): string[] {
  const out: string[] = [];
  const metas = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"[^>]*>/gi)];
  if (metas.length === 0) out.push(`${page}: CSP がありません`);
  else {
    if (metas.length > 1) out.push(`${page}: CSP が ${metas.length} つあります`);
    if (metas[0]![1] !== policyOf(page)) out.push(`${page}: CSP の値が違います（${metas[0]![1]}）`);
    const first = html.search(/<script\b|<link[^>]*rel="modulepreload"/i);
    if (first >= 0 && metas[0]!.index! > first) out.push(`${page}: CSP はスクリプトの読み込みより前に置いてください`);
  }
  if (inlineScripts(html).length > 0) out.push(`${page}: インラインの <script> があります`);
  for (const m of html.matchAll(HANDLER_ATTR)) out.push(`${page}: 属性のスクリプト（${m[1]}=）があります`);
  return out;
}

/** dist 配下の全 HTML ファイルを検証する（CSP_EXEMPT とプロジェクトテンプレート template/ 配下は除外）。PAGE_CSP 未登録の HTML も不備として返す。 */
export function distHtmlProblems(dist: string): string[] {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
  return walk(dist)
    .map((f) => relative(dist, f).replaceAll("\\", "/"))
    .filter((f) => f.endsWith(".html") && !CSP_EXEMPT.includes(f) && !f.startsWith("template/"))
    .sort()
    .flatMap((page) => (Object.hasOwn(PAGE_CSP, page) ? pageCspProblems(readFileSync(join(dist, page), "utf8"), page) : [`${page}: CSP が決まっていない HTML です`]));
}

/** Vite ビルド完了後に各 HTML ページ（root からの相対パスで照合）へ CSP を挿入するプラグイン。Vite が <script> タグを出力した後に実行する。 */
export function pageCspPlugin(root: string): Plugin {
  return {
    name: "liminalia-mobile-page-csp",
    transformIndexHtml: {
      order: "post",
      handler: (html, ctx) => injectPageCsp(html, relative(root, ctx.filename).replaceAll("\\", "/")),
    },
  };
}
