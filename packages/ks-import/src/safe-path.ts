import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * インポート元（外部の第三者プロジェクトを含む）のファイルを読み書きする際のパス安全性チェック。
 * シンボリックリンクや "../" によるパストラバーサルでプロジェクトディレクトリ外のファイルを読み書きしないよう保護する。
 */

/** child が root 配下（root 自身を含む）にあるか、シンボリックリンクを解決せずパス文字列の正規化結果のみで判定する。 */
export function within(root: string, child: string): boolean {
  const r = relative(resolve(root), resolve(child));
  if (r === "") return true;
  if (isAbsolute(r)) return false; // Windows で別ドライブを指す場合
  return r !== ".." && !r.startsWith(`..${sep}`) && !r.startsWith("../");
}

/** どのディレクトリに結合しても外部へ出ない純粋な相対パスか判定する（空文字、絶対パス、ドライブレター、".." セグメントを含むパスは false）。 */
export function isPlainRelative(rel: string): boolean {
  if (rel === "" || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith("\\") || rel.startsWith("/")) return false;
  return !rel.split(/[\\/]/).includes("..");
}

function real(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** シンボリックリンクを解決した path の実体パスが roots のいずれかの実体パス配下にあるか判定する。path が存在しない場合は false。 */
export function realWithin(roots: readonly string[], path: string): boolean {
  const target = real(path);
  if (target === null) return false;
  return roots.some((root) => {
    const r = real(root);
    return r !== null && within(r, target);
  });
}

/**
 * 未作成の可能性がある path について、最も近い既存の親ディレクトリ（path 自身が実在すればそれ自身）の実体パスが root 配下にあるか判定する。
 * これから書き出すファイルの出力先検証に使用する。
 */
export function realParentWithin(root: string, path: string): boolean {
  const r = real(root);
  if (r === null) return false;
  let at = resolve(path);
  for (;;) {
    const found = real(at);
    if (found !== null) return within(r, found);
    const parent = resolve(at, "..");
    if (parent === at) return false;
    at = parent;
  }
}

/** root から rel へ至る各パス要素（root 自身を除く中間ディレクトリおよび末尾ファイル）にシンボリックリンクが含まれるか判定する。未作成の要素は無視する。 */
export function symlinkOnPath(root: string, rel: string): boolean {
  let at = root;
  for (const part of rel.split(/[\\/]/)) {
    if (part === "" || part === ".") continue;
    at = join(at, part);
    try {
      if (lstatSync(at).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * root 配下の相対パス rel が安全な書き込み先か検証する。
 * rel が純粋な相対パスであり、経路上にシンボリックリンクがなく、実体親ディレクトリも root 配下であれば null を返し、安全でなければ理由文字列を返す。
 */
export function unsafeWriteTarget(root: string, rel: string): string | null {
  if (!isPlainRelative(rel)) return "フォルダの外を指すパスです";
  if (symlinkOnPath(root, rel)) return "シンボリックリンクです（リンク先には書きません）";
  if (!realParentWithin(root, join(root, rel))) return "フォルダの外を指すパスです";
  return null;
}
