import { createHash } from "node:crypto";

/**
 * ビルド成果物（ブラウザ版およびデスクトップ版）用の Content Security Policy 生成モジュール。index.html の <meta http-equiv="Content-Security-Policy"> に注入する。
 * 原則として同一オリジン（'self'）からの読み込みのみを許可し、外部スクリプトやプラグイン出力 HTML 内のインラインスクリプト実行を遮断する。
 * - script-src: エンジンバンドルと、ビルド時に index.html へ注入される Service Worker 登録・ローダー用インラインスクリプト（SHA-256 ハッシュで個別許可）のみ許可する。
 * - style-src: エンジンが DOM 要素の style 属性を動的に更新するため 'unsafe-inline' を許可する。
 * - 画像・音声・フォント・fetch: セーブサムネイルやパーツ合成立ち絵などのため data: / blob: も許可し、SVG 読み込み（<object>）用に object-src も 'self' とする。
 * - クラッシュレポート送信先（build.crashReport.url）が設定されている場合はそのオリジンを connect-src に追加する。
 * プロジェクト設定（build.csp）によりディレクティブ単位で許可ソースの追加（例: { "connect-src": ["https://api.example.com"] }）や無効化（false）が可能。build.csp 自体が false の場合は CSP メタタグを出力しない。
 */
export type CspConfig = false | Record<string, string[] | false>;

export const DEFAULT_CSP: Readonly<Record<string, readonly string[]>> = {
  "default-src": ["'self'"],
  "script-src": ["'self'"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:", "blob:"],
  "media-src": ["'self'", "data:", "blob:"],
  "font-src": ["'self'", "data:", "blob:"],
  "connect-src": ["'self'", "data:", "blob:"],
  "worker-src": ["'self'", "blob:"],
  "object-src": ["'self'"],
  "frame-src": ["'self'"],
  "manifest-src": ["'self'"],
  "base-uri": ["'self'"],
  "form-action": ["'none'"],
};

/** HTML 内のインライン <script>（src 属性を持たないもの）の本文一覧を抽出する（SHA-256 ハッシュ許可リスト生成用）。 */
export function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]!).filter((s) => s.trim() !== "");
}

/** インラインスクリプト本文に対する CSP script-src 用の SHA-256 ハッシュソース文字列（'sha256-…'）を生成する。 */
export function scriptHashSource(script: string): string {
  return `'sha256-${createHash("sha256").update(script, "utf8").digest("base64")}'`;
}

/** CSP ディレクティブのマップ（ディレクティブ名 → 許可ソース配列）を構築する。config が false の場合は null を返す。 */
export function cspDirectives(config: CspConfig | undefined, o: { inline?: string[]; connect?: string[] } = {}): Record<string, string[]> | null {
  if (config === false) return null;
  const out: Record<string, string[]> = Object.fromEntries(Object.entries(DEFAULT_CSP).map(([k, v]) => [k, [...v]]));
  const add = (directive: string, sources: string[]) => {
    const list = (out[directive] ??= []);
    for (const s of sources) if (!list.includes(s)) list.push(s);
  };
  add("script-src", (o.inline ?? []).map(scriptHashSource));
  add("connect-src", o.connect ?? []);
  for (const [directive, sources] of Object.entries(config ?? {})) {
    if (sources === false) delete out[directive];
    else add(directive, sources);
  }
  return out;
}

/** ディレクティブマップを CSP ヘッダー / meta タグ用の文字列にシリアライズする。 */
export const cspString = (directives: Record<string, string[]>): string =>
  Object.entries(directives)
    .map(([k, v]) => [k, ...v].join(" "))
    .join("; ");

/**
 * index.html の <meta charset> 直後に CSP の <meta> タグを挿入する（既存の CSP タグがあれば置換する）。
 * HTML 内のインラインスクリプトは SHA-256 ハッシュで script-src に自動登録し、connect には追加で通信を許可する URL（クラッシュレポート送信先など）を渡す。
 */
export function injectCsp(html: string, config: CspConfig | undefined, o: { connect?: string[] } = {}): string {
  const without = html.replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/i, "");
  const directives = cspDirectives(config, { inline: inlineScripts(without), ...(o.connect ? { connect: o.connect } : {}) });
  if (!directives) return without;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${cspString(directives).replace(/"/g, "&quot;")}" />`;
  const charset = /<meta charset="[^"]*"\s*\/?>/i.exec(without);
  if (!charset) throw new Error("index.html に <meta charset> が見つかりません");
  return without.replace(charset[0], `${charset[0]}\n    ${meta}`);
}

/** URL 文字列からオリジン（"https://example.com" など）を取り出す。不正な URL の場合は null を返す。 */
export function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    // URL としてパースできない文字列は null を返す（設定値のバリデーションエラーは呼び出し側で報告する）
    return null;
  }
}
