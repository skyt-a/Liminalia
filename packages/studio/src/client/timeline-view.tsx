import type { EditorState } from "@codemirror/state";
import { createEffect, createProjection, createSignal, flush, For, Show, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Cast, CommandSpec } from "@liminalia/lang";
import { initialStage, type SaveData } from "@liminalia/runtime";
import { analysisField, nearestState, sweepField } from "./editor/context.ts";
import { specFor } from "./editor/complete.tsx";
import { parseCommandLine, summarize } from "./model/cues.ts";
import { DEFAULT_PER_CHAR, type FlowBlock } from "./model/flow.ts";
import { commandKind, speechLine, textContent } from "./model/lines.ts";
import { parseInline, plainInline } from "./model/inline.ts";
import { formatValue } from "./model/rewrite.ts";
import { formatMs, instructionIndex, pageAt, pageLines, setDuration, setWait, shiftStart, snapMs, sceneTimeline, TIMELINE_PAGE_HOLD, timelineModel, waitsOf, type BlockEdit, type TimelineModel } from "./model/timeline.ts";
import { StagePanel } from "./panes/stage.tsx";
import { stageSlice, type StageSlice } from "./app/stage-store.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { createPlainState } from "./ui/plain-state.ts";
import { type BuiltinView, type Screen, type ScreenProps } from "./views.tsx";

/** タイムライン画面が Studio 本体から受け取る依存インターフェース（エディタ上のドキュメントを直接読み書きし、Undo と自動保存に統合）。 */
export interface TimelineSource {
  /** 現在開いているシナリオファイル名（未オープン時は `null`）。 */
  file(): string | null;
  /** 現在開いているファイルの CodeMirror `EditorState`。 */
  state(): EditorState | null;
  readOnly(): boolean;
  speakers(): readonly string[];
  /** ドキュメント全文を更新して指定行 `cursor` へカーソルを移動する（1回の編集として Undo 可能）。 */
  replaceLines(text: string, cursor: number): void;
  /** 指定行内の `[from, to)` 範囲を置換する。 */
  replaceInLine(line: number, from: number, to: number, insert: string): void;
  /** 画面サーフェスを切り替えずにエディタ側のカーソル行のみ移動する。 */
  setCursor(line: number): void;
  /** シナリオ画面へ切り替えて指定行を開く。 */
  goto(line: number): void;
  /** 未保存の変更を即時保存する（プレビュープレイヤーは保存済みデータを参照するため再生前にフラッシュする）。 */
  flush(): Promise<void>;
  cast(): Cast;
  muted(): boolean;
  key(e: KeyboardEvent): boolean;
  notify(text: string): void;
  playerUrl?: string;
}

export interface TimelineView {
  view: BuiltinView;
  /** エディタのカーソル・ドキュメント・現在位置が変化した際の通知（タイムライン画面が表示中であれば再描画）。 */
  refresh(): void;
}

/** 左側のレーン名カラムの幅（px）。 */
const NAME_COL = 112;
/** 時間軸ズームの1段階倍率（1px あたりミリ秒数の逆数スケール）。 */
const ZOOM_STEP = 1.5;
/** ルーラー目盛り間隔の候補値（ms。隣接ラベル間が 64px 以上確保できる最小刻みを選択）。 */
const TICKS = [100, 200, 500, 1000, 2000, 5000, 10000];

/** タイムライン上部バーの描画状態。 */
export interface TimelineBar {
  prevDisabled: boolean;
  nextDisabled: boolean;
  playDisabled: boolean;
  /** 現在の対象ページの位置ラベルと冒頭本文（対象ページがない場合は `null`）。 */
  where: { at: string; text: string } | null;
  /** 現在のページ本文ツールチップ（対象外行へ移動した際も直前の表示を維持する場合に使用）。 */
  whereTitle: string | null;
  /** 演出ブロックが存在しない場合の空状態メッセージ。 */
  empty: string;
  emptyShown: boolean;
  scrollHidden: boolean;
}

/** タイムライン上の1つの演出バー描画データ（再描画ごとに再構築されるスナップショット値）。 */
export interface TimelineBlock {
  block: FlowBlock;
  /** 選択状態の識別キー（行番号＋同一行内のブロック連番）。 */
  key: string;
  index: number;
  kind: string;
  inline: boolean;
  editable: boolean;
  edit: BlockEdit | null;
  /** バー右端に時間長リサイズハンドルを表示するか。 */
  handle: boolean;
  /** 時間軸の描画スケール（1ms あたりの px 数）。 */
  k: number;
}

/** 時間軸トラック全体の描画データ（ルーラー目盛り・本文トラック・演出レーン群）。 */
export interface TimelineLanes {
  width: number;
  ticks: { left: number; label: string }[];
  /** 本文の文字送り区間とクリック待ち位置の描画データ（本文もクリック待ちもない場合は `null`）。 */
  text: { texts: { left: number; width: number; title: string; text: string }[]; clicks: number[] } | null;
  lanes: { name: string; blocks: TimelineBlock[] }[];
}

/** 選択中ブロックの右上部インスペクタ詳細データ。 */
export interface TimelineDetails {
  line: number;
  head: string;
  source: string;
  start: string;
  length: { input: string; duration: number } | { text: string };
  wait: { checked: boolean; title: string } | { text: string };
  note: string | null;
  readOnly: boolean;
}

/** タイムライン UI コンポーネントから呼び出される操作アクション群。 */
export interface TimelineActions {
  step(dir: 1 | -1): void;
  play(): void;
  setScene(on: boolean): void;
  setTempo(bpm: number): void;
  zoom(factor: number): void;
  fit(): void;
  toScript(): void;
  goto(line: number): void;
  key(e: KeyboardEvent): void;
  scroll(el: HTMLElement): void;
  pointerDown(e: PointerEvent, b: TimelineBlock): void;
  /** 長さ数値入力欄の確定ハンドラ（再描画による DOM 取り外し時の `change` イベントにも対応）。 */
  commitLength(input: HTMLInputElement, d: TimelineDetails): void;
  commitWait(line: number, wait: boolean): void;
}

/**
 * Studio 標準の「タイムライン」タブ。エディタのカーソルページ（本文1行分）の演出フローを横時間軸のバーとして可視化・編集する。
 * バー右端のドラッグで時間長（`fade` / `time`）、バー本体のドラッグで開始オフセット（直前の `@wait`）を調整し、`.lim` の該当行を書き換える。
 * 上部にはこのページ単体を再生確認できるプレビューと、選択中ブロックの詳細設定パネルを並べる。
 * トラック幅は実コンテナ幅に依存するため、手続き型の `render` で座標計算したスナップショットを `TimelineScreen` に渡して描画する。
 */
export function timelineView(src: TimelineSource): TimelineView {
  // カーソル・ドキュメント・現在位置が更新されるたびにインクリメントする変更カウンタ
  const [changes, setChanges] = createSignal(0);
  const screen: Screen = { component: (p) => <TimelineViewScreen screen={p} src={src} changes={changes} />, class: ["tl-view"] };
  const view: BuiltinView = {
    id: "timeline",
    title: S.timeline.title,
    screen,
  };
  return {
    view,
    refresh: () => setChanges((n) => n + 1),
  };
}

/**
 * タイムライン画面のルートコンポーネント（`section.view-surface.tl-view`）。`changes` の更新を検知して表示中なら再描画する。
 * コンテナ幅の同期計測や初回プレビュー生成で `flush` を行うため、実際の再描画はリアクティブ追跡外（次 microtask）で実行する。
 */
export function TimelineViewScreen(props: { screen: ScreenProps; src: TimelineSource; changes: Accessor<number> }) {
  const src = props.src;
  let visible = false;
  /** 現在選択されている演出バー（コマンド行番号と、インラインコマンド等の同一行内インデックス）。 */
  let selected: { line: number; index: number } | null = null;
  /** 時間軸スケール（1ms あたりの px、`null` は現在のページ全体が画面幅に収まる自動フィット）。 */
  let scale: number | null = null;
  let dragging = false;
  let model: TimelineModel | null = null;
  /** タイムライン専用の埋め込みステージプレビュー（デスク画面のプレビューとは独立、初回表示時にマウント）。 */
  let stage: StageSlice | null = null;
  let sceneMode = false;
  let tempo = 0;
  const snap = (ms: number) => Math.round(snapMs(ms, tempo ? 60_000 / tempo : undefined));
  const [stageShown, setStageShown] = createSignal(false, { ownedWrite: true });
  /** 直近にプレビューへ反映したファイル・ページ行・`sweep` 参照（同一なら再送信をスキップ）。 */
  let shown: { file: string; page: number; sweep: unknown } | null = null;
  /** 再生アニメーション中のプレイヘッド情報（開始時刻とページ総時間 ms）。 */
  let playing: { at: number; total: number } | null = null;
  let playFrame = 0;
  /** 同期再描画（`draw()`）の実行中フラグ（再描画で破棄される入力欄からの `change` 再入を避けるために使用）。 */
  let drawing = false;
  let scroll!: HTMLElement;

  const [bar, setBar] = createPlainState<TimelineBar>({ prevDisabled: false, nextDisabled: false, playDisabled: false, where: null, whereTitle: null, empty: "", emptyShown: false, scrollHidden: false });
  const [lanes, setLanes] = createSignal<TimelineLanes | null>(null);
  const [details, setDetails] = createSignal<TimelineDetails | null>(null);
  const [selKey, setSelKey] = createSignal<string | null>(null);
  /** ドラッグ操作中にバー上へ表示する現在値読み出し（対象キーと秒数テキスト、非ドラッグ時は `null`）。 */
  const [readout, setReadout] = createSignal<{ key: string; text: string } | null>(null);

  /** Signal 更新を即座に DOM へ同期描画する（直後のコンテナ幅計測や DOM 参照に備える）。 */
  function draw(): void {
    drawing = true;
    try {
      flush();
    } finally {
      drawing = false;
    }
  }

  function select(next: { line: number; index: number } | null): void {
    selected = next;
    setSelKey(next ? `${next.line}:${next.index}` : null);
  }

  // ---- 対象ページの解決 ----

  const cursorOf = (state: EditorState) => state.doc.lineAt(state.selection.main.head).number;

  /** 現在編集対象とする本文ページ情報を返す（対象ページがない場合は `empty` 理由を設定して `null` を返す）。 */
  function current(): { file: string; state: EditorState; page: number } | null {
    const file = src.file();
    const state = src.state();
    if (!file || !state) {
      showEmpty(S.timeline.noFile);
      return null;
    }
    const { table, groups } = state.field(analysisField);
    let page = pageAt(table, groups, cursorOf(state));
    // カーソルが非本文行（ファイル先頭のコメント等）にある場合は直後の最初の本文ページ（なければ最終ページ）を選択し、
    // 前後ページ送りボタンがそこから連続動作するようエディタのカーソル行も合わせる
    if (page === null) {
      const pages = pageLines(table);
      const at = cursorOf(state);
      const near = pages.find((p) => p >= at) ?? pages.at(-1);
      if (near !== undefined) {
        src.setCursor(near);
        page = near;
      }
    }
    if (page === null) {
      showEmpty(S.timeline.noPage);
      return null;
    }
    return { file, state, page };
  }

  function showEmpty(text: string): void {
    setBar((s) => {
      s.empty = text;
      s.emptyShown = true;
      s.scrollHidden = true;
      s.where = null;
    });
    setDetails(null);
    model = null;
  }

  const specOf = (state: EditorState) => (name: string) => specFor(state, name);

  // ---- タイムライン座標計算と描画更新 ----

  function render(): void {
    if (!visible) return;
    // バーのドラッグ操作中は再構築を保留し、ドロップ完了時に再描画する
    if (dragging) return;
    const cur = current();
    if (!cur) {
      setBar((s) => {
        s.prevDisabled = s.nextDisabled = s.playDisabled = true;
      });
      draw();
      return;
    }
    const { file, state, page } = cur;
    const { lines, table, groups } = state.field(analysisField);
    const near = nearestState(state, page);
    const m = sceneMode
      ? sceneTimeline(lines, table, groups, page, specOf(state), (line) => nearestState(state, line)?.state.stage.textSpeed ?? DEFAULT_PER_CHAR)
      : timelineModel(lines, table, groups, page, specOf(state), near?.state.stage.textSpeed ?? DEFAULT_PER_CHAR);
    model = m;
    const pages = pageLines(table);
    const info = table[page - 1]!;
    const body = plainInline(parseInline(textContent(lines[page - 1]!, info).text)).replace(/^[\s　]+/, "");
    const snippet = info.kind === "say" && info.name ? speechLine(info.name, body) : body;
    setBar((s) => {
      s.prevDisabled = pages[0] === undefined || pages[0] >= page;
      s.nextDisabled = pages.at(-1) === undefined || pages.at(-1)! <= page;
      s.playDisabled = false;
      s.where = { at: S.timeline.page(`${file}.lim`, page), text: snippet.length > 60 ? `${snippet.slice(0, 60)}…` : snippet };
      s.whereTitle = snippet;
      s.empty = S.timeline.noCommands;
      s.emptyShown = !(m.flow.lanes.length > 0 || m.flow.text.length > 0);
      s.scrollHidden = false;
    });
    // トラック領域の実幅を計測するため、先に骨格を同期描画する
    draw();
    if (selected && !blockAt(selected)) select(null);
    setLanes(lanesOf(state));
    setDetails(detailsOf(state));
    draw();
    updatePlayhead();
    showPage(file, state, page);
  }

  /** 選択キーに対応する `FlowBlock` を現在のモデルから検索する（存在しなければ `null`）。 */
  function blockAt(sel: { line: number; index: number }): FlowBlock | null {
    if (!model) return null;
    let n = 0;
    for (const lane of model.flow.lanes) {
      for (const b of lane.blocks) {
        if (b.line !== sel.line) continue;
        if (n++ === sel.index) return b;
      }
    }
    return null;
  }

  /** 同一行内に複数あるブロックのうちこの `block` が何番目かを返す。 */
  function indexOf(block: FlowBlock): number {
    let n = 0;
    for (const lane of model!.flow.lanes) for (const b of lane.blocks) if (b.line === block.line) {
      if (b === block) return n;
      n++;
    }
    return 0;
  }

  function trackWidth(): number {
    return Math.max(200, scroll.clientWidth - NAME_COL - 24);
  }

  function pxPerMs(): number {
    if (scale !== null) return scale;
    const total = Math.max(model?.flow.total ?? 0, 2000) * 1.15;
    return trackWidth() / total;
  }

  function lanesOf(state: EditorState): TimelineLanes {
    const m = model!;
    const k = pxPerMs();
    const total = Math.max(m.flow.total * 1.15, trackWidth() / k, 2000);
    const beat = tempo ? 60_000 / tempo : 0;
    const step = beat ? beat * Math.max(1, Math.ceil(64 / (beat * k))) : (TICKS.find((t) => t * k >= 64) ?? TICKS.at(-1)!);
    const ticks: TimelineLanes["ticks"] = [];
    for (let t = 0; t <= total; t += step) ticks.push({ left: t * k, label: beat ? S.timeline.beat(Math.round(t / beat) + 1) : S.seconds(t) });
    const text =
      m.flow.text.length > 0 || m.flow.clicks.length > 0
        ? { texts: m.flow.text.map((t) => ({ left: t.start * k, width: t.duration * k, title: `${t.text}${S.paren(S.seconds(t.duration))}`, text: t.text })), clicks: m.flow.clicks.map((c) => c * k) }
        : null;
    const { lines } = state.field(analysisField);
    return { width: total * k, ticks, text, lanes: m.flow.lanes.map((l) => ({ name: l.name, blocks: l.blocks.map((b) => blockOf(b, lines, k)) })) };
  }

  function blockOf(b: FlowBlock, lines: readonly string[], k: number): TimelineBlock {
    const m = model!;
    const inline = m.span?.includes(b.line) ?? b.line === m.page;
    const edit = inline ? null : (m.edits.get(b.line) ?? null);
    const cmd = inline ? null : parseCommandLine(lines[b.line - 1]!);
    const index = indexOf(b);
    const editable = !!edit && !src.readOnly();
    return { block: b, key: `${b.line}:${index}`, index, kind: cmd ? commandKind(cmd.name) : "sys", inline, editable, edit, handle: editable && !!edit.param, k };
  }

  function pointerDown(e: PointerEvent, t: TimelineBlock): void {
    if (e.button !== 0) return;
    e.preventDefault();
    scroll.focus({ preventScroll: true });
    const state = src.state();
    const el = e.currentTarget as HTMLElement;
    const b = t.block;
    const wasSelected = selected?.line === b.line && selected.index === t.index;
    select({ line: b.line, index: t.index });
    if (!wasSelected && state) {
      setDetails(detailsOf(state));
      draw();
      showAfter(state, b.line);
    }
    if (!t.editable || !t.edit) return;
    const byEdge = (e.target as Element).classList.contains("tl-handle");
    startDrag(e, el, t.key, b, byEdge, t.edit, t.k);
  }

  /**
   * 演出バーのドラッグ操作を開始する（`byEdge: true` なら時間長変更、それ以外は開始時刻変更、ドロップ時にシナリオ行を更新）。
   * ドラッグ中は毎フレーム滑らかに追従させるため Signal を介さず対象 DOM の `left` / `width` を直接更新し、数値ラベルのみ `readout` Signal で表示する。
   */
  function startDrag(e: PointerEvent, el: HTMLElement, key: string, b: FlowBlock, byEdge: boolean, edit: BlockEdit, k: number): void {
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    let moved = false;
    let delta = 0;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (!moved && Math.abs(dx) < 3) return;
      if (!moved) {
        moved = true;
        dragging = true;
        el.classList.add("is-dragging");
      }
      if (byEdge) {
        const next = Math.max(0, snap(b.duration + dx / k));
        delta = next - b.duration;
        el.style.width = `${next * k}px`;
        setReadout({ key, text: S.seconds(next) });
      } else {
        delta = Math.max(-edit.earlier, snap(dx / k));
        el.style.left = `${(b.start + delta) * k}px`;
        setReadout({ key, text: S.timeline.delta(delta) });
      }
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setReadout(null);
      if (!moved) return;
      dragging = false;
      if (delta !== 0) {
        if (byEdge) commitLength(b.line, b.duration + delta);
        else commitShift(b.line, delta);
      }
      render();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  // ---- シナリオコマンド行の書き換え ----

  function lineSpec(state: EditorState, line: number): { text: string; spec: CommandSpec } | null {
    const text = state.doc.line(line).text;
    const cmd = parseCommandLine(text);
    const spec = cmd ? specFor(state, cmd.name) : undefined;
    return spec ? { text, spec } : null;
  }

  function writeLine(line: number, before: string, after: string | null): void {
    if (after === null || after === before) return;
    src.replaceInLine(line, 0, before.length, after);
  }

  function commitLength(line: number, ms: number): void {
    const state = src.state();
    if (!state || src.readOnly()) return;
    const it = lineSpec(state, line);
    if (it) writeLine(line, it.text, setDuration(it.text, it.spec, ms));
  }

  function commitShift(line: number, delta: number): void {
    const state = src.state();
    if (!state || !model || src.readOnly()) return;
    const waitSpec = specFor(state, "wait");
    if (!waitSpec) return;
    const lines = state.doc.toString().split("\n");
    const group = state.field(analysisField).groups.find((g) => g.lines.includes(line));
    const r = shiftStart(lines, group?.lines ?? [], line, delta, waitSpec);
    if (!r) return;
    src.replaceLines(r.lines.join("\n"), r.line);
    if (selected?.line === line) select({ line: r.line, index: 0 });
  }

  function commitWait(line: number, wait: boolean): void {
    const state = src.state();
    if (!state || src.readOnly()) return;
    const it = lineSpec(state, line);
    if (it) writeLine(line, it.text, setWait(it.text, it.spec, wait));
    render();
  }

  /** 長さ入力欄の確定値をシナリオへ反映する（不正な入力値は通知を出して元の表示値に戻す）。 */
  function commitLengthInput(input: HTMLInputElement, d: TimelineDetails): void {
    if (!("input" in d.length)) return;
    const duration = d.length.duration;
    // 再描画による DOM 取り外し途中で発火した change イベントの場合は、再描画完了後の microtask に遅延させる
    if (drawing) {
      queueMicrotask(() => commitLengthInput(input, d));
      return;
    }
    const v = formatValue({ kind: "duration" }, input.value);
    const m = v ? /^(\d+(?:\.\d+)?)(ms|s)$/.exec(v) : null;
    if (!m) {
      src.notify(S.timeline.badLength(input.value));
      input.value = formatMs(duration);
      return;
    }
    commitLength(d.line, Number(m[1]) * (m[2] === "s" ? 1000 : 1));
    render();
  }

  // ---- 選択ブロックの詳細パネル情報構築 ----

  function detailsOf(state: EditorState): TimelineDetails | null {
    const b = selected ? blockAt(selected) : null;
    if (!b || !model) return null;
    const inline = model.span?.includes(b.line) ?? b.line === model.page;
    const edit = inline ? null : (model.edits.get(b.line) ?? null);
    const text = state.doc.line(b.line).text.trim();
    const cmd = inline ? null : parseCommandLine(text);
    const spec = cmd ? specFor(state, cmd.name) : undefined;
    const readOnly = src.readOnly();
    return {
      line: b.line,
      head: cmd ? summarize(cmd, spec).text : b.label,
      source: inline ? b.label : text,
      start: S.seconds(b.start),
      length: edit?.param ? { input: formatMs(b.duration), duration: b.duration } : { text: b.duration > 0 ? S.seconds(b.duration) : S.timeline.noLength },
      wait: edit?.canWait && spec ? { checked: waitsOf(text, spec), title: S.timeline.waitsDefault(spec.waits ?? false) } : { text: b.wait ? S.flowWaits : S.flowParallel },
      note: inline ? S.timeline.inline : readOnly ? S.timeline.readOnly : null,
      readOnly,
    };
  }

  // ---- ページ移動・キーボード操作 ----

  function stepPage(dir: 1 | -1): void {
    const state = src.state();
    if (!state || !model) return;
    const pages = pageLines(state.field(analysisField).table);
    const next = dir > 0 ? pages.find((p) => p > model!.page) : pages.filter((p) => p < model!.page).at(-1);
    if (next === undefined) return;
    select(null);
    src.setCursor(next);
    render();
  }

  function zoom(factor: number): void {
    setScale(pxPerMs() * factor);
  }

  function setScale(next: number | null): void {
    scale = next === null ? null : Math.min(2, Math.max(0.005, next));
    render();
  }

  /** キーボード操作: `←` / `→` で開始時刻、`Shift+←` / `Shift+→` で時間長を 50ms 刻みで調整し、`Enter` で該当シナリオ行を開く。 */
  function onKey(e: KeyboardEvent): void {
    if (!selected || !model) return;
    const b = blockAt(selected);
    if (!b) return;
    if (e.key === "Enter") {
      e.preventDefault();
      src.goto(b.line);
      return;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const edit = b.line === model.page ? null : model.edits.get(b.line);
    if (!edit || src.readOnly()) return;
    e.preventDefault();
    const d = e.key === "ArrowRight" ? 50 : -50;
    if (e.shiftKey) {
      if (edit.param) commitLength(b.line, Math.max(0, b.duration + d));
    } else if (d > 0 || edit.earlier > 0) commitShift(b.line, Math.max(-edit.earlier, d));
    render();
  }

  // ---- ページ演出プレビュー再生 ----

  /** タイムライン用プレビューを初回のみ生成してマウントする（`render`・イベントハンドラ・再生開始から呼ぶ）。 */
  function ensureStage(): StageSlice {
    if (stage) return stage;
    const made = stageSlice(src.playerUrl);
    made.setCast(src.cast());
    made.setMuted(src.muted());
    stage = made;
    // プレビュー DOM（プレイヤー iframe）をマウントして即座に同期描画を完了させる
    setStageShown(true);
    draw();
    return made;
  }

  /** 対象ページの静止状態をプレビューに表示する（ページまたは `sweep` 変化時のみ更新し、再生中はスキップ）。 */
  function showPage(file: string, state: EditorState, page: number): void {
    const sweep = state.field(sweepField, false)?.sweep ?? null;
    if (playing || (shown && shown.file === file && shown.page === page && shown.sweep === sweep)) return;
    const near = nearestState(state, page);
    if (!near || near.line !== page || near.state.kind !== "page") return;
    shown = { file, page, sweep };
    ensureStage().show(near.state.save, page);
  }

  /** 選択したコマンド行を実行した直後のステージ状態をプレビューに表示する。 */
  function showAfter(state: EditorState, line: number): void {
    if (playing || !model || line === model.page) return;
    const near = nearestState(state, line);
    if (near && near.line === line && near.state.kind === "after") {
      ensureStage().showStill(near.state.stage, line);
      shown = null;
    }
  }

  /** このページの演出シーケンスを、ページ先頭コマンド実行直前の状態からリアルタイム再生する。 */
  async function play(): Promise<void> {
    const file = src.file();
    if (!file || !model) return;
    try {
      await src.flush();
    } catch (e) {
      src.notify(typeof e === "string" ? e : String(e));
      return;
    }
    const state = src.state();
    if (!state || !model) return;
    const page = model.span?.[0] ?? model.page;
    const { groups } = state.field(analysisField);
    const first = groups.find((g) => g.host === page)?.lines[0] ?? page;
    const near = nearestState(state, page);
    if (!near || near.line !== page || near.state.kind !== "page") {
      src.notify(S.timeline.noState);
      return;
    }
    const index = instructionIndex(state.doc.toString(), file, src.speakers(), first);
    if (index < 0) {
      src.notify(S.timeline.notFound);
      return;
    }
    const base = near.state.save;
    const before = first > 1 ? nearestState(state, first - 1) : null;
    const save: SaveData = {
      ...structuredClone(base),
      position: { unit: base.position.unit, index },
      stage: structuredClone(before?.state.stage ?? initialStage()),
      game: structuredClone(before?.state.game ?? base.game),
    };
    shown = null;
    const through = model.span?.at(-1);
    ensureStage().show(save, page, String(performance.now()), undefined, through ? { file, through, hold: TIMELINE_PAGE_HOLD } : undefined);
    startPlayhead(model.flow.total);
  }

  function startPlayhead(total: number): void {
    cancelAnimationFrame(playFrame);
    playing = { at: performance.now(), total: Math.max(total, 1) };
    const tick = () => {
      updatePlayhead();
      if (playing && performance.now() - playing.at < playing.total) playFrame = requestAnimationFrame(tick);
      else {
        playing = null;
        updatePlayhead();
      }
    };
    playFrame = requestAnimationFrame(tick);
  }

  /** 再生中の赤いプレイヘッド線を毎フレーム直接 DOM スタイル更新で移動する。 */
  function updatePlayhead(): void {
    const head = scroll.querySelector<HTMLElement>(".tl-playhead");
    if (!head) return;
    head.hidden = playing === null;
    if (!playing) return;
    const t = Math.min(performance.now() - playing.at, playing.total);
    head.style.left = `${NAME_COL + t * pxPerMs()}px`;
  }

  const actions: TimelineActions = {
    step: stepPage,
    play: () => void play(),
    setScene: (on) => {
      sceneMode = on;
      render();
    },
    setTempo: (bpm) => {
      tempo = Number.isFinite(bpm) && bpm >= 20 && bpm <= 400 ? bpm : 0;
      render();
    },
    zoom,
    fit: () => setScale(null),
    // シナリオエディタへ戻る導線（現在のページ行を開く）
    toScript: () => src.goto(model?.page ?? (src.state() ? cursorOf(src.state()!) : 1)),
    goto: (line) => src.goto(line),
    key: onKey,
    scroll: (node) => (scroll = node),
    pointerDown,
    commitLength: commitLengthInput,
    commitWait,
  };

  // ステージプレビューは初回表示後に破棄せず維持し、iframe の再ロードを防ぐ
  const stageSlot = (
    <Show when={stageShown()}>
      <StagePanel stage={stage!} action={() => undefined} received={(msg) => void stage!.receive(msg)} key={(e) => src.key(e)} />
    </Show>
  );
  const frame = <TimelineScreen bar={bar()} lanes={lanes()} details={details()} selected={selKey()} readout={readout()} actions={actions} stage={stageSlot} />;
  new ResizeObserver(() => {
    if (visible && scale === null) render();
  }).observe(scroll);

  // 再描画処理は内部で flush と幅計測を行うため effect 内では直接呼ばず、次 microtask で実行する
  let redrawing = false;
  createEffect(
    () => props.changes(),
    () => {
      if (!visible || redrawing) return;
      redrawing = true;
      queueMicrotask(() => {
        redrawing = false;
        if (visible) render();
      });
    },
    { defer: true },
  );

  props.screen.handle({
    show: () => {
      visible = true;
      stage?.setMuted(src.muted());
      render();
    },
    hide: () => {
      visible = false;
    },
    refresh: () => {
      stage?.setCast(src.cast());
      stage?.reload();
      shown = null;
      render();
    },
  });
  return frame;
}

/** タイムライン画面の内部レイアウト（上部バー、プレビュー＋選択バー詳細、下部時間軸レーン）。 */
export function TimelineScreen(props: { bar: TimelineBar; lanes: TimelineLanes | null; details: TimelineDetails | null; selected: string | null; readout: { key: string; text: string } | null; actions: TimelineActions; stage: JSX.Element }) {
  // 選択ハイライトは createProjection で管理し、選択変更時に前後のバー2つだけが更新されるようにする
  let prev: string | null = null;
  const on = createProjection<Record<string, boolean>>((draft) => {
    const now = props.selected;
    if (prev !== null && prev !== now) draft[prev] = false;
    if (now !== null) draft[now] = true;
    prev = now;
  }, {});
  return (
    <>
      <div class="tl-bar">
        <button type="button" class="ghost icon-btn tl-prev" title={S.timeline.prev} aria-label={S.timeline.prev} disabled={props.bar.prevDisabled} onClick={() => props.actions.step(-1)}>
          <Icon name="chevron" />
        </button>
        <button type="button" class="ghost icon-btn tl-next" title={S.timeline.next} aria-label={S.timeline.next} disabled={props.bar.nextDisabled} onClick={() => props.actions.step(1)}>
          <Icon name="chevron" />
        </button>
        <span class="tl-where" title={props.bar.whereTitle ?? undefined}>
          <Show when={props.bar.where}>
            {(w) => (
              <>
                <span class="tl-where-at mono">{w().at}</span>
                <span class="tl-where-text">{w().text}</span>
              </>
            )}
          </Show>
        </span>
        <span class="spacer" />
        <select aria-label={S.timeline.scope} onChange={(e) => props.actions.setScene(e.currentTarget.value === "scene")}>
          <option value="page">{S.timeline.pageScope}</option>
          <option value="scene">{S.timeline.sceneScope}</option>
        </select>
        <input type="number" min="20" max="400" class="tl-tempo" aria-label={S.timeline.tempo} title={S.timeline.tempo} placeholder="BPM" onChange={(e) => props.actions.setTempo(e.currentTarget.valueAsNumber)} />
        <button type="button" class="ghost" title={S.timeline.toScriptTitle} onClick={() => props.actions.toScript()}>
          {S.timeline.toScript}
        </button>
        <button type="button" class="ghost" onClick={() => props.actions.zoom(1 / ZOOM_STEP)}>
          {S.timeline.zoomOut}
        </button>
        <button type="button" class="ghost" onClick={() => props.actions.zoom(ZOOM_STEP)}>
          {S.timeline.zoomIn}
        </button>
        <button type="button" class="ghost" onClick={() => props.actions.fit()}>
          {S.timeline.fit}
        </button>
        <button type="button" class="primary tl-play" title={S.timeline.playTitle} disabled={props.bar.playDisabled} onClick={() => props.actions.play()}>
          <Icon name="play" />
          {S.timeline.play}
        </button>
      </div>
      <div class="tl-top">
        <div class="tl-stage">{props.stage}</div>
        <div class="tl-details">
          {/* 再描画ごとに新しい詳細オブジェクトで再マウントし、非制御の長さ入力欄を最新値へ揃える */}
          <Show when={props.details} keyed>
            {(d) => <TimelineDetailRows d={d} actions={props.actions} />}
          </Show>
        </div>
      </div>
      <div class="tl-lanes-box">
        <p class="tl-empty" hidden={!props.bar.emptyShown}>
          {props.bar.empty}
        </p>
        <div class="tl-scroll" tabindex="0" hidden={props.bar.scrollHidden} ref={(node) => props.actions.scroll(node)} onKeyDown={(e) => props.actions.key(e)}>
          <Show when={props.lanes} keyed>
            {(l) => <TimelineLaneRows lanes={l} on={on} readout={props.readout} actions={props.actions} />}
          </Show>
        </div>
      </div>
    </>
  );
}

/** 時間軸トラック領域（目盛りルーラー・本文レーン・各演出コマンドレーン・再生プレイヘッド）。 */
function TimelineLaneRows(props: { lanes: TimelineLanes; on: Record<string, boolean>; readout: { key: string; text: string } | null; actions: TimelineActions }) {
  const lane = (name: string, children: JSX.Element, textLane = false) => (
    <div class={["tl-lane", { "is-text-lane": textLane }]}>
      <span class="tl-name" title={name}>
        {name}
      </span>
      <div class="tl-track" style={`width:${props.lanes.width}px`}>
        {children}
      </div>
    </div>
  );
  return (
    <div class="tl-lanes" style={`width:${NAME_COL + props.lanes.width + 8}px`}>
      <div class="tl-lane tl-ruler-row">
        <span class="tl-name" />
        <div class="tl-ruler" style={`width:${props.lanes.width}px`}>
          <For each={props.lanes.ticks}>
            {(t) => (
              <span class="tl-tick" style={`left:${t.left}px`}>
                <span class="tl-tick-label">{t.label}</span>
              </span>
            )}
          </For>
        </div>
      </div>
      <Show when={props.lanes.text} keyed>
        {(text) =>
          lane(
            S.flowText,
            <>
              <For each={text.texts}>
                {(t) => (
                  <span class="tl-blk is-text" style={`left:${t.left}px;width:${t.width}px`} title={t.title}>
                    <span class="tl-label">{t.text}</span>
                  </span>
                )}
              </For>
              <For each={text.clicks}>{(c) => <span class="tl-click" style={`left:${c}px`} title={S.flowClick} />}</For>
            </>,
            true,
          )
        }
      </Show>
      <For each={props.lanes.lanes}>{(l) => lane(l.name, <For each={l.blocks}>{(b) => <TimelineBlockEl t={b} on={props.on[b.key] === true} readout={props.readout?.key === b.key ? props.readout.text : null} actions={props.actions} />}</For>)}</For>
      {/* 再生プレイヘッド線（表示切替と座標移動は updatePlayhead が毎フレーム直接 DOM を更新） */}
      <div class="tl-playhead" hidden />
    </div>
  );
}

/** 演出バー1つ分の要素（ドラッグ中の位置・幅は `startDrag` が直接スタイル操作し、`readout` はドラッグ中の秒数表示）。 */
function TimelineBlockEl(props: { t: TimelineBlock; on: boolean; readout: string | null; actions: TimelineActions }) {
  const b = () => props.t.block;
  return (
    <span
      class={["tl-blk", `k-${props.t.kind}`, { "is-wait": b().wait, on: props.on, "is-inline": props.t.inline, "is-editable": props.t.editable }]}
      style={`left:${b().start * props.t.k}px;width:${b().duration * props.t.k}px`}
      title={S.flowBlockTitle(b().label, b().line, S.seconds(b().duration), b().wait ? S.flowWaits : S.flowParallel)}
      data-line={b().line}
      onPointerDown={(e) => props.actions.pointerDown(e, props.t)}
      onDblClick={() => props.actions.goto(b().line)}
    >
      <span class="tl-label">{b().label}</span>
      <Show when={props.t.handle}>
        <span class="tl-handle" title={S.timeline.lengthTitle} />
      </Show>
      <Show when={props.readout !== null}>
        <span class="tl-readout">{props.readout}</span>
      </Show>
    </span>
  );
}

/** 選択中演出バーの詳細設定フォーム。 */
function TimelineDetailRows(props: { d: TimelineDetails; actions: TimelineActions }) {
  const field = (label: string, value: JSX.Element) => (
    <div class="tl-field">
      <span class="tl-field-label">{label}</span>
      {value}
    </div>
  );
  return (
    <>
      <div class="tl-detail-head">
        <b>{props.d.head}</b>
        <button type="button" class="ghost" title={S.timeline.gotoTitle} onClick={() => props.actions.goto(props.d.line)}>
          {S.timeline.line(props.d.line)}
        </button>
      </div>
      <code class="tl-source mono">{props.d.source}</code>
      {field(S.timeline.start, <span class="mono">{props.d.start}</span>)}
      {"input" in props.d.length
        ? field(
            S.timeline.length,
            <input
              type="text"
              class="tl-length mono"
              value={props.d.length.input}
              disabled={props.d.readOnly}
              aria-label={S.timeline.length}
              onKeyDown={(e) => {
                const input = e.currentTarget;
                if (e.key === "Enter" && !e.isComposing) input.blur();
                if (e.key === "Escape") {
                  input.value = "input" in props.d.length ? props.d.length.input : input.value;
                  input.blur();
                }
              }}
              onChange={(e) => props.actions.commitLength(e.currentTarget, props.d)}
            />,
          )
        : field(S.timeline.length, <span class="mono">{props.d.length.text}</span>)}
      {"checked" in props.d.wait ? (
        <label class="tl-check" title={props.d.wait.title}>
          <input type="checkbox" checked={props.d.wait.checked} disabled={props.d.readOnly} onChange={(e) => props.actions.commitWait(props.d.line, e.currentTarget.checked)} />
          {S.timeline.waits}
        </label>
      ) : (
        field(S.timeline.waits, <span>{props.d.wait.text}</span>)
      )}
      <Show when={props.d.note}>{(note) => <p class="tl-note">{note()}</p>}</Show>
    </>
  );
}
