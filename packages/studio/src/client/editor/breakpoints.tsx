import { RangeSet, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, gutter, GutterMarker } from "@codemirror/view";
import { disposeWidgetDom, widgetDom } from "./widget-dom.ts";

/**
 * ブレークポイント（行番号左ガターのクリックでトグルする停止マーカー）。プレビューでの自動進行中に該当行のコマンド実行直前で一時停止させる。
 * マーカーを行頭オフセットに保持するため、上方で行が追加・削除されても同じ行に追従する。
 */

const toggleBreakpoint = StateEffect.define<number>();
/** ファイル内のブレークポイント行リストを一括置換する `StateEffect`。 */
export const setBreakpoints = StateEffect.define<readonly number[]>();

class BreakpointMarker extends GutterMarker {
  override toDOM(): Node {
    return widgetDom(() => <span class="cm-breakpoint" />);
  }
  override destroy(dom: Node): void {
    disposeWidgetDom(dom);
  }
}
const marker = new BreakpointMarker();

const breakpointField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(toggleBreakpoint)) {
        let has = false;
        next.between(e.value, e.value, (from) => {
          if (from === e.value) has = true;
        });
        next = has ? next.update({ filter: (from) => from !== e.value }) : next.update({ add: [marker.range(e.value)] });
      } else if (e.is(setBreakpoints)) {
        const doc = tr.state.doc;
        const lines = [...new Set(e.value)].filter((l) => l >= 1 && l <= doc.lines).sort((a, b) => a - b);
        next = RangeSet.of(lines.map((l) => marker.range(doc.line(l).from)));
      }
    }
    return next;
  },
});

/** 現在設定されているブレークポイント行番号の重複なし昇順リストを返す。 */
export function breakpointLines(state: EditorState): number[] {
  const out = new Set<number>();
  for (let it = state.field(breakpointField).iter(); it.value; it.next()) out.add(state.doc.lineAt(it.from).number);
  return [...out].sort((a, b) => a - b);
}

/** 指定行のブレークポイントをトグルする（行コンテキストメニュー等から使用）。 */
export function toggleBreakpointAt(view: EditorView, line: number): void {
  view.dispatch({ effects: toggleBreakpoint.of(view.state.doc.line(line).from) });
}

/** ブレークポイントガター拡張と、トグルおよび行移動時の `onChange` コールバックを構成する。 */
export function breakpointExtensions(title: string, onChange: (lines: number[]) => void): Extension {
  return [
    breakpointField,
    gutter({
      class: "cm-breakpoint-gutter",
      markers: (view) => view.state.field(breakpointField),
      domEventHandlers: {
        mousedown(view, line) {
          view.dispatch({ effects: toggleBreakpoint.of(line.from) });
          return true;
        },
      },
    }),
    EditorView.domEventHandlers({
      mouseover(e) {
        const el = e.target as HTMLElement | null;
        if (el?.closest?.(".cm-breakpoint-gutter")) el.closest<HTMLElement>(".cm-breakpoint-gutter")!.title = title;
      },
    }),
    EditorView.updateListener.of((u) => {
      if (u.state.field(breakpointField) !== u.startState.field(breakpointField)) onChange(breakpointLines(u.state));
    }),
  ];
}
