import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StudioWorkspace } from "../src/server/workspace.ts";
import { imageHeadSize } from "../src/server/image-head.ts";
import { assetThumb } from "../src/server/thumbs.ts";

const convert = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: convert }));

let root: string, images: string, ws: StudioWorkspace;
const png = (width: number) => {
  const b = Buffer.alloc(32);
  b.write("PNG", 1);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(32, 20);
  return b;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "studio-thumbnails-"));
  images = join(root, "assets/images");
  mkdirSync(images, { recursive: true });
  ws = { project: { root, paths: { assets: join(root, "assets") } } } as StudioWorkspace;
  convert.mockReset();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("寸法が小さければ変換せず、同じ版の再取得ではデータを作らない", async () => {
  const path = join(images, "small.png");
  writeFileSync(path, png(64));
  const first = await assetThumb(ws, "images", "small.png", 128);
  expect(first).toMatchObject({ mime: "image/png", data: png(64) });
  expect(await assetThumb(ws, "images", "small.png", 128, undefined, first!.etag)).toEqual({ notModified: true, etag: first!.etag });
  expect(convert).not.toHaveBeenCalled();
  expect(await assetThumb(ws, "images", "../small.png", 128)).toBeNull();
});

it("同じ画像の変換は共有し、全員が中止したときだけ処理を止める", async () => {
  writeFileSync(join(images, "big.png"), png(1920));
  const a = new AbortController(), b = new AbortController();
  let complete!: () => void;
  let signal!: AbortSignal;
  convert.mockImplementation((_cmd, args, opts, cb) => {
    signal = opts.signal;
    signal.addEventListener("abort", () => cb(new Error("abort")), { once: true });
    complete = () => {
      writeFileSync(args.at(-1), png(128));
      cb(null);
    };
  });
  const request = (s: AbortSignal) => assetThumb(ws, "images", "big.png", 128, s);
  const one = request(a.signal), two = request(b.signal);
  await Promise.resolve();
  expect(convert).toHaveBeenCalledTimes(1);
  a.abort();
  expect(signal.aborted).toBe(false);
  complete();
  expect(await one).toBeNull();
  expect(await two).toMatchObject({ data: png(128) });
  const third = assetThumb(ws, "images", "big.png", 256, b.signal);
  await Promise.resolve();
  b.abort();
  expect(signal.aborted).toBe(true);
  expect(await third).toBeNull();
});

it("長いメタデータがある JPEG でも画像本体を全て読み込まず寸法を得る", () => {
  const path = join(images, "large.jpg");
  const data = Buffer.alloc(60016);
  data.set([255, 216, 255, 225, 234, 96]);
  data.set([255, 192, 0, 10, 8, 4, 56, 7, 128], 60004);
  writeFileSync(path, data);
  const st = statSync(path);
  expect(imageHeadSize(path, st.mtimeMs, st.size, st)).toEqual({ width: 1920, height: 1080 });
});
