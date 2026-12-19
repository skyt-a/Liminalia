import { forEachDiagnostic } from "@codemirror/lint";
import { EditorSelection, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, gutter, GutterMarker, showPanel, ViewPlugin, type Panel, type ViewUpdate } from "@codemirror/view";
import type { StageMarks } from "../../protocol.ts";
import { computeBands, markAt, type BandModel, type Lane } from "../model/bands.ts";
import { namedArgs, parseCommandLine } from "../model/cues.ts";
import { isText } from "../model/lines.ts";
import { bandPeek, type Peek } from "../model/peek.ts";
import { S } from "../strings.ts";
import { analysisField, ctxOf, sweepField, trackField } from "./context.ts";
import { foldField, lineHidden } from "./cards.tsx";
import { selectedLineSpan } from "./inactive-selection.ts";
import { hidePeek, showPeek } from "./peek.tsx";
import { disposeWidgetDom, widgetDom, widgetRoot } from "./widget-dom.ts";

/**
 * 持続演出（背景・BGM・ループ SE・立ち絵）の継続区間トラックをエディタ左ガターに縦レーンとして描画する（行単位ガターのため折り返し行とも整列する）。
 * エディタ上部にレーン名ヘッダーを、スクロールバー横にファイル全体のミニマップを配置し、レーンやミニマップへのホバーで
 * 継続範囲および背景・立ち絵のサムネイルをホバープレビューに表示する。
 * データ源にはファイル全体のステージトラック（`GET /sweep/stage`）を使い、未到着の間は取得済み範囲の `sweep` から仮描画する。
 */

/** 立ち絵レーンを自動折りたたみする閾値レーン数。 */
const MAX_CAST_LANES = 6;
/**
 * 1レーンあたりのセル幅（`style.css` の `.lim-band-cell` と一致）。レーンの有無や開始・終了端、行の折り返しに関わらず
 * 全行に同一幅のセルを並べることで、同じレーンが常に同じ横座標・幅で縦に揃うようにする。
 */
const LANE_WIDTH = 6;
/** トラック行の左パディング幅（`style.css` の `.lim-bands-row` と一致）。 */
const ROW_PADDING = 4;

export const toggleCastLanes = StateEffect.define<null>();

interface Bands {
  model: BandModel;
  unreached: Set<number>;
  expanded: boolean;
  /**
   * ガター領域に事前確保するレーン列数。ファイルを開いた時点でコマンド行から初期列数を見積もり、トラック到着時に不足していれば拡張するが、
   * キー入力中に列数が減っても縮小しない（行番号や本文の横位置がガタつくのを防ぐため）。立ち絵レーンの折りたたみ切替時のみ再計算する。
   */
  reserve: number;
}

export const bandsField = StateField.define<Bands>({
  create: (state) => build(state, false, guessLanes(state, false)),
  update(value, tr) {
    const toggled = tr.effects.some((e) => e.is(toggleCastLanes));
    const expanded = toggled ? !value.expanded : value.expanded;
    // 同一行内の本文テキスト変更のみなら演出区間や到達状態は変化しない（保存後に新しいトラックが到着した際は通常どおり更新する）
    const beforeTrack = tr.startState.field(trackField, false);
    const afterTrack = tr.state.field(trackField, false);
    const beforeSweep = tr.startState.field(sweepField, false);
    const afterSweep = tr.state.field(sweepField, false);
    const sameSweep = beforeSweep === afterSweep || (!!beforeSweep && !!afterSweep && beforeSweep.sweep === afterSweep.sweep && beforeSweep.byLine === afterSweep.byLine && beforeSweep.afterByLine === afterSweep.afterByLine && beforeSweep.window.from === afterSweep.window.from && beforeSweep.window.to === afterSweep.window.to);
    // ファイル全体の track が到着済みなら sweep は参照しないため、sweep 更新だけでレーン全体を再構築しない
    const sweepRelevant = !afterTrack && !sameSweep;
    if (!toggled && tr.docChanged && tr.startState.field(analysisField).groups === tr.state.field(analysisField).groups && beforeTrack === afterTrack && !sweepRelevant) return value;
    if (tr.docChanged || beforeTrack !== afterTrack || sweepRelevant || toggled)
      return build(tr.state, expanded, toggled ? guessLanes(tr.state, expanded) : value.reserve);
    return value;
  },
});

/** トラック未到着時の初期レーン列数をコマンド構文から見積もる（本文があれば背景、`@bgm` があれば BGM、ループ `@se` のチャンネル、`@chara` の登場人物数）。 */
function guessLanes(state: EditorState, expanded: boolean): number {
  const { lines, table } = state.field(analysisField);
  const specs = ctxOf(state).specs;
  let bg = false;
  let bgm = false;
  const channels = new Set<string>();
  const cast = new Set<string>();
  table.forEach((info, i) => {
    if (isText(info)) bg = true;
    if (info.kind !== "command") return;
    if (info.name === "bgm") bgm = true;
    if (info.name !== "se" && info.name !== "chara") return;
    const cmd = parseCommandLine(lines[i]!);
    if (!cmd) return;
    const args = namedArgs(cmd, specs.get(cmd.name));
    const arg = (name: string): string | null => {
      const v = args.get(name) as { kind: string; value?: unknown } | undefined;
      return v && v.kind !== "expr" && v.value !== undefined ? String(v.value) : null;
    };
    if (info.name === "se" && arg("loop") === "true") channels.add(arg("channel") ?? "0");
    if (info.name === "chara" && arg("who") !== null) cast.add(arg("who")!);
  });
  return Number(bg) + Number(bgm) + channels.size + (expanded ? cast.size : Math.min(cast.size, MAX_CAST_LANES));
}

function build(state: EditorState, expanded: boolean, reserve: number): Bands {
  const track = state.field(trackField, false);
  const info = state.field(sweepField, false);
  const { lines, table } = state.field(analysisField);
  const specs = ctxOf(state).specs;
  let model: BandModel;
  if (track) model = computeBands({ lines, table, states: track.byLine, specs });
  else if (info) model = computeBands({ lines, table, states: new Map([...info.byLine].map(([l, s]) => [l, s.save.stage])), specs, window: info.window });
  else model = { lanes: [], unreached: [] };
  const bands = { model, unreached: new Set(model.unreached), expanded, reserve };
  return { ...bands, reserve: Math.max(reserve, shownLanes(bands).lanes.length) };
}

/** 現在表示するレーン一覧（立ち絵が上限を超える場合は折りたたみ）と折りたたまれた件数を返す。 */
export function shownLanes(b: Bands): { lanes: Lane[]; hidden: number } {
  const cast = b.model.lanes.filter((l) => l.kind === "ch");
  if (b.expanded || cast.length <= MAX_CAST_LANES) return { lanes: b.model.lanes, hidden: 0 };
  const keep = new Set(cast.slice(0, MAX_CAST_LANES));
  return { lanes: b.model.lanes.filter((l) => l.kind !== "ch" || keep.has(l)), hidden: cast.length - MAX_CAST_LANES };
}

export function laneTitle(lane: Lane): string {
  if (lane.kind === "ch") return lane.key;
  if (lane.kind === "se") return S.seLane(lane.key);
  return S.lanes[lane.kind];
}

/** 1セル（1レーン×1行）分の描画情報（該当レーンが空の行では `null`）。`cls` は CSS クラス、`text` はアクセシビリティ用の範囲説明。 */
type BandCell = { cls: string; text: string; label: string | null; from: number } | null;

class BandMarker extends GutterMarker {
  constructor(
    readonly key: string,
    readonly cells: BandCell[],
    readonly hatch: boolean,
    /** ガター幅固定用の不可視スペーサーマーカーか（CodeMirror はパネル破棄時にスペーサーの `destroy` を呼ばないため、生成直後にリアクティブスコープを破棄する）。 */
    readonly spacer = false,
  ) {
    super();
  }
  override eq(other: BandMarker): boolean {
    return other.key === this.key;
  }
  override toDOM(): Node {
    // 表示行ごとに大量生成されるため（数千行規模のシナリオでスクロールのたびに評価）、生成後に中身が変わる場合は eq=false で再生成する前提とし、
    // 内部で Signal を購読せずプリミティブ値を先に展開して軽量な静的 DOM として組み立てる
    const hatch = this.hatch;
    const title = hatch ? S.bandUnreached : undefined;
    const list = this.cells;
    const dom = widgetDom(() => {
      // レーンの有無によって他レーンの横位置がずれないよう、全行で固定幅のセル枠を並べてその内部にバーを描画する
      const cells = list.map((c, i) => {
        const inner = c ? band(c, i) : null;
        return <span class="lim-band-cell">{inner}</span>;
      });
      return (
        <div class={{ "lim-bands-row": true, "lim-band-hatch": hatch }} title={title}>
          {cells}
        </div>
      );
    });
    if (this.spacer) disposeWidgetDom(dom);
    return dom;
  }
  override destroy(dom: Node): void {
    disposeWidgetDom(dom);
  }
}

/** 単一レーンセルのバー要素を生成する（`BandMarker.toDOM` の `widgetDom` 内で使用）。 */
function band(c: NonNullable<BandCell>, lane: number) {
  const cls = c.cls;
  const text = c.text;
  const from = c.from > 0 ? String(c.from) : undefined;
  const label = c.label;
  const index = String(lane);
  return (
    <span class={cls} data-lane={index} aria-label={text} data-from={from}>
      {label ? <span class="lim-band-label">{label}</span> : null}
    </span>
  );
}

function markerFor(state: EditorState, line: number): BandMarker | null {
  const b = state.field(bandsField);
  const { lanes } = shownLanes(b);
  if (lanes.length === 0) return null;
  const total = state.doc.lines;
  const hatch = b.unreached.has(line);
  let key = hatch ? "h" : "";
  const cells = lanes.map((lane): BandCell => {
    const m = hatch ? null : markAt(lane, line);
    if (!m) {
      key += "|";
      return null;
    }
    const s = m.segment;
    const cls = [
      "lim-band",
      `lim-band-${lane.kind}`,
      m.start ? "is-start" : "",
      m.end ? "is-end" : "",
      m.start && s.openStart ? "open-start" : "",
      m.end && s.openEnd ? "open-end" : "",
      m.end && s.fadeOut ? "fade-out" : "",
      m.tick !== null ? "has-tick" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const to = s.openEnd && s.to >= total ? S.bandToEnd : S.lineCount(s.to);
    const title = S.bandTitle(laneTitle(lane), s.label, s.from, to) + (s.fadeOut ? S.bandFade : "") + (s.openStart ? S.bandFromBefore : "");
    // 区間の開始行が折りたたみで隠れている場合は、その区間内で最初に見える行にラベルを表示する
    const label = m.start || (line - 1 >= s.from && lineHidden(state, line - 1) && !visibleBefore(state, s.from, line)) ? s.label : null;
    key += `${cls}:${label ?? ""}:${s.from}:${s.to}|`;
    return { cls, text: title, label, from: s.from };
  });
  return new BandMarker(key, cells, hatch);
}

/** `from` 行から `line` 行の手前までに非折りたたみの表示行が存在するか判定する（なければ `line` がその区間の最初の表示行）。 */
function visibleBefore(state: EditorState, from: number, line: number): boolean {
  for (let l = from; l < line; l++) if (!lineHidden(state, l) && state.doc.line(l).length > 0) return true;
  return false;
}

function gotoLine(view: EditorView, line: number) {
  const pos = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines)).from;
  view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  view.focus();
}

function bandSpacer(n: number): BandMarker {
  return new BandMarker(`spacer${n}`, Array.from({ length: n }, () => null), false, true);
}

const bandGutter = gutter({
  class: "lim-bands",
  lineMarker: (view, line) => markerFor(view.state, view.state.doc.lineAt(line.from).number),
  lineMarkerChange: (u) => u.startState.field(bandsField) !== u.state.field(bandsField) || u.startState.field(foldField) !== u.state.field(foldField) || (u.selectionSet && u.state.field(foldField)),
  // ガター幅は事前確保した reserve 列数のみで決定し、スクロール位置やトラック到着前後で変動させない
  initialSpacer: (view) => bandSpacer(view.state.field(bandsField).reserve),
  updateSpacer: (_spacer, u) => bandSpacer(u.state.field(bandsField).reserve),
  domEventHandlers: {
    mousedown(view, _line, event) {
      const from = (event.target as HTMLElement).closest<HTMLElement>("[data-from]")?.dataset.from;
      if (!from) return false;
      hidePeek();
      gotoLine(view, Number(from));
      return true;
    },
    mousemove(view, line, event) {
      const e = event as MouseEvent;
      const band = (e.target as HTMLElement).closest<HTMLElement>(".lim-band[data-lane]");
      const peek = band ? peekAt(view.state, Number(band.dataset.lane), view.state.doc.lineAt(line.from).number) : null;
      if (peek) showPeek(view, peek, e.clientX, e.clientY);
      else hidePeek();
      return false;
    },
    mouseleave() {
      hidePeek();
      return false;
    },
  },
});

/** 行番号ごとの持続ステージ状態マップを返す（ファイル全体の `track` があれば優先し、未到着なら現在位置 `sweep` から補う）。 */
function bandStates(state: EditorState): ReadonlyMap<number, StageMarks> {
  const track = state.field(trackField, false);
  if (track) return track.byLine;
  const info = state.field(sweepField, false);
  return info ? new Map([...info.byLine].map(([l, s]) => [l, s.save.stage])) : new Map();
}

/** 表示中レーンの `index` 列目・`line` 行目に対応するホバープレビュー情報を返す。 */
function peekAt(state: EditorState, index: number, line: number): Peek | null {
  const lane = shownLanes(state.field(bandsField)).lanes[index];
  return lane ? bandPeek(lane, line, bandStates(state), ctxOf(state).cast, state.doc.lines) : null;
}

/** エディタ上部に固定表示するレーン名ヘッダーパネルを生成する。 */
function lanePanel(view: EditorView): Panel {
  const dom = widgetDom(() => <div class="lim-lane-head" />);
  let last = "";
  /** 現在のヘッダー DOM のリアクティブ破棄関数（再構築のたびに前回分をクリーンアップする）。 */
  let disposeHead: (() => void) | null = null;
  // CodeMirror の requestMeasure.write 内で呼ばれる。Solid の effect 後半から実行される場合もあるため Signal や flush は使わず、
  // 見出し構成が変化したときのみ前回ルートを破棄して静的 DOM を作り直す
  const render = () => {
    const b = view.state.field(bandsField);
    const { lanes, hidden } = shownLanes(b);
    // 各レーン見出しの横位置を、ガター内の実セル（全行共通の横座標）と正確に揃える
    const cellEl = view.dom.querySelector<HTMLElement>(".lim-bands .lim-band-cell");
    const gutterEl = view.dom.querySelector<HTMLElement>(".lim-bands");
    const base = view.dom.getBoundingClientRect().left;
    const left = cellEl ? cellEl.getBoundingClientRect().left - base : gutterEl ? gutterEl.getBoundingClientRect().left - base + ROW_PADDING : 0;
    const key = `${left}:${lanes.map((l) => l.id).join(",")}:${hidden}:${b.expanded}`;
    if (key === last) return;
    last = key;
    disposeHead?.();
    const castCount = b.model.lanes.filter((l) => l.kind === "ch").length;
    const more = hidden > 0 || (b.expanded && castCount > MAX_CAST_LANES) ? (hidden > 0 ? S.bandMore(hidden) : S.bandLess) : null;
    const nodes = widgetRoot((dispose) => {
      disposeHead = dispose;
      return laneHead(lanes, left, more, () => view.dispatch({ effects: toggleCastLanes.of(null) }));
    });
    dom.replaceChildren(...nodes);
    dom.hidden = lanes.length === 0;
  };
  return {
    dom,
    top: true,
    mount: () => view.requestMeasure({ read: () => null, write: render }),
    update: (u: ViewUpdate) => {
      if (u.geometryChanged || u.startState.field(bandsField) !== u.state.field(bandsField)) view.requestMeasure({ read: () => null, write: render });
    },
    destroy: () => {
      disposeHead?.();
      disposeWidgetDom(dom);
    },
  };
}

/** レーン見出しの内部ノード配列（各レーン名と立ち絵レーンの展開・折りたたみボタン）を生成する。 */
function laneHead(lanes: Lane[], left: number, more: string | null, toggle: () => void): Node[] {
  const nodes: Node[] = lanes.map((lane, i) => {
    const cls = `lim-lane-name lim-lane-${lane.kind}`;
    const x = `${left + i * LANE_WIDTH}px`;
    const title = laneTitle(lane);
    return (
      <span class={cls} style={{ left: x }} title={title}>
        {title}
      </span>
    ) as Node;
  });
  if (more !== null) {
    const x = `${left + lanes.length * LANE_WIDTH + 2}px`;
    const down = (e: MouseEvent) => {
      e.preventDefault();
      toggle();
    };
    nodes.push(
      (
        <button type="button" class="lim-lane-more" style={{ left: x }} onMouseDown={down}>
          {more}
        </button>
      ) as Node,
    );
  }
  return nodes;
}

/** スクロールバー横に表示するファイル全体のミニマップ（演出レーン・診断エラー位置・現在の表示範囲を描画し、クリックで該当位置へジャンプ）。 */
const minimap = ViewPlugin.fromClass(
  class {
    canvas: HTMLCanvasElement;
    frame = 0;
    constructor(readonly view: EditorView) {
      const go = (e: MouseEvent) => {
        const r = this.canvas.getBoundingClientRect();
        const line = Math.round(((e.clientY - r.top) / r.height) * view.state.doc.lines) + 1;
        const pos = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines)).from;
        view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
      };
      const down = (e: MouseEvent) => {
        e.preventDefault();
        go(e);
        const move = (ev: MouseEvent) => go(ev);
        const up = () => {
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      };
      // ミニマップ上のホバーでも該当行・該当レーンのホバープレビューを表示する
      const hover = (e: MouseEvent) => {
        const r = this.canvas.getBoundingClientRect();
        const lanes = shownLanes(view.state.field(bandsField)).lanes;
        const lw = Math.max(2, (r.width - 4) / Math.max(lanes.length, 1));
        const index = Math.floor((e.clientX - r.left - 2) / lw);
        const line = Math.min(Math.max(Math.floor(((e.clientY - r.top) / r.height) * view.state.doc.lines) + 1, 1), view.state.doc.lines);
        const peek = index >= 0 && index < lanes.length ? peekAt(view.state, index, line) : null;
        if (peek) showPeek(view, peek, e.clientX, e.clientY);
        else hidePeek();
      };
      this.canvas = widgetDom<HTMLCanvasElement>(() => <canvas class="lim-minimap" onMouseDown={down} onMouseMove={hover} onMouseLeave={() => hidePeek()} />);
      this.staticLayer = this.canvas.cloneNode(false) as HTMLCanvasElement;
      view.dom.append(this.canvas);
      view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
      this.schedule();
    }
    staticLayer: HTMLCanvasElement;
    staticKey = "";
    colors: { cue: string; cueWash: string } = { cue: "#888", cueWash: "#888" };
    onScroll = () => this.schedule();
    update(u: ViewUpdate) {
      if (u.docChanged || u.geometryChanged || u.viewportChanged || u.selectionSet || u.startState.field(bandsField) !== u.state.field(bandsField) || u.transactions.some((t) => t.effects.length > 0)) {
        if (u.docChanged || u.startState.field(bandsField) !== u.state.field(bandsField) || u.transactions.some((t) => t.effects.length > 0)) this.staticKey = "";
        this.schedule();
      }
    }
    schedule() {
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.draw();
      });
    }
    draw() {
      const { view, canvas, staticLayer } = this;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        this.staticKey = "";
      }
      const total = view.state.doc.lines;
      const y = (line: number) => ((line - 1) / total) * h;
      const b = view.state.field(bandsField);
      const theme = document.documentElement.dataset.theme ?? "";
      const key = `${w}x${h}@${dpr}:${total}:${theme}:${b.expanded ? 1 : 0}:${b.model.lanes.length}:${b.unreached.size}`;
      if (this.staticKey !== key) {
        this.staticKey = key;
        staticLayer.width = w * dpr;
        staticLayer.height = h * dpr;
        const sg = staticLayer.getContext("2d")!;
        sg.setTransform(dpr, 0, 0, dpr, 0, 0);
        sg.clearRect(0, 0, w, h);
        const style = getComputedStyle(view.dom);
        const color = (name: string) => style.getPropertyValue(name).trim() || "#888";
        this.colors = { cue: color("--cue"), cueWash: color("--cue-wash") };
        const lanes = shownLanes(b).lanes;
        const lw = Math.max(2, (w - 4) / Math.max(lanes.length, 1));
        lanes.forEach((lane, i) => {
          sg.fillStyle = color(`--band-${lane.kind}-edge`);
          for (const s of lane.segments) sg.fillRect(2 + i * lw, y(s.from), Math.max(1, lw - 1), Math.max(1, y(s.to + 1) - y(s.from)));
        });
        sg.fillStyle = color("--rule");
        for (const l of b.unreached) sg.fillRect(0, y(l), w, Math.max(1, h / total));
        sg.fillStyle = color("--mark");
        forEachDiagnostic(view.state, (d) => {
          if (d.severity !== "error") return;
          sg.fillRect(0, y(view.state.doc.lineAt(d.from).number), 3, 2);
        });
      }
      const g = canvas.getContext("2d")!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.drawImage(staticLayer, 0, 0, w, h);
      // 現在ビューポートに表示されている行範囲の枠を描画する
      const topH = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
      const top = view.lineBlockAtHeight(Math.max(0, topH));
      const bottom = view.lineBlockAtHeight(Math.max(0, topH + view.scrollDOM.clientHeight));
      const l1 = view.state.doc.lineAt(top.from).number;
      const l2 = view.state.doc.lineAt(bottom.to).number;
      g.fillStyle = this.colors.cueWash;
      g.globalAlpha = 0.45;
      g.fillRect(0, y(l1), w, Math.max(4, y(l2 + 1) - y(l1)));
      g.globalAlpha = 1;
      g.strokeStyle = this.colors.cue;
      g.strokeRect(0.5, y(l1) + 0.5, w - 1, Math.max(4, y(l2 + 1) - y(l1)) - 1);
      const sel = view.state.selection.main;
      const span = selectedLineSpan(view.state.doc, sel);
      if (span && span.to > span.from) {
        g.fillStyle = this.colors.cue;
        g.globalAlpha = 0.28;
        g.fillRect(0, y(span.from), w, Math.max(3, y(span.to + 1) - y(span.from)));
        g.globalAlpha = 1;
      }
      const cursor = view.state.doc.lineAt(sel.head).number;
      g.fillStyle = this.colors.cue;
      g.fillRect(0, y(cursor), w, 2);
    }
    destroy() {
      cancelAnimationFrame(this.frame);
      this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
      disposeWidgetDom(this.canvas);
      this.canvas.remove();
    }
  },
);

export function bandExtensions(): Extension {
  return [bandsField, bandGutter, showPanel.of(lanePanel), minimap];
}

export { gotoLine };
