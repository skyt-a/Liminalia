import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import type { Diagnostic } from "@liminalia/lang";
import type { CheckResult, FileInfo, SearchOptions, SearchResult } from "../../protocol.ts";
import { errorText } from "../errors.ts";
import type { ProblemCount, ProblemLine } from "../file-tabs.tsx";
import type { SceneMarks } from "../model/scene-marks.ts";
import type { TocBookmark, TocCurrent, TocFound, TocProblems } from "../panes/toc.tsx";
import { cell } from "./cell.ts";

/**
 * シーン一覧（目次）ペインの状態 slice（現在ファイル・シーン・マーカー、ブックマーク、持続トラック更新通知、プロジェクト横断検索）。
 * 問題件数は確定済みのプロジェクトファイル一覧・全体チェック結果・現在ファイルのリアルタイム診断から memo で算出する。
 * 横断検索は検索条件 Signal（ask）からフェッチする非同期 memo とし、検索中の表示切り替え凍結を防ぐため解決後に found へ反映する（「開いているファイル」スコープ時はファイル切り替えで自動再検索）。
 */
export interface TocSlice {
  /** 現在開いているファイル（未オープン時は ""）と現在シーン・カーソル行・マーカー一覧（入力停止後に更新）。 */
  current: Accessor<TocCurrent>;
  setCurrent(current: TocCurrent): void;
  /** シーンごとのタグ・色・進捗ステータス（.liminalia/studio.json の sceneMarks。変化があった場合のみ更新して true を返す）。 */
  marks: Accessor<SceneMarks>;
  peekMarks(): SceneMarks;
  takeMarks(marks: SceneMarks): boolean;
  /** 全ファイルのブックマーク一覧（ファイル名順・行順）。 */
  bookmarks: Accessor<readonly TocBookmark[]>;
  setBookmarks(list: readonly TocBookmark[]): void;
  /** 演出持続トラックの再取得を通知するリビジョンカウンタ（シーンサムネイル再描画用）。 */
  tracks: Accessor<number>;
  tracksChanged(): void;
  /** ファイル見出しおよび各シーン行に表示する問題件数集計。 */
  problems: Accessor<TocProblems>;
  /** プロジェクト横断検索の確定結果（未実行時は null）と検索条件更新メソッド（null で検索終了、未解決の古い検索結果は破棄）。 */
  found: Accessor<TocFound | null>;
  search(opts: SearchOptions | null): void;
}

/** TocSlice が参照する他 slice のデータソース群。 */
export interface TocSources {
  /** 確定済みプロジェクトのファイル一覧（未取得時は null）。 */
  files: Accessor<readonly FileInfo[] | null>;
  /** 確定済みの全体構文チェック結果。 */
  check: Accessor<CheckResult | null>;
  /** 現在開いているファイル名とそのリアルタイム診断リスト。 */
  file: Accessor<string | null>;
  diagnostics: Accessor<readonly Diagnostic[]>;
  /** プロジェクト横断検索の実行関数（開いているファイルは未保存の最新テキストを対象にする）。 */
  search(opts: SearchOptions): Promise<SearchResult>;
}

export function tocSlice(src: TocSources): TocSlice {
  const [current, setCurrent] = cell<TocCurrent>({ file: "", labels: [], cursor: 0, markers: [] });
  const [marks, setMarks, peekMarks] = cell<SceneMarks>({});
  const [bookmarks, setBookmarks] = cell<readonly TocBookmark[]>([]);
  const [tracks, setTracks, peekTracks] = cell(0);
  const problems = createMemo(() => problemCounts(src.check(), src.file(), src.diagnostics(), src.files() ?? []));
  // 「開いているファイル」スコープ検索用にファイル名のみを memo 化する（同一ファイル内のカーソル移動で再検索が走らないようにする）
  const openFile = createMemo(() => current().file);
  const [ask, setAsk] = createSignal<SearchOptions | null>(null, { ownedWrite: true });
  const data = createMemo((): TocFound | null | Promise<TocFound> => {
    const opts = ask();
    if (!opts) return null;
    let asked = opts;
    if (opts.scope === OPEN_FILE) {
      const file = openFile();
      // 開いているファイルが無い場合は全ファイル検索にフォールバックする
      const { scope: _, ...all } = opts;
      asked = file ? { ...opts, scope: file } : all;
    }
    return src.search(asked).then(
      (result): TocFound => ({ kind: "found", result }),
      (e: unknown): TocFound => ({ kind: "failed", text: errorText(e) }),
    );
  });
  const [found, setFound] = cell<TocFound | null>(null);
  // 解決した検索結果を found に格納する（検索解除時の null ではクリアせず、新しい結果が届くまで直前の表示を保つ）
  createEffect(() => data(), {
    effect: (f) => {
      if (f) setFound(f);
    },
    error: () => undefined,
  });
  return {
    current,
    setCurrent,
    marks,
    peekMarks,
    takeMarks: (next) => {
      if (JSON.stringify(next) === JSON.stringify(peekMarks())) return false;
      setMarks(next);
      return true;
    },
    bookmarks,
    setBookmarks,
    tracks,
    tracksChanged: () => setTracks(peekTracks() + 1),
    problems,
    found,
    search: (opts) => setAsk(() => opts),
  };
}

/** 横断検索スコープで「現在開いているファイル」を表す特殊トークン。 */
export const OPEN_FILE = "@open";

/** シーン一覧のファイル見出し・シーン行・ファイルタブ用の問題件数を集計する（開いているファイルのみリアルタイム診断で上書きする）。 */
export function problemCounts(check: CheckResult | null, file: string | null, fileProblems: readonly Diagnostic[], files: readonly FileInfo[]): TocProblems {
  const counts = new Map<string, ProblemCount>();
  const lines = new Map<string, ProblemLine[]>();
  const known = new Set(files.map((f) => f.file));
  const add = (d: Diagnostic) => {
    if (!known.has(d.file) || (d.severity !== "error" && d.severity !== "warning")) return;
    const c = counts.get(d.file) ?? counts.set(d.file, { errors: 0, warnings: 0 }).get(d.file)!;
    if (d.severity === "error") c.errors++;
    else c.warnings++;
    (lines.get(d.file) ?? lines.set(d.file, []).get(d.file)!).push({ line: d.line, error: d.severity === "error" });
  };
  for (const d of check?.diagnostics ?? []) if (d.file !== file) add(d);
  if (file) for (const d of fileProblems) add({ ...d, file });
  return { counts, lines };
}
