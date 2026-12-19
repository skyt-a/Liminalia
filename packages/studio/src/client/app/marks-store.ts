import type { Accessor } from "solid-js";
import type { StoredBreakpoint, StudioBookmark } from "../../protocol.ts";
import { cell } from "./cell.ts";

/**
 * 行マーカー（ブックマーク・ブレークポイント）の状態 slice。判定用の実データはミュータブルに保持し、更新は app/marks-actions.ts に集約する。
 * なお、シーン一覧表示用ブックマークは store.toc.bookmarks、シーンマーカーは store.toc.marks、お気に入りシーンは store.project.favorites で保持する。
 */
export interface MarksSlice {
  /** ファイルパスごとのブックマーク配列（.liminalia/studio.json 由来。開いているファイル分はエディタ側で追従し変更のたびここへ同期する）。 */
  bookmarks: Map<string, StudioBookmark[]>;
  /** この画面で変更され、まだメタデータファイルへ保存されていないファイルパスの集合。 */
  readonly bookmarkDirty: Set<string>;
  /** ブックマーク位置を最後に照合した時点のファイルコンテンツハッシュ（未変更なら再照合を省く）。 */
  readonly bookmarkBase: Map<string, string>;
  /** 全ファイルの有効なブレークポイント（行テキストで追従）と、編集により該当行が見つからなくなったブレークポイント（.liminalia/studio.json に保存）。 */
  bpMarks: StoredBreakpoint[];
  bpLost: StoredBreakpoint[];
  /** プレビュー操作バーのブレークポイント一覧ポップオーバーおよびステップ実行用のリアクティブ状態。 */
  breakpoints: BreakpointsSlice;
}

/** ブレークポイント一覧ポップオーバーの表示状態インターフェース。 */
export interface BreakpointsSlice {
  /** 有効なブレークポイント一覧と、対象行を見失ったブレークポイント一覧。 */
  marks: Accessor<readonly StoredBreakpoint[]>;
  lost: Accessor<readonly StoredBreakpoint[]>;
  set(marks: readonly StoredBreakpoint[], lost: readonly StoredBreakpoint[]): void;
  /** 現在ブレークポイントで一時停止中か（ステップ実行ボタンの表示制御用）。 */
  stopped: Accessor<boolean>;
  setStopped(stopped: boolean): void;
  /** ブレークポイント一覧ポップオーバーが開いているか。 */
  open: Accessor<boolean>;
  toggle(): void;
  close(): void;
}

export function marksSlice(): MarksSlice {
  return { bookmarks: new Map(), bookmarkDirty: new Set(), bookmarkBase: new Map(), bpMarks: [], bpLost: [], breakpoints: breakpointsSlice() };
}

function breakpointsSlice(): BreakpointsSlice {
  const [marks, setMarks] = cell<readonly StoredBreakpoint[]>([]);
  const [lost, setLost] = cell<readonly StoredBreakpoint[]>([]);
  const [stopped, setStopped] = cell(false);
  const [open, setOpen, peekOpen] = cell(false);
  return {
    marks,
    lost,
    set: (m, l) => {
      setMarks([...m]);
      setLost([...l]);
    },
    stopped,
    setStopped,
    open,
    toggle: () => setOpen(!peekOpen()),
    close: () => setOpen(false),
  };
}
