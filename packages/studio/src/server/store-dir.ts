import { STORE_REFUSED, storeDir } from "@liminalia/project/store-dir";

/**
 * プロジェクトの `.liminalia/` 配下の管理ディレクトリを使用する前に安全性を検証するラッパー。
 * 実体検証ロジックは CLI と共通の `@liminalia/project/store-dir` にあり、ここでは Studio サーバー用の HTTP 409 ステータス付与を追加する。
 */

export { isRealDir, realStorePath, removeStoreEntry, STORE_REFUSED, storeDir } from "@liminalia/project/store-dir";

/** 管理ディレクトリがシンボリックリンク等で使用不能な場合に投げる 409 エラーを生成する（`./stream.ts` の `statusOf` 対応）。 */
export function storeRefused(): Error {
  return Object.assign(new Error(STORE_REFUSED), { status: 409 });
}

/** `storeDir` と同様にパスを検証し、使用不能な場合は `storeRefused()`（409）を投げる（書き込み・移動操作の事前チェック用）。 */
export function requireStoreDir(root: string, ...parts: string[]): string {
  const path = storeDir(root, ...parts);
  if (path === null) throw storeRefused();
  return path;
}
