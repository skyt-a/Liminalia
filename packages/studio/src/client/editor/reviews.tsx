import { RangeSet, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { gutter, GutterMarker } from "@codemirror/view";
import { disposeWidgetDom, widgetDom } from "./widget-dom.ts";

/**
 * レビューコメントのガターマーカー（行番号左側の列）。コメントが付いた行に吹き出しアイコンを表示し、クリックで該当スレッドを開く。
 * マーカーを行頭位置に保持するため編集中も該当行に追従する（行テキストとの再照合はファイルオープン時および保存時に行う）。
 */

export interface ReviewMark {
  line: number;
  /** 複数行範囲コメントの終了行番号（単一行コメントの場合は省略または `line` と同値。2行目以降には縦線マーカーを表示）。 */
  to?: number;
  /** その行に紐づくスレッド ID 一覧。 */
  ids: string[];
  /** 未解決スレッド件数（`0` なら全件解決済み）。 */
  open: number;
}

/** ファイル内のレビューコメントマーカーを一括更新する `StateEffect`。 */
export const setReviewMarks = StateEffect.define<readonly ReviewMark[]>();

class ReviewMarker extends GutterMarker {
  constructor(
    readonly ids: string[],
    readonly open: number,
    readonly title: string,
    /** 範囲コメントの先頭行（吹き出しアイコン）では `null`、2行目以降の継続行では先頭行の識別番号を保持する。 */
    readonly continues: number | null = null,
    /** 範囲コメントの終了行番号（先頭行のマーカーのみが保持）。 */
    readonly to: number | null = null,
  ) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof ReviewMarker && other.open === this.open && other.title === this.title && other.ids.join() === this.ids.join() && other.continues === this.continues && other.to === this.to;
  }

  override toDOM(): Node {
    // 状態変化時は eq=false でマーカーごと再生成されるため、プリミティブ値を先に展開して不要なリアクティブ購読を作らない
    const resolved = this.open <= 0;
    const range = this.continues !== null;
    const title = this.title;
    return widgetDom(() => (
      <span class={{ "cm-review": true, "is-resolved": resolved, "is-range": range }} title={title}>
        {range ? null : (
          <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true">
            <path d="M3 2.5h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 13 11.5H7.5L4.5 14v-2.5H3A1.5 1.5 0 0 1 1.5 10V4A1.5 1.5 0 0 1 3 2.5z" />
          </svg>
        )}
      </span>
    ));
  }

  override destroy(dom: Node): void {
    disposeWidgetDom(dom);
  }
}

/** マーカーのツールチップ文字列生成関数（未解決数と総スレッド数から整形、`reviewExtensions` 初期化時に設定）。 */
let markTitle: (open: number, count: number) => string = (open, count) => `${open}/${count}`;

const reviewField = StateField.define<RangeSet<ReviewMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setReviewMarks)) continue;
      const doc = tr.state.doc;
      const marks = e.value.filter((m) => m.line >= 1 && m.line <= doc.lines);
      const ranges = marks.flatMap((m) => {
        const title = markTitle(m.open, m.ids.length);
        const to = Math.min(doc.lines, Math.max(m.line, m.to ?? m.line));
        const out = [new ReviewMarker(m.ids, m.open, title, null, to > m.line ? to : null).range(doc.line(m.line).from)];
        for (let l = m.line + 1; l <= to; l++) out.push(new ReviewMarker(m.ids, m.open, title, m.line).range(doc.line(l).from));
        return out;
      });
      next = RangeSet.of(ranges, true);
    }
    return next;
  },
});

/** 指定行が属するコメント範囲の先頭行番号を返す（マーカーがない行は `null`）。 */
function rangeStart(state: EditorState, line: number): number | null {
  const set = state.field(reviewField, false);
  if (!set || line < 1 || line > state.doc.lines) return null;
  const from = state.doc.line(line).from;
  let start: number | null = null;
  set.between(from, from, (pos, _to, m) => {
    if (pos === from) start = m.continues ?? line;
  });
  return start;
}

/** 指定行に紐づくスレッド ID 一覧を返す（範囲コメントの途中行も含み、編集中は追従後の現在行で検索）。 */
export function reviewsAt(state: EditorState, line: number): string[] {
  const set = state.field(reviewField, false);
  if (!set || line < 1 || line > state.doc.lines) return [];
  const from = state.doc.line(line).from;
  const out: string[] = [];
  set.between(from, from, (pos, _to, m) => {
    if (pos === from) out.push(...m.ids);
  });
  return out;
}

/** ファイル内の全コメントマーカーを現在の追従行番号で返す（範囲コメントは先頭行マーカーに最新の `to` を付与）。 */
export function reviewMarks(state: EditorState): ReviewMark[] {
  const set = state.field(reviewField, false);
  const out: ReviewMark[] = [];
  if (!set) return out;
  for (let it = set.iter(); it.value; it.next()) {
    if (it.value.continues !== null) continue;
    const line = state.doc.lineAt(it.from).number;
    // 範囲コメントの終端行は、後続する継続マーカー群のうち最も後ろの行番号とする（範囲内への行挿入にも追従）
    let to = line;
    if (it.value.to !== null) set.between(it.from, state.doc.length, (pos, _e, m) => void (m.continues !== null && m.ids.join() === it.value!.ids.join() && (to = Math.max(to, state.doc.lineAt(pos).number))));
    out.push({ line, ...(to > line ? { to } : {}), ids: it.value.ids, open: it.value.open });
  }
  return out;
}

/** レビューコメントのガター拡張を構成する（`onOpen` は該当行のコメント表示コールバック）。 */
export function reviewExtensions(onOpen: (line: number) => void, title: (open: number, count: number) => string): Extension {
  markTitle = title;
  return [
    reviewField,
    gutter({
      class: "cm-review-gutter",
      markers: (view) => view.state.field(reviewField),
      domEventHandlers: {
        mousedown(view, line) {
          const number = view.state.doc.lineAt(line.from).number;
          const start = rangeStart(view.state, number);
          if (start === null) return false;
          onOpen(start);
          return true;
        },
      },
    }),
  ];
}
