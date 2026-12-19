import { afterSave, type CheckResult, type FileText } from "../../protocol.ts";
import { bookmarkLines } from "../editor/bookmarks.ts";
import { breakpointLines } from "../editor/breakpoints.tsx";
import { nearestState } from "../editor/context.ts";
import { errorText } from "../errors.ts";
import { openMenu } from "../menu.tsx";
import { playStart } from "../model/play-from.ts";
import { S } from "../strings.ts";
import type { Dispatch } from "./actions.ts";
import { savedFileInfo } from "./file-actions.ts";
import { CURSOR_DELAY } from "./here-actions.ts";
import { playFrom } from "./run.ts";
import type { ScriptSession } from "./script-session.ts";
import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";

/** 分割エディタに関する状態更新アクション（エディタ本体と保存処理は tools.split の SplitPane が管理する）。 */
export type SplitAction =
  /** 指定ファイルを右側ペインに並べて開く（メインエディタで開いている同一ファイルは不可）。編集画面へ切り替えてレイアウトを再計測する。 */
  | { type: "split/open"; file: string; line?: number }
  /** 分割エディタを閉じる（未保存変更が書き込めない場合は閉じない。成否の戻り値が必要な場合は closeSplit を使う）。 */
  | { type: "split/close" }
  /** メインエディタと分割エディタのファイルをそれぞれのカーソル行を保ったまま入れ替える。 */
  | { type: "split/swap" }
  /** 分割エディタでの保存完了通知（ファイルハッシュを更新し、メインエディタ保存時と同じデバウンスで全体構文チェックを再実行する）。 */
  | { type: "split/saved"; file: FileText; check?: CheckResult }
  /** 分割エディタのカーソル移動通知（分割側にフォーカスがある場合、デバウンス後にプレビューとコメント欄をその行へ追従させる）。 */
  | { type: "split/cursor"; file: string; line: number; focused: boolean }
  /** 分割エディタの指定行をプレビューに表示する（該当行のスイープ状態からプレビューと状態パネルを更新する）。 */
  | { type: "split/preview"; file: string; line: number }
  /** 右側に並べて開くファイルを ⌘K と同形式のピッカーで選択する。 */
  | { type: "split/pick" }
  /** 分割エディタのガター右クリックによる行コンテキストメニューを座標 (x, y) に開く。 */
  | { type: "split/menu"; file: string; line: number; x: number; y: number };

/** closeSplit が参照する最小ツール型（メインエディタが分割側のファイルを開く際にも先に閉じるために使用する）。 */
type CloseTools = Pick<StudioTools, "split" | "notify"> & { script: Pick<ScriptSession, "editor"> };

/**
 * 分割エディタを閉じる（未保存変更の保存に失敗した場合は通知して false、閉じた場合は true を返す）。
 * 分割エディタ側にフォーカスがあった場合は、プレビューとコメント欄の対象をメインエディタのカーソル行へ同期復帰させる。
 */
export async function closeSplit(store: StudioStore, tools: CloseTools, dispatch: Dispatch): Promise<boolean> {
  const split = tools.split;
  if (!split?.file) return true;
  try {
    await split.close();
  } catch (e) {
    tools.notify(typeof e === "string" ? e : errorText(e));
    return false;
  }
  store.shell.write((s) => {
    s.split = false;
  });
  const editor = tools.script.editor!;
  editor.view.requestMeasure();
  const here = store.file.here;
  if (here.pane === "split") {
    here.pane = "main";
    here.placed = null;
    void dispatch({ type: "file/cursor", line: editor.cursorLine() });
  }
  return true;
}

/** 分割エディタ usecase が参照するツール群。 */
type Tools = Pick<StudioTools, "api" | "script" | "split" | "notify" | "layout" | "reviews" | "here" | "stageVars" | "askApp" | "mobile" | "env">;

/** 分割エディタの usecase を生成する（プレビュー更新のデバウンスタイマーをクロージャ内に保持する）。 */
export function splitUsecases(store: StudioStore, tools: Tools, dispatch: Dispatch): (action: SplitAction) => Promise<void> {
  const here = store.file.here;
  const editor = () => tools.script.editor!;
  let previewTimer: ReturnType<typeof setTimeout> | null = null;

  async function open(file: string, line?: number): Promise<void> {
    const split = tools.split;
    if (!split) return;
    if (file === store.file.peekName()) {
      tools.notify(S.split.same);
      return;
    }
    tools.layout.setSurface("desk");
    try {
      await split.open(file, line);
    } catch (e) {
      tools.notify(typeof e === "string" ? e : errorText(e));
      return;
    }
    // 最新の全体構文チェック結果から分割エディタ側にも診断波線を適用する
    const check = store.check.peek();
    if (check) split.applyCheck(check.diagnostics);
    store.shell.write((s) => {
      s.split = true;
    });
    editor().view.requestMeasure();
  }

  async function swap(): Promise<void> {
    const split = tools.split;
    const other = split?.file;
    const main = store.file.peekName();
    if (!other || !main) return;
    const otherLine = split!.cursorLine();
    const mainLine = editor().cursorLine();
    if (!(await closeSplit(store, tools, dispatch))) return;
    await tools.script.open(other, otherLine);
    if (store.file.peekName() === other) await open(main, mainLine);
  }

  function saved(file: FileText, check?: CheckResult): void {
    tools.reviews.applySplit();
    savedFileInfo(store, file);
    if (here.pane === "split" && tools.split?.file === file.file) void preview(file.file, tools.split.cursorLine());
    void dispatch({ type: "check/run", ...(check ? { given: check } : {}) });
  }

  function cursor(file: string, line: number, focused: boolean): void {
    if (!focused) return;
    here.pane = "split";
    tools.reviews.here();
    const split = tools.split;
    if (split?.base && split.state && tools.here.draft(split.base, split.state.doc.toString(), line)) return;
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      previewTimer = null;
      void preview(file, line);
    }, CURSOR_DELAY);
  }

  /** 指定行周辺のスイープを取得（キャッシュが有効なら再利用）して分割エディタ行のプレビューを更新する。 */
  async function preview(file: string, line: number): Promise<void> {
    const split = tools.split;
    const base = split?.base;
    const stage = store.stage;
    if (!split || !base || split.file !== file || here.pane !== "split" || stage.controls.paused) return;
    if (split.state && split.state.doc.toString() !== base.text && tools.here.draft(base, split.state.doc.toString(), line)) return;
    const got = await tools.here.sweepAt(file, line, base.hash);
    // スイープ取得失敗時や待機中にファイル・フォーカス・行が変わっていた場合は表示を更新しない
    if (!got || tools.split?.file !== file || here.pane !== "split" || split.cursorLine() !== line || split.base?.hash !== base.hash || !split.state || tools.here.draft(base, split.state.doc.toString(), line)) return;
    split.setSweep(got.sweep, base.text, got.window);
    const state = split.state;
    if (!state) return;
    const near = nearestState(state, split.cursorLine());
    stage.driven = null;
    if (near?.state.kind === "page") {
      if (stage.show(near.state.save, near.line, got.sweep.hash)) {
        stage.base = { view: near.state, route: [...near.state.choices], routed: false };
        tools.stageVars.rebuilt();
      }
    } else if (near) {
      const after = got.sweep.after[near.line];
      const next = (after && afterSave(got.sweep, after)) ?? (near.line < state.doc.lines ? playStart(got.sweep, state.doc.toString(), store.project.peek()!.speakers, near.line + 1)?.save : undefined);
      if (stage.showStill(near.state.stage, near.line, next, got.sweep.hash)) {
        stage.base = null;
        tools.stageVars.rebuilt();
      }
    } else stage.showNone();
    // 後でメインエディタ側へフォーカスが戻った際に確実に再描画されるよう placed をリセットする
    here.placed = null;
    store.file.setFacts({ state: near?.state ?? null, played: null, origins: null });
  }

  function menu(file: string, line: number, x: number, y: number): void {
    const split = tools.split;
    const state = split?.state;
    if (!split || !state || split.file !== file) return;
    openMenu(x, y, [
      { label: S.nav.playFrom, keys: S.nav.playFromKeys, run: () => playFrom({ store, tools }, file, line) },
      null,
      { label: S.blocks.menu.comment, run: () => void dispatch({ type: "reviews/compose", split: { from: line, to: line } }) },
      { label: S.blocks.menu.breakpoint, checked: breakpointLines(state).includes(line), run: () => split.toggleBreakpoint(line) },
      { label: S.bookmarks.toggle, keys: S.bookmarks.keys, checked: bookmarkLines(state).includes(line), run: () => split.toggleBookmark(line) },
    ]);
  }

  return async (action) => {
    switch (action.type) {
      case "split/open":
        return open(action.file, action.line);
      case "split/close":
        await closeSplit(store, tools, dispatch);
        return;
      case "split/swap":
        return swap();
      case "split/saved":
        return saved(action.file, action.check);
      case "split/cursor":
        return cursor(action.file, action.line, action.focused);
      case "split/preview":
        return preview(action.file, action.line);
      case "split/pick": {
        const kind = S.palette.kinds.file!;
        const current = store.file.peekName();
        store.overlays.quick.open(store.project.peek()!.files.filter((f) => f.file !== current).map((f) => ({ label: `${f.file}.lim`, detail: "", kind, run: () => void open(f.file) })));
        return;
      }
      case "split/menu":
        return menu(action.file, action.line, action.x, action.y);
    }
  };
}
