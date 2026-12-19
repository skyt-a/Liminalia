import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

/**
 * `path` が `root` ディレクトリ配下にあるか文字列レベルで判定する（大文字・小文字も厳密に比較する）。
 * Windows の `path.relative()` は大小文字を同一視するため、大文字小文字を区別するディレクトリ設定下で `data` と `DATA` を混同しないようプレフィックス一致で判定する。
 */
export function within(root: string, path: string): boolean {
  const r = resolve(root);
  const p = resolve(path);
  return p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
}

/** 単一階層のファイル名またはディレクトリ名として安全か判定する（空文字、`.`, `..`, パス区切り `/` `\\`, および制御文字を含まないこと）。 */
export function plainName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !/[/\\\p{Cc}]/u.test(name);
}

/**
 * `parent` 直下の単一エントリ `name` の解決済みパスを返す。`name` が単一階層名でない場合や `parent` 直下にならない場合は `null` を返す
 * （ビルド出力先にプロジェクト ID、バージョン、エディション名を結合する箇所などで、親ディレクトリ自身や隣接ディレクトリへの逸脱を防ぐ）。
 */
export function childPath(parent: string, name: string): string | null {
  if (!plainName(name)) return null;
  const path = resolve(parent, name);
  return dirname(path) === resolve(parent) && basename(path) === name ? path : null;
}

/** シンボリックリンクを解決した実体パスを求める。未作成のパスは最も近い既存の親ディレクトリの `realpath` に残りのセグメントを結合して返し、壊れたシンボリックリンクは `null`（拒否）とする。 */
function prospectivePath(path: string): string | null {
  const missing: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      return join(realpathSync.native(current), ...missing.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
      if (lstatSync(current, { throwIfNoEntry: false })) return null;
      const parent = dirname(current);
      if (parent === current) return null;
      missing.push(basename(current));
      current = parent;
    }
  }
}

/** `path` が `root` ディレクトリ内部に安全に収まっているか検証する（未作成の新規ファイルや、ディレクトリ内部を指すシンボリックリンクも許可し、外部へのリンクは拒否する）。 */
export function containedPath(root: string, path: string): boolean {
  if (!within(root, path)) return false;
  const base = prospectivePath(root);
  const actual = prospectivePath(path);
  return base !== null && actual !== null && within(base, actual);
}

/** `root` 配下のファイルパス `name` を検証して絶対パスを返す（`root` 自身やディレクトリ外を指す場合は例外を投げる）。 */
export function containedFile(root: string, name: string): string {
  const path = resolve(root, name);
  if (!name || path === resolve(root) || !containedPath(root, path)) throw new Error(`フォルダの外のファイルは扱えません: ${name}`);
  return path;
}
