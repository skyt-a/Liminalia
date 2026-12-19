import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, type Stats } from "node:fs";
import { extname, join, resolve } from "node:path";
import { containedPath } from "@liminalia/project/contained-path";
import { storeDir } from "./store-dir.ts";
import { imageHeadSize } from "./image-head.ts";
import type { StudioWorkspace } from "./workspace.ts";

export interface AssetThumbResult {
  data: Uint8Array;
  mime: string;
  etag: string;
}

const RASTER = /\.(png|jpe?g|webp|gif)$/i;
const MAX_MEMORY = 400;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_CONCURRENT = 6;
const MIN_SIZE = 32;
const MAX_SIZE = 1024;

const memory = new Map<string, AssetThumbResult>();
let memoryBytes = 0;
interface PendingThumb {
  wait: Promise<AssetThumbResult | null>;
  controller: AbortController;
  clients: number;
}
const inflight = new Map<string, PendingThumb>();

let running = 0;
const queue = new Set<() => void>();

function acquire(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (running < MAX_CONCURRENT) {
    running++;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const cancel = () => {
      queue.delete(start);
      resolve(false);
    };
    const start = () => {
      signal.removeEventListener("abort", cancel);
      resolve(true);
    };
    queue.add(start);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

function release(): void {
  const next = queue.values().next().value;
  if (next) {
    queue.delete(next);
    next();
  } else running--;
}

function remember(key: string, value: AssetThumbResult): void {
  const bytes = value.data.byteLength;
  if (bytes > MAX_BYTES) return;
  const old = memory.get(key);
  if (old) {
    memoryBytes -= old.data.byteLength;
    memory.delete(key);
  }
  memory.set(key, value);
  memoryBytes += bytes;
  while (memory.size > MAX_MEMORY || memoryBytes > MAX_BYTES) {
    const oldest = memory.keys().next().value!;
    memoryBytes -= memory.get(oldest)!.data.byteLength;
    memory.delete(oldest);
  }
}

function runExec(cmd: string, args: string[], signal: AbortSignal): Promise<boolean> {
  return new Promise((resolveDone) => {
    try {
      execFile(cmd, args, { timeout: 15_000, signal }, (err) => resolveDone(!err));
    } catch {
      // スマホ版 Service Worker など `child_process` が利用できない環境ではクライアント側の縮小処理へフォールバックする
      resolveDone(false);
    }
  });
}

function mimeForExt(ext: string): string {
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/png";
}

/**
 * サーバー側で画像素材の縮小サムネイルを生成・キャッシュして返す（`.liminalia/thumb-cache`）。
 * - 既に目標サイズ以下の画像は変換プロセスを起動せず元ファイルをそのまま返す
 * - macOS では `sips`、その他環境では `ffmpeg` を使用し、透過を含み得る立ち絵・一般画像は PNG、背景や元が JPEG の画像は軽量な JPEG で保存する
 * - 変換ツールを利用できない環境（スマホ版 Service Worker など）では null を返し、クライアント側の縮小表示に委ねる
 */
export async function assetThumb(ws: StudioWorkspace, kind: string, relPath: string, rawSize: number, signal?: AbortSignal, knownTag?: string): Promise<AssetThumbResult | { notModified: true; etag: string } | null> {
  if (signal?.aborted) return null;
  if (!kind || kind.includes("/") || kind.includes("\\") || kind.includes("..")) return null;
  if (!relPath || !RASTER.test(relPath)) return null;
  const size = Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(rawSize || 256)));
  const root = resolve(ws.project.paths.assets, kind);
  const full = resolve(root, relPath);
  if (!containedPath(root, full)) return null;

  let st;
  try {
    st = statSync(full);
    if (!st.isFile()) return null;
  } catch {
    // 対象ファイルが存在しない、または読み取れない場合
    return null;
  }

  const key = createHash("sha256").update(`${full}|${st.ino}|${st.size}|${st.mtimeMs}|${st.ctimeMs}|${size}`).digest("hex").slice(0, 24);
  const etag = `"t-${key}"`;
  if (knownTag === etag) return { notModified: true, etag };
  const hit = memory.get(key);
  if (hit) {
    memory.delete(key);
    memory.set(key, hit);
    return hit;
  }

  let pending = inflight.get(key);
  if (!pending) {
    const controller = new AbortController();
    const wait = buildThumb(ws, kind, full, st, size, key, controller.signal).finally(() => {
      if (inflight.get(key)?.wait === wait) inflight.delete(key);
    });
    pending = { controller, wait, clients: 0 };
    inflight.set(key, pending);
  }
  // 同じ素材を複数ペインで開いているときは、最後の要求が切れた場合だけ変換を中止する。
  const job = pending;
  job.clients++;
  const cancel = () => {
    if (--job.clients === 0 && inflight.get(key) === job) {
      inflight.delete(key);
      job.controller.abort();
    }
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const result = await job.wait;
    return signal?.aborted ? null : result;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

async function buildThumb(
  ws: StudioWorkspace,
  kind: string,
  full: string,
  stat: Stats,
  size: number,
  key: string,
  signal: AbortSignal,
): Promise<AssetThumbResult | null> {
  const ext = extname(full).toLowerCase();
  const head = imageHeadSize(full, stat.mtimeMs, stat.size, stat);
  if (head && stat.size <= MAX_BYTES && Math.max(head.width, head.height) <= size) {
    try {
      const result: AssetThumbResult = { data: readFileSync(full), mime: mimeForExt(ext), etag: `"t-${key}"` };
      remember(key, result);
      return result;
    } catch {
      // 元ファイルの読み込みに失敗した場合はフォールバックへ委ねる
      return null;
    }
  }

  const opaque = kind === "backgrounds" || ext === ".jpg" || ext === ".jpeg";
  const outExt = opaque ? "jpg" : "png";
  const outMime = opaque ? "image/jpeg" : "image/png";
  // キャッシュディレクトリ（`.liminalia/thumb-cache`）がシンボリックリンクの場合は読み書きせずクライアント側縮小に委ねる（./store-dir.ts）
  const cacheDir = storeDir(ws.project.root, ".liminalia", "thumb-cache");
  if (cacheDir === null) return null;
  const cachePath = join(cacheDir, `${key}.${outExt}`);

  // 参照中に消えたキャッシュは作り直す。巨大なファイルやリンクを読み込まない。
  const cached = (): AssetThumbResult | null => {
    try {
      const st = lstatSync(cachePath, { throwIfNoEntry: false });
      if (!st?.isFile() || !st.size || st.size > MAX_BYTES) return null;
      const data = readFileSync(cachePath);
      if (!data.length) return null;
      const result = { data, mime: outMime, etag: `"t-${key}"` };
      remember(key, result);
      return result;
    } catch {
      // 読み込み中にファイルが変更された場合は生成へ進む。
      return null;
    }
  };
  const hit = cached();
  if (hit) return hit;

  if (!await acquire(signal)) return null;
  try {
    if (signal.aborted) return null;
    // 待機中に別のプロセスが生成した場合も再利用する。
    const ready = cached();
    if (ready) return ready;
    try {
      mkdirSync(cacheDir, { recursive: true });
    } catch {
      // 読み取り専用環境等でキャッシュディレクトリを作成できない場合はクライアント側縮小に委ねる
      return null;
    }

    const tmpPath = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.${outExt}`;
    let ok = false;
    if (process.platform === "darwin") {
      const args = opaque
        ? ["-Z", String(size), "-s", "format", "jpeg", "-s", "formatOptions", "80", full, "--out", tmpPath]
        : ["-Z", String(size), "-s", "format", "png", full, "--out", tmpPath];
      ok = await runExec("/usr/bin/sips", args, signal);
    }
    if (!ok && !signal.aborted) {
      const scaleFilter = `scale='min(${size},iw)':'min(${size},ih)':force_original_aspect_ratio=decrease`;
      const args = opaque
        ? ["-y", "-loglevel", "error", "-i", full, "-vf", scaleFilter, "-vframes", "1", "-q:v", "5", tmpPath]
        : ["-y", "-loglevel", "error", "-i", full, "-vf", scaleFilter, "-vframes", "1", tmpPath];
      ok = await runExec("ffmpeg", args, signal);
    }
    if (signal.aborted || !ok || !existsSync(tmpPath)) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // 一時ファイルの削除失敗は無視する
      }
      return null;
    }

    const data = readFileSync(tmpPath);
    try {
      // 並行リクエストが先にキャッシュを配置していなければアトミックにリネームして保存する
      if (!existsSync(cachePath)) {
        renameSync(tmpPath, cachePath);
      } else {
        unlinkSync(tmpPath);
      }
    } catch {
      // キャッシュ配置に失敗した場合は一時ファイルのみ掃除して生成済みデータはそのまま返す
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // 一時ファイルの削除失敗は無視する
      }
    }
    if (data.length === 0) return null;
    const result: AssetThumbResult = { data, mime: outMime, etag: `"t-${key}"` };
    remember(key, result);
    return result;
  } finally {
    release();
  }
}
