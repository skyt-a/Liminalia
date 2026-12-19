import * as fs from "node:fs";
import { imageSize } from "@liminalia/lang";

/** JPEG は必要に応じてマーカー単位で読み進める。PNG・WebP・GIF は 32 バイト以内で寸法が分かる。 */
const HEAD_BYTES = 4096;
const FAST_HEAD_BYTES = 32;
const JPEG = /\.jpe?g$/i;
const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const MAX_KNOWN = 20_000;
/** 同期読み取りで使い回す共有バッファ。 */
const SCRATCH = new Uint8Array(HEAD_BYTES);

type Size = { width: number; height: number } | null;
/** 画像サイズのメモリキャッシュ（パス → mtime とファイルサイズが一致する間は再読み取りしない）。 */
const known = new Map<string, { mtime: number; bytes: number; ctime: number | undefined; size: Size }>();

/**
 * 素材一覧に付与する画像のピクセル寸法を取得する（SVG や破損ファイルなど読み取れない場合は null）。
 * ファイル全体を読まず `openSync` で先頭ヘッダのみを読み取る。`openSync` がない環境（スマホ版 Service Worker の仮想 FS）では null を返す。
 */
export function imageHeadSize(path: string, mtime: number, bytes: number, stat?: Pick<fs.Stats, "nlink" | "dev" | "ino" | "ctimeMs">): Size {
  if (!IMAGE.test(path)) return null;
  // ハードリンクは同じ実体の寸法を共有する。仮想 FS など識別できない環境ではパスで管理する。
  const key = stat && stat.nlink > 1 && stat.ino > 0 && Number.isSafeInteger(stat.ino) ? `\0${stat.dev}/${stat.ino}/${stat.ctimeMs}` : path;
  const hit = known.get(key);
  if (hit && hit.mtime === mtime && hit.bytes === bytes && hit.ctime === stat?.ctimeMs) return hit.size;
  const size = readSize(path);
  known.set(key, { mtime, bytes, ctime: stat?.ctimeMs, size });
  if (known.size > MAX_KNOWN) {
    const oldest = known.keys().next().value;
    if (oldest !== undefined) known.delete(oldest);
  }
  return size;
}

function readSize(path: string): Size {
  const open = Reflect.get(fs, "openSync") as typeof fs.openSync | undefined;
  const read = Reflect.get(fs, "readSync") as typeof fs.readSync | undefined;
  const close = Reflect.get(fs, "closeSync") as typeof fs.closeSync | undefined;
  if (!open || !read || !close) return null;
  let fd: number | null = null;
  try {
    fd = open(path, "r");
    const readAt = (at: number) => {
      const want = at === 0 && !JPEG.test(path) ? FAST_HEAD_BYTES : HEAD_BYTES;
      const got = read(fd!, SCRATCH, 0, want, at);
      return SCRATCH.subarray(0, got);
    };
    return imageSize(readAt(0), readAt);
  } catch {
    return null;
  } finally {
    if (fd !== null) close(fd);
  }
}
