import { tr } from "./i18n.ts";

/**
 * 最近使ったプロジェクト履歴（userData/recent.json）のデータ操作ロジック。
 * 最近開いた順に並べ、同一パスの重複を排除して上限件数（RECENT_LIMIT）を超えた古い項目を切り捨てる（破損ファイルは空配列として扱い起動を妨げない）。
 */

export interface RecentProject {
  /** プロジェクトフォルダ（liminalia.json が置かれているディレクトリ）の絶対パス。 */
  root: string;
  title: string;
  /** 最終オープン日時（ISO 8601）。 */
  openedAt: string;
}

export const RECENT_LIMIT = 12;

/** 開いたプロジェクトを履歴先頭に移動（または追加）し、最大件数に収めた新しい配列を返す。 */
export function touchRecent(list: readonly RecentProject[], entry: RecentProject, limit = RECENT_LIMIT): RecentProject[] {
  return [entry, ...list.filter((r) => !samePath(r.root, entry.root))].slice(0, limit);
}

export function removeRecent(list: readonly RecentProject[], root: string): RecentProject[] {
  return list.filter((r) => !samePath(r.root, root));
}

/** recent.json のパース結果から有効なエントリのみを抽出して返す。 */
export function parseRecent(json: unknown): RecentProject[] {
  const items = Array.isArray(json) ? json : typeof json === "object" && json !== null && Array.isArray((json as { projects?: unknown }).projects) ? (json as { projects: unknown[] }).projects : [];
  const out: RecentProject[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const { root, title, openedAt } = item as Record<string, unknown>;
    if (typeof root !== "string" || root === "" || typeof openedAt !== "string" || Number.isNaN(Date.parse(openedAt))) continue;
    if (out.some((r) => samePath(r.root, root))) continue;
    out.push({ root, title: typeof title === "string" && title !== "" ? title : root, openedAt });
  }
  return out.slice(0, RECENT_LIMIT);
}

export function serializeRecent(list: readonly RecentProject[]): string {
  return `${JSON.stringify({ projects: list }, null, 2)}\n`;
}

/** 2 つのパスが同一プロジェクトを指すか比較する（macOS / Windows の既定ファイルシステムに合わせて NFC 正規化・大文字小文字無視で比較）。 */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").normalize("NFC").toLowerCase();
  return norm(a) === norm(b);
}

/** 最終オープン日時を一覧表示用の短い相対・日付表記に整形する（例: `今日 14:05` / `昨日 9:30` / `10月3日` / `2025年10月3日`、英語 UI 対応）。 */
export function formatOpenedAt(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return tr(`今日 ${time}`, `Today ${time}`);
  if (days === 1) return tr(`昨日 ${time}`, `Yesterday ${time}`);
  if (d.getFullYear() === now.getFullYear()) return tr(`${d.getMonth() + 1}月${d.getDate()}日`, `${d.getMonth() + 1}/${d.getDate()}`);
  return tr(`${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`, `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`);
}

/** 表示用パス文字列に整形する（macOS / Linux でホームディレクトリ配下なら `~` に省略し、Windows パスはそのまま返す）。 */
export function displayPath(path: string, home: string): string {
  if (/^[A-Za-z]:[\\/]|^\\\\/.test(home)) return path;
  if (home && (path === home || path.startsWith(home + "/"))) return `~${path.slice(home.length)}`;
  return path;
}
