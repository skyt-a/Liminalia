import type { EditorState } from "@codemirror/state";
import type { StoredBreakpoint } from "../../protocol.ts";
import { bookmarkLines, nextBookmark } from "../editor/bookmarks.ts";
import { errorText } from "../errors.ts";
import { placeBookmarks, storeBookmark } from "../model/bookmarks.ts";
import { placeBreakpoints, relinkBreakpoints, storeBreakpoint } from "../model/breakpoints.ts";
import { sceneId } from "../model/incoming.ts";
import { allTags, cleanMark } from "../model/scene-marks.ts";
import { editSceneMark } from "../scene-marks-dialog.tsx";
import { S } from "../strings.ts";
import type { Dispatch } from "./actions.ts";
import { stored, storeLocal } from "./local-store.ts";
import type { StudioStore } from "./store.ts";
import type { MarksTools, StudioTools } from "./tools.ts";

/** ブックマーク変更をメタデータファイルへ書き込むまでのデバウンス時間（ms。打鍵ごとの頻繁な書き込みを防ぐ）。 */
const BOOKMARK_SAVE_DELAY = 600;
/** ブレークポイント変更をメタデータファイルへ書き込むまでのデバウンス時間（ms）。 */
const BREAKPOINT_SAVE_DELAY = 400;

/** 行マーカー（ブックマーク・ブレークポイント）およびシーンマーカーの状態更新アクション。 */
export type MarksAction =
  /** 保存済みブレークポイントを読み込み、各ファイルの現在の行内容と照合してプレビューと一覧へ反映する。 */
  | { type: "marks/load" }
  /**
   * エディタで開いていないファイルのブックマーク行位置を最新のファイル内容に合わせて再計算する（外部編集・リネーム・シーン移動時）。
   * 実行中に再要求された場合は完了後に続けて再実行する。
   */
  | { type: "marks/place-bookmarks" }
  /** カーソル行のブックマークを追加・解除する（⌘⌥K）。 */
  | { type: "marks/bookmark-toggle" }
  /** 開いているファイル内の次（dir: 1）または前（dir: -1）のブックマークへ移動する（F2 / ⇧F2）。 */
  | { type: "marks/bookmark-jump"; dir: 1 | -1 }
  /** 指定したブックマークを削除する（シーン一覧ペインからの削除で、他ファイルのブックマークも対象）。 */
  | { type: "marks/bookmark-remove"; file: string; line: number }
  /** プレビュー操作バーの一覧からブレークポイントの削除・停止条件の設定・全件解除を行う。 */
  | { type: "marks/breakpoint-remove"; mark: StoredBreakpoint }
  | { type: "marks/breakpoint-cond"; mark: StoredBreakpoint; cond: string }
  | { type: "marks/breakpoint-clear" }
  /** シーンのタグ・色・進捗ステータス編集ダイアログを開く（Studio 専用メタデータでありゲーム本編の出力には含まれない）。 */
  | { type: "marks/scene-edit"; file: string; label: string | null }
  /** シーンマーカーの更新通知（シーン一覧を同期再描画し、フローチャート表示中であればマップも再描画する）。 */
  | { type: "marks/scenes-changed" };

/** マーカー管理ツール群が参照する外部ツール型。 */
type Tools = Pick<StudioTools, "api" | "script" | "split" | "state" | "notify" | "paint">;

/**
 * 行マーカー・シーンマーカー管理ツール群を構築する。CodeMirror コールバックや初期化シーケンスから呼ばれる同期 API と Action の usecase を提供する。
 * シーン一覧の行構造が変わる更新（ブックマーク一覧やシーンマーカー）はその場で同期描画する。
 */
export function marksTools(store: StudioStore, tools: Tools, dispatch: Dispatch): MarksTools {
  const m = store.marks;
  const file = () => store.file.peekName();
  const editor = () => tools.script.editor!;
  let bookmarkTimer: ReturnType<typeof setTimeout> | null = null;
  let bpTimer: ReturnType<typeof setTimeout> | null = null;
  let placing = false;
  let placeAgain = false;

  /** 全ファイルのブックマークをファイル名順・行番号順で返す（開いているファイルは編集中ドキュメントの最新行とテキストを使用し、削除済みファイルは除外）。 */
  function bookmarkList(): { file: string; line: number; text: string }[] {
    const out: { file: string; line: number; text: string }[] = [];
    const split = tools.split;
    const live = (f: string): EditorState | null => (f === file() && tools.script.editor ? editor().state : f === split?.file ? split.state : null);
    for (const f of [...store.project.peek()!.files].sort((a, b) => a.file.localeCompare(b.file, "en", { numeric: true }))) {
      const state = live(f.file);
      if (state) {
        for (const line of bookmarkLines(state)) out.push({ file: f.file, line, text: storeBookmark(line, state.doc.line(line).text).text });
      } else for (const b of m.bookmarks.get(f.file) ?? []) out.push({ file: f.file, line: b.line, text: b.text });
    }
    return out;
  }

  /** シーン一覧ペインのブックマーク一覧を最新状態で更新し、即座に同期描画する。 */
  function showBookmarks(): void {
    store.toc.setBookmarks(bookmarkList());
    // シーン一覧の行構造を変える更新はエディタ再描画より先に同期反映する
    tools.paint();
  }

  /** 開いているファイルの行マーカー変更を通知する（次の microtask でエディタ側のガター表示が更新される）。 */
  function lineChanged(): void {
    store.file.marksChanged();
  }

  /** ブックマークを Studio 用メタデータへ遅延保存する（外部で更新された他ファイルの記録を上書きしないよう、この画面で変更したファイル分のみマージする）。 */
  function saveBookmarksSoon(): void {
    if (bookmarkTimer) clearTimeout(bookmarkTimer);
    bookmarkTimer = setTimeout(() => {
      bookmarkTimer = null;
      const dirty = [...m.bookmarkDirty];
      m.bookmarkDirty.clear();
      void tools.state
        .update((state) => {
          const all = { ...(state.bookmarks ?? {}) };
          for (const f of dirty) {
            const marks = m.bookmarks.get(f);
            if (marks && marks.length > 0) all[f] = marks;
            else delete all[f];
          }
          if (Object.keys(all).length > 0) state.bookmarks = all;
          else delete state.bookmarks;
        })
        .catch((e: unknown) => {
          for (const f of dirty) m.bookmarkDirty.add(f);
          tools.notify(S.bookmarks.failed(errorText(e)));
        });
    }, BOOKMARK_SAVE_DELAY);
  }

  async function placeOtherBookmarks(): Promise<void> {
    if (placing) {
      placeAgain = true;
      return;
    }
    placing = true;
    try {
      const project = store.project.peek()!;
      const split = tools.split;
      const hashes = new Map(project.files.map((f) => [f.file, f.hash] as const));
      const open = new Set([file(), split?.file].filter((f): f is string => !!f));
      const stale = (f: string) => !open.has(f) && hashes.has(f) && m.bookmarkBase.get(f) !== hashes.get(f);
      // シーン移動先やリネーム先へ開発サーバー側でマーカーが移されている可能性があるため、現在マーカーが無いファイルも確認する
      const changed = [...hashes.keys()].filter(stale);
      if (changed.length === 0) return;
      try {
        const saved = (await tools.api.studioState()).bookmarks ?? {};
        for (const f of new Set([...m.bookmarks.keys(), ...Object.keys(saved)])) {
          if (open.has(f) || m.bookmarkDirty.has(f)) continue;
          const marks = saved[f];
          if (marks && marks.length > 0) m.bookmarks.set(f, marks);
          else m.bookmarks.delete(f);
        }
      } catch {
        // メタデータ再読み込みに失敗した場合はメモリ上のマーカー情報で再配置する
      }
      let moved = false;
      for (const f of changed) {
        if ((m.bookmarks.get(f) ?? []).length === 0) {
          m.bookmarkBase.set(f, hashes.get(f)!);
          continue;
        }
        // 読み込めないファイルのブックマークは次回ファイルを開いた際に再照合する
        const disk = await tools.api.file(f).catch(() => null);
        if (!disk || open.has(f) || file() === f || tools.split?.file === f) continue;
        const r = placeBookmarks(m.bookmarks.get(f) ?? [], disk.text.split("\n"));
        m.bookmarkBase.set(f, disk.hash);
        if (!r.changed) continue;
        m.bookmarks.set(f, r.marks);
        m.bookmarkDirty.add(f);
        moved = true;
      }
      if (moved) saveBookmarksSoon();
      showBookmarks();
    } finally {
      placing = false;
      if (placeAgain) {
        placeAgain = false;
        void placeOtherBookmarks();
      }
    }
  }

  /** ブレークポイント一覧をプレビューと UI へ反映し、save 指定時はメタデータへ遅延保存する。 */
  function breakpointsUpdated(save: boolean): void {
    store.stage.setBreakpoints(m.bpMarks.map((b) => ({ file: b.file, line: b.line, ...(b.cond ? { cond: b.cond } : {}) })));
    m.breakpoints.set(m.bpMarks, m.bpLost);
    lineChanged();
    if (!save) return;
    if (bpTimer) clearTimeout(bpTimer);
    bpTimer = setTimeout(() => {
      bpTimer = null;
      const all = [...m.bpMarks, ...m.bpLost];
      void tools.state
        .update((state) => {
          if (all.length > 0) state.breakpoints = all;
          else delete state.breakpoints;
        })
        .catch((e: unknown) => tools.notify(S.breakpoints.failed(errorText(e))));
    }, BREAKPOINT_SAVE_DELAY);
  }

  /**
   * 保存済みブレークポイント（.liminalia/studio.json）を読み込む。旧版の localStorage に保存された行番号のみの記録があれば現在の行テキスト付きへ移行する。
   * 各ファイルの現在のテキストから該当行を再特定したうえでプレビューと一覧へ反映する。
   */
  async function loadBreakpoints(): Promise<void> {
    const api = tools.api;
    let marks: StoredBreakpoint[] = [];
    try {
      marks = (await api.studioState()).breakpoints ?? [];
    } catch {
      // メタデータ読み込み失敗時は空状態から開始する
    }
    const legacyKey = `breakpoints.${store.project.peek()!.id}`;
    const legacy = stored(legacyKey, "");
    if (marks.length === 0 && legacy) {
      try {
        for (const [f, lines] of Object.entries(JSON.parse(legacy) as Record<string, unknown>)) {
          if (!Array.isArray(lines)) continue;
          // ファイルを読み込めない場合は旧形式ブレークポイントの移行をスキップする
          const text = (await api.file(f).catch(() => null))?.text.split("\n");
          if (text) for (const l of lines) if (Number.isInteger(l) && l >= 1 && l <= text.length) marks.push(storeBreakpoint(f, l, text[l - 1]!));
        }
      } catch {
        // 不正な旧形式データは破棄する
      }
      storeLocal(legacyKey, "");
    }
    const placed: StoredBreakpoint[] = [];
    const lost: StoredBreakpoint[] = [];
    for (const f of [...new Set(marks.map((b) => b.file))]) {
      const own = marks.filter((b) => b.file === f);
      const split = tools.split;
      // ファイル取得に失敗したブレークポイントは行位置不明（lost）として一覧に通知する
      const text = f === file() ? editor().text() : f === split?.file ? split.state?.doc.toString() : (await api.file(f).catch(() => null))?.text;
      if (text === undefined) {
        lost.push(...own);
        continue;
      }
      const r = placeBreakpoints(own, text.split("\n"));
      placed.push(...r.placed);
      lost.push(...r.lost);
    }
    m.bpMarks = placed;
    m.bpLost = lost;
    const open = file();
    if (open) editor().setBreakpoints(m.bpMarks.filter((b) => b.file === open).map((b) => b.line));
    const split = tools.split;
    const splitFile = split?.file;
    if (splitFile) split!.setBreakpoints(m.bpMarks.filter((b) => b.file === splitFile).map((b) => b.line));
    breakpointsUpdated(legacy !== "");
  }

  async function editMarksOf(f: string, label: string | null): Promise<void> {
    const id = sceneId(f, label);
    const marks = store.toc.peekMarks();
    const answer = await editSceneMark(label ? `#${label}` : S.scenes.head, marks[id], allTags(marks));
    if (answer === undefined) return;
    try {
      await tools.state.update((state) => {
        const all = { ...state.sceneMarks };
        const mark = answer ? cleanMark(answer) : null;
        if (mark) all[id] = mark;
        else delete all[id];
        if (Object.keys(all).length > 0) state.sceneMarks = all;
        else delete state.sceneMarks;
      });
    } catch (e) {
      tools.notify(S.sceneMarks.saveFailed(errorText(e)));
    }
  }

  async function run(action: MarksAction): Promise<void> {
    switch (action.type) {
      case "marks/load":
        return loadBreakpoints();
      case "marks/place-bookmarks":
        return placeOtherBookmarks();
      case "marks/bookmark-toggle": {
        if (store.shell.peek().surface !== "desk") return;
        const split = tools.split;
        if (split?.focused) split.toggleBookmark(split.cursorLine());
        else if (file()) editor().toggleBookmark(editor().cursorLine());
        return;
      }
      case "marks/bookmark-jump": {
        if (store.shell.peek().surface !== "desk" || !file()) return;
        const line = nextBookmark(bookmarkLines(editor().state), editor().cursorLine(), action.dir);
        if (line === null) tools.notify(S.bookmarks.none);
        else editor().gotoLine(line);
        return;
      }
      case "marks/bookmark-remove": {
        const { file: f, line } = action;
        if (f === file()) {
          if (bookmarkLines(editor().state).includes(line)) editor().toggleBookmark(line);
          return;
        }
        const split = tools.split;
        if (f === split?.file) {
          split.toggleBookmark(line);
          return;
        }
        const rest = (m.bookmarks.get(f) ?? []).filter((b) => b.line !== line);
        if (rest.length > 0) m.bookmarks.set(f, rest);
        else m.bookmarks.delete(f);
        m.bookmarkDirty.add(f);
        saveBookmarksSoon();
        showBookmarks();
        return;
      }
      case "marks/breakpoint-remove": {
        const mark = action.mark;
        if (mark.file === file() && m.bpMarks.includes(mark)) {
          editor().setBreakpoints(m.bpMarks.filter((b) => b.file === mark.file && b !== mark).map((b) => b.line));
          return;
        }
        const split = tools.split;
        if (mark.file === split?.file && m.bpMarks.includes(mark)) {
          split.setBreakpoints(m.bpMarks.filter((b) => b.file === mark.file && b !== mark).map((b) => b.line));
          return;
        }
        m.bpMarks = m.bpMarks.filter((b) => b !== mark);
        m.bpLost = m.bpLost.filter((b) => b !== mark);
        breakpointsUpdated(true);
        return;
      }
      case "marks/breakpoint-cond": {
        const { mark, cond } = action;
        const next = { ...mark };
        if (cond) next.cond = cond;
        else delete next.cond;
        m.bpMarks = m.bpMarks.map((b) => (b === mark ? next : b));
        m.bpLost = m.bpLost.map((b) => (b === mark ? next : b));
        breakpointsUpdated(true);
        tools.notify(cond ? S.breakpoints.condSet(cond) : S.breakpoints.condCleared);
        return;
      }
      case "marks/breakpoint-clear":
        m.bpMarks = [];
        m.bpLost = [];
        if (file()) editor().setBreakpoints([]);
        tools.split?.setBreakpoints([]);
        breakpointsUpdated(true);
        return;
      case "marks/scene-edit":
        return editMarksOf(action.file, action.label);
      case "marks/scenes-changed":
        // シーン一覧の行再構築を即座に同期描画し、フローチャート表示中ならマップ画面もリフレッシュする
        tools.paint();
        if (store.shell.peek().surface === "map") void dispatch({ type: "view/reload", id: "map" });
        return;
    }
  }

  return {
    run,
    bookmarkList,
    showBookmarks,
    lineChanged,
    bookmarkLinesFor: (f, text) => {
      const marks = m.bookmarks.get(f) ?? [];
      if (marks.length === 0) return [];
      return placeBookmarks(marks, text.split("\n")).marks.map((b) => b.line);
    },
    bookmarksChanged: (f, state, lines) => {
      const doc = state.doc;
      if (lines.length > 0) m.bookmarks.set(f, lines.map((line) => storeBookmark(line, doc.line(line).text)));
      else m.bookmarks.delete(f);
      m.bookmarkBase.delete(f);
      m.bookmarkDirty.add(f);
      saveBookmarksSoon();
      showBookmarks();
      if (f === file()) lineChanged();
    },
    renameFile: (from, to) => {
      const marks = m.bookmarks.get(from);
      m.bookmarks.delete(from);
      m.bookmarkBase.delete(from);
      if (marks) m.bookmarks.set(to, marks);
      if (m.bookmarkDirty.delete(from)) m.bookmarkDirty.add(to);
    },
    placeFileBreakpoints: (f, text) => {
      const own = [...m.bpMarks, ...m.bpLost].filter((b) => b.file === f);
      const r = placeBreakpoints(own, text.split("\n"));
      m.bpMarks = [...m.bpMarks.filter((b) => b.file !== f), ...r.placed];
      m.bpLost = [...m.bpLost.filter((b) => b.file !== f), ...r.lost];
      return r.placed.map((b) => b.line);
    },
    breakpointsChanged: (f, doc, lines) => {
      const before = m.bpMarks.filter((b) => b.file === f);
      const next = relinkBreakpoints(f, before, lines, doc);
      const same = next.length === before.length && next.every((b, i) => b.line === before[i]!.line && b.hash === before[i]!.hash && b.cond === before[i]!.cond);
      m.bpMarks = [...m.bpMarks.filter((b) => b.file !== f), ...next];
      breakpointsUpdated(!same);
    },
  };
}
