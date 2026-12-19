import { EditorSelection, RangeSetBuilder, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { directionMemoAt, directionMemoBody, isDirectionMemoLine, parseDirectionMemos, type DirectionMemoBlock } from "../../direction-memos.ts";
import { isMac, S } from "../strings.ts";
import { Icon } from "../ui/icon.tsx";
import { analysisField } from "./context.ts";
import { disposeWidgetDom, widgetDom } from "./widget-dom.ts";

/**
 * シナリオ内の演出メモ（`// @memo …` / `// @dir …`）行のハイライト装飾と、その場からコマンド案へ展開する行末ウィジェットボタン。
 */

export type MemoExpandState = "idle" | "busy" | "shown";

const memoLineDeco = Decoration.line({ class: "cm-direction-memo-line" });

class MemoExpandWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly to: number,
    readonly onExpand: (range: { from: number; to: number }) => void,
    readonly getState?: (range: { from: number; to: number }) => MemoExpandState,
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof MemoExpandWidget && other.from === this.from && other.to === this.to;
  }

  override toDOM(): HTMLElement {
    const from = this.from;
    const to = this.to;
    const run = this.onExpand;
    const getState = this.getState;
    const shortcut = isMac ? S.agents.inline.memoExpandKeys : "Ctrl+Alt+Enter";
    const title = `${S.agents.inline.memoExpandTitle} (${shortcut})`;
    const state = (): MemoExpandState => (getState ? getState({ from, to }) : "idle");
    const label = () => (state() === "busy" ? S.agents.inline.memoExpandBusy : S.agents.inline.memoExpand);
    return widgetDom(() => (
      <button
        type="button"
        class="cm-direction-memo-chip"
        style={{ display: state() === "shown" ? "none" : undefined }}
        disabled={state() !== "idle"}
        title={title}
        aria-label={label()}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (state() !== "idle") return;
          run({ from, to });
        }}
      >
        <Icon name="spark" />
        <span>{label()}</span>
      </button>
    ));
  }

  override ignoreEvent(): boolean {
    return true;
  }

  override destroy(dom: HTMLElement): void {
    disposeWidgetDom(dom);
  }
}

function buildMemoDecorations(
  state: EditorState,
  onExpand?: (range: { from: number; to: number }) => void,
  getState?: (range: { from: number; to: number }) => MemoExpandState,
): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = state.doc;
  const text = doc.toString();
  if (!/@(?:memo|dir)/i.test(text)) return Decoration.none;
  const byEnd = new Map<number, DirectionMemoBlock>();
  if (onExpand) {
    for (const block of parseDirectionMemos(text)) byEnd.set(block.to, block);
  }
  for (let l = 1; l <= doc.lines; l++) {
    const line = doc.line(l);
    if (isDirectionMemoLine(line.text)) {
      builder.add(line.from, line.from, memoLineDeco);
    }
    const block = byEnd.get(l);
    if (block && onExpand) {
      builder.add(
        line.to,
        line.to,
        Decoration.widget({
          widget: new MemoExpandWidget(block.from, block.to, onExpand, getState),
          side: 1,
        }),
      );
    }
  }
  return builder.finish();
}

export function memoExtensions(
  onExpand?: (range: { from: number; to: number }) => void,
  getState?: (range: { from: number; to: number }) => MemoExpandState,
): Extension {
  const field = StateField.define<DecorationSet>({
    create: (state) => buildMemoDecorations(state, onExpand, getState),
    update(decos, tr) {
      if (!tr.docChanged) return decos;
      // 一行の本文だけを直した場合はメモの行番号もブロック境界も変わらない。
      const before = tr.startState.field(analysisField, false);
      if (before && before.groups === tr.state.field(analysisField, false)?.groups) return decos.map(tr.changes);
      return buildMemoDecorations(tr.state, onExpand, getState);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return [field];
}

/** 指定行（省略時はカーソル行）に `// @memo ` を挿入し、入力位置へカーソルを移動する。 */
export function insertDirectionMemoAt(view: EditorView, targetLine?: number): boolean {
  if (view.state.readOnly) return false;
  const doc = view.state.doc;
  const lineNum = Math.min(Math.max(1, targetLine ?? doc.lineAt(view.state.selection.main.head).number), doc.lines);
  const line = doc.line(lineNum);
  const prefix = "// @memo ";
  if (isDirectionMemoLine(line.text)) {
    const body = directionMemoBody(line.text);
    if (!body) {
      view.dispatch({
        selection: EditorSelection.cursor(line.to),
        effects: EditorView.scrollIntoView(line.to, { y: "nearest" }),
      });
      view.focus();
      return true;
    }
    const indent = /^[ \t]*/.exec(line.text)?.[0] ?? "";
    const insert = `\n${indent}${prefix}`;
    const cursor = line.to + insert.length;
    view.dispatch({
      changes: { from: line.to, to: line.to, insert },
      selection: EditorSelection.cursor(cursor),
      effects: EditorView.scrollIntoView(cursor, { y: "nearest" }),
      userEvent: "input.type",
    });
    view.focus();
    return true;
  }
  if (line.text.trim() === "") {
    const cursor = line.from + prefix.length;
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: prefix },
      selection: EditorSelection.cursor(cursor),
      effects: EditorView.scrollIntoView(cursor, { y: "nearest" }),
      userEvent: "input.type",
    });
    view.focus();
    return true;
  }
  const indent = /^[ \t]*/.exec(line.text)?.[0] ?? "";
  const insert = `${indent}${prefix}\n`;
  const cursor = line.from + indent.length + prefix.length;
  view.dispatch({
    changes: { from: line.from, to: line.from, insert },
    selection: EditorSelection.cursor(cursor),
    effects: EditorView.scrollIntoView(cursor, { y: "nearest" }),
    userEvent: "input.type",
  });
  view.focus();
  return true;
}

/** カーソルが `// @memo` / `// @dir` ブロック上にあれば、そのブロック全体のコマンド展開を起動する。 */
export function expandDirectionMemoAtCursor(view: EditorView, onExpand?: (range: { from: number; to: number }) => void): boolean {
  if (!onExpand) return false;
  const lineNum = view.state.doc.lineAt(view.state.selection.main.head).number;
  const block = directionMemoAt(view.state.doc.toString(), lineNum);
  if (!block) return false;
  onExpand({ from: block.from, to: block.to });
  return true;
}
