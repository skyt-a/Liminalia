import { lstatSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { containedPath, within } from "./contained-path.ts";

/**
 * プロジェクト内の .liminalia/ 配下の管理ディレクトリ（Undo スナップショット、ゴミ箱、視覚回帰テスト、変更履歴、cast.json バックアップなど）の安全性を検証する。
 *
 * 外部から受け取ったプロジェクト（ZIP や Git はシンボリックリンクを保持できる）で .liminalia やそのサブディレクトリがプロジェクト外（またはアセット領域）への
 * シンボリックリンクになっている場合、クリーンアップでリンク先が削除されたりバックアップが外部へ書き出されたりする恐れがある。
 * そのため、.liminalia から対象パスまでの各階層がシンボリックリンクではない実ディレクトリ（未作成階層は作成時に実ディレクトリとなるため許可）であり、
 * 実体パスがプロジェクトルート内に収まる場合のみ使用する（プロジェクトルート自体やその親のシンボリックリンクは macOS の /var・/tmp 等のため許可）。
 * Studio（packages/studio の store-dir.ts）と CLI（regress、テーマアセットのコピー）で共通利用する。
 */

/** .liminalia 配下がシンボリックリンクや通常ファイルで使用できない場合のエラーメッセージ（プロジェクト自体は開け、該当操作のみ拒否する）。 */
export const STORE_REFUSED = "作品の .liminalia の置き場がリンクかファイルになっているので使えません";

/**
 * path（.liminalia 配下のディレクトリ）について、.liminalia 以降に存在する各階層がシンボリックリンクでない実ディレクトリかを判定する（未作成階層より先は見ない）。
 * パス中に .liminalia セグメントが含まれない場合は path 自体のみを判定する。
 */
export function realStorePath(path: string): boolean {
  const full = resolve(path);
  const parts = full.split(sep);
  const top = parts.lastIndexOf(".liminalia");
  for (let i = top >= 0 ? top : parts.length - 1; i < parts.length; i++) {
    const st = lstatSync(parts.slice(0, i + 1).join(sep) || sep, { throwIfNoEntry: false });
    if (!st) return true;
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  return true;
}

/** プロジェクト root 配下の管理ディレクトリ（.liminalia/...）の安全なパスを返す。シンボリックリンク経由またはプロジェクト外を指す場合は null。 */
export function storeDir(root: string, ...parts: string[]): string | null {
  const path = join(root, ...parts);
  return realStorePath(path) && containedPath(root, path) ? path : null;
}

/** path がシンボリックリンクではない実ディレクトリとして存在するかを返す。 */
export function isRealDir(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/**
 * 管理ディレクトリ内のエントリを安全に削除する。シンボリックリンクはリンク自体のみを削除し、実ディレクトリは内部のシンボリックリンクを辿らず再帰削除する。
 */
export function removeStoreEntry(path: string): void {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isDirectory()) rmSync(path, { recursive: true, force: true });
  else unlinkSync(path);
}

/**
 * 書き込み許容範囲のルートディレクトリを返す。folder がプロジェクト内ならプロジェクトルート（配下のシンボリックリンクによる外部脱出を防止）、
 * ユーザーがプロジェクト外を指定したフォルダならそのフォルダ自体を上限とする。
 */
export function outerLimit(root: string, folder: string): string {
  return within(root, folder) ? root : folder;
}

/** ディレクトリ配下のシンボリックリンクではない実ファイルの相対パス一覧（"/" 区切り）を返す。シンボリックリンクのファイル・ディレクトリは辿らず除外する。 */
export function realFilesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(relative(dir, p).split(sep).join("/"));
    }
  };
  walk(dir);
  return out;
}
