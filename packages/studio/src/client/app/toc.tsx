import { createMemo, useContext } from "solid-js";
import { AppContext, ShellContext } from "./context.ts";
import { S } from "../strings.ts";
import { reviewMarks } from "../editor/reviews.tsx";
import { Toc, type TocActions, type TocHandle, type TocReplace } from "../panes/toc.tsx";

/** シーン一覧ペインが初期化層（app/assemble.ts）から受け取る操作群とハンドル登録インターフェース。 */
export interface TocParts {
  actions: TocActions;
  /** シーン一覧ペイン内に配置する全ファイル置換パネル（panes/replace-panel.tsx）用の操作群。 */
  replace: TocReplace;
  /** ファイル名・シーン名のバリデーションエラー等を通知する。 */
  error(text: string): void;
  /** マウント時に目次ペインの外部操作ハンドルを登録する（ショートカット操作や他画面からの検索・置換・メニュー起動用）。 */
  handle(handle: TocHandle): void;
}

/**
 * 左ペインのシーン一覧セクション。
 * ファイル一覧・エントリ・話者は store.project.info、各シーン冒頭文は store.map.shown、現在位置・マーカー・ブックマーク・問題数・検索結果は store.toc を購読し、横断検索結果の表示中はペイン幅を広げる。
 */
export function TocSection() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const parts = shell.parts!.toc;
  const store = app.store;
  const toc = store.toc;
  const info = store.project.info;
  /**
   * ファイルごとの未解決レビューコメント行リストを算出する。
   * 開いているファイルはエディタ上の追従マーカー行を使い、他ファイルはコメント保存時の行番号を使う（store.file.marksRev で変更に追従）。
   */
  const reviewLines = createMemo(() => {
    const out = new Map<string, number[]>();
    const list = store.reviews.list();
    if (!list) return out;
    store.file.marksRev();
    const open = store.file.name();
    const ed = open ? app.tools.script.editor : null;
    const live = new Map<string, number>();
    if (ed) for (const m of reviewMarks(ed.state)) for (const id of m.ids) live.set(id, m.line);
    for (const t of list.threads) {
      if (t.resolved) continue;
      const line = t.file === open ? (live.get(t.id) ?? t.line) : t.line;
      (out.get(t.file) ?? out.set(t.file, []).get(t.file)!).push(line);
    }
    for (const lines of out.values()) lines.sort((a, b) => a - b);
    return out;
  });
  return (
    <nav class={["toc", { "is-searching": shell.state().tocSearching }]} aria-label={S.toc} ref={(el) => (shell.refs.toc = el)}>
      <Toc
        files={() => info()?.files ?? null}
        map={store.map.shown}
        current={toc.current}
        marks={toc.marks}
        problems={toc.problems}
        bookmarks={toc.bookmarks}
        speakers={() => info()?.speakers ?? []}
        entry={() => (info()?.entry ?? "").split("#")[0]!}
        tracks={toc.tracks}
        found={toc.found}
        draft={app.tools.screens.review?.tocDraft}
        reviews={reviewLines}
        search={(opts) => void app.dispatch({ type: "toc/search", opts })}
        replace={parts.replace}
        actions={parts.actions}
        error={(text) => parts.error(text)}
        handle={(h) => parts.handle(h)}
      />
    </nav>
  );
}
