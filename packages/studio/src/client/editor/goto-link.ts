import { Facet, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";
import { targetSiteAt } from "@liminalia/lang";
import { macroSitesIn } from "../goto-target.ts";
import { isMac } from "../strings.ts";
import { specFor } from "./complete.tsx";
import { analysisField } from "./context.ts";

/**
 * コードエディタ上の「定義・ジャンプ先へ移動」機能。⌘（macOS 以外は Ctrl）を押しながらジャンプ先やマクロ呼び出しにホバーすると下線を表示し、
 * クリックで対象箇所へ移動する（`@liminalia/lang` の `goto.ts` と共通の解決規則）。折りたたまれた要約チップの ⌘クリックでも同様にジャンプする。
 */

/** 指定行（1始まり）および行内オフセット（`null` なら行内の最初のジャンプ先）の遷移を実行する Facet（対象がなければ `false`）。 */
export const gotoHandler = Facet.define<(line: number, offset: number | null) => boolean, ((line: number, offset: number | null) => boolean) | null>({ combine: (v) => v[0] ?? null });

/** ジャンプ用修飾キー（macOS は ⌘、他 OS は Ctrl）のみが押されているか判定する。 */
export const gotoModifier = (e: MouseEvent | KeyboardEvent): boolean => (isMac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey;

const setLink = StateEffect.define<{ from: number; to: number } | null>();
const linkMark = Decoration.mark({ class: "lim-goto-link" });
const linkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLink)) return e.value ? Decoration.set([linkMark.range(e.value.from, e.value.to)]) : Decoration.none;
    return tr.docChanged ? Decoration.none : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** 指定ドキュメントオフセット上にあるジャンプ先またはマクロ呼び出し名のトークン範囲を返す。 */
export function targetRangeAt(state: EditorState, pos: number): { from: number; to: number; line: number; offset: number } | null {
  const line = state.doc.lineAt(pos);
  const offset = pos - line.from;
  const site = targetSiteAt(state.field(analysisField).lines, line.number - 1, offset, (name) => specFor(state, name));
  if (site && site.end > site.start) return { from: line.from + site.start, to: line.from + site.end, line: line.number, offset };
  const macro = macroSitesIn(state, line.number).find((m) => offset >= m.from && offset <= m.to);
  return macro ? { from: line.from + macro.from, to: line.from + macro.to, line: line.number, offset } : null;
}

/** リンク下線デコレーションを更新する（現在と同一範囲ならディスパッチしない）。 */
function showLink(view: EditorView, range: { from: number; to: number } | null): void {
  const now = view.state.field(linkField).iter();
  const same = range ? now.value !== null && now.from === range.from && now.to === range.to : now.value === null;
  if (!same) view.dispatch({ effects: setLink.of(range ? { from: range.from, to: range.to } : null) });
}

/** ポインタを動かさずに ⌘（Ctrl）キーを離した場合も即座に下線表示を消去するプラグイン。 */
const releasePlugin = ViewPlugin.fromClass(
  class {
    private readonly onKey = (e: KeyboardEvent) => {
      if (!gotoModifier(e)) showLink(this.view, null);
    };
    constructor(private readonly view: EditorView) {
      window.addEventListener("keyup", this.onKey);
      window.addEventListener("blur", this.onBlur);
    }
    private readonly onBlur = () => showLink(this.view, null);
    destroy() {
      window.removeEventListener("keyup", this.onKey);
      window.removeEventListener("blur", this.onBlur);
    }
  },
);

export function gotoLinkExtensions(go: (line: number, offset: number | null) => boolean): Extension {
  return [
    gotoHandler.of(go),
    linkField,
    releasePlugin,
    EditorView.domEventHandlers({
      mousedown(e, view) {
        if (e.button !== 0 || !gotoModifier(e)) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        const hit = pos === null ? null : targetRangeAt(view.state, pos);
        if (!hit) return false;
        e.preventDefault();
        showLink(view, null);
        go(hit.line, hit.offset);
        return true;
      },
      mousemove(e, view) {
        if (!gotoModifier(e)) {
          showLink(view, null);
          return false;
        }
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        showLink(view, pos === null ? null : targetRangeAt(view.state, pos));
        return false;
      },
      mouseleave(_e, view) {
        showLink(view, null);
        return false;
      },
    }),
  ];
}
