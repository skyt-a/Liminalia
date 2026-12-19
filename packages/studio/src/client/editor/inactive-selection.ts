import { RangeSet, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension, type SelectionRange, type Text } from "@codemirror/state";
import { Decoration, EditorView, gutterLineClass, GutterMarker, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";

/**
 * エディタから右側の AI 入力欄などへフォーカスが移った際も、エディタ上の選択範囲が視覚的に消えないよう維持する拡張。
 *
 * エディタ本体は折り返し行末の余白まで塗らないようブラウザ標準の `::selection` を使用している（`style.css`）ため、
 * フォーカスを失うとブラウザの選択ハイライトが消えて1行分の `.cm-activeLine` しか残らなくなる。
 * 非フォーカス中のみ選択行・選択文字に同色調のデコレーションを重ね、行番号ガターも選択範囲全体を強調する。
 */

const selectedLineDeco = Decoration.line({ class: "cm-selected-line" });
const inactiveSelectionDeco = Decoration.mark({ class: "cm-inactive-selection" });

class SelectedGutterMarker extends GutterMarker {
  override elementClass = "cm-selected-line-gutter";
}

const selectedGutterMarker = new SelectedGutterMarker();

/** 選択範囲がまたがる行範囲（1始まり・両端を含む）を返す。選択終端が次行の行頭にある場合はその行を除外し、空選択なら `null` を返す。 */
export function selectedLineSpan(doc: Text, range: Pick<SelectionRange, "from" | "to" | "empty">): { from: number; to: number } | null {
  if (range.empty) return null;
  const from = doc.lineAt(range.from).number;
  const end = doc.lineAt(range.to);
  const to = range.to === end.from && end.number > from ? end.number - 1 : end.number;
  return { from, to };
}

/** 非フォーカス時の選択範囲デコレーション（選択行背景＋選択文字背景）を構築する（`visible` 指定時は表示範囲内のみに限定）。 */
export function buildInactiveSelection(state: EditorState, hasFocus: boolean, visible?: readonly { from: number; to: number }[]): DecorationSet {
  if (hasFocus) return Decoration.none;
  const active = state.selection.ranges.filter((r) => !r.empty);
  if (active.length === 0) return Decoration.none;
  const doc = state.doc;
  const ranges: ReturnType<Decoration["range"]>[] = [];
  const seenLines = new Set<number>();
  const vis = visible && visible.length > 0 ? visible : [{ from: 0, to: doc.length }];
  for (const r of active) {
    const span = selectedLineSpan(doc, r);
    if (!span) continue;
    for (const v of vis) {
      if (r.to <= v.from || r.from >= v.to) continue;
      const fromLine = Math.max(span.from, doc.lineAt(v.from).number);
      const toLine = Math.min(span.to, doc.lineAt(v.to).number);
      for (let l = fromLine; l <= toLine; l++) {
        if (seenLines.has(l)) continue;
        seenLines.add(l);
        ranges.push(selectedLineDeco.range(doc.line(l).from));
      }
      const a = Math.max(r.from, v.from);
      const b = Math.min(r.to, v.to);
      if (b > a) ranges.push(inactiveSelectionDeco.range(a, b));
    }
  }
  return Decoration.set(ranges, true);
}

/** 選択範囲に含まれるすべての行番号を強調表示するガターマーカーセットを構築する。 */
export function buildSelectedGutter(state: EditorState): RangeSet<GutterMarker> {
  const active = state.selection.ranges.filter((r) => !r.empty);
  if (active.length === 0) return RangeSet.empty;
  const doc = state.doc;
  const lines = new Set<number>();
  for (const r of active) {
    const span = selectedLineSpan(doc, r);
    if (!span) continue;
    for (let l = span.from; l <= span.to; l++) lines.add(l);
  }
  const sorted = [...lines].sort((a, b) => a - b);
  const builder = new RangeSetBuilder<GutterMarker>();
  for (const l of sorted) builder.add(doc.line(l).from, doc.line(l).from, selectedGutterMarker);
  return builder.finish();
}

const inactiveSelectionPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildInactiveSelection(view.state, view.hasFocus, view.visibleRanges);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.focusChanged || u.viewportChanged) {
        this.decorations = buildInactiveSelection(u.state, u.view.hasFocus, u.view.visibleRanges);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

/** 1始まり・両端を含む行番号範囲。 */
export interface LineSpan {
  from: number;
  to: number;
}

/**
 * AI 入力欄にピン留めされた参照行範囲（実線タグ）のハイライトを更新する `StateEffect`。
 * エディタ上で別の箇所を選択し直しても、ピン留めされた範囲を選択色と同系のデコレーションで維持する。
 */
export const setPinnedLines = StateEffect.define<readonly LineSpan[]>();

/** ピン留め行範囲を現在のドキュメント行数内にクランプする（範囲外の指定は除外）。 */
export function clampPinnedLines(doc: Text, spans: readonly LineSpan[]): LineSpan[] {
  const out: LineSpan[] = [];
  for (const s of spans) {
    const from = Math.max(1, Math.min(s.from, s.to));
    const to = Math.min(doc.lines, Math.max(s.from, s.to));
    if (from <= to) out.push({ from, to });
  }
  return out;
}

const pinnedLinesField = StateField.define<readonly LineSpan[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPinnedLines)) return clampPinnedLines(tr.state.doc, e.value);
    return tr.docChanged ? clampPinnedLines(tr.state.doc, value) : value;
  },
});

/** ピン留めされているすべての行番号の `Set` を返す。 */
function pinnedLineNumbers(state: EditorState): Set<number> {
  const lines = new Set<number>();
  for (const s of state.field(pinnedLinesField, false) ?? []) for (let l = s.from; l <= s.to; l++) lines.add(l);
  return lines;
}

const pinnedLineDecos = EditorView.decorations.compute([pinnedLinesField], (state) => {
  const lines = [...pinnedLineNumbers(state)].sort((a, b) => a - b);
  if (lines.length === 0) return Decoration.none;
  return Decoration.set(lines.map((l) => selectedLineDeco.range(state.doc.line(l).from)));
});

/** 現在の選択範囲とピン留め参照行の双方を統合した行番号強調ガターマーカーを構築する。 */
function buildGutter(state: EditorState): RangeSet<GutterMarker> {
  const pinned = pinnedLineNumbers(state);
  if (pinned.size === 0) return buildSelectedGutter(state);
  const doc = state.doc;
  for (const r of state.selection.ranges) {
    const span = selectedLineSpan(doc, r);
    if (span) for (let l = span.from; l <= span.to; l++) pinned.add(l);
  }
  const builder = new RangeSetBuilder<GutterMarker>();
  for (const l of [...pinned].sort((a, b) => a - b)) builder.add(doc.line(l).from, doc.line(l).from, selectedGutterMarker);
  return builder.finish();
}

const selectedLineGutter = gutterLineClass.compute(["selection", pinnedLinesField], (state) => buildGutter(state));

export function inactiveSelectionExtensions(): Extension {
  return [pinnedLinesField, pinnedLineDecos, inactiveSelectionPlugin, selectedLineGutter];
}
