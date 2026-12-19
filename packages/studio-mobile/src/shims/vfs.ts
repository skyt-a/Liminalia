import { MiniBuffer } from "./buffer.ts";
import { dirname, normalize } from "./node-path.ts";

/**
 * ブラウザ内のインメモリ仮想ファイルシステム（node:fs 代替のストレージ実体）。
 * Studio 開発サーバーはファイルを同期的に読み書きするため、シナリオや設定などのテキストファイルはメモリ上に保持し、
 * アセット等の大容量バイナリはメタデータのみ保持して必要時に遅延読み込みする（loadBytes）。
 * 書き込み操作はすべて listeners へ通知する。
 */
export interface VfsFile {
  /** ファイルのバイト列データ。未読み込みのアセットは読み込まれるまで null。 */
  data: Uint8Array | null;
  /** ファイルの SHA ハッシュ（ローカルで書き込まれた場合は null）。 */
  sha: string | null;
  size: number;
  mtimeMs: number;
  /** 未読み込みファイルの移動元パス（ローカルフォルダを開いている際、リネーム後も元の場所から読み取れるように保持）。 */
  origin?: string;
}

const files = new Map<string, VfsFile>();
// 親ごとに直下の正規化済みパスを持つ。1 フォルダの列挙で他の素材まで走査しない。
const dirs = new Map<string, Set<string>>([["/", new Set()]]);
const listeners = new Set<(path: string, file: VfsFile | null) => void>();
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fsError(code: string, path: string): Error & { code: string } {
  return Object.assign(new Error(`${code}: ${path}`), { code });
}

function ensureDir(path: string): Set<string> {
  let dir = path;
  while (!dirs.has(dir)) {
    dirs.set(dir, new Set());
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (let child = path; child !== dir;) {
    const parent = dirname(child);
    dirs.get(parent)!.add(child);
    child = parent;
  }
  return dirs.get(path)!;
}

function dropFile(path: string): boolean {
  if (!files.delete(path)) return false;
  if (!dirs.has(path)) dirs.get(dirname(path))?.delete(path);
  return true;
}

function dropDir(path: string): void {
  dirs.delete(path);
  if (!files.has(path)) dirs.get(dirname(path))?.delete(path);
}

/** 仮想ファイルシステム全体を初期化する（フォルダ読み込み時用。書き込みリスナーへの通知は行わない）。 */
export function vfsReset(): void {
  files.clear();
  dirs.clear();
  dirs.set("/", new Set());
}

export function vfsPut(path: string, file: VfsFile): void {
  const p = normalize(path);
  files.set(p, file);
  const parent = dirname(p);
  if (parent !== p) ensureDir(parent).add(p);
}

export function vfsDrop(path: string): void {
  dropFile(normalize(path));
}

export function vfsGet(path: string): VfsFile | undefined {
  return files.get(normalize(path));
}

export function vfsEntries(): IterableIterator<[string, VfsFile]> {
  return files.entries();
}

export function vfsOnWrite(fn: (path: string, file: VfsFile | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(path: string, file: VfsFile | null): void {
  for (const fn of listeners) fn(path, file);
}

function isDir(p: string): boolean {
  return dirs.has(p);
}

// ---- node:fs 互換 API ----

export function existsSync(path: string): boolean {
  const p = normalize(String(path));
  return files.has(p) || isDir(p);
}

/** VFS にはシンボリックリンクがないため、パスが存在すれば正規化パスをそのまま返す（直後の mkdirSync は recursive 指定時に最初に作成したディレクトリを返す）。 */
export function realpathSync(path: string): string {
  const p = normalize(String(path));
  if (!existsSync(p)) throw fsError("ENOENT", p);
  return p;
}
realpathSync.native = realpathSync;

export function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined {
  const p = normalize(String(path));
  if (files.has(p)) throw fsError("EEXIST", p);
  if (isDir(p)) {
    if (options?.recursive) return undefined;
    throw fsError("EEXIST", p);
  }
  if (!options?.recursive && !isDir(dirname(p))) throw fsError("ENOENT", p);
  let first = p;
  for (let d = dirname(p); d !== dirname(d) && !isDir(d); d = dirname(d)) first = d;
  ensureDir(p);
  return options?.recursive ? first : undefined;
}

class Dirent {
  constructor(
    readonly name: string,
    private readonly dir: boolean,
  ) {}
  isDirectory(): boolean {
    return this.dir;
  }
  isFile(): boolean {
    return !this.dir;
  }
  isSymbolicLink(): boolean {
    return false;
  }
}

export function readdirSync(path: string, options?: { withFileTypes?: boolean; recursive?: boolean; encoding?: string }): never {
  const p = normalize(String(path));
  if (!isDir(p)) throw fsError(files.has(p) ? "ENOTDIR" : "ENOENT", p);
  const offset = p === "/" ? 1 : p === "." ? 0 : p.length + 1;
  const names: string[] = [];
  const pending = [p];
  for (const dir of pending) {
    for (const child of dirs.get(dir)!) {
      names.push(child);
      if (options?.recursive && dirs.has(child)) pending.push(child);
    }
  }
  names.sort();
  return (options?.withFileTypes
    ? names.map((child) => new Dirent(child.slice(offset), !files.has(child)))
    : names.map((child) => child.slice(offset))) as never;
}

export function readFileSync(path: string, encoding?: string | { encoding?: string }): never {
  const p = normalize(String(path));
  const f = files.get(p);
  if (!f) throw fsError(isDir(p) ? "EISDIR" : "ENOENT", p);
  if (!f.data) throw fsError("ENOTLOADED", p);
  const enc = typeof encoding === "string" ? encoding : encoding?.encoding;
  return (enc ? decoder.decode(f.data) : MiniBuffer.from(f.data)) as never;
}

export function writeFileSync(path: string, data: string | Uint8Array): void {
  const p = normalize(String(path));
  if (isDir(p)) throw fsError("EISDIR", p);
  const bytes = typeof data === "string" ? encoder.encode(data) : new Uint8Array(data);
  const file: VfsFile = { data: bytes, sha: null, size: bytes.length, mtimeMs: Date.now() };
  vfsPut(p, file);
  emit(p, file);
}

export function statSync(path: string, options?: { throwIfNoEntry?: boolean }): never {
  const p = normalize(String(path));
  const f = files.get(p);
  if (!f && !isDir(p)) {
    if (options?.throwIfNoEntry === false) return undefined as never;
    throw fsError("ENOENT", p);
  }
  return {
    size: f?.size ?? 0,
    mtimeMs: f?.mtimeMs ?? 0,
    mtime: new Date(f?.mtimeMs ?? 0),
    isFile: () => !!f,
    isDirectory: () => !f,
    isSymbolicLink: () => false,
  } as never;
}

export const lstatSync = statSync;

export function renameSync(from: string, to: string): void {
  const a = normalize(String(from));
  const b = normalize(String(to));
  const f = files.get(a);
  if (f) {
    dropFile(a);
    emit(a, null);
    vfsPut(b, f);
    emit(b, f);
    return;
  }
  if (!isDir(a)) throw fsError("ENOENT", a);
  for (const [p, file] of [...files]) {
    if (!p.startsWith(`${a}/`)) continue;
    dropFile(p);
    emit(p, null);
    const next = b + p.slice(a.length);
    vfsPut(next, file);
    emit(next, file);
  }
  for (const d of dirs.keys()) if (d === a || d.startsWith(`${a}/`)) dropDir(d);
  ensureDir(b);
}

export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void {
  const p = normalize(String(path));
  if (dropFile(p)) return emit(p, null);
  if (!isDir(p)) {
    if (options?.force) return;
    throw fsError("ENOENT", p);
  }
  for (const f of files.keys()) {
    if (f.startsWith(`${p}/`)) {
      dropFile(f);
      emit(f, null);
    }
  }
  for (const d of dirs.keys()) if (d === p || d.startsWith(`${p}/`)) dropDir(d);
}

export const unlinkSync = rmSync;

/** 空のディレクトリのみを削除する（node:fs と同様、中身がある場合は ENOTEMPTY を投げる）。 */
export function rmdirSync(path: string): void {
  const p = normalize(String(path));
  if (!isDir(p)) throw fsError(files.has(p) ? "ENOTDIR" : "ENOENT", p);
  if (dirs.get(p)!.size) throw fsError("ENOTEMPTY", p);
  dropDir(p);
}

export function copyFileSync(from: string, to: string): void {
  const f = files.get(normalize(String(from)));
  if (!f) throw fsError("ENOENT", String(from));
  const copy = { ...f, mtimeMs: Date.now() };
  vfsPut(String(to), copy);
  emit(normalize(String(to)), copy);
}

export function cpSync(from: string, to: string): void {
  const a = normalize(String(from));
  const b = normalize(String(to));
  if (files.has(a)) return copyFileSync(a, b);
  for (const p of [...files.keys()]) if (p.startsWith(`${a}/`)) copyFileSync(p, b + p.slice(a.length));
}
