import { createEffect, createMemo, createSignal, type Accessor, type SourceAccessor } from "solid-js";
import type { EditorState } from "@codemirror/state";
import type { CommandSpec, Diagnostic } from "@liminalia/lang";
import type { RouteStep, StageTrack, Sweep } from "../../protocol.ts";
import type { Api } from "../api.ts";
import { plainHtml } from "../dom.ts";
import { analysisField, type LineView } from "../editor/context.ts";
import { specFor } from "../editor/complete.tsx";
import { parseCommandLine } from "../model/cues.ts";
import { computeFlow, DEFAULT_PER_CHAR, type FlowCommand, type FlowModel } from "../model/flow.ts";
import { isText, textContent, type LineInfo } from "../model/lines.ts";
import type { PlayedView } from "../model/played.ts";
import type { FactsLine } from "../panes/facts.tsx";
import { S } from "../strings.ts";
import type { SaveStatus } from "../sync.ts";
import { cell } from "./cell.ts";
import type { RoutePart, RouteView } from "./state.ts";

/**
 * 開いているファイルとカーソル周辺状態の slice（フィルムストリップ、演出フロー、行状態パネル、到達ルート、文字数、問題件数、保存状態）。
 * シナリオ本文は CodeMirror が保持するため、CodeMirror コールバックと usecase（file-actions.ts / here-actions.ts）が値を書き込み、UI コンポーネントが購読する。
 * - 打鍵ごとに変化する値は書き込み側で間引く（フィルムストリップは FILM_DELAY、状態パネル・演出フロー・ルートはカーソル停止後、文字数は CHARS_DELAY）。
 * - 現在地スイープと持続トラックは要求（ask）に応じてフェッチする非同期 memo とし、UI コンポーネントでの保留凍結を避けるため usecase で解決後に反映する。
 */
export interface FileSlice {
  /** 現在開いているファイルパス（未オープン時は null）。 */
  name: Accessor<string | null>;
  peekName(): string | null;
  setName(file: string | null): void;
  /** 開いているファイルタブの並び順（プロジェクトごとに localStorage へ保存）。 */
  tabs: Accessor<readonly string[]>;
  peekTabs(): readonly string[];
  setTabs(tabs: readonly string[]): void;
  /** 現在のカーソル行番号（デバウンスなし。フィルムストリップの現在ページ表示などに使用）。 */
  cursor: Accessor<number | null>;
  setCursor(line: number | null): void;
  /**
   * エディタの現在の EditorState（未オープン時は null）。
   * ドキュメント内容または選択範囲が変化したとき（file/cursor）および読み取り専用解除時のみ更新し、デコレーションや診断のみの変更では発火させない。
   */
  script: Accessor<EditorState | null>;
  setScript(state: EditorState): void;
  /**
   * トランザクション単位の最新 EditorState（トラック・マーカー・診断のみの変更でも毎回 script-session.ts が更新する）。
   * 購読側は軽量な memo に限定し、選択変更やスクロール追従を不要に走らせたくない箇所では script を使う。
   */
  doc: Accessor<EditorState | null>;
  setDoc(state: EditorState): void;
  /** エディタが読み取り専用かどうか（script から導出し、変化時のみ通知）。 */
  readOnly: Accessor<boolean>;
  /** エディタ上でテキストまたは行範囲を選択中かどうか（script から導出し、変化時のみ通知）。 */
  hasSelection: Accessor<boolean>;
  /** 行マーカー（ブレークポイント・ブックマーク・コメント・停止行）の更新リビジョンカウンタ。 */
  marksRev: Accessor<number>;
  marksChanged(): void;
  /** 現在ファイルの演出持続トラック再取得を通知するリビジョンカウンタ（実データは tools.here のキャッシュから参照する）。 */
  trackRev: Accessor<number>;
  trackChanged(): void;
  /** フィルムストリップ描画用の行テーブルと演出持続トラック（打鍵後はデバウンスして更新し、同一参照なら再構築しない）。 */
  filmTable: Accessor<readonly LineInfo[]>;
  filmTrack: Accessor<StageTrack | null>;
  /** フィルムストリップの現在ページを可視範囲へスクロールさせるトリガーカウンタ。 */
  filmReveal: Accessor<number>;
  showFilm(table: readonly LineInfo[], track: StageTrack | null): void;
  /** 現在行のステージ状態パネル表示データ（未描画時は null。編集可否やキャスト定義が変わった場合は redraw で再評価する）。 */
  facts: Accessor<FactsLine | null>;
  setFacts(line: FactsLine): void;
  redrawFacts(): void;
  /** カーソル停止行から算出した演出フロー表示データ。 */
  flow: Accessor<FlowShown>;
  setFlowAt(at: FlowAt | null): void;
  /** 現在行への到達ルート表示データと、長大ルートの全件展開状態・ヘルプ表示状態。 */
  route: Accessor<RouteView>;
  setRouteAt(at: RouteAt): void;
  routeOpen: Accessor<boolean>;
  routeHelpOpen: Accessor<boolean>;
  toggleRoute(): void;
  toggleRouteHelp(): void;
  /** ヘッダーの文字数表示と内訳テキスト（ポップオーバーの手続き型制御から peek でも参照される）。 */
  chars: Accessor<CharsView>;
  peekChars(): CharsView;
  setChars(chars: CharsView): void;
  /** 開いているファイルのリアルタイム診断リスト（エディタ波線と同一）およびヘッダー表示用の問題件数。 */
  diagnostics: Accessor<readonly Diagnostic[]>;
  peekDiagnostics(): readonly Diagnostic[];
  setDiagnostics(count: number, list: readonly Diagnostic[]): void;
  problems: Accessor<number | null>;
  /** ファイル保存ステータス（未表示時は null）。 */
  save: Accessor<SaveStatus | null>;
  setSave(status: SaveStatus): void;
  /** テキスト・表の一括インポートオーバーレイが開いているか（確定時は現在カーソル行の直後へ挿入する）。 */
  importOpen: Accessor<boolean>;
  setImportOpen(open: boolean): void;
  /** 現在地周辺の実行状態スイープ（GET /sweep）。 */
  sweep: AskSlice<SweepAsk, Sweep | null>;
  /** ファイル全体の演出持続トラック情報（GET /sweep/stage）。 */
  track: AskSlice<TrackAsk, StageTrack | null>;
  /** 現在地関連のミュータブルなキャッシュ・制御状態（here-actions.ts が更新し、UI へは trackRev / marksRev で通知する）。 */
  here: HereState;
}

/** 現在地スイープ、演出持続トラック、到達ルート探索のキャッシュおよび最終描画行・最終打鍵時刻の保持オブジェクト。 */
export interface HereState {
  /** ファイルパスから取得済み Sweep と対象行ウィンドウへのマップ。 */
  readonly sweeps: Map<string, { sweep: Sweep; window: { from: number; to: number } }>;
  /** 現在開いているファイルに対して最後にリクエストしたスイープ範囲（再取得判定用）。 */
  window: { file: string; hash: string; from: number; to: number } | null;
  /** ファイルパスからファイル全体の StageTrack へのマップ。 */
  readonly tracks: Map<string, StageTrack>;
  /** 通常ルートで未到達の行に対する到達ルート探索状態キャッシュ（`ファイル:hash:行` → 状態）。 */
  readonly reaching: Map<string, "pending" | "reached" | "unreachable" | "timeout">;
  /** プレビュー一時停止中に現在地スイープの再取得要求が保留されているか（再開時に再取得する）。 */
  held: boolean;
  /** プレビュー・状態パネル・演出フローを最後に描画した行番号（同一行内のカーソル移動では再描画しない）。 */
  placed: number | null;
  /** 最後にキー入力があった時刻（タイピング中にスイープ結果が到着しても、入力が止まるまで描画反映を待つ）。 */
  typedAt: number;
  /** プレビューとコメント欄が追従する対象エディタペイン（メインまたは分割エディタのうち最後に入力があった側）。 */
  pane: "main" | "split";
  /** カーソル位置が属するシーンのラベル名（ファイル先頭の無名区間は null。ヘッダーメニューや ⌘K で使用）。 */
  scene: string | null;
}

/** リクエスト引数を設定すると非同期フェッチを走らせる slice（新規リクエスト時は古いフェッチ結果を破棄し、失敗時は null）。 */
export interface AskSlice<A, T> {
  ask(a: A | null): void;
  data: SourceAccessor<{ ask: A; value: T } | null>;
}

/** 現在地スイープの取得リクエスト条件（given が指定されている場合は API を呼ばず探索済みルートから構築した Sweep をそのまま格納する）。 */
export interface SweepAsk {
  file: string;
  hash: string;
  text: string;
  range: { from: number; to: number };
  given?: Sweep;
}

export interface TrackAsk {
  file: string;
  hash: string;
  text: string;
}

/** 演出フロー算出の入力データ（カーソル行、その時点の EditorState、コマンド仕様、行の実行状態）。 */
export interface FlowAt {
  state: EditorState;
  specs: ReadonlyMap<string, CommandSpec>;
  line: number;
  view: LineView | null;
}

/** 演出フロー欄の表示モデル（本文ページ以外では model と line が null になる）。 */
export interface FlowShown {
  model: FlowModel | null;
  line: number | null;
  now: number | null;
}

/** 到達ルート表示の算出入力（対象行の状態、ロード中フラグ、プレビューでの実プレイ履歴、現在の Sweep）。 */
export interface RouteAt {
  view: LineView | null;
  loading: boolean;
  played: PlayedView | null;
  sweep: Sweep | undefined;
}

export interface CharsView {
  text: string;
  details: string[];
}

export function fileSlice(api: Api): FileSlice {
  const [name, setName, peekName] = cell<string | null>(null);
  const [tabs, setTabs, peekTabs] = cell<readonly string[]>([]);
  const [cursor, setCursor] = cell<number | null>(null);
  const [script, setScript] = cell<EditorState | null>(null);
  const [doc, setDoc] = cell<EditorState | null>(null);
  const readOnly = createMemo(() => script()?.readOnly ?? false);
  const hasSelection = createMemo(() => {
    const s = script();
    return s ? !s.selection.main.empty : false;
  });
  const [marksRev, setMarks, peekMarks] = cell(0);
  const [trackRev, setTrack, peekTrack] = cell(0);
  const [filmTable, setFilmTable] = cell<readonly LineInfo[]>([]);
  const [filmTrack, setFilmTrack] = cell<StageTrack | null>(null);
  const [filmReveal, setFilmReveal, peekReveal] = cell(0);
  const [facts, setFacts, peekFacts] = cell<FactsLine | null>(null);
  const [flowAt, setFlowAt] = cell<FlowAt | null>(null);
  const flow = createMemo(() => flowOf(flowAt()));
  const [routeAt, setRouteAt] = cell<RouteAt>({ view: null, loading: false, played: null, sweep: undefined });
  const [routeOpen, setRouteOpen, peekRouteOpen] = cell(false);
  const [routeHelpOpen, setRouteHelpOpen, peekRouteHelpOpen] = cell(false);
  const route = createMemo(() => routeOf(routeAt(), routeOpen()), { equals: sameRouteView });
  const [chars, setChars, peekChars] = cell<CharsView>({ text: "", details: [] });
  const [diagnostics, setDiagnostics, peekDiagnostics] = cell<readonly Diagnostic[]>([]);
  const [problems, setProblems, peekProblems] = cell<number | null>(null);
  const [save, setSave] = cell<SaveStatus | null>(null);
  const [importOpen, setImportOpen] = cell(false);
  return {
    name,
    peekName,
    setName,
    tabs,
    peekTabs,
    setTabs,
    cursor,
    setCursor,
    script,
    setScript,
    doc,
    setDoc,
    readOnly,
    hasSelection,
    marksRev,
    marksChanged: () => setMarks(peekMarks() + 1),
    trackRev,
    trackChanged: () => setTrack(peekTrack() + 1),
    filmTable,
    filmTrack,
    filmReveal,
    showFilm: (table, track) => {
      setFilmTable(table);
      setFilmTrack(track);
      setFilmReveal(peekReveal() + 1);
    },
    facts,
    setFacts,
    redrawFacts: () => {
      const last = peekFacts();
      if (last) setFacts({ ...last });
    },
    flow,
    setFlowAt,
    route,
    setRouteAt,
    routeOpen,
    routeHelpOpen,
    toggleRoute: () => setRouteOpen(!peekRouteOpen()),
    toggleRouteHelp: () => setRouteHelpOpen(!peekRouteHelpOpen()),
    chars,
    peekChars,
    setChars,
    diagnostics,
    peekDiagnostics,
    setDiagnostics: (count, list) => {
      if (peekProblems() === count && sameDiagnostics(peekDiagnostics(), list)) return;
      setProblems(count);
      setDiagnostics(list);
    },
    problems,
    save,
    setSave,
    importOpen,
    setImportOpen,
    // 取得失敗時は例外を投げず null とし、状態パネルを空にして次回入力時に再取得する
    sweep: askSlice<SweepAsk, Sweep | null>((a) => a.given ?? api.sweep(a.file, a.range).catch(() => null)),
    // 取得失敗時は null とし、取得済み範囲のスイープ表示を維持したまま次回保存時に再取得する
    track: askSlice<TrackAsk, StageTrack | null>((a) => api.stageTrack(a.file).catch(() => null)),
    here: { sweeps: new Map(), window: null, tracks: new Map(), reaching: new Map(), held: false, placed: null, typedAt: 0, pane: "main", scene: null },
  };
}

/** リクエスト Signal とそれに連動する非同期フェッチ memo の組を生成する（fetch 関数は例外を投げない前提）。 */
function askSlice<A, T>(fetch: (a: A) => T | Promise<T>): AskSlice<A, T> {
  const [ask, setAsk] = createSignal<A | null>(null, { ownedWrite: true });
  const data = createMemo((): { ask: A; value: T } | null | Promise<{ ask: A; value: T }> => {
    const a = ask();
    if (a === null) return null;
    const v = fetch(a);
    return v instanceof Promise ? v.then((value) => ({ ask: a, value })) : { ask: a, value: v };
  });
  // 非購読の memo が参照のたびに再評価されるのを防ぐための購読維持用 effect
  createEffect(() => data(), { effect: () => undefined, error: () => undefined });
  return { ask: (a) => setAsk(() => a), data: data as SourceAccessor<{ ask: A; value: T } | null> };
}

/** カーソル位置のページ（本文行またはその直前のコマンド行）に対する演出フローを構築する。対象外の行では空モデルを返す。 */
function flowOf(at: FlowAt | null): FlowShown {
  if (!at) return { model: null, line: null, now: null };
  const { state, line: cursor, view } = at;
  const { lines, table, groups } = state.field(analysisField);
  let page: number | null = null;
  const info = table[cursor - 1];
  if (isText(info)) page = cursor;
  else if (info?.kind === "command") page = groups.find((g) => g.lines.includes(cursor))?.host ?? null;
  if (page === null) return { model: null, line: null, now: null };
  const group = groups.find((g) => g.host === page);
  const before: FlowCommand[] = (group?.lines ?? []).flatMap((l) => {
    const cmd = parseCommandLine(lines[l - 1]!);
    return cmd ? [{ ...cmd, line: l }] : [];
  });
  let specs: ReadonlyMap<string, CommandSpec> = at.specs;
  let copied: Map<string, CommandSpec> | null = null;
  for (const c of before) {
    const s = specFor(state, c.name);
    if (s && s !== specs.get(c.name)) {
      if (!copied) {
        copied = new Map(at.specs);
        specs = copied;
      }
      copied.set(c.name, s);
    }
  }
  const { text } = textContent(lines[page - 1]!, table[page - 1]!);
  // コマンド行にカーソルがある場合は、そのコマンド実行直後の時点を現在マーカーとする（プレビュー表示と一致させる）
  const now = info?.kind === "command" && view?.kind === "after" ? cursor : null;
  return { model: computeFlow(before, text, page, specs, view?.stage.textSpeed ?? DEFAULT_PER_CHAR), line: page, now };
}

/** 到達ルート表示データを構築する（プレビューでの実プレイ経路 played があれば優先してマーカーを付け、長い経路は折りたたみ時に先頭と末尾のみ表示する）。 */
function routeOf(at: RouteAt, open: boolean): RouteView {
  const { view, loading, played, sweep } = at;
  const cut = <T,>(steps: T[]): (T | null)[] => (!open && steps.length > 5 ? [steps[0]!, null, ...steps.slice(-3)] : steps);
  if (played) {
    const steps = [
      { text: played.routed ? S.routeStart : S.routeFileStart, step: null, played: false },
      ...played.route.map((s, i) => ({ text: s.text, step: s, played: i >= played.route.length - played.playedChoices })),
    ];
    const parts = cut(steps).map((s): RoutePart => (s === null ? { kind: "gap" } : s.step ? routeLink(s.step, s.played) : { kind: "text", text: s.text }));
    return { kind: "route", label: S.routePlayed, parts, count: steps.length, note: S.routeHelpPlayed };
  }
  if (!sweep) return loading ? { kind: "loading" } : { kind: "empty" };
  if (sweep.how === "file-start") return { kind: "route", label: S.route, parts: [{ kind: "none" }], count: 0, note: S.routeHelpNone };
  const steps: (RouteStep | string)[] = [S.routeStart, ...sweep.route, ...(view?.choices ?? [])];
  const parts = cut(steps).map((s): RoutePart => (s === null ? { kind: "gap" } : typeof s === "string" ? { kind: "text", text: s } : routeLink(s, false)));
  // 通常ルートでは到達できない行向けに探索された迂回ルートである旨をラベルに示す
  if (sweep.target !== undefined) return { kind: "route", label: S.routeToLine(sweep.target), parts, count: steps.length, note: S.routeHelpToLine };
  return { kind: "route", label: S.route, parts, count: steps.length, note: null };
}

/** 到達ルート内の選択肢ステップ 1 件分のリンク要素データを生成する（クリックで該当選択肢行へ移動し、実プレイで選んだ選択肢にはマーカーを付与）。 */
function routeLink(step: RouteStep, played: boolean): RoutePart {
  const where = S.lineAt(`${step.file}.lim`, step.line);
  return { kind: "link", file: step.file, line: step.line, text: plainHtml(step.text), title: played ? `${S.routePlayedStep}${S.gap}${where}` : where, played };
}

/** 到達ルートの表示内容が等価か判定する（同一シーン内のカーソル移動でリンク DOM が再生成されるのを防ぐ）。 */
function sameRouteView(a: RouteView, b: RouteView): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if (a.kind !== "route" || b.kind !== "route") return true;
  if (a.label !== b.label || a.count !== b.count || a.note !== b.note || a.parts.length !== b.parts.length) return false;
  for (let i = 0; i < a.parts.length; i++) {
    const x = a.parts[i]!;
    const y = b.parts[i]!;
    if (x.kind !== y.kind) return false;
    if (x.kind === "text" && y.kind === "text" && x.text !== y.text) return false;
    if (x.kind === "link" && y.kind === "link" && (x.file !== y.file || x.line !== y.line || x.text !== y.text || x.title !== y.title || x.played !== y.played)) return false;
  }
  return true;
}

/** 診断リストの内容が等価か判定する（250ms ごとの再チェックで変化がない場合に目次表示がちらつくのを防ぐ）。 */
function sameDiagnostics(a: readonly Diagnostic[], b: readonly Diagnostic[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.line !== y.line || x.column !== y.column || x.severity !== y.severity || x.code !== y.code || x.message !== y.message) return false;
  }
  return true;
}
