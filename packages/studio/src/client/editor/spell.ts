import { RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { textContent } from "../model/lines.ts";
import { analysisField } from "./context.ts";

/** ブラウザのスペルチェックを有効にする言語か判定する（日本語は標準スペル辞書がなく本文全体に誤検出線が付くため無効化）。 */
export function spellcheckFor(sourceLanguage: string): boolean {
  return !/^ja(?:-|$)/i.test(sourceLanguage);
}

/** スペルチェック対象範囲に付与する `spellcheck="true"` マーク（エディタ全体は `spellcheck="false"` のまま維持）。 */
const checked = Decoration.mark({ attributes: { spellcheck: "true" } });

/** 表示中の行のうち、台詞と地の文の本文テキスト（話者名と行頭インデントを除く）にのみスペルチェック属性を付与する。 */
function build(view: EditorView): DecorationSet {
  const out = new RangeSetBuilder<Decoration>();
  const { table } = view.state.field(analysisField);
  const doc = view.state.doc;
  for (const { from, to } of view.visibleRanges) {
    for (let n = doc.lineAt(from).number; n <= doc.lines; n++) {
      const line = doc.line(n);
      if (line.from > to) break;
      const info = table[n - 1];
      if (info?.kind !== "say" && info?.kind !== "prose") continue;
      const { text, offset } = textContent(line.text, info);
      if (text !== "") out.add(line.from + offset, line.from + offset + text.length, checked);
    }
  }
  return out.finish();
}

/**
 * 非日本語シナリオ向けのスペルチェック拡張。ブラウザ（デスクトップ版では OS または Chromium の辞書）で台詞・地の文の本文のみを検査し、
 * コマンド行・話者名・コメント行は対象外とする（コマンド名や素材パスに誤字波線が付くのを防ぐため）。
 */
export function spellcheckExtensions(enabled: boolean): Extension {
  if (!enabled) return [];
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.startState.field(analysisField) !== u.state.field(analysisField)) this.decorations = build(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
}
