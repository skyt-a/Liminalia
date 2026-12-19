import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { MEDIA_EXTENSIONS, readLoopTags } from "@liminalia/lang";
import { managedPath } from "./managed-path.ts";
import { StudioError, type StudioWorkspace } from "./workspace.ts";

const run = promisify(execFile);
const AUDIO_EXT = new Set<string>(MEDIA_EXTENSIONS.audio);

export const AUDIO_COMPRESS_FORMATS = ["opus", "m4a"] as const;
export type AudioCompressFormat = (typeof AUDIO_COMPRESS_FORMATS)[number];

export const AUDIO_COMPRESS_BITRATES = ["64k", "96k", "128k", "192k"] as const;
export type AudioCompressBitrate = (typeof AUDIO_COMPRESS_BITRATES)[number];

export interface AudioCompressPreviewResult {
  data: Buffer;
  ext: ".ogg" | ".m4a";
  mime: "audio/ogg" | "audio/mp4";
  originalBytes: number;
  hasLoop: boolean;
}

/** ファイル先頭 256 KB から OGG ループタグ（秒）を読み取る。openSync がない環境（スマホ版の Service Worker など）では undefined を返す。 */
function readAudioLoop(file: string): { start?: number; end?: number } | undefined {
  const open = Reflect.get(fs, "openSync") as typeof fs.openSync | undefined;
  const read = Reflect.get(fs, "readSync") as typeof fs.readSync | undefined;
  const close = Reflect.get(fs, "closeSync") as typeof fs.closeSync | undefined;
  if (!open || !read || !close) return undefined;
  let fd: number | null = null;
  try {
    fd = open(file, "r");
    const head = new Uint8Array(256 * 1024);
    const n = read(fd, head, 0, head.length, 0);
    return readLoopTags(head.subarray(0, n)) ?? undefined;
  } catch {
    // OGG 以外の形式や読み取り失敗時はループタグなしとして扱う
    return undefined;
  } finally {
    if (fd !== null) close(fd);
  }
}

function opusLoopTags(loop: { start?: number; end?: number }): string[] {
  const at = (seconds: number) => String(Math.round(seconds * 48000));
  const start = loop.start ?? 0;
  return [
    "-metadata:s:a:0",
    `LOOPSTART=${at(start)}`,
    "-metadata:s:a:0",
    `LOOPLENGTH=${loop.end !== undefined ? at(loop.end - start) : ""}`,
    "-metadata:s:a:0",
    "LOOPEND=",
  ];
}

let tmpSeq = 0;

/**
 * 音声素材を ffmpeg で一時圧縮してプレビューデータを返す（プロジェクト内の元ファイルは変更しない）。
 * 実際の差し替えはクライアント側で聴き比べた後に POST /assets/replace を呼んで行う。
 */
export async function compressAudioPreview(
  ws: StudioWorkspace,
  kind: string,
  path: string,
  format: AudioCompressFormat,
  bitrate: AudioCompressBitrate,
): Promise<AudioCompressPreviewResult> {
  if (!/^[A-Za-z0-9_-]+$/.test(kind)) throw new StudioError(400, `素材の種類として使えない名前です: ${kind}`);
  const src = managedPath(ws.project.paths.assets, `${kind}/${path}`, "素材");
  if (!existsSync(src)) throw new StudioError(404, `${kind}/${path} がありません`);
  const st = statSync(src);
  if (!st.isFile()) throw new StudioError(400, `${kind}/${path} はファイルではありません`);
  if (!AUDIO_EXT.has(extname(src).toLowerCase())) throw new StudioError(400, "音声ファイルではありません");

  const ext = format === "opus" ? ".ogg" : ".m4a";
  const codec = format === "opus" ? "libopus" : "aac";
  const mime = format === "opus" ? "audio/ogg" : "audio/mp4";
  const loop = readAudioLoop(src);
  const tags = format === "opus" && loop ? opusLoopTags(loop) : [];
  const out = join(tmpdir(), `liminalia-compress-${process.pid ?? 0}-${Date.now()}-${++tmpSeq}${ext}`);
  try {
    try {
      await run("ffmpeg", ["-y", "-v", "error", "-i", src, "-vn", "-c:a", codec, "-b:a", bitrate, ...tags, out], { timeout: 120_000 });
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      const noNode = typeof process === "undefined" || typeof process.versions?.node !== "string";
      if (err?.code === "ENOENT" || noNode) {
        throw new StudioError(501, "音声の圧縮には ffmpeg が必要です");
      }
      throw new StudioError(422, "音声を圧縮できませんでした。ファイル形式が破損していないか確認してください");
    }
    const data = readFileSync(out);
    return { data, ext, mime, originalBytes: st.size, hasLoop: loop !== undefined };
  } finally {
    rmSync(out, { force: true });
  }
}
