import { Facet, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { optionCondition, parseCommandLine, parseCommandText, summarize, type CueGroup } from "../model/cues.ts";
import { isText } from "../model/lines.ts";
import { findInlineCommands } from "../model/rewrite.ts";
import { S } from "../strings.ts";
import { cuePeek, type Peek } from "../model/peek.ts";
import { analysisField, ctxOf, sweepField, type Analysis } from "./context.ts";
import { specFor } from "./complete.tsx";
import { hidePeek, showPeek } from "./peek.tsx";
import { gotoHandler, gotoModifier } from "./goto-link.ts";
import { disposeWidgetDom, widgetDom } from "./widget-dom.ts";

/**
 * コマンド行の要約チップ表示と折りたたみ機能。「折りたたむ」有効時は演出コマンド行を非表示にし、直後の本文行の右余白に日本語の要約チップを並べる。
 * 本文中のインラインコマンド `{@…}` も折りたたみ時はコンパクトなチップに置換し、条件付き選択肢（`if=`）には条件チップを添える。
 * チップをクリックすると該当コマンドのインスペクタ編集フォームを開き（カーソルが入っている行グループは展開表示）、
 * 背景・立ち絵チップにホバーすると該当画像のホバープレビューを表示する。
 */

/** チップが指す編集対象コマンドの位置（`inline` は本文行内の `{@…}` の行内オフセット範囲）。 */
export type CardTarget = { line: number; inline: { from: number; to: number } | null };

export const cardHandler = Facet.define<(target: CardTarget) => void, ((target: CardTarget) => void) | null>({ combine: (v) => v[0] ?? null });

export const setFold = StateEffect.define<boolean>();

export const foldField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFold)) return e.value;
    return value;
  },
});

/** 要約チップを表示するホスト本文行 → コマンドグループ、および各コマンド行 → 所属グループの逆引きキャッシュ（`groups` 配列単位でキャッシュ）。 */
const groupMapsCache = new WeakMap<CueGroup[], { byHost: Map<number, CueGroup>; hostOf: Map<number, CueGroup> }>();
function groupMaps(a: Analysis): { byHost: Map<number, CueGroup>; hostOf: Map<number, CueGroup> } {
  let entry = groupMapsCache.get(a.groups);
  if (!entry) {
    const byHost = new Map<number, CueGroup>();
    const hostOf = new Map<number, CueGroup>();
    for (const g of a.groups) {
      if (g.host !== null) byHost.set(g.host, g);
      for (const l of g.lines) hostOf.set(l, g);
    }
    entry = { byHost, hostOf };
    groupMapsCache.set(a.groups, entry);
  }
  return entry;
}

/** いずれかの選択範囲端（カーソル）が指定コマンドグループの行範囲内にあるか判定する。 */
function touched(state: EditorState, group: CueGroup): boolean {
  const first = state.doc.line(group.lines[0]!).from;
  const last = state.doc.line(group.lines.at(-1)!).to;
  return state.selection.ranges.some((r) => r.head >= first && r.head <= last);
}

/** 現在カーソルが乗っている折りたたみグループの識別キー（折りたたみ有効時のカーソル移動でデコレーション再構築が必要か判定する）。 */
function touchedGroupKey(state: EditorState): string {
  const { hostOf } = groupMaps(state.field(analysisField));
  let key = "";
  for (const r of state.selection.ranges) {
    const line = state.doc.lineAt(r.head).number;
    const g = hostOf.get(line);
    if (g && g.host !== null) key += `${g.host},`;
  }
  return key;
}

/** 折りたたみで非表示にしているコマンド行範囲のブロック置換デコレーション。 */
const hiddenField = StateField.define<DecorationSet>({
  create: (state) => hidden(state),
  update(value, tr) {
    const beforeFold = tr.startState.field(foldField);
    const afterFold = tr.state.field(foldField);
    if (!beforeFold && !afterFold) return value;
    if (tr.docChanged || beforeFold !== afterFold || tr.startState.field(analysisField).groups !== tr.state.field(analysisField).groups) return hidden(tr.state);
    if (tr.selection && touchedGroupKey(tr.startState) !== touchedGroupKey(tr.state)) return hidden(tr.state);
    return value;
  },
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((view) => view.state.field(f))],
});

function hidden(state: EditorState): DecorationSet {
  if (!state.field(foldField)) return Decoration.none;
  const builder = new RangeSetBuilder<Decoration>();
  const doc = state.doc;
  for (const g of state.field(analysisField).groups) {
    if (g.host === null || touched(state, g)) continue;
    // 連続するコマンド行は1つの折りたたみ範囲にまとめる
    let start = g.lines[0]!;
    let prev = start;
    const flush = () => builder.add(doc.line(start).from, doc.line(prev).to, Decoration.replace({ block: true }));
    for (const l of g.lines.slice(1)) {
      if (l !== prev + 1) {
        flush();
        start = l;
      }
      prev = l;
    }
    flush();
  }
  return builder.finish();
}

/** 指定行が現在折りたたみによって非表示になっているか判定する。 */
export function lineHidden(state: EditorState, line: number): boolean {
  if (line < 1 || line > state.doc.lines) return false;
  const pos = state.doc.line(line).from;
  let hit = false;
  state.field(hiddenField).between(pos, pos, () => {
    hit = true;
    return false;
  });
  return hit;
}

/** 指定コマンドグループが現在折りたたまれているか（要約チップを直後の本文行へ寄せて表示するか）判定する。 */
function isHidden(state: EditorState, group: CueGroup): boolean {
  return state.field(foldField) && !touched(state, group);
}

interface Chip {
  text: string;
  kind: string;
  target: CardTarget;
}

class CardsWidget extends WidgetType {
  constructor(
    readonly chips: Chip[],
    readonly key: string,
  ) {
    super();
  }
  override eq(other: CardsWidget): boolean {
    return other.key === this.key;
  }
  override toDOM(view: EditorView): HTMLElement {
    const list = this.chips;
    return widgetDom(() => {
      const chips = list.map((c) => chip(view, c, false));
      return (
        <span class="lim-cards" contenteditable="false">
          {chips}
        </span>
      );
    });
  }
  override destroy(dom: HTMLElement): void {
    disposeWidgetDom(dom);
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

class InlineChipWidget extends WidgetType {
  constructor(readonly chip: Chip) {
    super();
  }
  override eq(other: InlineChipWidget): boolean {
    return other.chip.text === this.chip.text && other.chip.target.line === this.chip.target.line && other.chip.target.inline?.from === this.chip.target.inline?.from;
  }
  override toDOM(view: EditorView): HTMLElement {
    const c = this.chip;
    return widgetDom(() => chip(view, c, true));
  }
  override destroy(dom: HTMLElement): void {
    disposeWidgetDom(dom);
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/** 条件付き選択肢行に表示する `if=` 条件式チップのウィジェット。 */
class ConditionWidget extends WidgetType {
  constructor(readonly expr: string) {
    super();
  }
  override eq(other: ConditionWidget): boolean {
    return other.expr === this.expr;
  }
  override toDOM(): HTMLElement {
    const text = S.cue.optionIf(this.expr);
    const title = `${S.cue.optionIfTitle}\n${this.expr}`;
    return widgetDom(() => (
      <span class="lim-cards" contenteditable="false">
        <span class="lim-chip lim-chip-cond" title={title}>
          {text}
        </span>
      </span>
    ));
  }
  override destroy(dom: HTMLElement): void {
    disposeWidgetDom(dom);
  }
}

/** コマンド要約チップボタンを生成する（`inline` は本文中の `{@…}` 置換用。`widgetDom` 内で不変 DOM として構築）。 */
function chip(view: EditorView, c: Chip, inline: boolean) {
  const text = c.text;
  const kind = `lim-chip-${c.kind}`;
  // 背景・立ち絵チップはホバーで画像のプレビューを表示する（それ以外のチップはテキストのみ）
  const peekable = c.kind === "bg" || c.kind === "ch";
  const label = peekable ? `${text}${S.paren(S.inspector)}` : undefined;
  const title = peekable ? undefined : `${text}${S.paren(S.inspector)}`;
  const down = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    hidePeek();
    // ⌘クリック（Ctrl+クリック）時はその行のジャンプ先へ移動する（ジャンプ先がないコマンドなら通常のインスペクタを開く）
    if (gotoModifier(e) && view.state.facet(gotoHandler)?.(c.target.line, null)) return;
    view.state.facet(cardHandler)?.(c.target);
  };
  const move = peekable
    ? (e: MouseEvent) => {
        const p = chipPeek(view.state, c);
        if (p) showPeek(view, p, e.clientX, e.clientY);
        else hidePeek();
      }
    : undefined;
  const leave = peekable ? () => hidePeek() : undefined;
  return (
    <button type="button" class={["lim-chip", kind, { "lim-chip-inline": inline }]} aria-label={label} title={title} onMouseDown={down} onMouseMove={move} onMouseLeave={leave}>
      {text}
    </button>
  );
}

/** チップ対象コマンドのホバープレビュー情報を組み立てる（背景・立ち絵のみ。差分省略時はその行の実行直後ステージ状態から解決）。 */
function chipPeek(state: EditorState, c: Chip): Peek | null {
  if (c.target.line > state.doc.lines) return null;
  const text = state.doc.line(c.target.line).text;
  const inline = c.target.inline;
  const cmd = inline ? parseCommandText(findInlineCommands(text).find((ic) => ic.from === inline.from)?.source ?? "") : parseCommandLine(text);
  if (!cmd) return null;
  const after = state.field(sweepField, false)?.afterByLine.get(c.target.line);
  const sweep = state.field(sweepField, false)?.sweep;
  return cuePeek(cmd, specFor(state, cmd.name), c.text.replace(/^↓/, ""), ctxOf(state).cast, after && sweep ? (sweep.stages[after.stage] ?? null) : null);
}

function lineChip(state: EditorState, line: number): Chip | null {
  const cmd = parseCommandLine(state.doc.line(line).text);
  if (!cmd) return null;
  const cue = summarize(cmd, specFor(state, cmd.name));
  return { text: cue.text, kind: cue.kind, target: { line, inline: null } };
}

const LINE_CLASS: Record<string, string> = {
  say: "lim-l-say",
  prose: "lim-l-prose",
  command: "lim-l-command",
  flow: "lim-l-flow",
  label: "lim-l-label",
  comment: "lim-l-comment",
  option: "lim-l-option",
  script: "lim-l-script",
};

/** ビューポート内の表示行に対する行クラス・要約チップ・インラインチップ装飾を管理するプラグイン。 */
const cardsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      const foldChanged = u.startState.field(foldField) !== u.state.field(foldField);
      // 折りたたみ無効時はカーソル移動だけで装飾が変わらないため、選択変更ごとの再構築をスキップする
      if (u.docChanged || u.viewportChanged || foldChanged || (u.selectionSet && u.state.field(foldField)) || u.startState.field(analysisField) !== u.state.field(analysisField)) {
        this.decorations = this.build(u.view);
      }
    }
    build(view: EditorView): DecorationSet {
      const state = view.state;
      const analysis = state.field(analysisField);
      const fold = state.field(foldField);
      const { byHost } = groupMaps(analysis);
      const ranges: Range<Decoration>[] = [];
      const sel = state.selection.main;
      for (const { from, to } of view.visibleRanges) {
        for (let pos = from; pos <= to; ) {
          const line = state.doc.lineAt(pos);
          const n = line.number;
          const info = analysis.table[n - 1];
          if (info) {
            const cls = LINE_CLASS[info.kind];
            // 要約チップが複数段に折り返す本文行の高さも自然に追従するよう、行内フロート要素（.lim-cards）として包む
            if (cls) ranges.push(Decoration.line({ class: info.inDefine ? `${cls} lim-l-define` : cls }).range(line.from));
            // 非折りたたみのコード表示モードではコマンド行自体が見えているため、右端への重複チップは出さない
            // 条件付き選択肢行には条件式チップを添える
            if (info.kind === "option") {
              const expr = optionCondition(line.text);
              if (expr !== null) ranges.push(Decoration.widget({ widget: new ConditionWidget(expr), side: -1 }).range(line.from));
            }
            // 本文行には折りたたまれた直前コマンド群の要約チップと、行内の {@…} インラインチップを配置する
            if (isText(info)) {
              const g = byHost.get(n);
              if (g && isHidden(state, g)) {
                const chips = g.lines.map((l) => lineChip(state, l)).filter((c): c is Chip => c !== null);
                if (chips.length > 0) ranges.push(Decoration.widget({ widget: new CardsWidget(chips, `${n}:${chips.map((c) => `${c.target.line}${c.text}`).join("|")}`), side: -1 }).range(line.from));
              }
              for (const ic of findInlineCommands(line.text)) {
                const a = line.from + ic.from;
                const b = line.from + ic.to;
                const cmd = parseCommandText(ic.source);
                const inside = sel.head > a && sel.head < b;
                if (fold && cmd && !inside) {
                  const cue = summarize(cmd, specFor(state, cmd.name));
                  ranges.push(Decoration.replace({ widget: new InlineChipWidget({ text: `↓${cue.text}`, kind: cue.kind, target: { line: n, inline: { from: ic.from, to: ic.to } } }) }).range(a, b));
                } else ranges.push(Decoration.mark({ class: "lim-inline-cue" }).range(a, b));
              }
            }
          }
          pos = line.to + 1;
        }
      }
      return Decoration.set(ranges, true);
    }
  },
  { decorations: (v) => v.decorations },
);

export function cardExtensions(): Extension {
  return [foldField, hiddenField, cardsPlugin];
}
