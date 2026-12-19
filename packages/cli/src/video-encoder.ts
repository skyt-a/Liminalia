import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { renameSync, rmSync, statSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { VIDEO_FPS } from "./video-timeline.ts";

/**
 * lim shot --video の 1 セグメント（1 つの MP4 ファイル）をエンコードする ffmpeg ラッパー。
 * 映像フレーム（JPEG）は標準入力へ、音声（16bit 符号付きインターリーブ PCM）はローカル TCP（127.0.0.1）経由でストリーミングし、
 * フレーム画像を一時ディレクトリに溜めずにリアルタイムで書き出す。
 * 録画中は途中終了しても再生可能なフラグメント MP4 として書き出し、完了後にディスク空き容量があれば通常の faststart MP4 へリマックスする。
 */

/** 実行する ffmpeg コマンド名（テストでの差し替え用）。 */
export const FFMPEG = "ffmpeg";

/** ffmpeg が利用可能か確認し、見つからない場合はインストール案内付きのエラーを投げる（録画開始前に呼ぶ）。 */
export function requireFfmpeg(cmd = FFMPEG): void {
  const r = spawnSync(cmd, ["-version"], { encoding: "utf8", timeout: 15_000 });
  if (r.error || r.status !== 0) {
    throw new Error(`録画には ffmpeg が要りますが、見つかりません。入れてからもう一度実行してください（Mac は brew install ffmpeg、Linux は apt install ffmpeg、Windows は winget install ffmpeg）`);
  }
}

/** 使用する動画エンコーダ引数を返す（libx264 が利用可能なら H.264、なければ MPEG-4 にフォールバック）。 */
let codecArgs: string[] | null = null;
function videoCodec(): string[] {
  if (codecArgs) return codecArgs;
  const encoders = spawnSync(FFMPEG, ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout ?? "";
  // 録画しながらリアルタイムでエンコードするため高速プリセットを使う（静止場面が多いためファイルサイズの増加は抑えられる）
  codecArgs = /\blibx264\b/.test(encoders) ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21"] : ["-c:v", "mpeg4", "-q:v", "4"];
  return codecArgs;
}

/** 音声ストリームのフォーマット（16bit 符号付きリトルエンディアン、インターリーブ PCM）。 */
export interface AudioFormat {
  rate: number;
  channels: number;
}

/** ffmpeg に渡すコマンドライン引数を組み立てる（テストでの検証用）。audio が null なら音声なし。port は音声送信用ローカル TCP ポート番号。 */
export function ffmpegArgs(out: string, audio: (AudioFormat & { port: number }) | null, fps = VIDEO_FPS, codec = videoCodec()): string[] {
  const video = ["-thread_queue_size", "1024", "-f", "image2pipe", "-framerate", String(fps), "-c:v", "mjpeg", "-i", "-"];
  const sound = audio ? ["-thread_queue_size", "1024", "-f", "s16le", "-ar", String(audio.rate), "-ac", String(audio.channels), "-i", `tcp://127.0.0.1:${audio.port}`] : [];
  const maps = audio ? ["-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "160k"] : ["-map", "0:v:0"];
  // 幅と高さを偶数に切り捨て（H.264 yuv420p の制約）、キーフレーム間隔は 10 秒（フラグメント境界）に設定する
  return ["-v", "error", "-y", ...video, ...sound, ...maps, "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-pix_fmt", "yuv420p", ...codec, "-g", String(fps * 10), "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", out];
}

/** 1 セグメント分の MP4 ファイルを書き出す ffmpeg プロセス管理クラス。 */
export class SegmentWriter {
  /** 書き出した映像フレーム数。 */
  frames = 0;
  private readonly child: ChildProcess;
  private stderr = "";
  private readonly exited: Promise<number | null>;
  private socket: Socket | null = null;
  /** ffmpeg が音声用 TCP サーバーへ接続したら解決する Promise。 */
  private readonly connected: Promise<void>;
  private readonly pending: Buffer[] = [];
  private failed: string | null = null;

  private constructor(
    readonly out: string,
    private readonly server: Server | null,
    port: number,
    audio: AudioFormat | null,
  ) {
    // ターミナルの SIGINT（Ctrl+C）が直接 ffmpeg に伝わらないよう別プロセスグループで起動する（停止時は入力を閉じて正常終了させる。Windows は別コンソールが開くため detached にしない）
    this.child = spawn(FFMPEG, ffmpegArgs(out, audio ? { ...audio, port } : null), { stdio: ["pipe", "ignore", "pipe"], detached: process.platform !== "win32" });
    this.child.stderr!.on("data", (d: Buffer) => {
      this.stderr = (this.stderr + d.toString()).slice(-4000);
    });
    // 書き込み途中で ffmpeg が異常終了した場合も EPIPE では落とさず、プロセスの終了コードでエラーを検出する
    this.child.stdin!.on("error", () => undefined);
    this.exited = new Promise((resolve) => {
      this.child.once("close", (code) => resolve(code));
      this.child.once("error", (e) => {
        this.failed = e.message;
        resolve(-1);
      });
    });
    this.connected = new Promise((resolve) => {
      if (!server) return resolve();
      server.once("connection", (socket) => {
        socket.on("error", () => undefined);
        this.socket = socket;
        for (const b of this.pending.splice(0)) socket.write(b);
        resolve();
      });
    });
  }

  /** ffmpeg プロセスを起動する（音声ありの場合は先にローカル TCP サーバーを待受状態にする）。 */
  static async open(out: string, audio: AudioFormat | null): Promise<SegmentWriter> {
    let server: Server | null = null;
    let port = 0;
    if (audio) {
      server = createServer();
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      port = (server.address() as { port: number }).port;
    }
    return new SegmentWriter(out, server, port, audio);
  }

  /** ffmpeg が異常終了していればそのエラー理由を返す。正常稼働中または正常終了時は null。 */
  get error(): string | null {
    if (this.failed) return this.failed;
    if (this.child.exitCode !== null && this.child.exitCode !== 0) return this.reason();
    return null;
  }

  /** 書き込み待ちバッファの合計バイト数（ffmpeg のエンコードが追いつかない場合に増加する）。 */
  get backlog(): number {
    return (this.child.stdin?.writableLength ?? 0) + (this.socket?.writableLength ?? this.pending.reduce((n, b) => n + b.length, 0));
  }

  /** 映像フレーム（JPEG）を 1 フレーム書き込む。 */
  writeFrame(jpeg: Buffer): void {
    if (this.child.exitCode !== null) return;
    this.child.stdin!.write(jpeg);
    this.frames++;
  }

  /** 音声データ（PCM）を書き込む。 */
  writeAudio(pcm: Buffer): void {
    if (pcm.length === 0) return;
    if (this.socket) this.socket.write(pcm);
    else this.pending.push(pcm);
  }

  private reason(): string {
    return this.stderr.trim().split("\n").slice(-3).join(" ");
  }

  /**
   * 入力ストリームを閉じて ffmpeg のエンコード完了を待つ。
   * tidy が true かつ十分な空き容量がある場合は faststart 付き通常 MP4 へリマックスする（失敗時や容量不足時はフラグメント MP4 のまま残す）。
   */
  async close(tidy: boolean, freeBytes: () => number): Promise<void> {
    this.child.stdin!.end();
    // 短いセグメントでは ffmpeg が音声用 TCP ポートへ接続する前に映像入力が終わることがあるため、接続完了またはプロセス終了を待ってからソケットを閉じる
    await Promise.race([this.connected, this.exited]);
    this.socket?.end();
    const code = await this.exited;
    this.server?.close();
    if (code !== 0) throw new Error(`ffmpeg で動画にできませんでした: ${this.failed ?? this.reason()}`);
    if (!tidy) return;
    let size = 0;
    try {
      size = statSync(this.out).size;
    } catch {
      // 出力ファイルが存在しない場合はリマックスをスキップする
      return;
    }
    if (freeBytes() < size * 1.1 + 64 * 1024 * 1024) return;
    const tmp = `${this.out}.tidy.mp4`;
    const r = spawnSync(FFMPEG, ["-v", "error", "-y", "-i", this.out, "-map", "0", "-c", "copy", "-movflags", "+faststart", tmp], { encoding: "utf8" });
    if (r.status === 0) renameSync(tmp, this.out);
    else rmSync(tmp, { force: true });
  }

  /** エンコードを強制中断する（書き込み済みの部分まではフラグメント MP4 として再生可能な状態で残る）。 */
  kill(): void {
    this.child.stdin?.end();
    this.socket?.destroy();
    this.server?.close();
  }
}
