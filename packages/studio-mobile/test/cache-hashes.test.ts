import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fileHashes, hashedFile } from "../scripts/precache.ts";

/**
 * Cache Storage 整合性検証用の SHA-256 ハッシュ表（ビルド時に Service Worker へ埋め込み、監査 W-5 対応）のテスト。
 * 対象ファイルの選定規則と、ビルド済み dist/ の実ファイルとのハッシュ一致を検証する。
 */

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");

describe("配る部品の SHA-256 の表", () => {
  it("スクリプトと書き出しに入るものを対象にし、書体、画像、HTML、写しのある一覧、sw.js は入れない", () => {
    const pinned = new Set(["/export-player/files.json"]);
    for (const f of ["/m/a.js", "/m/b.css", "/esbuild.wasm", "/export-player/engine/e.js", "/export-player/THIRD_PARTY_LICENSES.txt"]) {
      expect(hashedFile(f, pinned), f).toBe(true);
    }
    for (const f of ["/m/f.woff2", "/m/f.woff", "/m/pic.webp", "/icon.svg", "/studio.html", "/export-player/index.html", "/app/index.html",
      "/export-player/files.json", "/sw.js", "/_headers", "/precache.json", "/THIRD-PARTY-NOTICES.txt"]) {
      expect(hashedFile(f, pinned), f).toBe(false);
    }
  });

  it("道筋はエンコードせずに鍵にし、中身の SHA-256 を 16 進で持つ", () => {
    const body: Record<string, string> = { "/export-player/engine/a b.js": "ab", "/m/a.js": "a", "/m/p.webp": "w" };
    const table = fileHashes(Object.keys(body), (f) => new TextEncoder().encode(body[f]));
    expect(table).toEqual({
      "/export-player/engine/a b.js": createHash("sha256").update("ab").digest("hex"),
      "/m/a.js": createHash("sha256").update("a").digest("hex"),
    });
  });

  it("頼みに応えたあとの控え直し（cache.put）を waitUntil に渡さない", () => {
    // 処理中のリクエストが残っている間は、開いたままのタブで新バージョンの Service Worker が有効化されない。
    // キャッシュ保存は失敗しても次回再取得できるため waitUntil で待機せず、Response.clone() にも依存しないことを確認する
    for (const file of ["src/sw/index.ts", "src/sw/integrity.ts", "src/sw/export.ts"]) {
      const source = readFileSync(join(root, file), "utf8");
      const calls = source.split("\n").filter((line) => /waitUntil\(/.test(line) && /\.put\(|\.clone\(\)/.test(line));
      expect(calls, file).toEqual([]);
    }
  });

  it("Service Worker の照合の口のほかで、控えの中身を直に読まない（index.ts と export.ts）", () => {
    const index = readFileSync(join(root, "src/sw/index.ts"), "utf8");
    const exporter = readFileSync(join(root, "src/sw/export.ts"), "utf8");
    // index.ts 内で直接 cache.match を呼ぶのは、整合性検証関数（checkedFile）に渡す serveChecked 内の1箇所のみであることを確認する
    const reads = index.split("\n").filter((line) => /\.match\(/.test(line)).map((line) => line.trim());
    expect(reads).toEqual(["cached: () => cache.match(url),"]);
    expect(exporter).not.toMatch(/\bcaches?\.(?:match|open)\(/);
  });

  it.skipIf(!existsSync(join(dist, "sw.js")))("組み立てた sw.js の表は dist の中身と合い、HTML と sw.js を含まない", () => {
    const worker = readFileSync(join(dist, "sw.js"), "utf8");
    const hashes = new Set<string>();
    // ハッシュ表は esbuild の define で JSON として埋め込まれるため、64桁の16進ハッシュを抽出して dist/ の実ファイルと照合する
    for (const m of worker.matchAll(/"(\/[^"]+)":\s*"([0-9a-f]{64})"/g)) {
      const path = JSON.parse(`"${m[1]}"`) as string;
      expect(path.endsWith(".html") || path === "/sw.js", path).toBe(false);
      expect(createHash("sha256").update(readFileSync(join(dist, path))).digest("hex"), path).toBe(m[2]);
      hashes.add(path);
    }
    expect(hashes.has("/esbuild.wasm")).toBe(true);
    expect([...hashes].some((p) => p.startsWith("/m/") && p.endsWith(".js"))).toBe(true);
    expect([...hashes].some((p) => p.startsWith("/export-player/engine/"))).toBe(true);
  });
});
