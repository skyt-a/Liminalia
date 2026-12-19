import { execFileSync, spawnSync } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, rmSync, statfsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * ビルド時のアセットファイルコピー処理。同一ボリューム上であれば CoW クローン（macOS APFS の clonefile、Linux btrfs / XFS の reflink）でデータブロックを共有し、
 * ディスク空き容量をほぼ消費せずにコピーする。クローンできない場合のみ実データをコピーする。
 *
 * Node.js の copyFileSync(..., COPYFILE_FICLONE) は macOS では CoW クローンにならない。libuv（Node 22 時点の 1.51）が Linux の
 * FICLONE（ioctl）しか試行しないため、macOS では COPYFILE_FICLONE を指定しても通常のデータコピーになり、COPYFILE_FICLONE_FORCE は ENOSYS で失敗する。
 * そこで、まず COPYFILE_FICLONE_FORCE を試行し（Linux 環境や将来の Node.js 対応向け）、macOS で失敗した場合は cp -c（clonefile(2)）を使用する。
 * クローン可否を事前に判定するため、コピー元と出力先が同一の APFS ボリューム上にあるかを先に確認する。
 */

export interface CopyPair {
  from: string;
  to: string;
}

/** コピー方式。clone は Node.js の COPYFILE_FICLONE_FORCE、cp は macOS の cp -c（いずれも CoW クローン）、copy は実データコピー。 */
export type CopyMethod = "clone" | "cp" | "copy";

/** コピー計画と空き容量の事前チェック結果。needed は必要な空き容量（CoW クローン時は 0）、free は出力先ボリュームの空き容量。 */
export interface CopyPlan {
  /** コピー元ファイルのデバイス ID（statSync の dev）からコピー方式へのマップ。 */
  methods: ReadonlyMap<number, CopyMethod>;
  needed: number;
  free: number;
  /** 出力先パス（未作成の場合は存在する最も近い親ディレクトリ）。 */
  dir: string;
  /** 空き容量が足りているかどうか。 */
  enough: boolean;
}

/** 実データコピー時にアセット容量に加えて確保しておく空き容量マージン（エンジン・シナリオ・データ出力分およびコピー中の余裕）。 */
export const SPACE_RESERVE = 64 * 1024 * 1024;

/** コピー方式の判定とディスク容量取得を行うプローブインターフェース（テスト時に差し替え可能）。 */
export interface CopyProbe {
  method(from: string, toDir: string): CopyMethod;
  /** dir が属するボリュームの空き容量とアロケーションブロックサイズを返す。 */
  space(dir: string): { free: number; block: number };
  size(file: string): number;
  device(file: string): number;
}

const DEFAULT_PROBE: CopyProbe = {
  method: (from, toDir) => copyMethod(from, toDir),
  space: (dir) => {
    const s = statfsSync(dir);
    return { free: s.bavail * s.bsize, block: s.bsize || 4096 };
  },
  size: (file) => statSync(file).size,
  device: (file) => statSync(file).dev,
};

/** path が存在すればそのまま返し、存在しなければ遡って最初に見つかる親ディレクトリを返す。 */
export function existingDir(path: string): string {
  let p = path;
  while (!existsSync(p)) {
    const up = dirname(p);
    if (up === p) break;
    p = up;
  }
  return p;
}

/** ファイル from をディレクトリ toDir（未作成でも可）へコピーする際の方式を判定する。 */
export function copyMethod(from: string, toDir: string, platform: NodeJS.Platform = process.platform): CopyMethod {
  const dir = existingDir(toDir);
  const probe = join(dir, `.liminalia-clone-${process.pid}-${Date.now().toString(36)}`);
  try {
    copyFileSync(from, probe, constants.COPYFILE_FICLONE_FORCE);
    return "clone";
  } catch {
    // CoW クローン非対応（macOS の Node.js では ENOSYS、別ボリューム、または reflink 非対応ファイルシステム）
  } finally {
    rmSync(probe, { force: true });
  }
  if (platform === "darwin" && statSync(from).dev === statSync(dir).dev && isApfs(dir)) return "cp";
  return "copy";
}

/** dir が APFS ボリューム上にあるかを判定する（df -T apfs は他ファイルシステムの場合に何も出力せず終了コード 1 を返す）。 */
function isApfs(dir: string): boolean {
  const r = spawnSync("/bin/df", ["-T", "apfs", dir], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().split("\n").length > 1;
}

/**
 * pairs を toDir（全出力ファイルを包含するディレクトリ）へコピーする際のコピー方式と必要な空き容量を計算する。方式判定はコピー元のデバイスごとに 1 回だけ行う。
 * CoW クローン可能なファイルは必要容量に計上せず、実データコピーが必要なファイルはブロックサイズ単位に切り上げた合計サイズに SPACE_RESERVE を加算する。
 */
export function planCopy(pairs: readonly CopyPair[], toDir: string, probe: CopyProbe = DEFAULT_PROBE): CopyPlan {
  const dir = existingDir(toDir);
  const methods = new Map<number, CopyMethod>();
  const { free, block } = probe.space(dir);
  let bytes = 0;
  for (const p of pairs) {
    const dev = probe.device(p.from);
    let method = methods.get(dev);
    if (!method) {
      method = probe.method(p.from, toDir);
      methods.set(dev, method);
    }
    if (method === "copy") bytes += Math.ceil(probe.size(p.from) / block) * block;
  }
  const needed = bytes > 0 ? bytes + SPACE_RESERVE : 0;
  return { methods, needed, free, dir, enough: needed <= free };
}

/** plan で決定した方式に従って pairs のファイルをコピーする（出力先ディレクトリは自動作成する）。 */
export function copyFiles(pairs: readonly CopyPair[], plan: Pick<CopyPlan, "methods">, device: (file: string) => number = DEFAULT_PROBE.device): void {
  for (const d of new Set(pairs.map((p) => dirname(p.to)))) mkdirSync(d, { recursive: true });
  const viaCp: CopyPair[] = [];
  for (const p of pairs) {
    const method = plan.methods.get(device(p.from)) ?? "copy";
    if (method === "cp") viaCp.push(p);
    else copyOne(p, method);
  }
  if (viaCp.length > 0) cpClone(viaCp);
}

function copyOne(p: CopyPair, method: CopyMethod): void {
  if (method === "clone") {
    try {
      copyFileSync(p.from, p.to, constants.COPYFILE_FICLONE_FORCE);
      return;
    } catch {
      // 個別ファイルでクローンに失敗した場合（別ボリュームへのシンボリックリンクなど）は通常コピーへフォールバックする
    }
  }
  copyFileSync(p.from, p.to, constants.COPYFILE_FICLONE);
}

/** 1 回の cp 呼び出しに渡す引数の上限（macOS の ARG_MAX 1MB に対し環境変数分の余裕を残す）。 */
const CP_ARGS_BYTES = 256 * 1024;
const CP_ARGS_FILES = 1000;

/**
 * cp -c で CoW クローンを実行する。ファイルごとにプロセスを起動すると数千件のアセットで遅くなるため、
 * ファイル名が変わらないものは出力先ディレクトリごとにまとめて 1 回の cp で処理し、リネームを伴うものは個別に実行する。
 */
function cpClone(pairs: readonly CopyPair[]): void {
  const groups = new Map<string, string[]>();
  for (const p of pairs) {
    if (basename(p.from) !== basename(p.to)) {
      cp([p.from, p.to]);
      continue;
    }
    const dir = dirname(p.to);
    const list = groups.get(dir) ?? [];
    list.push(p.from);
    groups.set(dir, list);
  }
  for (const [dir, files] of groups) {
    let chunk: string[] = [];
    let size = 0;
    for (const f of files) {
      if (chunk.length > 0 && (chunk.length >= CP_ARGS_FILES || size + f.length + 1 > CP_ARGS_BYTES)) {
        cp([...chunk, `${dir}/`]);
        chunk = [];
        size = 0;
      }
      chunk.push(f);
      size += f.length + 1;
    }
    if (chunk.length > 0) cp([...chunk, `${dir}/`]);
  }
}

function cp(args: string[]): void {
  try {
    execFileSync("/bin/cp", ["-c", "--", ...args], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) {
    const err = e as { stderr?: Buffer; message: string };
    throw new Error(`cp -c: ${(err.stderr?.toString().trim() || err.message).split("\n").slice(0, 5).join("\n")}`);
  }
}
