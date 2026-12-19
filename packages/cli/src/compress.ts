import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { cpus } from "node:os";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { readLoopTags } from "@liminalia/lang";
import { fileImageSize } from "@liminalia/project/asset-copy";
import { hashFile } from "./encrypt.ts";

const run = promisify(execFile);

/**
 * ビルド時のアセット再圧縮・縮小処理（liminalia.json の build.mobile / build.browser.compress / build.desktop.compress。非可逆変換のため既定では無効）。
 * - 音声（bgm, sound, voice）: ffmpeg で指定ビットレートの AAC（.m4a）または Opus（.ogg）へ変換する。
 * - 画像（backgrounds, characters, image）: cwebp で指定品質の WebP へ変換する。
 * 拡張子が変わるファイルについては旧パス → 新パスの対応表を返す（ランタイム側で project/assets-renamed.json を参照して解決する）。
 * 変換後のサイズが元ファイル以上になった場合は元ファイルを維持する。変換結果はコンテンツハッシュと設定値をキーにして cacheDir にキャッシュし、次回以降のビルドで再利用する。
 *
 * 画像のリサイズ（images.scale）:
 * - 0 < scale < 1 が指定された場合、scaleFolders（既定は backgrounds と characters）配下の画像の縦横ピクセル数を指定倍率に縮小する（モバイル端末等での容量および描画負荷の削減用）。
 * - ランタイム側は project/assets-scale.json（元パス → [元幅, 元高, 縮小幅, 縮小高]）を参照し、元の論理サイズとして描画する（@liminalia/web の asset-scale.ts）。UI 画像（image）は 9-slice の角サイズ（imageSlice）をピクセル単位で指定するため既定では縮小対象に含めない。
 *
 * ループタグの引き継ぎ:
 * - OGG に埋め込まれた LOOPSTART / LOOPLENGTH / LOOPEND（サンプル数単位）は、AAC（.m4a）変換時に失われ、Opus 変換時にはサンプルレートが 48000 Hz 固定に変わるため値がずれる。
 * - そのため変換前に元ファイルから秒単位でループ位置を読み取って loops に返し（ランタイム側は project/audio-loops.json をファイル内タグより優先参照する）、Opus 変換時には 48000 Hz 基準のサンプル数に換算したタグを再埋め込みする。
 */
export interface MobileCompression {
  audio?: { format?: "m4a" | "opus"; bitrate?: string; folders?: string[] };
  images?: { format?: "webp"; quality?: number; folders?: string[]; scale?: number; scaleFolders?: string[] };
}

/** 画像リサイズ（images.scale）の対象とする既定のアセットフォルダ一覧（背景と立ち絵）。 */
export const SCALE_FOLDERS = ["backgrounds", "characters"];

/** 音声ループ区間（秒単位）。 */
export interface LoopPoints {
  start?: number;
  end?: number;
}

export interface CompressResult {
  /** 圧縮処理を適用したアセットディレクトリ（引数の assetsDir）。 */
  dir: string;
  /** 拡張子変更によるパスの対応表（assets からの相対パス。例: "voice/a.ogg" → "voice/a.m4a"）。 */
  renamed: Record<string, string>;
  /** 圧縮した音声のうち元ファイルにループタグが埋め込まれていたもののループ位置（元パス "bgm/a.ogg" → 秒単位のループ位置）。 */
  loops: Record<string, LoopPoints>;
  /** リサイズした画像のサイズ対応表（元パス "characters/a.png" → [元幅, 元高, 縮小幅, 縮小高]）。 */
  scaled: Record<string, [number, number, number, number]>;
  audio: { files: number; before: number; after: number };
  images: { files: number; before: number; after: number };
}

const AUDIO_EXT = new Set([".ogg", ".mp3", ".wav", ".m4a", ".aac", ".flac", ".opus"]);
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg"]);

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory() || (entry.isSymbolicLink() && statSync(p).isDirectory())) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** assetsDir（assets/<種別>/…）配下のアセットをインプレースで圧縮・リサイズする。 */
export async function compressAssets(assetsDir: string, o: MobileCompression, cacheDir: string): Promise<CompressResult> {
  const result: CompressResult = { dir: assetsDir, renamed: {}, loops: {}, scaled: {}, audio: { files: 0, before: 0, after: 0 }, images: { files: 0, before: 0, after: 0 } };
  mkdirSync(cacheDir, { recursive: true });
  type Job = { file: string; kind: "audio" | "images"; ext: string; args: (input: string, output: string) => [string, string[]]; key: string; loop?: LoopPoints; size?: [number, number, number, number] };
  const jobs: Job[] = [];
  if (o.audio) {
    const head = new Uint8Array(256 * 1024);
    const format = o.audio.format ?? "m4a";
    const bitrate = o.audio.bitrate ?? (format === "opus" ? "48k" : "64k");
    const ext = format === "opus" ? ".ogg" : ".m4a";
    const codec = format === "opus" ? "libopus" : "aac";
    for (const folder of o.audio.folders ?? ["bgm", "se", "voice"]) {
      for (const file of walk(join(assetsDir, folder))) {
        if (!AUDIO_EXT.has(extname(file).toLowerCase())) continue;
        const loop = loopOf(file, head);
        // Opus 変換時は 48000 Hz 基準のサンプル数でループタグを書き直す（元タグが別サンプルレートのままコピーされるのを防ぐため）。キャッシュキーも区別する
        const tags = format === "opus" && loop ? opusLoopTags(loop) : [];
        const key = `${format}-${bitrate}${tags.length > 0 ? "-loop48k" : ""}`;
        jobs.push({ file, kind: "audio", ext, key, ...(loop ? { loop } : {}), args: (i, out) => ["ffmpeg", ["-y", "-v", "error", "-i", i, "-vn", "-c:a", codec, "-b:a", bitrate, ...tags, out]] });
      }
    }
  }
  if (o.images) {
    const quality = o.images.quality ?? 80;
    const scale = o.images.scale;
    if (scale !== undefined && !(scale > 0 && scale <= 1)) throw new Error(`画像の縮小倍率（scale）は 0 より大きく 1 以下の数値で指定してください: ${scale}`);
    const scaleFolders = new Set(o.images.scaleFolders ?? SCALE_FOLDERS);
    for (const folder of o.images.folders ?? ["backgrounds", "characters", "images"]) {
      for (const file of walk(join(assetsDir, folder))) {
        const ext = extname(file).toLowerCase();
        // 既存の WebP 画像はリサイズ対象の場合のみ再エンコードする（等倍での再圧縮は画質劣化するだけのためスキップ）
        const resizable = scale !== undefined && scale < 1 && scaleFolders.has(folder);
        if (!IMAGE_EXT.has(ext) && !(ext === ".webp" && resizable)) continue;
        // リサイズ後のピクセルサイズを算出する（丸め結果が元サイズと変わらない場合はリサイズ指定を省略）
        const size = resizable ? fileImageSize(file) : null;
        const to = size ? ([Math.max(1, Math.round(size.width * scale!)), Math.max(1, Math.round(size.height * scale!))] as const) : null;
        const resize = size && to && (to[0] !== size.width || to[1] !== size.height) ? { size: [size.width, size.height, to[0], to[1]] as [number, number, number, number] } : {};
        if (ext === ".webp" && !resize.size) continue;
        const extra = resize.size ? ["-resize", String(resize.size[2]), String(resize.size[3])] : [];
        jobs.push({ file, kind: "images", ext: ".webp", key: `webp-${quality}${resize.size ? `-${resize.size[2]}x${resize.size[3]}` : ""}`, ...resize, args: (i, out) => ["cwebp", ["-quiet", "-q", String(quality), "-alpha_q", "100", ...extra, i, "-o", out]] });
      }
    }
  }
  // 同一内容・同一設定の素材は同じ変換を待つ。別のビルドと一時名を共有しない。
  const pending = new Map<string, Promise<void>>();
  async function encode(job: Job, cached: string) {
    const tmp = `${cached}.tmp-${randomUUID()}${job.ext}`;
    const [cmd, args] = job.args(job.file, tmp);
    try {
      await run(cmd, args);
      renameSync(tmp, cached);
    } catch (cause) {
      rmSync(tmp, { force: true });
      throw new Error(`${relative(assetsDir, job.file)} の圧縮に失敗しました。ファイル形式が破損していないか確認してください`, { cause });
    } finally {
      pending.delete(cached);
    }
  }
  // 並列実行数は論理 CPU コア数を上限とする
  let next = 0;
  const worker = async () => {
    for (;;) {
      const job = jobs[next++];
      if (!job) return;
      const before = statSync(job.file).size;
      const hash = hashFile(job.file, "sha1").toString("hex");
      const cached = join(cacheDir, `${hash}-${job.key}${job.ext}`);
      if (!existsSync(cached)) {
        let work = pending.get(cached);
        if (!work) pending.set(cached, work = encode(job, cached));
        await work;
      }
      const after = statSync(cached).size;
      const stat = result[job.kind];
      stat.files++;
      stat.before += before;
      const target = join(dirname(job.file), `${basename(job.file, extname(job.file))}${job.ext}`);
      // 圧縮後にサイズが増加した場合や、変換後の同名ファイル（a.png と a.jpg の競合など）が既に存在する場合は元ファイルを維持する
      if (after >= before || (target !== job.file && existsSync(target))) {
        stat.after += before;
        continue;
      }
      stat.after += after;
      copyFileSync(cached, target);
      if (target !== job.file) rmSync(job.file);
      const rel = (p: string) => relative(assetsDir, p).split(sep).join("/");
      if (target !== job.file) result.renamed[rel(job.file)] = rel(target);
      if (job.loop) result.loops[rel(job.file)] = job.loop;
      if (job.size) result.scaled[rel(job.file)] = job.size;
    }
  };
  // 失敗時も進行中の子プロセスを残したまま出力先を片付けない。
  const workers = await Promise.allSettled(Array.from({ length: Math.min(jobs.length, Math.max(1, cpus().length)) }, () => worker().catch((error) => {
    next = jobs.length;
    throw error;
  })));
  for (const res of workers) if (res.status === "rejected") throw res.reason;
  return result;
}

/** 音声ファイルに埋め込まれたループタグ（OGG の LOOPSTART 等）を秒単位で読み取る（@liminalia/lang の readLoopTags）。タグが無ければ undefined。 */
function loopOf(file: string, head: Uint8Array): LoopPoints | undefined {
  // メタデータタグはファイル先頭にあるため先頭 256 KB のみ読み込む（readLoopTags の走査範囲と同じ）
  const fd = openSync(file, "r");
  try {
    const n = readSync(fd, head, 0, head.length, 0);
    return readLoopTags(head.subarray(0, n)) ?? undefined;
  } finally {
    closeSync(fd);
  }
}

/** Opus（48000 Hz）用のループタグを書き込む ffmpeg 引数配列を生成する（元の LOOPEND は削除し、LOOPSTART と LOOPLENGTH に統一する）。 */
export function opusLoopTags(loop: LoopPoints): string[] {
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

/** 設定された圧縮処理に必要な外部コマンド（ffmpeg / cwebp）のうち、環境にインストールされていないコマンド名の配列を返す。 */
export async function missingTools(o: MobileCompression): Promise<string[]> {
  const out: string[] = [];
  const has = async (cmd: string, args: string[]) => {
    try {
      await run(cmd, args);
      return true;
    } catch {
      // コマンド実行に失敗した場合は未インストールとみなす（呼び出し側で導入手順を案内する）
      return false;
    }
  };
  if (o.audio && !(await has("ffmpeg", ["-version"]))) out.push("ffmpeg");
  if (o.images && !(await has("cwebp", ["-version"]))) out.push("cwebp");
  return out;
}
