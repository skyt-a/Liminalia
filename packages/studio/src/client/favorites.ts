import type { StudioFavorite } from "../protocol.ts";

/**
 * パーツ挿入パネルの「お気に入り」管理。プロジェクトごとの `.liminalia/studio.json` の `favorites` に保存する（ゲーム本編には含めない）。
 * 旧バージョンで全プロジェクト共通の `localStorage` に保存していた項目があれば、各プロジェクト初回オープン時に1回だけ末尾へ移行する。
 */

/** 旧バージョンの全プロジェクト共通お気に入り保存キー（`localStorage`）。 */
const OLD_KEY = "liminalia.studio.favorites";
/** 旧 `localStorage` からのお気に入り移行が完了したプロジェクト ID 一覧の保存キー。 */
const MOVED_KEY = "liminalia.studio.favoritesMoved";

function read(key: string): unknown {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as unknown) : null;
  } catch {
    return null;
  }
}

/** 不正な形式の要素を除外し、有効な `StudioFavorite` 配列のみを返す。 */
export function cleanFavorites(v: unknown): StudioFavorite[] {
  return Array.isArray(v) ? v.filter((f): f is StudioFavorite => typeof f?.label === "string" && Array.isArray(f.lines) && f.lines.length > 0 && f.lines.every((l: unknown) => typeof l === "string")) : [];
}

/** 既存のお気に入り配列 `have` の末尾に、重複しない旧お気に入り `old` を追加して返す（追加分が0件なら `null`）。 */
export function mergeOldFavorites(have: readonly StudioFavorite[], old: readonly StudioFavorite[]): StudioFavorite[] | null {
  const key = (f: StudioFavorite) => f.lines.join("\n");
  const seen = new Set(have.map(key));
  const added = old.filter((f) => !seen.has(key(f)) && (seen.add(key(f)), true));
  return added.length > 0 ? [...have, ...added] : null;
}

/** 指定プロジェクトへまだ移行していない旧 `localStorage` 上のお気に入り一覧を返す（移行済みまたは空なら空配列）。 */
export function oldFavorites(projectId: string): StudioFavorite[] {
  const moved = read(MOVED_KEY);
  if (Array.isArray(moved) && moved.includes(projectId)) return [];
  return cleanFavorites(read(OLD_KEY));
}

/** 指定プロジェクトへの旧お気に入り移行完了フラグを記録する（移行対象が0件だった場合も記録）。 */
export function markOldFavoritesMoved(projectId: string): void {
  const moved = read(MOVED_KEY);
  const list = Array.isArray(moved) ? moved.filter((x): x is string => typeof x === "string") : [];
  if (list.includes(projectId)) return;
  try {
    localStorage.setItem(MOVED_KEY, JSON.stringify([...list, projectId]));
  } catch {
    // localStorage への書き込みに失敗した場合は次回オープン時に再判定する（重複除外されるため副作用はない）
  }
}
