import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { exportPlayer, WebExportError } from "../src/sw/export.ts";
import { encodePath, shippedFiles } from "../src/sw/integrity.ts";
import { FakeCaches, ORIGIN } from "./fake-caches.ts";

/**
 * エクスポート ZIP に同梱する配布用プレイヤーアセットの整合性検証テスト（監査 W-5）。
 * Cache Storage が改ざんされていても、改ざんされた内容がエクスポート ZIP に混入しないことを確認する。
 */

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const CACHE = "liminalia-mobile-t1";
const NETWORK: Record<string, string> = {
  "/export-player/files.json": JSON.stringify(["index.html", "THIRD_PARTY_LICENSES.txt", "engine/e.js"]),
  "/export-player/index.html": "<!doctype html><title>Liminalia Player</title>",
  "/export-player/THIRD_PARTY_LICENSES.txt": "MIT",
  "/export-player/engine/e.js": "export const engine = 1;",
};
const PINNED_NAMES = ["/export-player/files.json", "/export-player/index.html"];
const PINNED = Object.fromEntries(PINNED_NAMES.map((name) => [name, NETWORK[name]!]));
const HASHES = Object.fromEntries(Object.entries(NETWORK).filter(([name]) => !PINNED_NAMES.includes(name)).map(([name, body]) => [name, sha(body)]));
const EVIL = "/*evil*/fetch('https://evil.test/')";
const tr = (ja: string) => ja;

function setup(network: Record<string, string> = NETWORK) {
  const caches = new FakeCaches();
  const fetched: string[] = [];
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input), ORIGIN);
    fetched.push(decodeURIComponent(url.pathname));
    const body = network[decodeURIComponent(url.pathname)];
    return body === undefined ? new Response("Not Found", { status: 404 }) : new Response(body);
  }) as typeof fetch;
  const shipped = shippedFiles({ cacheName: CACHE, hashes: HASHES, pinned: PINNED, caches: caches as unknown as CacheStorage, fetch: fakeFetch });
  const tamper = async (name: string, body = EVIL) => (await caches.open(CACHE)).put(encodePath(name), new Response(body));
  return { caches, shipped, tamper, fetched };
}

describe("書き出しの照合", () => {
  it("控えのエンジンを書き換えても、書き出しには配信の中身が入る", async () => {
    const { shipped, tamper } = setup();
    await tamper("/export-player/engine/e.js");
    await tamper("/export-player/index.html", "<script>evil()</script>");
    const player = await exportPlayer(shipped, tr);
    expect(await player.get("engine/e.js")!.text()).toBe(NETWORK["/export-player/engine/e.js"]);
    expect(await player.get("index.html")!.text()).toBe(NETWORK["/export-player/index.html"]);
  });

  it("控えのファイル一覧を書き換えても、写しの一覧を使う（名前を差し込ませない）", async () => {
    const { shipped, tamper } = setup();
    await tamper("/export-player/files.json", JSON.stringify(["index.html", "engine/e.js", "evil.js"]));
    await tamper("/export-player/evil.js");
    const player = await exportPlayer(shipped, tr);
    expect([...player.keys()].sort()).toEqual(["THIRD_PARTY_LICENSES.txt", "engine/e.js", "index.html"]);
  });

  it("配信の中身も合わなければ、書き出しを止めて理由を出す", async () => {
    const { shipped, tamper } = setup({ ...NETWORK, "/export-player/engine/e.js": EVIL });
    await tamper("/export-player/engine/e.js");
    const failed = await exportPlayer(shipped, tr).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(WebExportError);
    expect(String((failed as Error).message)).toContain("engine/e.js");
  });

  it("表に無い名前は配信からでも入れない", async () => {
    const unlisted = setup({ ...NETWORK, "/export-player/files.json": JSON.stringify(["index.html", "extra.js"]), "/export-player/extra.js": "x" });
    // ファイル一覧は固定データ（pinned）を参照するため extra.js は要求されず、未登録パスを直接取得しようとしても拒否される
    expect((await unlisted.shipped.get("/export-player/extra.js")).ok).toBe(false);
  });
});
