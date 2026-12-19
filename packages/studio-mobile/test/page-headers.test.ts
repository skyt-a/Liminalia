import { describe, expect, it } from "vitest";
import { withDocumentHeaders } from "../src/sw/page-headers.ts";

/**
 * Service Worker が生成・返却する HTML レスポンスへのセキュリティヘッダー付与テスト（監査 W-3）。
 * 静的配信の _headers が効かない固定キャッシュ応答やオフライン画面に対し、応答時に一括で保護ヘッダーが付与されることを検証する。
 */
const html = (headers: Record<string, string> = {}, status = 200) =>
  new Response("<!doctype html><p>x</p>", { status, headers: { "Content-Type": "text/html; charset=utf-8", ...headers } });

describe("withDocumentHeaders", () => {
  it("HTML の応答に守りのヘッダーを付け、元のヘッダーと状態は残す", async () => {
    const original = html({ "Cache-Control": "no-cache", ETag: '"a"' }, 503);
    const r = withDocumentHeaders(original);
    expect(r.status).toBe(503);
    expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(r.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(r.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    // Studio 自身がプレイヤーと立ち絵の位置調整画面を iframe で埋め込むため frame-ancestors は 'self' とする
    expect(r.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'self'");
    expect(r.headers.get("Cache-Control")).toBe("no-cache");
    expect(r.headers.get("ETag")).toBe('"a"');
    expect(await r.text()).toContain("<p>x</p>");
    // キャッシュ等から取得した元の Response はイミュータブルなため変更せず、新しい Response を生成して返す
    expect(original.headers.get("X-Frame-Options")).toBeNull();
  });

  it("すでに付いているヘッダーは上書きせず、枠の指定の無い CSP には足す", () => {
    const kept = withDocumentHeaders(html({ "Content-Security-Policy": "frame-ancestors 'none'", "Referrer-Policy": "no-referrer" }));
    expect(kept.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
    expect(kept.headers.get("Referrer-Policy")).toBe("no-referrer");
    const added = withDocumentHeaders(html({ "Content-Security-Policy": "script-src-attr 'none'" }));
    expect(added.headers.get("Content-Security-Policy")).toBe("script-src-attr 'none', frame-ancestors 'self'");
  });

  it("HTML でない応答と転送には触らない", () => {
    const js = new Response("export {}", { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
    expect(withDocumentHeaders(js)).toBe(js);
    const redirect = Response.redirect("https://studio.example/app/", 302);
    expect(withDocumentHeaders(redirect)).toBe(redirect);
    const svg = new Response("<svg/>", { headers: { "Content-Type": "image/svg+xml", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" } });
    expect(withDocumentHeaders(svg)).toBe(svg);
  });
});
