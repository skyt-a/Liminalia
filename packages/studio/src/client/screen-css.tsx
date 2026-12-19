import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionContext, type CompletionResult, type CompletionSection } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css, cssLanguage } from "@codemirror/lang-css";
import { bracketMatching, ensureSyntaxTree, HighlightStyle, indentOnInput, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { linter, lintKeymap, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { Annotation, EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, WidgetType, type DecorationSet } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { SyntaxNode } from "@lezer/common";
import { createSignal } from "solid-js";
import { disposeWidgetDom, widgetDom } from "./editor/widget-dom.ts";
import { checkUiCss, rewriteCssReferences, type Diagnostic } from "@liminalia/lang";
import type { ScreenInfo } from "../protocol.ts";
import type { Api } from "./api.ts";
import { diagnosticText } from "./diagnostic-text.ts";
import { errorText } from "./errors.ts";
import { textChanges } from "./model/diff.ts";
import { toFile, toLf } from "./model/eol.ts";
import { EDITOR_PHRASES, S } from "./strings.ts";

/**
 * 「画面パーツとCSS」ビューの CSS エディタペイン。
 * プロジェクトの CSS ファイル（ui.css の先頭。未定義時は ui/screens.css を作成して ui.css へ登録）をプレビュー横で編集する。
 *
 * - 編集中は保存前でも liminalia:screen-draft の cssFile 経由でプレビューへ即時反映し、デバウンス後に PUT /ui/css で保存する。
 * - パーツペイン側で書き込まれた CSS ルールも即座にエディタ内容へ同期する。
 * - パーツのクラス名（表示中画面を優先）、--lm-* CSS 変数、エンジン付与の状態属性（data-lm-*）を補完する。
 * - プレビュー上のパーツクリックで該当セレクタのルールへジャンプ（未定義なら末尾への追加行を表示）し、ルール内にカーソルがある間はプレビュー上で対象パーツをハイライトする。
 * - CSS 構文エラーおよびプロジェクト外を参照する url() を checkUiCss（ui-css-syntax / ui-css-outside）で診断し波線表示する。
 */

/** 連続編集をまとめて保存するまでのデバウンス待機時間（ms）。パーツペインと共通。 */
export const COMMIT_DELAY = 300;

/** エンジンが付与する状態属性一覧（docs/design/screen-templates.md の状態定義および UI パーツの data-lm-on）。 */
export const LM_STATE_ATTRS = ["data-lm-hover", "data-lm-focus", "data-lm-pressed", "data-lm-disabled", "data-lm-selected", "data-lm-on", "data-lm-read", "data-lm-protected", "data-lm-empty", "data-lm-current", "data-lm-new", "data-lm-locked"] as const;

/** プロジェクトの UI CSS ファイル状態（GET /ui/css のレスポンス）。 */
export interface UiCssState {
  file: string;
  text: string;
  /** プロジェクトルートからのアセットディレクトリ相対パス（プロジェクト外の場合は省略）。 */
  assets?: string;
}

// ---- 補完 ----

/** CSS 補完候補の生成入力パラメータ。 */
export interface CssCompletionInput {
  screens: readonly ScreenInfo[];
  /** 現在選択中の画面情報（この画面のパーツ候補を優先表示する）。 */
  current: ScreenInfo | undefined;
  lang: "ja" | "en";
  /** ui 設定パスに対応する表示ラベルを返す関数（該当なしは null）。 */
  pathLabel(path: string): string | null;
}

/** セレクタ文字列からクラス名（先頭の "." 付き）をすべて抽出する。 */
const classesOf = (selector: string): string[] => [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => `.${m[1]}`);

/** クラス名・CSS 変数・状態属性の補完候補を生成する。現在開いている画面の候補を優先し、パーツのクラス名には表示名を添える。 */
export function cssCompletions(o: CssCompletionInput): { classes: Completion[]; vars: Completion[]; attrs: Completion[] } {
  const order = [...(o.current ? [o.current] : []), ...o.screens.filter((s) => s !== o.current)];
  const classes = new Map<string, Completion>();
  const vars = new Map<string, Completion>();
  const other = o.lang === "ja" ? "en" : "ja";
  const sectionOf = (s: ScreenInfo): CompletionSection => (s === o.current ? { name: s.name[o.lang], rank: 0 } : { name: S.screens.otherScreens, rank: 1 });
  for (const s of order) {
    const section = sectionOf(s);
    const boost = s === o.current ? 10 : 0;
    // パーツ定義に紐づくクラス名（パーツ名付き）を先に登録し、その他のクラス名を後に追加する
    for (const p of s.parts) {
      for (const c of classesOf(p.selector)) if (!classes.has(c)) classes.set(c, { label: c, type: "class", detail: p.name[o.lang], info: p.name[other], section, boost });
      for (const v of p.values) {
        if (!v.var || vars.has(v.var)) continue;
        const label = o.pathLabel(v.path);
        vars.set(v.var, { label: v.var, type: "variable", detail: label ?? v.path, section, boost });
      }
    }
    for (const sel of s.classes) for (const c of classesOf(sel)) if (!classes.has(c)) classes.set(c, { label: c, type: "class", detail: s.name[o.lang], section, boost: boost - 1 });
    for (const v of [...s.vars, ...(s.systemVarNames ?? [])]) if (!vars.has(v)) vars.set(v, { label: v, type: "variable", detail: s.name[o.lang], section, boost: boost - 1 });
  }
  const attrs = LM_STATE_ATTRS.map((a): Completion => ({ label: a, type: "property", detail: S.screens.lmStates[a] ?? "" }));
  return { classes: [...classes.values()], vars: [...vars.values()], attrs };
}

/** @codemirror/lang-css 標準のプロパティ・値補完と併用するカスタム補完ソースを生成する。 */
function completionSource(input: () => CssCompletionInput) {
  let cache: { key: unknown[]; list: ReturnType<typeof cssCompletions> } | null = null;
  const list = () => {
    const i = input();
    const key = [i.screens, i.current, i.lang];
    if (!cache || cache.key.some((k, n) => k !== key[n])) cache = { key, list: cssCompletions(i) };
    return cache.list;
  };
  return (ctx: CompletionContext): CompletionResult | null => {
    // CSS 変数（--lm-accent 等。var() 内およびカスタムプロパティ宣言名の両方で補完）
    const v = ctx.matchBefore(/--[\w-]*$/);
    if (v) return { from: v.from, options: list().vars, validFor: /^--[\w-]*$/ };
    // 状態属性セレクタ（[data-lm-hover] 等）
    const a = ctx.matchBefore(/\[[\w-]*$/);
    if (a) return { from: a.from + 1, options: list().attrs, validFor: /^[\w-]*$/ };
    // クラス名（宣言ブロック内の 0.5 のような小数点では発火させない）
    const c = ctx.matchBefore(/\.[\w-]*$/);
    if (!c || inDeclaration(ctx.state, c.from)) return null;
    return { from: c.from, options: list().classes, validFor: /^\.[\w-]*$/ };
  };
}

/** 指定位置が CSS 宣言（プロパティ: 値;）の内部にあるか判定する。 */
function inDeclaration(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === "Declaration") return true;
    if (n.name === "RuleSet" || n.name === "Block") return false;
  }
  return false;
}

// ---- ルール（セレクタ { ... }）の検索 ----

/** CSS ルール 1 件分のセレクタ文字列とドキュメント内オフセット範囲。 */
export interface CssRuleSpan {
  selector: string;
  from: number;
  /** 宣言ブロック内部の開始オフセット（"{" の直後）。 */
  body: number;
  to: number;
}

/** ドキュメント内の全 CSS ルール範囲を抽出する（@media 内のネストされたルールも含む）。 */
export function cssRuleSpans(state: EditorState): CssRuleSpan[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  const out: CssRuleSpan[] = [];
  tree.iterate({
    enter: (n) => {
      if (n.name !== "RuleSet") return;
      const block = n.node.getChild("Block");
      if (!block) return;
      out.push({ selector: state.sliceDoc(n.from, block.from).replace(/\/\*[\s\S]*?\*\//g, "").trim(), from: n.from, body: block.from + 1, to: n.to });
    },
  });
  return out;
}

const norm = (s: string) => s.replace(/\s+/g, " ").replace(/\s*([>+~,])\s*/g, "$1").trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 指定したパーツセレクタに対応する CSS ルールを検索する（完全一致を優先し、擬似クラスや子孫セレクタ付きを次点とする）。該当なしは null。 */
export function findRule(rules: readonly CssRuleSpan[], selector: string): CssRuleSpan | null {
  const want = norm(selector);
  const pieces = (r: CssRuleSpan) => r.selector.split(",").map(norm);
  const exact = rules.find((r) => pieces(r).includes(want));
  if (exact) return exact;
  const re = new RegExp(`(^|[\\s>+~])${escapeRe(want)}(?![\\w-])`);
  return rules.find((r) => pieces(r).some((p) => re.test(p))) ?? null;
}

/** 指定カーソル位置を内包する最も内側の CSS ルールのセレクタを返す（該当なしは null）。 */
export function ruleAt(state: EditorState, pos: number): string | null {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name !== "RuleSet") continue;
    const block = n.getChild("Block");
    if (!block) return null;
    return state.sliceDoc(n.from, block.from).replace(/\/\*[\s\S]*?\*\//g, "").trim() || null;
  }
  return null;
}

/**
 * プレビュー DOM 上で要素検索に使えるセレクタ配列を生成する。
 * 元のセレクタに加え、:hover 等の擬似クラス・::before 等の擬似要素・data-lm-* 状態属性を除去したセレクタも候補に含める。
 */
export function selectorsToFind(selector: string): string[] {
  const parts = selector.split(",").map((s) => s.trim()).filter((s) => s !== "");
  const bare = parts.map((s) => s.replace(/::?[\w-]+(\([^)]*\))?/g, "").replace(/\[data-lm-[\w-]+(?:[~|^$*]?=[^\]]*)?\]/g, "").trim()).filter((s) => s !== "" && !/[>+~]$/.test(s));
  return [...new Set([parts.join(", "), ...bare])];
}

// ---- 構文・参照エラー診断 ----

/** CSS テキストの構文エラー（ui-css-syntax）およびプロジェクト外を参照する url()（ui-css-outside）を診断する。 */
export function cssProblems(file: string, text: string): Diagnostic[] {
  return checkUiCss({ css: [file] }, { text: (p) => (p === file ? text : null), exists: () => true }).filter((d) => d.file === file && (d.code === "ui-css-syntax" || d.code === "ui-css-outside"));
}

function lintSource(file: () => string) {
  return (view: EditorView): CmDiagnostic[] => {
    const { doc } = view.state;
    return cssProblems(file(), doc.toString()).map((d) => {
      const line = doc.line(Math.min(Math.max(1, d.line ?? 1), doc.lines));
      let from = line.from + (line.text.length - line.text.trimStart().length);
      let to = line.to;
      // プロジェクト外を指す url() は該当する url(...) 部分のみに波線を引く
      if (d.code === "ui-css-outside") {
        const m = /url\(\s*(["']?)([^"')]*)\1\s*\)/gi;
        for (let r = m.exec(line.text); r; r = m.exec(line.text)) {
          if (!d.message.startsWith(r[2]!.trim())) continue;
          from = line.from + r.index;
          to = from + r[0].length;
          break;
        }
      }
      const t = diagnosticText(d);
      return { from, to: Math.max(to, Math.min(from + 1, doc.length)), severity: "error", message: t.hint ? `${t.message}\n${t.hint}` : t.message };
    });
  };
}

// ---- 選択中パーツのルールハイライトと追加行ウィジェット ----

/** ハイライト対象ルールの範囲、またはルール未定義時に末尾へ表示する追加対象セレクタを更新する StateEffect。 */
const setHit = StateEffect.define<{ from: number; to: number } | { add: string } | null>();
/** プレビューで選択されたパーツに対応する CSS ルールのハイライトおよび追加行デコレーションを管理する StateField。 */
const hitField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (!e.is(setHit)) continue;
      const v = e.value;
      if (!v) return Decoration.none;
      if ("add" in v) return Decoration.set([Decoration.widget({ widget: new AddRule(v.add), side: 1, block: true }).range(tr.state.doc.length)]);
      const b = new RangeSetBuilder<Decoration>();
      const first = tr.state.doc.lineAt(v.from).number;
      const last = tr.state.doc.lineAt(Math.max(v.from, v.to - 1)).number;
      for (let l = first; l <= last; l++) b.add(tr.state.doc.line(l).from, tr.state.doc.line(l).from, Decoration.line({ class: "screens-css-hit" }));
      return b.finish();
    }
    // ドキュメント編集時は位置ずれを防ぐためハイライトデコレーションを解除する
    return tr.docChanged ? Decoration.none : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});


/** ルール未定義時に末尾へ表示する追加ボタン行（クリックで「セレクタ { }」を追記し、押下時点でのエディタカーソル移動は抑止する）。 */
function AddRuleLine(props: { selector: string; add(): void }) {
  return (
    <div class="screens-css-add-line">
      <button type="button" class="screens-css-add" data-selector={props.selector} title={S.screens.cssAdd} onMouseDown={(e) => e.preventDefault()} onClick={() => props.add()}>
        {`${props.selector} { }`}
      </button>
    </div>
  );
}

/** ルール未定義のパーツ向けにエディタ末尾へ挿入するルール追加行ウィジェット。 */
class AddRule extends WidgetType {
  constructor(readonly selector: string) {
    super();
  }
  override eq(other: AddRule): boolean {
    return other.selector === this.selector;
  }
  toDOM(view: EditorView): HTMLElement {
    const add = () => {
      const { doc } = view.state;
      const lead = doc.length === 0 ? "" : doc.toString().endsWith("\n") ? "\n" : "\n\n";
      const text = `${lead}${this.selector} {\n  \n}\n`;
      const caret = doc.length + lead.length + this.selector.length + 5;
      view.dispatch({ changes: { from: doc.length, insert: text }, selection: { anchor: caret }, effects: setHit.of(null), scrollIntoView: true, userEvent: "input" });
      view.focus();
    };
    // CodeMirror がウィジェット DOM を破棄する際に Solid のリアクティブスコープもクリーンアップする
    return widgetDom(() => <AddRuleLine selector={this.selector} add={add} />);
  }
  override destroy(dom: HTMLElement): void {
    disposeWidgetDom(dom);
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

const cssHighlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.comment, class: "lim-t-comment" },
    { tag: [tags.className, tags.tagName, tags.labelName, tags.constant(tags.className)], class: "lim-t-label" },
    { tag: [tags.propertyName, tags.attributeName], class: "lim-t-param" },
    { tag: [tags.variableName, tags.special(tags.variableName)], class: "lim-t-option" },
    { tag: [tags.keyword, tags.definitionKeyword, tags.modifier], class: "lim-t-command" },
  ]),
);

// ---- CSS エディタペイン ----

/** ディスクやパーツペインからの外部同期トランザクションを示すアノテーション（自動保存をトリガーしない）。 */
const fromOutside = Annotation.define<boolean>();

export interface CssPaneOptions {
  api: Api;
  notify(text: string): void;
  completion(): CssCompletionInput;
  /** 未保存の CSS 編集内容をプレビューへ反映するコールバック（解除時は null）。 */
  draft(file: { file: string; css: string } | null): void;
  /** CSS 保存完了時にパーツペイン側の保持状態を更新するコールバック。 */
  saved(state: UiCssState): void;
  /** カーソル位置の CSS ルールセレクタを通知し、プレビュー上で対象要素を枠表示するコールバック（解除時は null）。 */
  cursor(selector: string | null): void;
}

export interface CssPane {
  el: HTMLElement;
  /** 再読み込みした CSS 状態を反映する（未保存の編集内容を破棄し、Undo 履歴もリセットする）。 */
  load(state: UiCssState): void;
  /** パーツペイン側で保存された CSS 状態をエディタへ同期する（未保存の編集がないときに呼ぶ）。 */
  outside(state: UiCssState): void;
  /** 指定パーツセレクタの CSS ルールへスクロールしてハイライトする（未定義時はルール追加行を表示）。 */
  reveal(selector: string | null): void;
  /** 保留中の未保存 CSS を即座に保存する。 */
  flush(): Promise<void>;
  /** ペイン表示時に CodeMirror インスタンスをマウントする。 */
  shown(): void;
  /** ペイン非表示時に CodeMirror インスタンスを破棄する（テキスト状態と保留中の保存は維持する）。 */
  hidden(): void;
}

export function cssPane(o: CssPaneOptions): CssPane {
  let state: UiCssState | null = null;
  /** ディスク上の保存済みテキスト（元の改行コードを保持し、保存 API の競合検知用 before として渡す）。エディタ内は LF に統一する。 */
  let base = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> | null = null;
  /** ペイン上部に表示する編集対象ファイルパス（初回読み込み前は空文字）。 */
  const [head, setHead] = createSignal("");
  let host!: HTMLElement;
  // リアクティブオーナーは呼び出し元（画面ビューコンポーネント）。CodeMirror はペイン表示中のみ host 要素にマウントする
  const el = (<CssPaneView head={head()} host={(e) => (host = e)} />) as HTMLElement;

  /** プレビュー適用向けにアセットディレクトリ内の相対 url() を /assets/ へ書き換える（保存後は開発サーバー側の解決結果に切り替わる）。 */
  const previewCss = (text: string): string => {
    const s = state;
    if (!s?.assets) return text;
    const dir = `${s.assets}/`;
    return rewriteCssReferences(text, s.file, (p) => (p.startsWith(dir) ? `/assets/${p.slice(dir.length).split("/").map(encodeURIComponent).join("/")}` : p));
  };

  const extensions = (): Extension[] => [
    EditorState.phrases.of(EDITOR_PHRASES),
    history(),
    closeBrackets(),
    bracketMatching(),
    indentOnInput(),
    css(),
    cssLanguage.data.of({ autocomplete: completionSource(o.completion) }),
    autocompletion({ activateOnTyping: true, icons: false }),
    cssHighlight,
    linter(lintSource(() => state?.file ?? ""), { delay: 250 }),
    hitField,
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": S.screens.cssEditor, spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...completionKeymap, ...lintKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) {
        const text = u.state.doc.toString();
        if (state) o.draft({ file: state.file, css: previewCss(text) });
        if (!u.transactions.some((t) => t.annotation(fromOutside))) later();
      }
      if (u.docChanged || u.selectionSet) o.cursor(ruleAt(u.state, u.state.selection.main.head));
    }),
  ];
  /**
   * CodeMirror インスタンスはペイン表示中のみ生成し、パーツペインへの切替時や別タブ遷移時は破棄する。
   * 非マウント中のドキュメント内容は text に保持する。
   */
  let view: EditorView | null = null;
  let text = "";
  /** エディタ未マウント中に要求されたジャンプ先セレクタの保留値。 */
  let pending: string | null | undefined;
  const current = () => (view ? view.state.doc.toString() : text);

  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void save(), COMMIT_DELAY);
  };

  async function save(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    await saving;
    // CRLF ファイルを丸ごと LF へ書き換えないよう、読み込み時の改行コードへ戻してから送信する
    const next = toFile(current(), base);
    if (!state || next === base) return;
    const run = async () => {
      // 読み込み時点の対象ファイルパスも送信し、ui.css の先頭ファイルが別ファイルへ変わっていた場合は上書きしない
      const r = await o.api.writeUiCss(next, base, state!.file);
      if (!r.ok) {
        // 外部でファイルが変更されていた場合は最新内容をエディタへ読み込み直して通知する
        o.notify(S.screens.cssChanged(r.file));
        load({ ...state!, file: r.file, text: r.text });
        return;
      }
      base = r.text;
      state = { ...state!, file: r.file, text: r.text };
      o.saved(state);
    };
    saving = run().catch((e: unknown) => o.notify(S.game.failed(errorText(e))));
    await saving;
    saving = null;
  }

  function load(next: UiCssState): void {
    if (timer) clearTimeout(timer);
    timer = null;
    state = next;
    base = next.text;
    setHead(S.screens.cssHead(next.file));
    const lf = toLf(next.text);
    if (current() === lf) return;
    text = lf;
    if (!view) return;
    const at = Math.min(view.state.selection.main.head, lf.length);
    view.setState(EditorState.create({ doc: lf, selection: { anchor: at }, extensions: extensions() }));
  }

  function reveal(selector: string | null): void {
    if (!view) {
      pending = selector;
      return;
    }
    if (!selector) {
      view.dispatch({ effects: setHit.of(null) });
      return;
    }
    const rule = findRule(cssRuleSpans(view.state), selector);
    if (rule) {
      view.dispatch({ selection: { anchor: rule.body }, effects: [setHit.of({ from: rule.from, to: rule.to }), EditorView.scrollIntoView(rule.from, { y: "center" })] });
      return;
    }
    view.dispatch({ selection: { anchor: view.state.doc.length }, effects: [setHit.of({ add: selector }), EditorView.scrollIntoView(view.state.doc.length, { y: "end" })] });
  }

  return {
    el,
    load,
    outside(next) {
      state = { ...next, ...(next.assets === undefined && state?.assets ? { assets: state.assets } : {}) };
      base = next.text;
      setHead(S.screens.cssHead(next.file));
      const lf = toLf(next.text);
      if (!view) {
        text = lf;
        return;
      }
      const changes = textChanges(view.state.doc.toString(), lf);
      if (changes.length > 0) view.dispatch({ changes, annotations: [fromOutside.of(true)] });
    },
    reveal,
    async flush() {
      if (timer) await save();
      await saving;
    },
    shown() {
      if (view) return view.requestMeasure();
      view = new EditorView({ parent: host, state: EditorState.create({ doc: text, extensions: extensions() }) });
      if (pending !== undefined) reveal(pending);
      pending = undefined;
    },
    hidden() {
      if (!view) return;
      text = view.state.doc.toString();
      view.destroy();
      view = null;
      o.cursor(null);
    },
  };
}

/** CSS ペインのシェルコンポーネント（ヘッダー行と CodeMirror マウント用コンテナ）。 */
export function CssPaneView(props: { head: string; host(el: HTMLElement): void }) {
  return (
    <div class="screens-css">
      <p class="screens-css-head">{props.head}</p>
      <div class="screens-css-editor" ref={(e) => props.host(e)} />
    </div>
  );
}
