/**
 * 次回起動時のプロジェクト自動復元セッションのデータ構造と更新ロジック（userData/session.json、I/O は main/session-store.ts、Electron 非依存）。
 *
 * - reopen: 起動時に前回のプロジェクトを自動で開き直すか（既定 true、ファイルメニューから切り替え可）
 * - projects: 直近で開いていたプロジェクトパスの配列。開いているプロジェクト集合が変化するたびに更新するが、
 *   全ウィンドウを閉じてスタート画面に戻った際は直前のリストを保持する（Windows ではウィンドウを閉じてから終了する操作が多いため）。
 *   またアプリ終了シーケンス（quitting）による順次クローズ中も更新しない。
 */
export interface Session {
  reopen: boolean;
  projects: string[];
}

export const EMPTY_SESSION: Session = { reopen: true, projects: [] };

export function parseSession(raw: unknown): Session {
  if (!raw || typeof raw !== "object") return { ...EMPTY_SESSION };
  const r = raw as { reopen?: unknown; projects?: unknown };
  return {
    reopen: r.reopen !== false,
    projects: Array.isArray(r.projects) ? [...new Set(r.projects.filter((p): p is string => typeof p === "string" && p !== ""))] : [],
  };
}

export function serializeSession(s: Session): string {
  return `${JSON.stringify(s, null, 2)}\n`;
}

/** 開いているプロジェクト一覧が変化した際の新しい Session を返す（変更不要または quitting 中・全閉鎖時は null）。 */
export function sessionAfterChange(prev: Session, open: readonly string[], quitting: boolean): Session | null {
  if (quitting || open.length === 0) return null;
  const projects = [...new Set(open)];
  return JSON.stringify(projects) === JSON.stringify(prev.projects) ? null : { ...prev, projects };
}

/**
 * アプリ起動時に自動復元すべきプロジェクトパス一覧を返す。
 * 自動復元が無効（reopen: false）の場合や、起動引数等で既に開くプロジェクトが指定されている場合（launchedWith > 0）は空配列を返す。
 */
export function projectsToReopen(s: Session, launchedWith: number, exists: (root: string) => boolean): string[] {
  if (!s.reopen || launchedWith > 0) return [];
  return s.projects.filter(exists);
}
