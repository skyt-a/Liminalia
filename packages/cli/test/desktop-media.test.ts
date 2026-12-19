import { createCipheriv } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decryptAssetFile, encryptAsset, encryptFolder, isEncrypted } from "../src/encrypt.ts";

const { encryptedReader } = createRequire(import.meta.url)("../../desktop/asset-stream.cjs") as {
  encryptedReader(key: Buffer): (file: string, request: Request, type: string) => Promise<Response>;
};
const dir = mkdtempSync(join(tmpdir(), "liminalia-stream-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const key = Buffer.alloc(32, 9);
const asset = Buffer.alloc(2 * 1024 * 1024 + 37);
for (let i = 0; i < asset.length; i++) asset[i] = i % 251;
const request = (range?: string) => new Request("https://example.test/media", range ? { headers: { range } } : {});

describe("配布版の素材読み込み", () => {
  it.each(["small", "encrypted", "plain", "carry"])("%s は部分読み込みと全体読み込みが元のバイト列に一致する", async (kind) => {
    const file = join(dir, kind + ".webm");
    const original = kind === "small" ? asset.subarray(0, 245) : asset;
    const iv = Buffer.alloc(16, 255);
    const cipher = createCipheriv("aes-256-ctr", key, iv);
    const data = kind === "plain" ? original : kind === "carry" ? Buffer.concat([Buffer.from("LMEN"), iv, cipher.update(original), cipher.final()]) : encryptAsset(original, key, kind);
    writeFileSync(file, data);
    const read = encryptedReader(key);
    const size = original.length;
    await Promise.all([[0, 0], [1, 16], [16, 31], [31, 80], [45, size + 1], [size - 1, size - 1]].map(async ([from = 0, to = 0]) => {
      const res = await read(file, request("bytes=" + from + "-" + to), "video/webm");
      const part = original.subarray(from, to + 1);
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe("bytes " + from + "-" + (from + part.length - 1) + "/" + size);
      expect(res.headers.get("content-type")).toBe("video/webm");
      expect(Buffer.from(await res.arrayBuffer()).equals(part)).toBe(true);
    }));
    for (const r of ["bytes=-22", "bytes=" + (size - 22) + "-"]) {
      const response = await read(file, request(r), "video/webm");
      expect(Buffer.from(await response.arrayBuffer()).equals(original.subarray(-22))).toBe(true);
    }
    expect((await read(file, request("bytes=" + size + "-"), "video/webm")).status).toBe(416);
    const all = await read(file, request(), "video/webm");
    expect(all.status).toBe(200);
    expect(Buffer.from(await all.arrayBuffer()).equals(original)).toBe(true);
    const reader = (await read(file, request(), "video/webm")).body!.getReader();
    expect((await reader.read()).value!.length).toBeLessThanOrEqual(256 * 1024);
    await reader.cancel();
  });

  it("大容量ファイルを元と同じ形式で書き出し、二重処理を防ぎ、パッチの比較用に復号する", () => {
    const dest = mkdtempSync(join(dir, "build-"));
    const path = join(dest, "test.ogg");
    writeFileSync(path, asset);
    encryptFolder(dest, key);
    expect(isEncrypted(readFileSync(path))).toBe(true);
    encryptFolder(dest, key);
    expect(readFileSync(path).equals(encryptAsset(asset, key, "test.ogg"))).toBe(true);
    decryptAssetFile(path, key);
    decryptAssetFile(path, key);
    expect(readFileSync(path).equals(asset)).toBe(true);
  });
});
