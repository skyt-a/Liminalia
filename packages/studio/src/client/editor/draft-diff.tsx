import { StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { JSX } from "@solidjs/web";
import { Icon } from "../ui/icon.tsx";
import { disposeWidgetDom, widgetDom } from "./widget-dom.ts";

/**
 * コードエディタ上に未適用の変更差分（AI 提案のインライン差分や相談回答の置換プレビュー）および選択行直下のインライン入力欄（「AI に相談」「キャラクターに聞く」）を表示する。
 * 削除対象行には赤背景と取り消し線を付与し、追加行は直後に読み取り専用のブロックウィジェットとして挿入する（ドキュメント本文には含まれないため直接編集や選択の対象外）。
 */

/** 1箇所分のインライン差分またはウィジェット定義（行番号は現在のドキュメント基準・1始まり）。 */
export interface DraftMark {
  key: string;
  /** 削除される行範囲（両端を含む。純粋な追加のみの場合は `null`）。 */
  del: { from: number; to: number } | null;
  /** 追加行ウィジェットを挿入する基準行番号（この行の直後に表示、`0` はファイル先頭行の上）。 */
  after: number;
  add: readonly string[];
  /** スクリーンリーダーおよび見出し用のラベル（「変更 1」など）。 */
  label: string;
  current: boolean;
  off: boolean;
  /** 競合警告状態か（`true` の場合は枠を警告色にし、削除予定行に取り消し線を引かない）。 */
  warn: boolean;
  /** チャンク単位の採否チェック状態（チェックボックス非表示時は `null`）。 */
  checked: boolean | null;
  pickLabel: string;
  toggle(): void;
  /** ウィジェット上部のヘッダー情報（ステータスバッジと説明テキスト）。 */
  head?: { pill?: { text: string; look: "warn" | "ok" }; text: string };
  /** ウィジェット下部に並べるアクションボタン一覧。 */
  actions?: readonly { label: string; look?: "primary" | "ghost"; /** トグル有効状態か（「案でプレビュー」実行中など）。 */ on?: boolean; run(): void }[];
  /** 行差分ではなくインライン入力欄などのアクセント枠ボックスとして描画するか（中身は `foot` で生成）。 */
  accent?: boolean;
  /** ボックス下部のカスタムコンテンツ生成関数（ウィジェット自身のリアクティブ Owner スコープ下で描画）。 */
  foot?: () => JSX.Element;
  /** `foot` の再構築リビジョン識別子（値が変わったときだけボックスを再生成し、同一の間は入力途中のテキスト欄を破棄せず維持する）。 */
  rev?: string;
}

/** エディタ上のインライン差分マーカー群を一括更新する `StateEffect`（`null` で全解除）。 */
export const setDraftMarks = StateEffect.define<readonly DraftMark[] | null>();

class HunkWidget extends WidgetType {
  constructor(readonly mark: DraftMark) {
    super();
  }

  override eq(other: WidgetType): boolean {
    if (!(other instanceof HunkWidget)) return false;
    const a = this.mark;
    const b = other.mark;
    return (
      a.key === b.key &&
      a.current === b.current &&
      a.off === b.off &&
      a.warn === b.warn &&
      a.checked === b.checked &&
      a.label === b.label &&
      a.rev === b.rev &&
      !!a.accent === !!b.accent &&
      !!a.foot === !!b.foot &&
      a.head?.text === b.head?.text &&
      a.head?.pill?.text === b.head?.pill?.text &&
      a.add.join("\n") === b.add.join("\n") &&
      (a.actions ?? []).map((x) => `${x.label}${x.on ? "*" : ""}`).join("\n") === (b.actions ?? []).map((x) => `${x.label}${x.on ? "*" : ""}`).join("\n")
    );
  }

  override toDOM(): HTMLElement {
    // 生成後に内容が変わる場合は eq=false でウィジェットごと再生成されるため、プリミティブ値を先に展開して不要なリアクティブ購読を避ける
    const m = this.mark;
    const head = m.head;
    const label = m.label;
    const empty = m.add.length === 0 && !head && !(m.actions?.length ?? 0) && !m.foot;
    return widgetDom(() => {
      const lines = m.add.map((text) => (<div class="cm-draft-add">{text || " "}</div>) as HTMLElement);
      const actions = (m.actions ?? []).map(
        (a) =>
          (
            <button type="button" class={[a.look ?? "", { on: !!a.on }]} onClick={() => a.run()}>
              {a.label}
            </button>
          ) as HTMLElement,
      );
      const parts = [
        head
          ? ((
              <div class="cm-draft-head">
                {head.pill ? <span class={`agents-pill ${head.pill.look}`}>{head.pill.text}</span> : null}
                <span>{head.text}</span>
              </div>
            ) as HTMLElement)
          : null,
        ...lines,
        m.checked !== null
          ? ((
              <button type="button" class={["cm-draft-pick", { on: m.checked }]} role="checkbox" aria-checked={m.checked ? "true" : "false"} aria-label={m.pickLabel} onClick={() => m.toggle()}>
                <Icon name="check" />
              </button>
            ) as HTMLElement)
          : null,
        actions.length > 0 ? ((<div class="cm-draft-foot">{actions}</div>) as HTMLElement) : null,
        m.foot ? ((<div class="cm-draft-ask">{m.foot()}</div>) as HTMLElement) : null,
      ];
      return (
        <div class={["cm-draft-hunk", { cur: m.current, off: m.off, warn: m.warn, accent: !!m.accent, "has-del": !!m.del, "is-empty": empty }]} role="group" aria-label={label} data-hunk={m.key}>
          {parts}
        </div>
      );
    });
  }

  override destroy(dom: HTMLElement): void {
    disposeWidgetDom(dom);
  }

  /** ウィジェット内のボタンクリックや入力イベントを CodeMirror 側に伝播させない（エディタのカーソル移動を防ぐ）。 */
  override ignoreEvent(): boolean {
    return true;
  }
}

function build(doc: EditorView["state"]["doc"], marks: readonly DraftMark[]): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const m of marks) {
    if (m.del)
      for (let l = Math.max(1, m.del.from); l <= Math.min(doc.lines, m.del.to); l++) {
        ranges.push(Decoration.line({ class: `cm-draft-del${m.warn ? " is-warn" : ""}${m.off ? " is-off" : ""}${m.current ? " is-cur" : ""}${l === m.del.from ? " is-first" : ""}` }).range(doc.line(l).from));
      }
    const at = Math.min(doc.lines, m.del ? m.del.to : m.after);
    const widget = new HunkWidget(m);
    // ファイル先頭より前への挿入（after <= 0）は1行目の上側に配置する
    if (at <= 0) ranges.push(Decoration.widget({ widget, block: true, side: -1 }).range(0));
    else ranges.push(Decoration.widget({ widget, block: true, side: 1 }).range(doc.line(at).to));
  }
  return Decoration.set(ranges, true);
}

const draftField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects) if (e.is(setDraftMarks)) next = e.value ? build(tr.state.doc, e.value) : Decoration.none;
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** コードエディタ上にインライン差分・入力ウィジェットを描画する拡張を返す。 */
export function draftDiffExtensions(): Extension {
  return [draftField];
}

/** 指定キーの差分ウィジェットが画面内に収まるようスクロールする（前後の変更箇所への移動時）。 */
export function revealDraftMark(view: EditorView, key: string): void {
  view.requestMeasure({
    read: () => view.dom.querySelector<HTMLElement>(`.cm-draft-hunk[data-hunk="${CSS.escape(key)}"]`),
    write: (el) => el?.scrollIntoView({ block: "center" }),
  });
}
