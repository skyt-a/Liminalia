import { describe, expect, it } from "vitest";
import { lanPlay } from "../src/engine/lan-play.ts";

describe("プレイ用の共有", () => {
  it("リンクを再表示でき、共有を開始し直すと旧リンクと旧セッションは無効になる", async () => {
    let cleaned = 0;
    const play = lanPlay(async () => ({
      async serve(_path, _req, res) { res.end("game"); },
      close() { cleaned++; },
    }), 0);
    const local = { address: "127.0.0.1", prefix: 32 };
    try {
      const old = await play.start(local);
      expect(await play.start(local)).toEqual(old);
      expect(play.onNetwork({ address: "127.0.0.2", prefix: 32 })).toBe(false);
      const first = await fetch(old.url, { redirect: "manual" });
      expect(first.status).toBe(303);
      const cookie = first.headers.get("set-cookie")!.split(";")[0]!;
      const base = new URL(old.url).origin;
      expect((await fetch(base, { headers: { cookie } })).status).toBe(200);
      await play.stop();
      expect(cleaned).toBe(1);
      const next = new URL((await play.start(local)).url);
      expect((await fetch(next.origin + new URL(old.url).pathname, { redirect: "manual" })).status).toBe(403);
      expect((await fetch(next.origin, { headers: { cookie } })).status).toBe(403);
    } finally {
      await play.stop();
    }
    expect(cleaned).toBe(2);
  });

  it("準備が失敗しても待ち受けず、次の開始でやり直せる", async () => {
    let attempts = 0;
    const play = lanPlay(async () => {
      if (++attempts === 1) throw Error("preparation failed");
      return { async serve(_path, _req, res) { res.end(); }, close() {} };
    }, 0);
    try {
      const local = { address: "127.0.0.1", prefix: 32 };
      await expect(play.start(local)).rejects.toThrow("preparation failed");
      expect(play.link()).toBeUndefined();
      await play.start(local);
      expect(play.link()?.qr).toMatch(/^data:image\/png;base64,/);
    } finally {
      await play.stop();
    }
  });
});
