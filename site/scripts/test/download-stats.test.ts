import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import worker from "../../worker/index";

const origin = "https://liminalia.skyta.dev";
const assets = { fetch: async () => new Response("asset") };
function hit(path: string, method = "POST", from = origin) {
  return new Request(origin + "/_metrics/studio/" + path, { method, headers: { Origin: from } });
}

describe("Studio のダウンロード集計", () => {
  it("同じ閲覧で複数のボタンを押しても、クリック率には一度だけ含める", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(readFileSync(new URL("../../migrations/0001_download_stats.sql", import.meta.url), "utf8"));
      const env = {
        ASSETS: assets,
        DOWNLOAD_STATS: {
          prepare: (sql: string) => ({
            bind: (...args: (string | number)[]) => ({ run: async () => db.prepare(sql).run(...args) }),
          }),
        },
      };
      for (const path of ["1.0.0/ja/view", "1.0.0/ja/view", "1.0.0/ja/mac-arm64", "1.0.0/ja/windows-x64/repeat",
        "1.0.0/ja/windows-x64/repeat", "1.0.0/en/view", "1.0.0/en/mac-x64", "1.0.1/en/view"]) {
        expect((await worker.fetch(hit(path), env)).status).toBe(204);
      }
      expect(db.prepare("SELECT * FROM download_daily ORDER BY version, lang").all()).toMatchObject([
        { lang: "en", views: 1, ctr_pct: 100, mac_intel: 1 },
        { lang: "ja", views: 2, clicked_views: 1, ctr_pct: 50, mac_arm64: 1, windows: 2 },
        { version: "1.0.1", views: 1, ctr_pct: 0 },
      ]);
    } finally {
      db.close();
    }
  });

  it("外部サイト、リンク先の巡回、対象外の値は記録しない", async () => {
    const env = { ASSETS: assets };
    const path = "1.0.0/ja/windows-x64";
    expect((await worker.fetch(hit(path, "POST", "https://example.com"), env)).status).toBe(403);
    for (const method of ["GET", "HEAD"]) expect((await worker.fetch(hit(path, method), env)).status).toBe(405);
    for (const bad of ["latest/ja/view", "1.0.0/fr/view", "1.0.0/en/view/repeat", "1.0.0/ja/browser", path + "?id=1"]) {
      expect((await worker.fetch(hit(bad), env)).status).toBe(400);
    }
    expect((await worker.fetch(hit(path), env)).status).toBe(503);
    expect(await (await worker.fetch(new Request(origin + "/download/"), env)).text()).toBe("asset");
  });
});
