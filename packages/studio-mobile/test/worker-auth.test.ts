import { describe, expect, it } from "vitest";
import * as entry from "../src/worker/index.ts";
import worker from "../src/worker/index.ts";

/**
 * 旧仕様の GitHub ログイン機能（10-31〜11-21 に存在）が設定していた HttpOnly Cookie（lim_session、lim_state、Path=/auth）を、
 * /auth/ 配下へのアクセス時に失効済み Set-Cookie で確実に削除することを検証するテスト（監査 W-9）。
 */
const assets = { fetch: async () => new Response("asset") };

describe("旧認証 URL", () => {
  it("/auth/* は 404 にし、当時の Cookie を消す", async () => {
    const r = await worker.fetch(new Request("https://studio.example/auth/refresh", { method: "POST" }), { ASSETS: assets });
    expect(r.status).toBe(404);
    const cookies = r.headers.getSetCookie();
    for (const name of ["lim_session", "lim_state"]) {
      const c = cookies.find((v) => v.startsWith(`${name}=`));
      expect(c).toBeDefined();
      expect(c).toContain("Path=/auth");
      expect(c).toContain("Max-Age=0");
      expect(c).toContain("Secure");
      expect(c).toContain("HttpOnly");
    }
  });

  it("ほかの道筋は静的ファイルのまま、Cookie に触らない", async () => {
    const r = await worker.fetch(new Request("https://studio.example/app/"), { ASSETS: assets });
    expect(await r.text()).toBe("asset");
    expect(r.headers.getSetCookie()).toEqual([]);
  });
});

/** ブラウザ版の保存データを一括初期化する /reset エンドポイントのテスト（監査 W-5、同一オリジン POST のみ実行許可）。 */
describe("/reset", () => {
  const at = (init: RequestInit & { headers?: Record<string, string> } = {}) => worker.fetch(new Request("https://studio.example/reset", init), { ASSETS: assets });

  it("GET は確かめの画面だけで、何も消さない", async () => {
    const r = await at();
    expect(r.status).toBe(200);
    expect(r.headers.get("Clear-Site-Data")).toBeNull();
    expect(r.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(await r.text()).toContain('method="post"');
  });

  it("同じオリジンの POST なら、控えと保存をまとめて消す", async () => {
    const r = await at({ method: "POST", headers: { "Sec-Fetch-Site": "same-origin" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("Clear-Site-Data")).toBe('"cache", "storage"');
  });

  it("ほかのサイトからの POST では消さない", async () => {
    for (const headers of [{ "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }, { Origin: "https://evil.example" }, {}]) {
      const r = await at({ method: "POST", headers });
      expect(r.status, JSON.stringify(headers)).toBe(403);
      expect(r.headers.get("Clear-Site-Data")).toBeNull();
    }
  });

  it("Sec-Fetch-Site の無いブラウザでも、同じオリジンの Origin なら消す", async () => {
    const r = await at({ method: "POST", headers: { Origin: "https://studio.example" } });
    expect(r.headers.get("Clear-Site-Data")).toBe('"cache", "storage"');
  });
});

describe("Worker の入口", () => {
  it("default 以外を export しない（ほかの名前があると Workers の実行環境が起動しない）", () => {
    expect(Object.keys(entry)).toEqual(["default"]);
  });
});
