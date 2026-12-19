import { createReadStream, createWriteStream, lstatSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

/**
 * ディレクトリを Linux 配布用の tar.gz アーカイブに圧縮する（外部の tar コマンドに依存しない自前実装）。
 * - 所有者はすべて root（uid=0, gid=0, uname/gname="root"）に統一する（作成者の UID/GID が残ると root 展開時に意図しないユーザーの所有になるため）。
 * - 実行権限を保持する。Windows でのビルド時はファイルシステム上に実行ビットがないため、executable コールバックが true を返すエントリを 0755 に設定する。
 * - アーカイブ形式は ustar。ファイル名やリンク先が ustar の長さ制限を超える場合は PAX 拡張ヘッダーを付与する（GNU tar / bsdtar 互換）。
 */
export interface TarOptions {
  /** 実行可能ファイルかどうかを判定するコールバック（entry からの "/" 区切り相対パスを受け取る）。Windows でのアーカイブ作成時に使用し、他 OS ではファイルの実行ビットも参照する。 */
  executable?: (path: string) => boolean;
}

const BLOCK = 512;

/** 数値を NUL 終端の 8 進数文字列（全体で size バイト）にフォーマットする。 */
function octal(n: number, size: number): string {
  return `${n.toString(8).padStart(size - 1, "0")}\0`;
}

function writeString(buf: Buffer, at: number, size: number, text: string): void {
  buf.write(text, at, size, "utf8");
}

/** パスを ustar ヘッダーの name（最大 100 バイト）と prefix（最大 155 バイト）に分割する。収まらない場合は null を返す。 */
function splitName(name: string): { name: string; prefix: string } | null {
  if (Buffer.byteLength(name) <= 100) return { name, prefix: "" };
  for (let i = name.indexOf("/"); i !== -1; i = name.indexOf("/", i + 1)) {
    const prefix = name.slice(0, i);
    const rest = name.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100 && rest !== "") return { name: rest, prefix };
  }
  return null;
}

interface HeaderInput {
  name: string;
  type: "0" | "2" | "5" | "x";
  mode: number;
  size: number;
  mtime: number;
  link?: string;
}

function header(h: HeaderInput, split: { name: string; prefix: string }): Buffer {
  const buf = Buffer.alloc(BLOCK);
  writeString(buf, 0, 100, split.name);
  writeString(buf, 100, 8, octal(h.mode & 0o7777, 8));
  writeString(buf, 108, 8, octal(0, 8));
  writeString(buf, 116, 8, octal(0, 8));
  writeString(buf, 124, 12, octal(h.size, 12));
  writeString(buf, 136, 12, octal(h.mtime, 12));
  buf.fill(0x20, 148, 156);
  writeString(buf, 156, 1, h.type);
  if (h.link) writeString(buf, 157, 100, h.link);
  writeString(buf, 257, 6, "ustar\0");
  writeString(buf, 263, 2, "00");
  writeString(buf, 265, 32, "root");
  writeString(buf, 297, 32, "root");
  writeString(buf, 345, 155, split.prefix);
  let sum = 0;
  for (const b of buf) sum += b;
  writeString(buf, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return buf;
}

const pad = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** PAX 拡張ヘッダーの 1 レコード（"<バイト長> <key>=<value>\n"、バイト長は桁数自身を含む）を生成する。 */
function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let n = Buffer.byteLength(body) + 1;
  while (String(n).length + Buffer.byteLength(body) !== n) n = String(n).length + Buffer.byteLength(body);
  return `${n}${body}`;
}

/** 1 エントリ分の tar ヘッダー列を生成する。パスまたはシンボリックリンク先が ustar に収まらない場合は直前に PAX 拡張ヘッダーを付与する。 */
function headers(h: HeaderInput): Buffer[] {
  const split = splitName(h.name);
  const longLink = h.link !== undefined && Buffer.byteLength(h.link) > 100;
  if (split && !longLink) return [header(h, split)];
  const records = Buffer.from((split ? "" : paxRecord("path", h.name)) + (longLink ? paxRecord("linkpath", h.link!) : ""), "utf8");
  const short = (s: string) => Buffer.from(s).subarray(0, 99).toString("utf8").replace(/\uFFFD+$/, "");
  return [
    header({ name: "PaxHeader", type: "x", mode: 0o644, size: records.length, mtime: h.mtime }, { name: short(`PaxHeaders/${h.name.split("/").at(-1)}`), prefix: "" }),
    records,
    pad(records.length),
    header({ ...h, ...(longLink ? { link: short(h.link!) } : {}) }, split ?? { name: short(h.name.split("/").at(-1)!), prefix: "" }),
  ];
}

async function* archive(base: string, entry: string, o: TarOptions): AsyncGenerator<Buffer> {
  const windows = process.platform === "win32";
  const visit = async function* (rel: string): AsyncGenerator<Buffer> {
    const abs = join(base, ...rel.split("/"));
    const st = lstatSync(abs);
    const mtime = Math.floor(st.mtimeMs / 1000);
    if (st.isSymbolicLink()) {
      yield* headers({ name: rel, type: "2", mode: 0o777, size: 0, mtime, link: readlinkSync(abs).split("\\").join("/") });
      return;
    }
    // パーミッションは 0755（ディレクトリと実行可能ファイル）または 0644 に正規化する
    // （一時ディレクトリの 0700 や setuid ビットがそのまま入ると、root 展開時に他ユーザーがアクセスできなくなるため）
    if (st.isDirectory()) {
      yield* headers({ name: `${rel}/`, type: "5", mode: 0o755, size: 0, mtime });
      for (const name of readdirSync(abs).sort()) yield* visit(`${rel}/${name}`);
      return;
    }
    const mode = o.executable?.(rel) || (!windows && (st.mode & 0o111) !== 0) ? 0o755 : 0o644;
    yield* headers({ name: rel, type: "0", mode, size: st.size, mtime });
    for await (const chunk of createReadStream(abs)) yield chunk as Buffer;
    yield pad(st.size);
  };
  yield* visit(entry);
  yield Buffer.alloc(BLOCK * 2);
}

/** base 配下の entry ディレクトリを、entry/ をルートとする tar.gz ファイル（out）として書き出す。 */
export async function tarGz(base: string, entry: string, out: string, o: TarOptions = {}): Promise<void> {
  await pipeline(Readable.from(archive(base, entry, o)), createGzip(), createWriteStream(out));
}
