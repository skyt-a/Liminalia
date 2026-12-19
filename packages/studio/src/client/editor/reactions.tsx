import { MapMode, RangeSet, StateEffect, StateField, type EditorState, type Extension, type Range, type Text } from "@codemirror/state";
import { EditorView, gutter, GutterMarker } from "@codemirror/view";
import type { PlaytestReactionKind } from "@liminalia/editor/playtest-types";
import { disposeWidgetDom, widgetDom } from "./widget-dom.ts";

/**
 * AI テストプレイの反応マーカー（行番号横のガター。1件なら種別記号、同一行に複数あれば件数を表示）。
 * マーカーを行頭位置に紐づけて保持するため編集中も該当行テキストに追従する（行位置の再照合は保存後の記録再読み込み時に行う）。
 * シーンヘッダーの集計チップや右ペイン「詳細」タブもここのマーカー情報を参照して同じ行に表示する。
 */

export interface ReactionMark {
  line: number;
  /** その行に紐づく反応レコード ID 一覧（プレイ進行順）。 */
  ids: readonly string[];
  /** その行に含まれる反応種別一覧（違和感・予想と答え合わせ・感情反応の優先順。シーン見出しチップの集計に使用）。 */
  kinds: readonly PlaytestReactionKind[];
  /** ガターマーカーの表示文字列（1件なら種別記号、複数件なら合計件数）。 */
  text: string;
  tone: "warn" | "ac" | "ok";
  /** 種別ごとの件数内訳ツールチップ（「違和感 1 件、答え合わせ 2 件」など）。 */
  title: string;
}

/** ファイル内の反応マーカー一覧を一括更新する `StateEffect`（0件時は空配列）。 */
export const setReactionMarks = StateEffect.define<readonly ReactionMark[]>();

class ReactionMarker extends GutterMarker {
  constructor(readonly mark: Omit<ReactionMark, "line">) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    if (!(other instanceof ReactionMarker)) return false;
    const a = this.mark;
    const b = other.mark;
    return a.text === b.text && a.tone === b.tone && a.title === b.title && a.ids.join() === b.ids.join();
  }

  override toDOM(): Node {
    const m = this.mark;
    return widgetDom(() => (
      <span class={`gm is-${m.tone}`} title={m.title}>
        {m.text}
      </span>
    ));
  }

  override destroy(dom: Node): void {
    disposeWidgetDom(dom);
  }
}
// マーカーを行テキスト側に追従させる: 行頭への文字・改行挿入時はテキストと一緒に後方へ移動し、行全体が削除された場合はマーカーも消去する。
// 直前行の削除や行頭 Backspace による行結合時はテキストと一緒に上方へ移動させる
ReactionMarker.prototype.startSide = ReactionMarker.prototype.endSide = 1;
ReactionMarker.prototype.mapMode = MapMode.TrackAfter;

/** 行頭への文字入力で後方へずれたマーカーをその行の行頭オフセットへ正規化し直す（移動がなければ元の `RangeSet` を返す）。 */
function atLineStarts(set: RangeSet<ReactionMarker>, doc: Text): RangeSet<ReactionMarker> {
  const out: Range<ReactionMarker>[] = [];
  let moved = false;
  for (let it = set.iter(); it.value; it.next()) {
    const from = doc.lineAt(it.from).from;
    if (from !== it.from) moved = true;
    out.push(it.value.range(from));
  }
  return moved ? RangeSet.of(out, true) : set;
}

const reactionField = StateField.define<RangeSet<ReactionMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    if (tr.docChanged && next.size > 0) next = atLineStarts(next, tr.state.doc);
    for (const e of tr.effects) {
      if (!e.is(setReactionMarks)) continue;
      const doc = tr.state.doc;
      const marks = e.value.filter((m) => m.line >= 1 && m.line <= doc.lines);
      next = RangeSet.of(
        marks.map(({ line, ...mark }) => new ReactionMarker(mark).range(doc.line(line).from)),
        true,
      );
    }
    return next;
  },
});

/** 現在の全反応マーカー一覧を最新の追従行番号で返す（行削除で同一行に合流した複数マーカーも統合せず並べて返す）。 */
export function reactionMarks(state: EditorState): ReactionMark[] {
  const set = state.field(reactionField, false);
  const out: ReactionMark[] = [];
  if (!set) return out;
  for (let it = set.iter(); it.value; it.next()) out.push({ line: state.doc.lineAt(it.from).number, ...it.value.mark });
  return out;
}

/** 指定行に紐づいている反応レコード ID 一覧を返す（右ペイン「詳細」表示用）。 */
export function reactionsAt(state: EditorState, line: number): string[] {
  const set = state.field(reactionField, false);
  if (!set || line < 1 || line > state.doc.lines) return [];
  const from = state.doc.line(line).from;
  const out: string[] = [];
  set.between(from, from, (pos, _to, m) => {
    if (pos === from) out.push(...m.mark.ids);
  });
  return out;
}

/** 行番号左隣の反応マーカーガター拡張を構成する（`onOpen` はマーカー押下時にその行を選択して右ペイン詳細を開くコールバック）。 */
export function reactionExtensions(onOpen: (line: number) => void): Extension {
  return [
    reactionField,
    // マーカーが1件以上ある間のみガター列幅を確保する（スクロールで行番号や本文が横揺れするのを防ぎ、0件時はスペースを消費しない）
    EditorView.editorAttributes.compute([reactionField], (state) => (state.field(reactionField).size > 0 ? { class: "cm-has-reactions" } : {})),
    gutter({
      class: "cm-reaction-gutter",
      markers: (view) => view.state.field(reactionField),
      domEventHandlers: {
        mousedown(view, block) {
          const line = view.state.doc.lineAt(block.from).number;
          if (reactionsAt(view.state, line).length === 0) return false;
          onOpen(line);
          return true;
        },
      },
    }),
  ];
}
