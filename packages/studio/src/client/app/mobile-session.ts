import type { StudioApp } from "./context.ts";
import type { ScriptScrollAnchor } from "../editor/editor.ts";
import type { MobilePane } from "../mobile.tsx";
import { ApiError } from "../api.ts";

interface PhoneSession {
  file: string;
  line: number;
  pane: MobilePane;
  surface: string;
  scroll: ScriptScrollAnchor | null;
  selection: { anchor: number; head: number };
}

/** 同一プロジェクトを Mac・スマートフォン・別タブで並行して開いた際に、最終カーソル位置が競合しないようモバイル専用キーで保存する。 */
const key = (id: string) => `liminalia.studio.phone:${id}`;

export function readPhoneSession(id: string): PhoneSession | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key(id)) ?? "null") as PhoneSession | null;
    return saved && typeof saved.file === "string" && Number.isInteger(saved.line) ? saved : null;
  } catch { /* セッション情報が読み取れない場合は通常の初期位置へフォールバックする */ return null; }
}

export function keepPhoneSession(app: StudioApp): void {
  const { tools, store } = app;
  const project = store.project.peek();
  const { editor, sync } = tools.script;
  if (!tools.env.touch || !project || !editor || !sync || editor.file() !== sync.file) return;
  // iOS Safari はバックグラウンド化したタブを通信完了前に破棄することがあるため、サーバー保存を待たず即座にローカルバックアップへ退避する
  if (sync.dirty) tools.script.backup(sync.file, editor.text(), sync.base.hash);
  const shell = store.shell.peek();
  const pane = tools.mobile?.current ?? "script";
  const sel = editor.state.selection.main;
  const saved: PhoneSession = {
    file: sync.file, line: editor.cursorLine(), pane, surface: shell.surface,
    scroll: pane === "script" ? editor.scrollAnchor() : null,
    selection: { anchor: sel.anchor, head: sel.head },
  };
  try { sessionStorage.setItem(key(project.id), JSON.stringify(saved)); } catch { /* ストレージ書き込みが制限されていても通常の保存処理は続行する */ }
}

export function restorePhoneSession(app: StudioApp, saved: PhoneSession): void {
  const { tools } = app;
  const editor = tools.script.editor!;
  if (tools.script.file !== saved.file) return;
  if (saved.surface !== "desk" && (saved.surface === "check" || tools.views.ids.includes(saved.surface))) tools.layout.setSurface(saved.surface);
  else if (saved.pane === "right" || saved.pane === "toc") tools.mobile?.show(saved.pane);
  if (saved.selection) {
    const pos = (n: number) => Number.isInteger(n) ? Math.max(0, Math.min(editor.state.doc.length, n)) : editor.state.selection.main.head;
    editor.view.dispatch({ selection: { anchor: pos(saved.selection.anchor), head: pos(saved.selection.head) } });
  }
  if (saved.scroll && saved.scroll.line > 0 && saved.scroll.line <= editor.state.doc.lines) {
    editor.restoreScrollAnchor(saved.scroll);
  }
}

export function isPhoneAuthError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

/** タブ復元直後の iOS Safari では Wi-Fi 復帰より先に JS が再開するため、初期読み取り失敗時は回線復帰を待ってリトライする。 */
export async function phoneStartupRead<T>(read: () => Promise<T>, waiting: () => void): Promise<T> {
  let delay = 1000;
  let authFailures = 0;
  for (;;) {
    try { return await read(); }
    catch (err) {
      const transient = err instanceof TypeError || (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "NetworkError")) ||
        (err instanceof ApiError && [502, 503, 504].includes(err.status));
      const denied = isPhoneAuthError(err);
      if (denied ? ++authFailures > 3 : !transient) throw err;
      waiting();
      await new Promise<void>(resolve => {
        const wake = () => {
          if (document.hidden) return;
          clearTimeout(timer);
          window.removeEventListener("online", wake);
          document.removeEventListener("visibilitychange", wake);
          resolve();
        };
        const timer = setTimeout(wake, denied ? 1000 * 2 ** (authFailures - 1) : delay);
        window.addEventListener("online", wake);
        document.addEventListener("visibilitychange", wake);
      });
      if (!denied) delay = Math.min(10000, delay * 2);
    }
  }
}
