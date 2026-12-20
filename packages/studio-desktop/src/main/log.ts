import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, truncateSync } from "node:fs";
import { dirname } from "node:path";

/**
 * アプリケーションログのファイル出力モジュール。アプリ本体のイベントと各開発サーバーの出力をタイムスタンプ付きで単一ファイルへ追記する。
 * 「ヘルプ → ログを開く」から参照可能。ファイルサイズが上限（5MB）を超えた場合は直前世代を .old.log にローテーションする。
 */
export const LOG_LIMIT = 5_000_000;

export interface EchoStream {
  readonly destroyed?: boolean;
  readonly writableEnded?: boolean;
  on(event: "error" | "close", listener: (err?: unknown) => void): unknown;
  write(chunk: string): boolean;
}

export interface OpenLogOptions {
  /** ローテーションを行うファイルサイズ上限（バイト）。既定は LOG_LIMIT（5 MB）。 */
  limit?: number;
  /** 標準出力エコー先ストリーム（主にテスト用）。既定は process.stdout。 */
  stdout?: EchoStream;
}

let file: string | null = null;
let limit = LOG_LIMIT;
let size = 0;
let echoStream: EchoStream = process.stdout;
const attachedStreams = new WeakSet<EchoStream>();
const brokenStreams = new WeakSet<EchoStream>();

function rotatedPath(path: string): string {
  return path.endsWith(".log") ? path.replace(/\.log$/, ".old.log") : `${path}.old`;
}

function rotate(path: string): boolean {
  if (!existsSync(path)) {
    size = 0;
    return true;
  }
  try {
    renameSync(path, rotatedPath(path));
    size = 0;
    return true;
  } catch {
    // .old.log が開かれている等でリネームできない場合は現在ファイルを空にして膨張を防ぐ
  }
  try {
    truncateSync(path, 0);
    size = 0;
    return true;
  } catch {
    // 切り詰めもできない場合は上位に false を返し、超過したファイルへの追記を抑止する
    return false;
  }
}

function echo(out: string): void {
  const stream = echoStream;
  if (brokenStreams.has(stream)) return;
  if (stream.destroyed || stream.writableEnded) {
    brokenStreams.add(stream);
    return;
  }
  if (!attachedStreams.has(stream)) {
    attachedStreams.add(stream);
    stream.on("error", () => {
      brokenStreams.add(stream);
    });
    stream.on("close", () => {
      brokenStreams.add(stream);
    });
  }
  try {
    stream.write(out);
  } catch {
    // 標準出力が切断・終了している場合は以降のエコーを止める（EPIPE の再帰を防ぐ）
    brokenStreams.add(stream);
  }
}

function fitEntry(out: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(out, "utf8");
  if (buf.length <= maxBytes) return out;
  if (maxBytes === 1) return "\n";
  let end = maxBytes - 1;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  return `${buf.subarray(0, end).toString("utf8")}\n`;
}

export function openLog(path: string, options?: OpenLogOptions): void {
  file = path;
  limit = options?.limit ?? LOG_LIMIT;
  size = 0;
  echoStream = options?.stdout ?? process.stdout;
  mkdirSync(dirname(path), { recursive: true });
  try {
    if (existsSync(path)) {
      const current = statSync(path).size;
      if (current > limit) {
        if (!rotate(path)) size = current;
      } else {
        size = current;
      }
    }
  } catch {
    // ローテーションに失敗した場合は既存ファイルへの追記を継続する
  }
}

export function logFile(): string | null {
  return file;
}

function stamp(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** source は出力元ラベル（「アプリ」やプロジェクト名など）。複数行テキストは各行にタイムスタンプとラベルを付与する。 */
export function log(source: string, text: string): void {
  const lines = text.replace(/\r/g, "").replace(/\n+$/, "").split("\n");
  const out = lines.map((l) => `${stamp()} [${source}] ${l}`).join("\n") + "\n";
  if (process.env.LIMINALIA_STUDIO_ECHO === "1" || !file) echo(out);
  if (!file) return;
  try {
    const payload = Buffer.byteLength(out, "utf8") > limit ? fitEntry(out, limit) : out;
    const bytes = Buffer.byteLength(payload, "utf8");
    if (size > 0 && size + bytes > limit) {
      let actual = size;
      try {
        actual = existsSync(file) ? statSync(file).size : 0;
      } catch {
        // 実ファイルサイズを取得できない場合は直前の追跡値をそのまま使ってローテーション判定する
        actual = size;
      }
      if (actual + bytes > limit) {
        if (!rotate(file)) return;
      } else {
        size = actual;
      }
    }
    appendFileSync(file, payload);
    size += bytes;
  } catch {
    // ログ書き込みに失敗してもアプリ本体の動作は止めない
  }
}
