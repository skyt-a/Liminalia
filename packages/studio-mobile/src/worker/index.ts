/**
 * 旧仕様の GitHub ログイン機能（10-31〜11-21 に存在）が使用していた認証 Cookie 名（リフレッシュトークンおよび OAuth state）。
 * 当時と同一の Path・属性で Max-Age=0 を返して削除する。
 */
const OLD_AUTH_COOKIES = ["lim_session", "lim_state"];
const expired = (name: string, secure: boolean) => `${name}=; Path=/auth; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;

/**
 * ブラウザ版の保存データを一括消去するエンドポイント（/reset）。
 * 同意済みプラグインは同一オリジン上のストレージを書き換えられるため、異常時に Cache Storage・IndexedDB・Service Worker をまとめて初期化できるようにする（監査 W-5）。
 * GET では確認画面のみを返し、実際の消去は同一オリジンの確認画面からの POST 時のみ実行する（CSRF 防止）。
 * Clear-Site-Data を確実に適用するため、Service Worker はこのパスをインターセプトしない（src/sw/index.ts）。
 */
// Cloudflare Workers ランタイムの起動エラーを防ぐため、エントリファイルからは default（ExportedHandler）以外を export しない
const RESET_PATH = "/reset";
const RESET_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function resetPage(body: string, status = 200, extra: Record<string, string> = {}): Response {
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ブラウザ版の保存を消す — Liminalia Studio</title>
<style>body{font:16px/1.7 system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;color:#211f26}h1{font-size:1.3rem}
button{font:inherit;padding:.5rem 1rem;border-radius:6px;border:1px solid #b4232a;background:#b4232a;color:#fff;cursor:pointer}
.en{color:#65636d;font-size:.9rem}a{color:#5b3ec8}</style></head><body>${body}</body></html>`;
  return new Response(html, { status, headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": RESET_CSP,
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", ...extra,
  } });
}

function reset(request: Request, url: URL): Response {
  if (request.method === "GET") {
    return resetPage(`<h1>ブラウザ版の保存をすべて消す</h1>
<p>この端末のブラウザに保存した Liminalia Studio のデータ（開いたフォルダへの参照、プラグインを実行するかの選択、アプリのファイルの控え、制作画面の状態、テストプレイのセーブ）をすべて消し、アプリを初めて開いた状態に戻します。</p>
<p>プロジェクトフォルダの中のファイルは消えません。ほかのタブで開いている Liminalia Studio は先に閉じてください。フォルダへの保存が済んでいない変更は消えます。</p>
<p class="en">Deletes everything Liminalia Studio stored in this browser (folder references, plugin choices, cached app files, workspace state and test-play saves). Files in your project folders are not touched. Close other Liminalia Studio tabs first.</p>
<form method="post" action="${RESET_PATH}"><button type="submit">すべて消す / Delete all</button></form>
<p><a href="/app/">消さずに戻る / Go back</a></p>`);
  }
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, POST" } });
  // モダンブラウザが付与する Sec-Fetch-Site を優先し、未付与の古いブラウザでは Origin ヘッダーで同一オリジンを判定する
  const site = request.headers.get("Sec-Fetch-Site");
  const sameOrigin = site ? site === "same-origin" : request.headers.get("Origin") === url.origin;
  if (!sameOrigin) return resetPage("<h1>消せませんでした</h1><p>この画面のボタンから操作してください。</p>", 403);
  return resetPage(`<h1>消しました</h1><p>この端末のブラウザに保存した Liminalia Studio のデータを消しました。</p>
<p class="en">Liminalia Studio's data in this browser has been deleted.</p><p><a href="/app/">Liminalia Studio を開く / Open Liminalia Studio</a></p>`,
  200, { "Clear-Site-Data": '"cache", "storage"' });
}

/** 静的アセットを配信するエッジ Worker。旧認証 URL の無効化と旧 Cookie 削除、およびブラウザデータ初期化（/reset）も処理する。 */
export default {
  async fetch(request: Request, env: { ASSETS: { fetch(request: Request): Promise<Response> } }): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === RESET_PATH) return reset(request, url);
    if (url.pathname.startsWith("/auth/")) {
      const headers = new Headers({ "Cache-Control": "no-store" });
      for (const name of OLD_AUTH_COOKIES) headers.append("Set-Cookie", expired(name, url.protocol === "https:"));
      return new Response("Not Found", { status: 404, headers });
    }
    return env.ASSETS.fetch(request);
  },
};
