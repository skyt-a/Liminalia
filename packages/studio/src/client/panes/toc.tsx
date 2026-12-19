import { NAME_PATTERN } from "@liminalia/lang";
import { createEffect, createMemo, createProjection, createSignal, flush, For, getOwner, Match, onSettled, runWithOwner, Show, Switch, untrack, type Accessor, type Owner } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import type { FileInfo, SearchLine, SearchOptions, SearchResult, StageTrack, StoryMap } from "../../protocol.ts";
import { middleTruncated } from "../dom.ts";
import { LookFace, marksIn, type Look } from "../look.tsx";
import { moreButton, openMenu, type MenuItem } from "../menu.tsx";
import { S } from "../strings.ts";
import { lazyList, type LazyList } from "../lazy-list.ts";
import { rowsRoot } from "../ui/lazy-rows.ts";
import { Icon } from "../ui/icon.tsx";
import { problemDot, type ProblemCount, type ProblemLine } from "../file-tabs.tsx";
import { dotColor, markFilterChoices, matchesMark, markSummary, type SceneMarks } from "../model/scene-marks.ts";
import { sceneId } from "../model/incoming.ts";
import { folderNames } from "../model/map-filter.ts";
import { loadSearchFlags, onSearchFlags, saveSearchFlags, type SearchFlag, type SearchFlags } from "../search-flags.ts";
import type { SceneMarker } from "../../scene-markers.ts";
import { closeOnBackIfMobile } from "../mobile-back.ts";
import { ReplacePanelView, type ReplaceActions, type ReplaceHandle } from "./replace-panel.tsx";

/**
 * 左ペインのシーン一覧（目次）およびプロジェクト全体の横断検索・一括置換コンポーネント。
 *
 * Toc の props（値はすべて Accessor）:
 * - files: プロジェクトのシナリオ一覧（GET /project。未取得時は null で描画しない）
 * - map: ストーリーマップ（GET /map。各シーンの冒頭本文と物語順の算出に使用。未取得時は名前順にフォールバック）
 * - current: 現在開いているファイル、ラベル一覧、カーソル行、シーンマーカー（カーソル移動時は現在シーンが変化したときのみ再構築）
 * - marks / problems / bookmarks / speakers / entry / tracks（ステージトラック再取得トリガー）
 * - found / search(opts): 横断検索結果と検索条件変更コールバック
 * - replace / actions / error(text) / handle(h)（focusSearch / focusList / searchFor / openReplace / openFileMenu）
 * 外枠の <nav class="toc"> と is-searching クラスは呼び出し元（app/toc.tsx の TocSection）が管理する。
 */

/** シーン（ラベル）情報。text は冒頭本文（無ければ空文字）。 */
export interface SceneLabel {
  name: string;
  line: number;
  text?: string;
}

const SEARCH_LIMIT = 300;
/** 横断検索スコープの「開いているファイル」を表す特殊値（app/toc-store.ts の OPEN_FILE と共通）。 */
const OPEN_SCOPE = "@open";
/** シーン一覧を展開中のファイル集合を保存する localStorage キー（デフォルトはすべて折りたたみ）。 */
const OPEN_KEY = "liminalia.studio.tocOpen";

function loadOpen(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
/** 折りたたんだフォルダ集合を保存する localStorage キー（デフォルトはすべて展開）。 */
const FOLDERS_KEY = "liminalia.studio.tocFolders";

function loadClosedFolders(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** 目次リストの 1 項目（名前順表示時のフォルダ見出しまたはファイル項目）。depth はインデント階層。 */
export type TocItem = { kind: "folder"; path: string; name: string; depth: number; files: number } | { kind: "file"; file: FileInfo; name: string; depth: number };

/**
 * 名前順にソートされたファイル一覧へフォルダ見出しを挿入してツリー順リストを構築する。
 * closed に含まれるフォルダ配下は非表示（フォルダ見出し自体は表示）とし、同階層ではフォルダをファイルより先に並べる。
 */
export function folderItems(files: readonly FileInfo[], closed: ReadonlySet<string>): TocItem[] {
  type Folder = { name: string; path: string; folders: Map<string, Folder>; files: FileInfo[] };
  const root: Folder = { name: "", path: "", folders: new Map(), files: [] };
  for (const f of files) {
    const parts = f.file.split("/");
    let at = root;
    for (const part of parts.slice(0, -1)) {
      const path = at.path ? `${at.path}/${part}` : part;
      let next = at.folders.get(part);
      if (!next) {
        next = { name: part, path, folders: new Map(), files: [] };
        at.folders.set(part, next);
      }
      at = next;
    }
    at.files.push(f);
  }
  const count = (d: Folder): number => d.files.length + [...d.folders.values()].reduce((n, c) => n + count(c), 0);
  const out: TocItem[] = [];
  const visit = (d: Folder, depth: number) => {
    for (const c of [...d.folders.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) {
      out.push({ kind: "folder", path: c.path, name: c.name, depth, files: count(c) });
      if (!closed.has(c.path)) visit(c, depth + 1);
    }
    for (const f of d.files) out.push({ kind: "file", file: f, name: f.file.slice(f.file.lastIndexOf("/") + 1), depth });
  };
  visit(root, 0);
  return out;
}

/** シーンサムネイル上に重ねて表示するキャラクター顔アイコンの最大数。 */
const FACES = 3;
/** 目次リスト内で上下矢印キー移動の対象となる要素セレクタ。 */
const TOC_ITEMS = ".toc-folder, .toc-file-name, .scene-row, .toc-add";
/** ファイル並び順を保存する localStorage キー（name: 自然順の名前ソート、story: 物語の到達順）。 */
const ORDER_KEY = "liminalia.studio.tocOrder";
type Order = "name" | "story";
/** 初回描画時に先行生成する行数（現在開いているファイルがそれ以降にある場合はその位置まで生成する）。 */
const FIRST_ROWS = 40;

function loadOrder(): Order {
  try {
    return localStorage.getItem(ORDER_KEY) === "story" ? "story" : "name";
  } catch {
    return "name";
  }
}

/** 数値部分を数値として比較する自然順のファイル名ソート関数（chapter3_2 を chapter3_10 より前に並べる）。 */
const fileNames = new Intl.Collator("en", { numeric: true });
const byName = (a: FileInfo, b: FileInfo) => fileNames.compare(a.file, b.file);

/**
 * 物語の進行順にファイルを並べる。ストーリーマップのエントリポイントから遷移先（次シーン、@jump、@call、選択肢、コマンド遷移先）を
 * 記述行順の深さ優先でたどり、初めて到達した順に reached へ格納する。未到達ファイルは名前順で unreached に返す。
 */
export function storyOrder(files: readonly FileInfo[], map: StoryMap): { reached: FileInfo[]; unreached: FileInfo[] } {
  const fileOf = new Map(map.nodes.map((n) => [n.id, n.file] as const));
  const next = new Map<string, string[]>();
  for (const e of [...map.edges].sort((a, b) => a.line - b.line)) {
    if (e.missing || !fileOf.has(e.to)) continue;
    const list = next.get(e.from) ?? [];
    list.push(e.to);
    next.set(e.from, list);
  }
  const order: string[] = [];
  const seenFiles = new Set<string>();
  const seenNodes = new Set<string>();
  const stack = fileOf.has(map.entry) ? [map.entry] : [];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seenNodes.has(id)) continue;
    seenNodes.add(id);
    const file = fileOf.get(id)!;
    if (!seenFiles.has(file)) {
      seenFiles.add(file);
      order.push(file);
    }
    // 先に記述された遷移先から順に探索されるよう逆順でスタックへ積む
    stack.push(...(next.get(id) ?? []).filter((to) => !seenNodes.has(to)).reverse());
  }
  const byFile = new Map(files.map((f) => [f.file, f] as const));
  return {
    reached: order.flatMap((f) => byFile.get(f) ?? []),
    unreached: files.filter((f) => !seenFiles.has(f.file)).sort(byName),
  };
}

/** シーンマーカー一覧用のファイル並び順を返す（折りたたみフォルダ内のファイルも含めてファイル一覧と同じ順序にする）。 */
export function markerFileOrder(files: readonly FileInfo[], order: Order, map: StoryMap | null): FileInfo[] {
  if (order === "story" && map) {
    const { reached, unreached } = storyOrder(files, map);
    return [...reached, ...unreached];
  }
  return folderItems([...files].sort(byName), new Set()).flatMap((item) => item.kind === "file" ? [item.file] : []);
}

/** セレクトボックスの選択肢（検索スコープ・話者・シーンマーク絞り込み用）。 */
interface Choice {
  value: string;
  label: string;
}

/** ブックマーク項目。 */
export interface TocBookmark {
  file: string;
  line: number;
  text: string;
}

/** 現在開いているファイル（未選択時は ""）と、編集中バッファから抽出したラベル一覧・カーソル行・マーカー一覧。 */
export interface TocCurrent {
  file: string;
  labels: readonly SceneLabel[];
  cursor: number;
  markers: readonly SceneMarker[];
}

/** ファイル別のエラー・警告件数（ファイル見出しのドット用）と問題発生行リスト（シーン行の範囲別ドット用）。 */
export interface TocProblems {
  counts: ReadonlyMap<string, ProblemCount>;
  lines: ReadonlyMap<string, readonly ProblemLine[]>;
}

/** 横断検索のレスポンス状態（成功結果またはエラーメッセージ）。 */
export type TocFound = { kind: "found"; result: SearchResult } | { kind: "failed"; text: string };

/** 全ファイル一括置換パネル（ReplacePanelView）へ渡す操作インターフェース。 */
export type TocReplace = ReplaceActions;

/** 目次ペインが呼び出す操作コールバック群（ファイル遷移、ファイル操作、ステージトラック取得など）。 */
export interface TocActions {
  open(file: string, line?: number): void;
  addMarker(): void;
  /** シナリオファイルが格納されているフォルダを OS のファイラで開く。 */
  revealFile?(file: string): void;
  /** シナリオファイルの新規作成・複製・リネーム・ゴミ箱移動（ファイル名はバリデーション済みで渡す）。 */
  create(file: string): Promise<void>;
  duplicate(from: string, to: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  trash(file: string): Promise<void>;
  /** ファイル末尾に新しいシーン（ラベル）を追記してその位置を開く。 */
  addScene(file: string, name: string): Promise<void>;
  /** キャッシュ済みのステージトラック取得関数（未取得なら undefined）と非同期フェッチ関数。 */
  cachedTrack(file: string): StageTrack | undefined;
  track(file: string): Promise<StageTrack | null>;
  look: Look;
  /** 名前入力欄を表示するために閉じていた目次ペインを展開する。 */
  showPanel(): void;
  /** シーン行のコンテキストメニューを開く（label はファイル先頭シーンなら空文字、line は開始行）。 */
  sceneMenu(file: string, label: string, line: number, x: number, y: number): void;
  /** ブックマーク一覧のコンテキストメニューからブックマークを解除する。 */
  removeBookmark?(file: string, line: number): void;
  /** 指定ファイルを右側の分割エディタで並べて開く（未対応時はメニュー非表示）。 */
  split?(file: string): void;
  /** 横断検索結果の表示開始・終了を通知する（表示中は Studio 側で目次ペイン幅を広げる）。 */
  searching?(on: boolean): void;
  /** ファイルの下書き状態（先頭の `// lim: draft`）を切り替える（未対応時はメニュー非表示）。 */
  draft?(file: string, on: boolean): void;
  /** ペイン先頭に配置するヘッダー要素を返す（app/desk.tsx の deskSlots）。 */
  head?(): JSX.Element;
}

/** 外部（ショートカットキーや他画面）から目次ペインを操作するハンドル。 */
export interface TocHandle {
  /** 横断検索バーを展開して検索入力欄へフォーカスする（⌘⇧F）。 */
  focusSearch(): void;
  /** 目次リストへフォーカスを移す（F6。Tab 進入時と同じ対象行へ移動）。 */
  focusList(): void;
  /** 横断検索バーを展開して指定クエリで検索を実行する（⌘K パレットからのフォールバック検索用）。 */
  searchFor(query: string): void;
  /** 全ファイル一括置換パネルを開く（パラメータ省略時は現在の検索条件を引き継ぐ）。 */
  openReplace(query?: string, replacement?: string, flags?: { regex: boolean; body: boolean }): void;
  /** シナリオヘッダーなどペイン外のトリガーから現在ファイルのコンテキストメニューを開く。 */
  openFileMenu(file: string, x: number, y: number, extra: MenuItem[]): void;
}

/** AI 変更案の差分サマリー型。 */
/** AI による未反映の変更案情報（目次上で変更対象ファイルとシーンにバッジを表示する）。 */
export interface TocDraft {
  file: string;
  /** change は編集タスクの差分（ファイルに追加・削除行数、シーンに「変更 N」）、proposal は相談回答の提案（シーンに「案 N」）。 */
  kind: "change" | "proposal";
  added: number;
  removed: number;
  /** 変更が含まれる現在のシナリオ行番号リスト（シーン単位の件数集計に使用）。 */
  lines: readonly number[];
}

export interface TocProps {
  /** AI 変更案サマリー（未発生時や AI 無効時は非表示）。 */
  draft?: Accessor<TocDraft | null> | undefined;
  /**
   * 未解決レビューコメントが存在する行番号マップ（ファイル → 行番号配列）。各シーン範囲内の件数バッジを表示する。
   * 更新されてもリスト全体は再構築せず、対象行のバッジのみリアクティブに更新される。
   */
  reviews?: Accessor<ReadonlyMap<string, readonly number[]>> | undefined;
  /** シナリオファイル一覧（GET /project の files。未取得時は null でリストを描画しない）。 */
  files: Accessor<readonly FileInfo[] | null>;
  /** ストーリーマップ（GET /map。他ファイルのシーン冒頭本文と物語順ソートに使用。未取得時は null）。 */
  map: Accessor<StoryMap | null>;
  current: Accessor<TocCurrent>;
  /** シーンごとのタグ・色・ステータス設定（.liminalia/studio.json の sceneMarks）。 */
  marks: Accessor<SceneMarks>;
  /** 構文チェック由来の問題件数情報（更新時もリスト全体は再構築せずドット表示のみ更新する）。 */
  problems: Accessor<TocProblems>;
  /** ブックマーク一覧（ファイル名・行番号順）。 */
  bookmarks: Accessor<readonly TocBookmark[]>;
  /** 話者一覧（横断検索バー展開時に話者フィルタの選択肢として読み取る）。 */
  speakers: Accessor<readonly string[]>;
  /** エントリポイントのシナリオファイル名（下書き化およびゴミ箱移動を禁止する）。 */
  entry: Accessor<string>;
  /** ステージトラック再取得完了の通知トリガー（変化時にサムネイルを再描画する）。 */
  tracks: Accessor<unknown>;
  /**
   * 横断検索の最新結果（未取得時は null）。入力のたびに search で新条件を通知し、新しい結果オブジェクトに置き換わるまで直前の結果表示を維持する。
   * 古いリクエストの結果を破棄するのは呼び出し元ストアの責務。
   */
  found: Accessor<TocFound | null>;
  /** 横断検索の条件を更新する（検索終了時、一括置換モード切り替え時、不正な正規表現時は null を渡して進行中の結果を破棄する）。 */
  search(opts: SearchOptions | null): void;
  replace: TocReplace;
  actions: TocActions;
  /** ファイル名バリデーションエラーなどをトースト通知する。 */
  error(text: string): void;
  /** 初期化時に一度だけ外部操作ハンドルを受け取るコールバック。 */
  handle?(handle: TocHandle): void;
}

/** 遅延描画リストの 1 行モデル（描画時に RowContext と組み合わせて DOM を生成する）。 */
export type TocRow =
  | { kind: "folder"; item: Extract<TocItem, { kind: "folder" }> }
  | { kind: "divider" }
  | { kind: "file"; item: Extract<TocItem, { kind: "file" }> }
  | { kind: "empty"; text: string };

/** リスト構築時点のスナップショット情報（各行の内容は生成後に不変とし、問題数・コメント数バッジのみ個別購読で更新する）。 */
interface RowContext {
  /** ストーリーマップから抽出したシーン冒頭本文マップ（`ファイル#ラベル` → 本文）。 */
  texts: ReadonlyMap<string, string>;
  /** 現在カーソルがあるシーンのラベル名（ファイル先頭シーンは ""、未選択時は null）。 */
  here: string | null;
  current: string;
  currentLabels: readonly SceneLabel[];
  marks: SceneMarks;
  markFilter: string;
  /** 表示中のファイル名一覧（`.lim` 付き。狭幅での先頭共通プレフィックス中間省略に使用）。 */
  names: readonly string[];
  folders: readonly string[];
  /** AI 変更案サマリー（無ければ null）。 */
  draft: TocDraft | null;
}

/** 横断検索結果リストの 1 行モデル。 */
type HitRow = { kind: "note"; text: string } | { kind: "file"; file: string; count: number } | { kind: "hit"; file: string; line: SearchLine; pack: boolean };

/** 横断検索結果領域の表示状態。 */
export type TocResults = { kind: "none" } | { kind: "problem"; text: string } | { kind: "replace" } | { kind: "hits"; rows: readonly HitRow[] };

/** 検索結果領域の表示モード（remote の場合、since から参照が切り替わるまで直前の結果表示を維持する）。 */
type ResultMode = { kind: "none" } | { kind: "problem"; text: string } | { kind: "replace" } | { kind: "remote"; since: TocFound | null };

/** 検索オプション切り替えボタンの定義一覧を返す。 */
const flagButtons = (): readonly { key: SearchFlag; label: string; title: string }[] => [
  { key: "body", label: S.search.body, title: S.search.bodyTitle },
  { key: "kana", label: S.search.kana, title: S.search.kanaTitle },
  { key: "caseSensitive", label: S.search.matchCase, title: S.search.matchCaseTitle },
  { key: "regex", label: S.search.regex, title: S.search.regexTitle },
];

/** 2 つのシーンラベル配列が同一内容（名前・行番号・冒頭本文）か比較する。 */
const sameLabels = (a: readonly SceneLabel[], b: readonly SceneLabel[]) => a === b || (a.length === b.length && a.every((l, i) => l.name === b[i]!.name && l.line === b[i]!.line && l.text === b[i]!.text));

/** 単一ファイルの問題状態を比較用文字列キーにシリアライズする（同一ならドットを再描画しない）。 */
function fileProblemsKey(count: ProblemCount | undefined, lines: readonly ProblemLine[] | undefined): string {
  return `${count?.errors ?? 0}:${count?.warnings ?? 0}/${(lines ?? []).map((x) => `${x.line}${x.error ? "e" : "w"}`).join(",")}`;
}

/** 横断検索結果を表示用の行配列に変換する（上限 SEARCH_LIMIT 行まで）。 */
function hitRows(result: SearchResult): HitRow[] {
  const lines = result.files.reduce((n, f) => n + f.lines.length, 0);
  const rows: HitRow[] = [{ kind: "note", text: lines ? S.projectSearchCount(lines, result.files.length) : S.projectSearchNone }];
  let shown = 0;
  for (const f of result.files) {
    if (shown >= SEARCH_LIMIT) break;
    rows.push({ kind: "file", file: f.file, count: f.lines.reduce((n, l) => n + l.spans.length, 0) });
    for (const l of f.lines) {
      if (shown >= SEARCH_LIMIT) break;
      shown++;
      rows.push({ kind: "hit", file: f.file, line: l, pack: Boolean(f.pack) });
    }
  }
  if (lines > shown) rows.push({ kind: "note", text: S.projectSearchMore(lines - shown) });
  if (result.truncated) rows.push({ kind: "note", text: S.search.truncated });
  return rows;
}

/**
 * 左ペインのシーン一覧（目次）コンポーネント。ファイルごとに各シーンのミニサムネイル（背景＋登場キャラ顔）、ラベル名、冒頭本文を並べ、クリックで該当行へジャンプする。
 * ファイル見出しのコンテキストメニューから新規作成・複製・リネーム・ゴミ箱移動、「＋」ボタンからシーン追加を行える。
 * ⌘⇧F で上部に横断検索・一括置換バーを展開し、マーカーポップオーバーは document.body 直下に Portal 表示する。
 * 表示順、展開状態、検索条件、置換パネル開閉、マーク絞り込み、ロービング tabindex、スクロール位置は内部で管理する。
 */
export function Toc(props: TocProps) {
  const T = S.search;
  // 内部の状態変更後に即座に flush し、直後のフォーカス移動など DOM 参照を同期的に行えるようにする
  // （イベントハンドラ、タイマー、外部ハンドルからのみ呼び出し、createEffect 内からは呼ばない）
  const now = (write: () => void) => {
    write();
    flush();
  };

  // ---- ペイン内の UI 表示状態（初期値は保存済みの並び順と検索フラグ）
  const [flags, setFlags] = createSignal<SearchFlags>(loadSearchFlags());
  const [order, setOrderNow] = createSignal<Order>(loadOrder());
  /** 検索ツールバー（toc-tools）を展開しているか。 */
  const [tools, setTools] = createSignal(false);
  const [replaceOpen, setReplaceOpenNow] = createSignal(false);
  /** スコープと話者フィルタの選択肢を初期化済みか（検索バーを初めて開くまで生成しない）。 */
  const [filled, setFilled] = createSignal(false);
  const [speakerChoices, setSpeakerChoices] = createSignal<readonly string[]>([]);
  const [speaker, setSpeaker] = createSignal("");
  /** 横断検索結果を表示中か（表示中は通常のシーン一覧リストを非表示にする）。 */
  const [searching, setSearchingNow] = createSignal(false);
  const [mode, setMode] = createSignal<ResultMode>({ kind: "none" });
  const [markersOpen, setMarkersOpen] = createSignal(false);
  const [markerQuery, setMarkerQuery] = createSignal("");
  /** シーン一覧の強制再構築カウンタ（開閉トグル、名前入力キャンセル、ステージトラック取得完了時にインクリメント）。 */
  const [redraw, setRedraw] = createSignal(0);
  const rebuild = () => now(() => setRedraw((n) => n + 1));

  /** シーンマークの絞り込み選択肢と現在選択中のフィルタ値（"" は全件、選択肢消滅時はリセット）。 */
  const markChoices = createMemo(() => markFilterChoices(props.marks(), { all: S.sceneMarks.all, marked: S.sceneMarks.marked, status: S.sceneMarks.statuses, color: S.sceneMarks.colors, tag: S.sceneMarks.tag }));
  const [markFilter, setMarkFilter] = createSignal<string>((prev?: string) => (markChoices().some((c) => c.value === prev) ? prev! : ""));

  // ---- 現在開いているファイルの状態（カーソル移動ごとに通知されるが、ラベル構成または現在シーンが変わったときのみリストを再構築する）
  const curFile = createMemo(() => props.current().file);
  /** 横断検索のスコープ選択肢（全ファイル / 開いているファイル / 各フォルダ）。 */
  const scopes = createMemo<readonly Choice[]>(() => {
    if (!filled()) return [];
    const current = curFile();
    const folders = folderNames((props.files() ?? []).map((f) => f.file)).map((f) => `${f}/`);
    return [{ value: "", label: T.allFiles }, ...(current ? [{ value: OPEN_SCOPE, label: T.openFile(`${current}.lim`) }] : []), ...folders.map((f) => ({ value: f, label: f }))];
  });
  /**
   * 横断検索のスコープ（"": 全ファイル、"@open": 開いているファイル、末尾 "/": フォルダ）と話者フィルタ（"": 全行）。
   * 永続化はせず、選択中のスコープが選択肢から消えた場合はリセットする。
   */
  const [scope, setScope] = createSignal<string>((prev?: string) => (prev !== undefined && scopes().some((c) => c.value === prev) ? prev : ""));
  const curLabels = createMemo(() => props.current().labels, { equals: sameLabels });
  const here = createMemo(() => {
    const cursor = props.current().cursor;
    return curLabels().filter((l) => l.line <= cursor).at(-1)?.name ?? null;
  });
  const texts = createMemo(() => new Map((props.map()?.nodes ?? []).map((n) => [`${n.file}#${n.label ?? ""}`, n.text] as const)));
  /**
   * 問題件数と発生行の投影マップ。数千行すべてに problems 全体を購読させず、ファイル単位のシリアライズキーだけを createProjection に載せて、
   * 件数・行が変化したファイルの見出しとシーン行のみピンポイントで更新する（実データは Store プロキシで包まずプレーン変数に保持）。
   */
  let problemKeys = new Map<string, string>();
  let problemData: TocProblems = { counts: new Map(), lines: new Map() };
  const problemVersion = createProjection<Record<string, string>>((draft) => {
    const p = props.problems();
    const next = new Map<string, string>();
    for (const f of new Set([...p.counts.keys(), ...p.lines.keys()])) next.set(f, fileProblemsKey(p.counts.get(f), p.lines.get(f)));
    for (const [f, key] of next) if (problemKeys.get(f) !== key) draft[f] = key;
    for (const f of problemKeys.keys()) if (!next.has(f)) draft[f] = "";
    problemKeys = next;
    problemData = p;
  }, {});
  /** 未解決レビューコメント行の投影マップ（問題件数と同様、ファイル単位のキーのみ createProjection で差分通知する）。 */
  let reviewKeys = new Map<string, string>();
  let reviewData: ReadonlyMap<string, readonly number[]> = new Map();
  const reviewVersion = createProjection<Record<string, string>>((draft) => {
    const r = props.reviews?.() ?? new Map<string, readonly number[]>();
    const next = new Map<string, string>();
    for (const [f, lines] of r) next.set(f, lines.join(","));
    for (const [f, key] of next) if (reviewKeys.get(f) !== key) draft[f] = key;
    for (const f of reviewKeys.keys()) if (!next.has(f)) draft[f] = "";
    reviewKeys = next;
    reviewData = r;
  }, {});
  /** 指定シーン範囲（from〜to 行）内の未解決コメント数を返す（該当ファイルの投影キーを購読し、変化時のみ再評価される）。 */
  const sceneReviews = (file: string, from: number, to: number): number => {
    void reviewVersion[file];
    return (reviewData.get(file) ?? []).filter((l) => l >= from && l <= to).length;
  };
  /** 未解決コメント数のバッジ要素を生成する（0 件なら null）。 */
  const reviewCount = (n: number): HTMLElement | null => {
    if (n === 0) return null;
    // 行オーナーの外で再評価されるため、内部 effect を作らない素の要素生成にする（problemDot と同じ方針）
    const title = S.reviews.openCount(n);
    const text = String(n);
    const el = (
      <span title={title} aria-label={title}>
        {text}
      </span>
    ) as HTMLElement;
    el.className = "review-no scene-reviews";
    return el;
  };
  /** 指定ファイルの問題データを返す（該当ファイルの投影キーを購読し、変化時のみ再評価される）。 */
  const problemsOf = (file: string): TocProblems => {
    void problemVersion[file];
    return problemData;
  };

  // ---- コンポーネント内部の非リアクティブ参照・キャッシュ
  /** シーン展開中のファイル集合と折りたたみ中のフォルダ集合（localStorage に保存し、変更時にリストを再構築する）。 */
  const opened = loadOpen();
  const closedFolders = loadClosedFolders();
  /** ステージトラックをリクエスト済みのファイル集合（IntersectionObserver で可視化された時点で取得する）。 */
  const asked = new Set<string>();
  let search!: HTMLInputElement;
  let replaceInput!: HTMLInputElement;
  /** 全ファイル一括置換パネルの単一インスタンス（一度だけ生成し、置換モード中のみ結果領域にマウントして内部状態を維持する）とその操作ハンドル。 */
  let replace!: ReplaceHandle;
  const replacePanel = <ReplacePanelView actions={props.replace} handle={(h) => (replace = h)} />;
  let list!: HTMLElement;
  let markerPanel!: HTMLElement;
  let markerSearch!: HTMLInputElement;
  let markerButton!: HTMLButtonElement;
  let markerBack: (() => void) | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let searchingNow = false;
  /** 可視範囲まで行を遅延生成するコントローラ（リスト再構築ごとに差し替わる）。 */
  let lazy: LazyList | null = null;
  /** リスト再構築中フラグ（DOM からアンマウントされた名前入力欄の blur イベントで二重に再構築されるのを防ぐ）。 */
  let building = false;
  /** リスト内でロービング tabindex（tabindex="0"）を持つ現在のフォーカス対象行（他行は -1 で矢印キー移動する）。 */
  let stop: HTMLElement | null = null;

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      if (!entry.target.isConnected) continue;
      const file = (entry.target as HTMLElement).dataset.file!;
      observer.unobserve(entry.target);
      if (asked.has(file)) continue;
      asked.add(file);
      void props.actions.track(file).then((t) => {
        if (t) rebuild();
      });
    }
  });

  // ---- シーンマーカー一覧（ファイル一覧と同順。編集中ファイルは保存後の /project 更新を待たず未保存バッファから即時反映する）
  const curMarkers = createMemo(
    () => {
      const c = props.current();
      return { file: c.file, markers: c.markers };
    },
    { equals: (a, b) => a.file === b.file && JSON.stringify(a.markers) === JSON.stringify(b.markers) },
  );
  /** files 更新検知用のトークン（同一内容の再取得でも非編集ファイルのキャッシュを更新するため）。 */
  const filesSeen = createMemo(() => {
    props.files();
    return {};
  });
  /** ファイル別のマーカーキャッシュ（files 更新時に非編集ファイルを同期し、編集中ファイルはバッファの最新値で上書きする）。 */
  const markerCache = createMemo<{ seen: object; cache: ReadonlyMap<string, readonly SceneMarker[]> }>((prev) => {
    const seen = filesSeen();
    const cur = curMarkers();
    const cache = new Map(prev?.cache);
    const files = props.files();
    if (files && seen !== prev?.seen) {
      for (const f of files) if (f.file !== cur.file) cache.set(f.file, f.markers ?? []);
      const names = new Set(files.map((f) => f.file));
      for (const name of [...cache.keys()]) if (!names.has(name)) cache.delete(name);
    }
    cache.set(cur.file, cur.markers);
    return { seen, cache };
  });
  const markerRows = createMemo(() => {
    const q = markerQuery().trim().toLocaleLowerCase();
    const cur = curMarkers();
    const { cache } = markerCache();
    const rows = markerFileOrder(props.files() ?? [], order(), props.map()).flatMap((f) => (f.file === cur.file ? cur.markers : (cache.get(f.file) ?? f.markers ?? [])).map((marker) => ({ file: f.file, marker })));
    const found = rows.filter(({ file, marker }) => `${file} ${marker.title}`.toLocaleLowerCase().includes(q));
    return { found, empty: found.length ? null : rows.length ? S.sceneMarkers.noMatch : S.sceneMarkers.empty };
  });

  // ---- 横断検索結果の表示モデル（サーバー検索中は新しい結果オブジェクトに切り替わるまで直前の表示を維持する）
  const results = createMemo<TocResults>((prev) => {
    const m = mode();
    if (m.kind !== "remote") return m;
    const f = props.found();
    if (f === m.since) return prev ?? { kind: "none" };
    if (!f) return { kind: "none" };
    return f.kind === "failed" ? { kind: "problem", text: f.text } : { kind: "hits", rows: hitRows(f.result) };
  });

  // ---- 目次リストの各行 DOM 生成
  const makeRow = (row: TocRow, ctx: RowContext): JSX.Element => {
    switch (row.kind) {
      case "folder":
        return folderRow(row.item, ctx);
      case "divider":
        return <p class="toc-divider">{S.tocOrder.unreached}</p>;
      case "file":
        return fileGroup(row.item, ctx);
      case "empty":
        return <p class="muted">{row.text}</p>;
    }
  };

  /** フォルダ見出し行を生成する（クリックで開閉を切り替え）。 */
  const folderRow = (item: Extract<TocItem, { kind: "folder" }>, ctx: RowContext): JSX.Element => {
    const open = !closedFolders.has(item.path);
    return (
      <button type="button" class="toc-folder" data-folder={item.path} title={`${item.path}/`} aria-expanded={open ? "true" : "false"} style={{ "--depth": String(item.depth) }} onClick={() => toggleFolder(item.path)}>
        <span class="toc-file-fold">
          <Icon name="chevron" />
        </span>
        <span class="toc-folder-name mono" title={`${item.path}/`}>{middleTruncated(`${item.name}/`, ctx.folders)}</span>
        <span class="toc-file-count mono" title={S.files.count(item.files)}>
          {String(item.files)}
        </span>
      </button>
    );
  };

  /** ファイル内のシーン一覧を返す（編集中ファイルはバッファのラベル、他ファイルは /project のラベルとマップの冒頭本文を結合）。 */
  const labelsOf = (f: FileInfo, ctx: RowContext): readonly SceneLabel[] => (f.file === ctx.current ? ctx.currentLabels : f.labels.map((l) => ({ ...l, text: ctx.texts.get(`${f.file}#${l.name}`) ?? "" })));

  /** マーク絞り込み条件に一致するシーン一覧を返す（ラベルの無いファイルは先頭行の暗黙シーンとして判定）。 */
  const markedLabels = (f: FileInfo, ctx: RowContext): readonly SceneLabel[] => {
    const labels = labelsOf(f, ctx);
    const all = labels.length > 0 ? labels : [{ name: "", line: 1, text: ctx.texts.get(`${f.file}#`) ?? "" }];
    return all.filter((l) => matchesMark(ctx.marks[sceneId(f.file, l.name || null)], ctx.markFilter));
  };

  /** 指定シーン範囲（from〜to 行）内のエラー・警告件数を集計する。 */
  const sceneProblems = (file: string, from: number, to: number): ProblemCount | undefined => {
    const lines = problemsOf(file).lines.get(file);
    if (!lines) return undefined;
    const c = { errors: 0, warnings: 0 };
    for (const p of lines) {
      if (p.line < from || p.line > to) continue;
      if (p.error) c.errors++;
      else c.warnings++;
    }
    return c;
  };

  /** ファイル見出しと展開中のシーン行グループを生成する（マーク絞り込み中は折りたたみ状態に関わらず一致シーンを常時展開する）。 */
  const fileGroup = (item: Extract<TocItem, { kind: "file" }>, ctx: RowContext): JSX.Element => {
    const f = item.file;
    const marking = ctx.markFilter !== "";
    const labels = marking ? markedLabels(f, ctx) : labelsOf(f, ctx);
    const open = marking || opened.has(f.file);
    const track = open ? props.actions.cachedTrack(f.file) : undefined;
    const head = (
      <div
        class={["toc-file", { on: f.file === ctx.current }]}
        data-file={f.file}
        ref={(el) => {
          if (open && !track && !asked.has(f.file)) observer.observe(el);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          fileMenu(f.file, e.currentTarget, e.clientX, e.clientY);
        }}
      >
        <button type="button" class="ghost icon-btn toc-file-fold" title={open ? S.scenes.hide : S.scenes.show} aria-label={open ? S.scenes.hide : S.scenes.show} aria-expanded={open ? "true" : "false"} onClick={() => toggleFile(f.file)}>
          <Icon name="chevron" />
        </button>
        <button type="button" class="toc-file-name mono" title={`${f.file}.lim`} onClick={() => props.actions.open(f.file)}>
          {middleTruncated(`${item.name}.lim`, ctx.names)}
        </button>
        {/* 下書きバッジ（ビルド出力、全ルートテスト、網羅率集計の対象外） */}
        {f.draft ? (
          <span class="toc-draft" title={S.draft.markTitle}>
            {S.draft.mark}
          </span>
        ) : null}
        {problemDot(problemsOf(f.file).counts.get(f.file))}
        {/* AI 変更案の追加・削除行数バッジ */}
        {ctx.draft?.file === f.file && ctx.draft.kind === "change" && ctx.draft.added > 0 ? <span class="toc-pill is-add">{`+${ctx.draft.added}`}</span> : null}
        {ctx.draft?.file === f.file && ctx.draft.kind === "change" && ctx.draft.removed > 0 ? <span class="toc-pill is-del">{`−${ctx.draft.removed}`}</span> : null}
        <span class="toc-file-count mono" title={S.scenes.count(labels.length)}>
          {String(labels.length)}
        </span>
        {moreButton(S.objectMenu.file, "toc-file-more")}
        <button type="button" class="ghost icon-btn toc-file-add" title={S.scenes.add} aria-label={S.scenes.add} onClick={(e) => askName(e.currentTarget, "", (name) => addScene(f.file, name), true, "scene")}>
          <Icon name="plus" />
        </button>
      </div>
    );
    if (!open) return <section class="toc-group" style={`--depth: ${item.depth}`}>{head}</section>;
    // シーンの終端行はマーク絞り込み中であっても実際の次ラベルの直前行までとする
    const every = marking ? labelsOf(f, ctx) : labels;
    let next = 0;
    const rows = labels.map((l) => {
      while (next < every.length && every[next]!.line <= l.line) next++;
      return sceneRow(f.file, l, (every[next]?.line ?? f.lines + 1) - 1, track, f.file === ctx.current && l.name === ctx.here, ctx, labels.length > FIRST_ROWS);
    });
    if (labels.length === 0 && !marking) rows.push(sceneRow(f.file, { name: "", line: 1, text: ctx.texts.get(`${f.file}#`) ?? "" }, f.lines, track, false, ctx));
    return (
      <section class="toc-group" style={`--depth: ${item.depth}`}>
        {head}
        {rows}
      </section>
    );
  };

  // 長い章でも行そのものはキーボードで移動できるよう残し、サムネイルだけを表示位置の近くで作る。
  const pendingThumbs = new WeakMap<Element, () => void>();
  const thumbs = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected) continue;
      thumbs.unobserve(target);
      pendingThumbs.get(target)?.();
      pendingThumbs.delete(target);
    }
  }, { rootMargin: "600px 0px" });
  const thumbnail = (track: StageTrack | undefined, from: number, to: number, defer: boolean) => {
    const draw = () => {
      const look = props.actions.look;
      const marks = marksIn(track, from, to);
      return (
        <span class="scene-thumb" style={marks.background ? { "background-image": look.background(marks.background) } : undefined}>
          {marks.sprites.length > 0 ? <span class="scene-faces">{marks.sprites.slice(0, FACES).map((who) => <LookFace look={look} who={who} class="face-14" />)}</span> : null}
        </span>
      ) as HTMLElement;
    };
    if (!defer || !track) return draw();
    const el = <span class="scene-thumb" /> as HTMLElement;
    const owner = getOwner();
    pendingThumbs.set(el, () => runWithOwner(owner, () => el.replaceWith(draw())));
    thumbs.observe(el);
    return el;
  };

  /** シーン 1 行分の要素（ミニサムネイル、ラベル名、冒頭本文、各種ステータスバッジ）を生成する。 */
  const sceneRow = (file: string, label: SceneLabel, end: number, track: StageTrack | undefined, on: boolean, ctx: RowContext, defer = false): JSX.Element => {
    // シーンのタグ・色・ステータスを示すカラードット（明示色があればその色、無ければステータス色）とツールチップ要約
    const mark = ctx.marks[sceneId(file, label.name || null)];
    const color = dotColor(mark);
    const summary = markSummary(mark, { status: S.sceneMarks.statuses, color: S.sceneMarks.colors }, S.listSep);
    const where = label.name ? `#${label.name}${S.gap}${S.lineAt(`${file}.lim`, label.line)}` : `${file}.lim`;
    // このシーン範囲内に含まれる AI 変更案の行数
    const drafts = ctx.draft?.file === file ? ctx.draft.lines.filter((l) => l >= label.line && l <= end).length : 0;
    let row: HTMLElement | undefined;
    return (
      <div class="scene-item">
        <button
          type="button"
          class={["scene-row", { on }]}
          title={summary ? `${where}\n${summary}` : where}
          data-file={file}
          data-from={String(label.line)}
          data-to={String(end)}
          ref={(el) => (row = el)}
          onClick={() => props.actions.open(file, label.line)}
          onContextMenu={(e) => {
            e.preventDefault();
            props.actions.sceneMenu(file, label.name, label.line, e.clientX, e.clientY);
          }}
        >
          {thumbnail(track, label.line, end, defer)}
          <span class="scene-name mono">
            {color ? <span class={`scene-dot is-mark-${color}`} aria-label={summary} /> : null}
            {label.name || S.scenes.head}
          </span>
          <span class="scene-marks">
            {/* このシーン範囲内の未解決レビューコメント数 */}
            {reviewCount(sceneReviews(file, label.line, end))}
            {/* このシーン範囲内のエラー・警告ドット */}
            {problemDot(sceneProblems(file, label.line, end))}
            {drafts > 0 ? <span class="toc-pill is-draft">{ctx.draft!.kind === "change" ? S.agents.inline.tocChanges(drafts) : S.agents.inline.tocProposals(drafts)}</span> : null}
          </span>
          <span class="scene-text">{label.text || S.scenes.noText}</span>
        </button>
        {moreButton(S.objectMenu.scene, "scene-more", () => row!)}
      </div>
    );
  };

  // ---- 展開・折りたたみ・追加アクション
  /** シーンを追加する（追加後に見えるよう対象ファイルのシーン一覧を展開状態にする）。 */
  const addScene = (file: string, name: string): Promise<void> => {
    if (!opened.has(file)) toggleFile(file);
    return props.actions.addScene(file, name);
  };

  /** フォルダの開閉状態を切り替え、localStorage に保存する。 */
  const toggleFolder = (path: string): void => {
    if (closedFolders.has(path)) closedFolders.delete(path);
    else closedFolders.add(path);
    try {
      localStorage.setItem(FOLDERS_KEY, JSON.stringify([...closedFolders]));
    } catch {
      // localStorage が利用できない環境では現セッション中のみ保持する
    }
    rebuild();
  };

  /** ファイル配下のシーン一覧の開閉状態を切り替え、localStorage に保存する。 */
  const toggleFile = (file: string): void => {
    if (opened.has(file)) opened.delete(file);
    else opened.add(file);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...opened]));
    } catch {
      // localStorage が利用できない環境では現セッション中のみ保持する
    }
    rebuild();
  };

  /** ファイルの並び順を切り替え、localStorage に保存する。 */
  const setOrder = (next: Order): void => {
    try {
      localStorage.setItem(ORDER_KEY, next);
    } catch {
      // localStorage への保存に失敗しても並び替え自体は適用する
    }
    now(() => setOrderNow(next));
  };

  /** ファイル見出しのコンテキストメニューを表示する。 */
  const fileMenu = (file: string, anchor: HTMLElement, x: number, y: number, extra: MenuItem[] = []): void => {
    const files = props.files() ?? [];
    const taken = new Set(files.map((f) => f.file));
    const draft = files.find((f) => f.file === file)?.draft === true;
    const entry = props.entry();
    const free = (base: string) => {
      let name = base;
      for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
      return name;
    };
    const a = props.actions;
    openMenu(x, y, [
      ...extra,
      ...(a.split ? [{ label: S.split.open, disabled: file === curFile(), run: () => a.split!(file) }] : []),
      { label: opened.has(file) ? S.scenes.hide : S.scenes.show, run: () => toggleFile(file) },
      { label: S.scenes.add, run: () => askName(anchor, "", (name) => addScene(file, name), true, "scene") },
      null,
      { label: S.files.add, run: () => askName(anchor, "", (name) => a.create(name), true) },
      { label: S.files.duplicate, run: () => void a.duplicate(file, free(`${file}_copy`)) },
      { label: S.files.rename, run: () => askName(anchor, file, (name) => (name === file ? Promise.resolve() : a.rename(file, name))) },
      ...(a.revealFile ? [{ label: S.files.reveal, run: () => a.revealFile!(file) }] : []),
      // エントリポイントのファイルは下書き化を禁止する（ビルド対象から外れるとゲーム開始不能になるため。既に下書きなら解除のみ許可）
      ...(a.draft ? [{ label: draft ? S.draft.off : S.draft.on, disabled: !draft && entry === file, run: () => a.draft!(file, !draft) }] : []),
      null,
      { label: S.files.trash, danger: true, disabled: entry === file, run: () => void a.trash(file) },
    ]);
  };

  /**
   * インラインの名前入力欄を表示する（anchor 位置または直後に挿入し、Enter で確定、Escape またはフォーカス離脱でキャンセル）。
   * ファイル名は英数字・`_`・`-`・`/` のみ（拡張子省略）、シーン名はラベル識別子文字のみ許可し、リスト再構築時に一緒に破棄する。
   */
  const askName = (anchor: HTMLElement, value: string, done: (name: string) => Promise<void>, after = false, kind: "file" | "scene" = "file"): void => {
    props.actions.showPanel();
    const placeholder = kind === "scene" ? S.scenes.name : S.files.name;
    let finished = false;
    // リスト再構築に伴う input 要素の削除で発火した blur では二重に再構築しない
    const redrawList = () => {
      if (!building) rebuild();
    };
    let input!: HTMLInputElement;
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      const raw = input.value.trim();
      const name = kind === "scene" ? raw.replace(/^#\s*/, "") : raw.replace(/\.lim$/, "").replace(/^\/+|\/+$/g, "");
      if (!commit || name === "") return redrawList();
      const ok = kind === "scene" ? NAME_PATTERN.test(name) : /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(name);
      if (!ok) {
        redrawList();
        props.error(kind === "scene" ? S.scenes.badName(name) : S.files.badName(name));
        return;
      }
      void done(name).finally(() => rebuild());
    };
    // リスト再構築時に行と一緒にクリーンアップされるよう rowsOwner の下で生成する
    input = runWithOwner(rowsOwner, () => (
        <input
          type="text"
          class="toc-name mono"
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              finish(true);
            }
            if (e.key === "Escape") {
              e.preventDefault();
              finish(false);
            }
          }}
          onBlur={() => finish(false)}
        />
      ) as HTMLInputElement);
    const at = anchor.closest(".toc-file") ?? anchor;
    if (after) at.after(input);
    else anchor.replaceWith(input);
    input.focus();
    input.select();
  };

  // ---- 目次リストのキーボードナビゲーション
  /**
   * 目次リスト（フォルダ、ファイル、シーン行）を単一の Tab ストップとし、矢印キーで移動するキーボード操作をバインドする。
   * ↑↓ で前後移動、←→ で開閉および親子移動、Home / End で先頭・末尾移動、⇧F10 / ContextMenu キーでメニュー表示を行う。
   * 行内の補助ボタン群は Tab 順序から外し、遅延生成された行にも MutationObserver で自動適用する。
   */
  const bindListKeys = (el: HTMLElement): MutationObserver => {
    const watch = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (!(n instanceof HTMLElement)) continue;
          for (const b of [n, ...n.querySelectorAll<HTMLElement>("button")]) if (b.tagName === "BUTTON" && b !== stop) b.tabIndex = -1;
        }
      }
      if (!stop?.isConnected) setStop(defaultStop());
    });
    watch.observe(el, { childList: true, subtree: true });
    return watch;
  };
  let listKeys: MutationObserver | null = null;

  const listKey = (e: KeyboardEvent): void => {
    const item = (e.target as HTMLElement).closest<HTMLElement>(TOC_ITEMS);
    if (!item || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const items = () => [...list.querySelectorAll<HTMLElement>(TOC_ITEMS)].filter((x) => x.offsetParent !== null);
    const move = (to: HTMLElement | undefined) => {
      if (!to) return;
      setStop(to);
      to.focus();
      to.scrollIntoView({ block: "nearest" });
    };
    const file = item.closest<HTMLElement>(".toc-file")?.dataset.file ?? null;
    const expanded = item.closest(".toc-file")?.querySelector(".toc-file-fold")?.getAttribute("aria-expanded") ?? item.getAttribute("aria-expanded");
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        let all = items();
        let at = all.indexOf(item);
        // 未描画の末尾以降へ下移動する場合は遅延リストを追加生成してから移動する
        if (e.key === "ArrowDown" && at === all.length - 1 && lazy) {
          lazy.ensure(lazy.rendered);
          all = items();
          at = all.indexOf(item);
        }
        move(all[at + (e.key === "ArrowDown" ? 1 : -1)]);
        break;
      }
      case "Home":
        move(items()[0]);
        break;
      case "End":
        lazy?.ensure(Number.MAX_SAFE_INTEGER);
        move(items().at(-1));
        break;
      case "ArrowRight":
        if (expanded === "false") {
          if (file) toggleFile(file);
          else if (item.dataset.folder) toggleFolder(item.dataset.folder);
          refocus(file, item.dataset.folder);
        } else if (expanded === "true") move(items()[items().indexOf(item) + 1]);
        break;
      case "ArrowLeft":
        if (item.classList.contains("scene-row")) move(list.querySelector<HTMLElement>(`.toc-file[data-file="${CSS.escape(item.dataset.file ?? "")}"] .toc-file-name`) ?? undefined);
        else if (expanded === "true") {
          if (file) toggleFile(file);
          else if (item.dataset.folder) toggleFolder(item.dataset.folder);
          refocus(file, item.dataset.folder);
        }
        break;
      case "F10":
      case "ContextMenu": {
        if (e.key === "F10" && !e.shiftKey) return;
        const r = item.getBoundingClientRect();
        item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 16, clientY: r.bottom }));
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  /** 開閉によるリスト再描画後、操作していたファイルまたはフォルダ行へフォーカスを戻す。 */
  const refocus = (file: string | null, folder: string | undefined): void => {
    const target = file ? list.querySelector<HTMLElement>(`.toc-file[data-file="${CSS.escape(file)}"] .toc-file-name`) : folder ? list.querySelector<HTMLElement>(`.toc-folder[data-folder="${CSS.escape(folder)}"]`) : null;
    if (!target) return;
    setStop(target);
    target.focus();
  };

  const setStop = (el: HTMLElement | null): void => {
    if (stop && stop !== el && stop.isConnected) stop.tabIndex = -1;
    stop = el;
    if (el) el.tabIndex = 0;
  };

  /** Tab キーでリストへ入った際の初期フォーカス対象（現在シーン → 現在ファイル → 先頭項目の順）を返す。 */
  const defaultStop = (): HTMLElement | null => list.querySelector<HTMLElement>(".scene-row.on") ?? list.querySelector<HTMLElement>(".toc-file.on .toc-file-name") ?? list.querySelector<HTMLElement>(TOC_ITEMS);

  // ---- シーンマーカー一覧ポップオーバー
  const positionMarkers = (): void => {
    const r = markerButton.getBoundingClientRect();
    const width = Math.min(360, window.innerWidth - 16);
    const top = Math.max(8, Math.min(r.bottom + 6, window.innerHeight - 150));
    markerPanel.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
    markerPanel.style.top = `${top}px`;
    markerPanel.style.width = `${width}px`;
    markerPanel.style.maxHeight = `${Math.max(120, Math.min(540, window.innerHeight - top - 8))}px`;
  };

  const toggleMarkers = (): void => {
    if (untrack(markersOpen)) {
      closeMarkers(true);
      return;
    }
    now(() => setMarkersOpen(true));
    positionMarkers();
    markerBack = closeOnBackIfMobile(() => closeMarkers());
    if (!document.documentElement.classList.contains("is-mobile")) markerSearch.focus();
  };

  const closeMarkers = (focus = false): void => {
    if (!untrack(markersOpen)) return;
    now(() => setMarkersOpen(false));
    markerBack?.();
    markerBack = null;
    if (focus) markerButton.focus();
  };

  // ---- プロジェクト全体の横断検索・一括置換
  /** スコープ選択肢を有効化し、現在のキャスト一覧で話者フィルタ選択肢を更新する（消滅した話者が選択中なら解除）。 */
  const fillSearchFilters = (): void => {
    const speakers = [...props.speakers()];
    now(() => {
      setFilled(true);
      setSpeakerChoices(speakers);
      if (untrack(speaker) && !speakers.includes(untrack(speaker))) setSpeaker("");
    });
  };

  /** 横断検索結果の表示状態が変化した際、目次ペイン幅の拡大／復元を Studio 本体へ通知する。 */
  const notifySearching = (on: boolean): void => {
    if (on === searchingNow) return;
    searchingNow = on;
    props.actions.searching?.(on);
  };

  const runSearch = (): void => {
    const q = search.value;
    if (q.trim() === "") {
      props.search(null);
      now(() => setSearchingNow(false));
      notifySearching(false);
      return;
    }
    const s = untrack(scope);
    const where = s === OPEN_SCOPE ? curFile() : s;
    const who = untrack(speaker);
    // 横断検索・置換ではパック内のシナリオ（packs/<folder>/scenario）も検索対象に含める（開けないため位置表示のみ、置換時は読み取り専用扱い）
    const opts: SearchOptions = { query: q, ...untrack(flags), ...(where ? { scope: where } : {}), ...(who ? { speaker: who } : {}), packs: true };
    now(() => setSearchingNow(true));
    notifySearching(true);
    // 不正な正規表現はサーバーへ送信せずクライアント側で即座にエラー表示する
    if (opts.regex) {
      try {
        new RegExp(q, "d");
      } catch {
        props.search(null);
        now(() => setMode({ kind: "problem", text: S.search.badPattern }));
        return;
      }
    }
    if (untrack(replaceOpen)) {
      props.search(null);
      now(() => setMode({ kind: "replace" }));
      now(() => void replace.search(opts, replaceInput.value));
      return;
    }
    now(() => setMode({ kind: "remote", since: untrack(props.found) }));
    // スコープが「開いているファイル」の場合は "@open" のまま渡し、呼び出し元の memo でファイル切り替え時に自動再検索させる
    props.search(s === OPEN_SCOPE ? { ...opts, scope: OPEN_SCOPE } : opts);
  };

  // 一括置換パネル表示中に「開いているファイル」スコープが選ばれている場合、編集対象ファイルが切り替わったら置換側も再検索する
  // （createEffect コールバック内での同期 flush を避けるため microtask で遅延実行する）
  createEffect(
    () => curFile(),
    (_file, prev) => {
      if (prev === undefined || !untrack(tools) || !untrack(replaceOpen) || untrack(scope) !== OPEN_SCOPE || !searchingNow) return;
      queueMicrotask(runSearch);
    },
  );

  /** 一括置換パネルの開閉を切り替え、結果領域を置換プレビューと通常検索結果の間で切り替える。 */
  const setReplaceOpen = (open: boolean): void => {
    now(() => setReplaceOpenNow(open));
    if (open) replaceInput.focus();
    runSearch();
  };

  const focusSearch = (): void => {
    fillSearchFilters();
    now(() => setTools(true));
    search.focus();
    search.select();
  };

  // ---- 目次リストの行モデル構築（数百ファイル・数千シーンに対応するため行データを事前構築して可視範囲のみ遅延描画する）
  const model = createMemo(() => {
    const files = props.files();
    if (!files) return null;
    redraw();
    props.tracks();
    const map = props.map();
    const ctx: RowContext = { texts: texts(), here: here(), current: curFile(), currentLabels: curLabels(), marks: props.marks(), markFilter: markFilter(), names: [], folders: [], draft: props.draft?.() ?? null };
    const rows: TocRow[] = [];
    let currentAt = -1;
    // 物語順ソートはストーリーマップ取得後に適用し（未取得時は名前順）、未到達ファイルは区切り見出し付きで末尾に並べる
    const story = order() === "story" && map ? storyOrder(files, map) : null;
    // 名前順ではサブフォルダ見出しを挟み、物語順ではフォルダをまたいで並ぶためフルパス表記にする
    // マーク絞り込み中は折りたたみフォルダ内のファイルも含めてフラットに一覧表示する（フォルダ見出しは省略）
    const marking = ctx.markFilter !== "";
    const items: TocItem[] = story ? [...story.reached, ...story.unreached].map((f) => ({ kind: "file" as const, file: f, name: f.file, depth: 0 })) : folderItems([...files].sort(byName), marking ? new Set() : closedFolders).map((it) => (marking && it.kind === "file" ? { ...it, name: it.file.file, depth: 0 } : it));
    ctx.names = items.flatMap((it) => (it.kind === "file" ? [`${it.name}.lim`] : []));
    ctx.folders = items.flatMap((it) => (it.kind === "folder" ? [`${it.name}/`] : []));
    const firstUnreached = story?.unreached[0]?.file;
    for (const item of items) {
      if (item.kind === "folder") {
        if (!marking) rows.push({ kind: "folder", item });
        continue;
      }
      if (marking && markedLabels(item.file, ctx).length === 0) continue;
      if (item.file.file === firstUnreached) rows.push({ kind: "divider" });
      if (item.file.file === ctx.current) currentAt = rows.length;
      rows.push({ kind: "file", item });
    }
    if (rows.length === 0) rows.push({ kind: "empty", text: marking ? S.sceneMarks.noMatch : S.tocEmpty });
    return { rows, ctx, currentAt, key: `${ctx.current}|${ctx.here}`, seen: filesSeen() };
  });

  /** 直近に描画した「現在ファイル＋シーン」のキー（変化時のみ自動スクロールする）と files トークン。 */
  let lastKey = "";
  let lastSeen: object | null = null;
  /** 再構築直前のリストのスクロール位置（クリーンアップで行要素を削除する前に退避する）。 */
  let scrollTop = 0;
  // モデル更新時に旧行の DOM とリアクティブスコープを破棄して再構築する（削除前に scrollTop を退避するためここで管理）
  const parent = getOwner();
  /** 現在描画中の行群の Owner（インライン名前入力欄も同じ Owner 配下に置いて一括破棄する）。 */
  let rowsOwner: Owner | null = null;
  createEffect(
    () => model(),
    (m) => {
      if (!m) return;
      // ファイル一覧が更新されたらステージトラックの取得済みフラグをクリアして再取得可能にする
      if (m.seen !== lastSeen) {
        lastSeen = m.seen;
        asked.clear();
      }
      const host = list;
      let disposeRows = () => {
        // 初回生成前は破棄対象なし
      };
      building = true;
      try {
        const made = rowsRoot(parent, (dispose, owner) => {
          disposeRows = dispose;
          rowsOwner = owner;
          return lazyList(host, m.rows, (row) => runWithOwner(owner, () => makeRow(row, m.ctx)) as Node | Node[], FIRST_ROWS);
        });
        lazy = made;
        // アクティブなシーンが移動したときのみ該当行へスクロールする（サムネイル取得や保存による再描画ではユーザーのスクロール位置を維持する）
        const moved = m.key !== lastKey;
        lastKey = m.key;
        // アクティブシーンをスクロール表示できるよう、現在ファイルの行までは先行描画しておく
        if (m.currentAt >= made.rendered) made.ensure(m.currentAt);
        host.append(addButton);
        // 同一シーンでの再描画時のみ直前の scrollTop まで行を埋める（別シーンへ移動した場合は上の ensure 分だけで足りる）
        // （前のファイルで深くスクロールした直後に別ファイルを開いた際、不要な深さまで全行生成してしまうのを防ぐ）
        if (!moved) made.fill(scrollTop);
        if (scrollTop > 0) host.scrollTop = scrollTop;
        if (moved) host.querySelector(".scene-row.on")?.scrollIntoView({ block: "nearest" });
        return () => {
          building = true;
          try {
            scrollTop = host.scrollTop;
            lazy = null;
            observer.disconnect();
            thumbs.disconnect();
            made.dispose();
            disposeRows();
            while (host.lastChild) host.lastChild.remove();
          } finally {
            building = false;
          }
        };
      } finally {
        building = false;
      }
    },
  );

  /** リスト末尾に配置する「新しいファイル」追加ボタン（リスト再構築ごとに末尾へ再追加する）。 */
  const addButton = (
    <button type="button" class="toc-add ghost" onClick={(e) => askName(e.currentTarget, "", (name) => props.actions.create(name))}>
      {`＋ ${S.files.add}`}
    </button>
  ) as HTMLButtonElement;

  const handle: TocHandle = {
    focusSearch,
    focusList: () => {
      // 横断検索結果を表示中で通常リストが非表示の間は検索入力欄へフォーカスする
      if (list.hidden) return search.focus();
      const target = (stop?.isConnected ? stop : null) ?? defaultStop();
      if (!target) return search.focus();
      setStop(target);
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    },
    searchFor: (query) => {
      focusSearch();
      search.value = query;
      runSearch();
    },
    openReplace: (query, replacement, fl) => {
      // 引数省略時は現在の検索条件のまま一括置換パネルを開く（⌘K の「全ファイルの置換」など）
      if (query === undefined || replacement === undefined || fl === undefined) {
        focusSearch();
        if (!untrack(replaceOpen)) setReplaceOpen(true);
        search.focus();
        return;
      }
      // 指定された検索フラグを一時適用する（localStorage の保存値は上書きしない）
      now(() => {
        setFlags({ caseSensitive: true, ...(fl.regex ? { regex: true } : {}), ...(fl.body ? { body: true } : {}) });
        setTools(true);
      });
      search.value = query;
      replaceInput.value = replacement;
      setReplaceOpen(true);
    },
    openFileMenu: (file, x, y, extra) => {
      const head = list.querySelector<HTMLElement>(`.toc-file[data-file="${CSS.escape(file)}"]`);
      const a = props.actions;
      if (head) fileMenu(file, head, x, y, extra);
      else openMenu(x, y, [...extra, ...(a.revealFile ? [{ label: S.files.reveal, run: () => a.revealFile!(file) }] : [])]);
    },
  };
  props.handle?.(handle);

  onSettled(() => {
    const offFlags = onSearchFlags((next) => {
      now(() => setFlags(next));
      if (untrack(tools) && search.value.trim() !== "") runSearch();
    });
    const down = (e: PointerEvent) => {
      const target = e.target as Node;
      if (untrack(markersOpen) && !markerPanel.contains(target) && !markerButton.contains(target) && !(target instanceof Element && target.closest(".toc-order .segmented"))) closeMarkers();
    };
    const key = (e: KeyboardEvent) => {
      if (untrack(markersOpen) && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMarkers(true);
      }
    };
    const resize = () => {
      if (untrack(markersOpen)) positionMarkers();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", resize);
    return () => {
      offFlags();
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", resize);
      observer.disconnect();
      listKeys?.disconnect();
    };
  });

  const head = props.actions.head?.();
  return (
    <>
      {head}
      <div class="toc-order">
        <span class="segmented" role="group" aria-label={S.tocOrder.title}>
          <OrderButton order="name" current={order()} pick={setOrder} />
          <OrderButton order="story" current={order()} pick={setOrder} />
        </span>
        <button
          type="button"
          class="ghost toc-markers-trigger"
          aria-haspopup="dialog"
          aria-expanded={markersOpen() ? "true" : "false"}
          aria-controls="toc-marker-popover"
          title={S.sceneMarkers.title}
          ref={(el) => (markerButton = el)}
          onClick={() => toggleMarkers()}
        >
          <Icon name="bookmark" />
          <span>{S.sceneMarkers.title}</span>
        </button>
        {/* タグ・ステータスによるシーン絞り込み（マーク設定済みシーンが存在する場合のみ表示し、選択中は未展開ファイル内の一致シーンも一覧表示する） */}
        <select class="toc-mark-filter" title={S.sceneMarks.filter} aria-label={S.sceneMarks.filter} hidden={Object.keys(props.marks()).length === 0} onChange={(e) => { const value = e.currentTarget.value; now(() => setMarkFilter(value)); }}>
          <For each={markChoices()}>
            {(c) => (
              <option value={c.value} selected={c.value === markFilter()}>
                {c.label}
              </option>
            )}
          </For>
        </select>
        {/* ⌘⇧F ショートカットを使えないモバイル環境向けの検索・置換バー開閉ボタン（PC 幅では CSS で非表示） */}
        <button
          type="button"
          class="ghost toc-search-open"
          onClick={() => {
            if (!untrack(tools)) return focusSearch();
            if (untrack(replaceOpen)) setReplaceOpen(false);
            search.value = "";
            now(() => setTools(false));
            runSearch();
          }}
        >
          {S.projectSearch}
        </button>
      </div>
      <div class="toc-tools" hidden={!tools()}>
        <div class="toc-search-row">
          <input
            type="search"
            class="toc-search"
            placeholder={S.projectSearchPlaceholder}
            aria-label={S.projectSearch}
            ref={(el) => (search = el)}
            onInput={() => {
              if (searchTimer) clearTimeout(searchTimer);
              // デバウンス待機中も古い検索結果で一括置換が実行されないよう即座に invalidate する
              if (untrack(replaceOpen)) now(() => replace.invalidate());
              searchTimer = setTimeout(runSearch, 200);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              if (search.value === "") now(() => setTools(false));
              search.value = "";
              runSearch();
            }}
          />
          <button type="button" class="ghost toc-replace-toggle" title={S.replaceAll.toggleTitle} aria-pressed={replaceOpen() ? "true" : "false"} onClick={() => setReplaceOpen(!untrack(replaceOpen))}>
            {S.replaceAll.toggle}
          </button>
        </div>
        <div class="toc-search-opts" role="group" aria-label={T.options}>
          <For each={flagButtons()}>
            {(f) => (
              <button type="button" class="ghost toc-search-opt" title={f.title} aria-label={f.title} aria-pressed={flags()[f.key] === true ? "true" : "false"} data-flag={f.key} onClick={() => saveSearchFlags({ ...untrack(flags), [f.key]: !untrack(flags)[f.key] })}>
                {f.label}
              </button>
            )}
          </For>
        </div>
        <div class="toc-search-filters">
          {/* 検索スコープ（全ファイル / 開いているファイル / フォルダ）と話者による絞り込み（一括置換にも共通適用） */}
          <select
            class="toc-search-scope"
            title={T.scope}
            aria-label={T.scope}
            onChange={(e) => {
              const value = e.currentTarget.value;
              now(() => setScope(value));
              runSearch();
            }}
          >
            <For each={scopes()}>
              {(s) => (
                <option value={s.value} selected={s.value === scope()}>
                  {s.label}
                </option>
              )}
            </For>
          </select>
          <select
            class="toc-search-speaker"
            title={T.speaker}
            aria-label={T.speaker}
            hidden={speakerChoices().length === 0}
            onChange={(e) => {
              const value = e.currentTarget.value;
              now(() => setSpeaker(value));
              runSearch();
            }}
          >
            <option value="" selected={speaker() === ""}>
              {T.allLines}
            </option>
            <For each={speakerChoices()}>
              {(s) => (
                <option value={s} selected={s === speaker()}>
                  {s}
                </option>
              )}
            </For>
          </select>
        </div>
        <div class="toc-replace-row" hidden={!replaceOpen()}>
          <input type="text" class="toc-replace" placeholder={S.replaceAll.placeholder} aria-label={S.replaceAll.placeholder} ref={(el) => (replaceInput = el)} onInput={(e) => now(() => replace.setReplacement(e.currentTarget.value))} />
        </div>
      </div>
      <div class="toc-results" hidden={!searching()}>
        <Switch>
          <Match when={(() => { const r = results(); return r.kind === "problem" ? r : null; })()}>{(r) => <p class="muted toc-search-problem">{r().text}</p>}</Match>
          <Match when={results().kind === "replace"}>{replacePanel}</Match>
          <Match when={(() => { const r = results(); return r.kind === "hits" ? r.rows : null; })()}>
            {(rows) => {
              const fileSiblings = createMemo(() => rows().flatMap((r) => (r.kind === "file" ? [`${r.file}.lim`] : [])));
              return <For each={rows()}>{(row) => hitRow(row, (file, line) => props.actions.open(file, line), fileSiblings())}</For>;
            }}
          </Match>
        </Switch>
      </div>
      <section class="toc-bookmarks" hidden={props.bookmarks().length === 0} aria-label={S.bookmarks.title}>
        <Show when={props.bookmarks().length > 0}>
          <p class="toc-divider">{S.bookmarks.title}</p>
          {(() => {
            const bookmarkSiblings = createMemo(() => props.bookmarks().map((b) => `${b.file} ${b.line}`));
            return <For each={props.bookmarks()}>{(b) => <BookmarkRow bookmark={b} siblings={bookmarkSiblings()} open={(file, line) => props.actions.open(file, line)} remove={(file, line) => props.actions.removeBookmark?.(file, line)} />}</For>;
          })()}
        </Show>
      </section>
      <div
        class="toc-list"
        hidden={searching()}
        ref={(el) => {
          list = el;
          listKeys = bindListKeys(el);
        }}
        onFocusIn={(e) => {
          const item = (e.target as HTMLElement).closest<HTMLElement>(TOC_ITEMS);
          if (item && list.contains(item)) setStop(item);
        }}
        onKeyDown={(e) => listKey(e)}
      />
      {/* シーンマーカー一覧ポップオーバーは目次ペインの overflow に隠れないよう document.body 直下に Portal 描画する */}
      <Portal mount={document.body}>
        <section id="toc-marker-popover" class="toc-markers" role="dialog" aria-label={S.sceneMarkers.title} hidden={!markersOpen()} ref={(el) => (markerPanel = el)}>
          <div class="toc-marker-head">
            <strong>{S.sceneMarkers.title}</strong>
            <button type="button" class="ghost icon-btn toc-marker-close" title={S.sceneMarkers.close} aria-label={S.sceneMarkers.close} onClick={() => closeMarkers(true)}>
              <Icon name="close" />
            </button>
          </div>
          <p class="muted">{S.sceneMarkers.help}</p>
          <button
            type="button"
            class="ghost toc-marker-add"
            onClick={() => {
              closeMarkers();
              props.actions.addMarker();
            }}
          >
            {S.sceneMarkers.add}
          </button>
          <input type="search" class="toc-marker-search" placeholder={S.sceneMarkers.search} aria-label={S.sceneMarkers.search} ref={(el) => (markerSearch = el)} onInput={(e) => { const value = e.currentTarget.value; now(() => setMarkerQuery(value)); }} />
          <div class="toc-marker-list">
            <For each={markerRows().found}>
              {(m) => (
                <button
                  type="button"
                  class="toc-marker"
                  title={S.lineAt(`${m.file}.lim`, m.marker.line)}
                  onClick={() => {
                    closeMarkers(false);
                    props.actions.open(m.file, m.marker.line);
                  }}
                >
                  <span class="toc-marker-title">{m.marker.title}</span>
                  <span class="toc-marker-location">{S.lineAt(`${m.file}.lim`, m.marker.line)}</span>
                </button>
              )}
            </For>
            <Show when={markerRows().empty}>{(text) => <p class="muted">{text()}</p>}</Show>
          </div>
        </section>
      </Portal>
    </>
  );
}

function OrderButton(props: { order: Order; current: Order; pick(order: Order): void }) {
  return (
    <button type="button" class="seg" title={S.tocOrder.title} aria-pressed={props.order === props.current ? "true" : "false"} onClick={() => props.pick(props.order)}>
      {S.tocOrder[props.order]}
    </button>
  );
}

function BookmarkRow(props: { bookmark: TocBookmark; siblings: readonly string[]; open(file: string, line: number): void; remove(file: string, line: number): void }) {
  const where = () => S.lineAt(`${props.bookmark.file}.lim`, props.bookmark.line);
  const loc = () => `${props.bookmark.file} ${props.bookmark.line}`;
  return (
    <button
      type="button"
      class="toc-bookmark"
      title={`${props.bookmark.text}${S.gap}${where()}`}
      onClick={() => props.open(props.bookmark.file, props.bookmark.line)}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [{ label: S.bookmarks.remove, run: () => props.remove(props.bookmark.file, props.bookmark.line) }]);
      }}
    >
      <Icon name="bookmark" />
      <span class="toc-bookmark-text">{props.bookmark.text || where()}</span>
      <span class="toc-bookmark-where mono" title={loc()}>
        {middleTruncated(loc(), props.siblings)}
      </span>
    </button>
  );
}

/** 横断検索結果の 1 行分の DOM 要素を生成する（生成後は不変）。 */
function hitRow(row: HitRow, open: (file: string, line: number) => void, fileSiblings: readonly string[]): JSX.Element {
  switch (row.kind) {
    case "note":
      return <p class="muted">{row.text}</p>;
    case "file":
      return (
        <div class="toc-file static">
          <span class="toc-file-name mono" title={`${row.file}.lim`}>
            {middleTruncated(`${row.file}.lim`, fileSiblings)}
          </span>
          <span class="toc-file-count mono">{String(row.count)}</span>
        </div>
      );
    case "hit":
      return (
        <button type="button" class="toc-hit" disabled={row.pack} onClick={() => open(row.file, row.line.line)}>
          <em>{String(row.line.line)}</em>
          <span>{hitPreview(row.line)}</span>
        </button>
      );
  }
}

/** 一致行の前後テキストを切り出し、一致範囲をハイライトした抜粋要素を生成する。 */
function hitPreview(l: SearchLine): JSX.Element[] {
  const first = l.spans[0]!;
  const last = l.spans.at(-1)!;
  const out: JSX.Element[] = [];
  if (first.at > 12) out.push("…");
  let from = Math.max(0, first.at - 12);
  for (const s of l.spans) {
    out.push(l.text.slice(from, s.at), <mark>{l.text.slice(s.at, s.at + s.length)}</mark>);
    from = s.at + s.length;
  }
  out.push(l.text.slice(from, last.at + last.length + 30));
  return out;
}
