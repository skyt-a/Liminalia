import { acceptCompletion, closeBrackets, closeBracketsKeymap, completionKeymap, completionStatus, selectedCompletionIndex } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab, selectLine } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { lintKeymap } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorSelection, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, type KeyBinding } from "@codemirror/view";
import type { Diagnostic } from "@liminalia/lang";
import type { AfterState, LineState, StageMarks, StageTrack, Sweep } from "../../protocol.ts";
import { textChanges } from "../model/diff.ts";
import { EDITOR_PHRASES, S } from "../strings.ts";
import { bandExtensions } from "./bands.tsx";
import { breakpointExtensions, setBreakpoints, toggleBreakpointAt } from "./breakpoints.tsx";
import { bookmarkExtensions, setBookmarks, toggleBookmarkAt } from "./bookmarks.ts";
import { cardExtensions, cardHandler, foldField, setFold, type CardTarget } from "./cards.tsx";
import { lastTextInput } from "./hover-visibility.ts";
import { completionExtensions } from "./complete.tsx";
import { clearDialogueHint, newlineWithDialogue } from "./dialogue-completion.ts";
import { gotoLinkExtensions } from "./goto-link.ts";
import { analysisField, contextExtensions, ctxOf, setSweep, setTrack, sweepField, trackField, type ScriptContext, type SweepInfo, type TrackInfo } from "./context.ts";
import { spellcheckExtensions, spellcheckFor } from "./spell.ts";
import { limHighlight, limLanguage } from "./language.ts";
import { lintExtensions, setSavedDiagnostics } from "./lint.tsx";
import { reactionExtensions, setReactionMarks, type ReactionMark } from "./reactions.tsx";
import { reviewExtensions, setReviewMarks, type ReviewMark } from "./reviews.tsx";
import { draftDiffExtensions, revealDraftMark, setDraftMarks, type DraftMark } from "./draft-diff.tsx";
import { expandDirectionMemoAtCursor, insertDirectionMemoAt, memoExtensions, type MemoExpandState } from "./memo-decorations.tsx";
import { caretLine } from "./caret-line.ts";
import { inactiveSelectionExtensions, setPinnedLines, type LineSpan } from "./inactive-selection.ts";
import { selectionMenuExtensions, type SelectionMenuInfo, type SelectionMenuItem } from "./selection-menu.ts";

/** タッチ操作主体の端末（`pointer: coarse`）か判定する。タッチ端末では範囲選択ハンドルや IME 変換を阻害しないよう選択連動の DOM 装飾を省く。 */
const coarsePointer = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** ディスク上の外部更新を反映するトランザクション印（自動保存タイマーを発火させない）。 */
export const externalChange = Annotation.define<boolean>();
/** ナビゲーション履歴に残さないプログラム的なカーソル移動の印（プレビュー追従など）。 */
const quietMove = Annotation.define<boolean>();
/** カーソルがこの行数以上離れた位置へジャンプした際、移動前の行を「戻る」履歴に記録する閾値。 */
const JUMP_LINES = 10;

/** エディタ表示モード切り替え時に引き継ぐスクロール基準位置（先頭表示行と上端からのピクセルオフセット）。 */
export interface ScriptScrollAnchor {
  line: number;
  offset: number;
}

export interface EditorCallbacks {
  /** `EditorState` が更新されるたびに最初に呼ばれるフック（各トランザクションおよび `setState` 時に発火）。 */
  onUpdate?(state: EditorState): void;
  /** ユーザー操作によってドキュメント本文が編集された際のコールバック。 */
  onEdit(): void;
  /** カーソル行が変化した際のコールバック（本文編集に伴う移動でも発火し、`typing` はキー入力・削除・IME 変換中かを表す）。 */
  onCursor(line: number, typing?: boolean): void;
  onDiagnostics(count: number, list: Diagnostic[]): void;
  onCard(target: CardTarget): void;
  /** ブレークポイントの行リストが変化した際のコールバック。 */
  onBreakpoints(lines: number[]): void;
  /** ブックマークの行リストが変化した際のコールバック（行追加・削除による移動を含む）。 */
  onBookmarks?(lines: number[]): void;
  /** ガターのレビューコメントマーカーがクリックされた際のコールバック。 */
  onReview?(line: number): void;
  /** ガターの AI テストプレイ反応マーカーがクリックされた際のコールバック。 */
  onReaction?(line: number): void;
  /** 演出メモ（`// @memo`）行末の反映ボタンが押された際のコールバック。 */
  onExpandMemo?(range: { from: number; to: number }): void;
  /** 演出メモ（`// @memo`）の現在状態（待機中・処理中・結果表示中）を返すリアクティブ関数。 */
  memoExpandState?(range: { from: number; to: number }): MemoExpandState;
  /** 本文編集を伴わずにカーソルが離れた行へジャンプした際のコールバック（引数は移動前の行番号）。 */
  onJump?(from: number): void;
  /** ⌘クリック（Ctrl+クリック）で定義・ジャンプ先へ移動するハンドラ（`offset` が `null` なら行内の最初のジャンプ先。対象なしなら `false`）。 */
  onGoto?(line: number, offset: number | null): boolean;
  /**
   * 行コンテキストメニューを開くコールバック。行番号ガターの右クリック（選択範囲がなければ `from = to = line`）、
   * および選択テキスト上の右クリック（`selection: true`。未選択本文上の右クリックはブラウザ標準のスペルチェック等のメニューに委ねる）で呼ばれる。
   */
  onLineMenu?(line: number, range: { from: number; to: number }, x: number, y: number, selection: boolean): void;
  /** テキスト選択範囲上に浮かべるクイックアクションメニューの項目生成関数。 */
  selectionMenuItems?(info: SelectionMenuInfo): SelectionMenuItem[];
  /** Studio 全体で処理するエディタ内キーバインド一覧（⌘P など）。 */
  keys: readonly KeyBinding[];
}

/** 現在選択されている行範囲を返す（選択終端が次行の行頭にある行選択時はその次行を含めない）。 */
function selectedLines(view: EditorView): { from: number; to: number } {
  const sel = view.state.selection.main;
  const from = view.state.doc.lineAt(sel.from).number;
  const end = view.state.doc.lineAt(sel.to);
  return { from, to: !sel.empty && sel.to === end.from && end.number > from ? end.number - 1 : end.number };
}

/** 前後のシーンラベル（`#ラベル`）行へカーソルを移動するコマンドを生成する。 */
function labelNav(dir: 1 | -1) {
  return (view: EditorView): boolean => {
    const { table } = view.state.field(analysisField);
    const here = view.state.doc.lineAt(view.state.selection.main.head).number;
    for (let l = here + dir; l >= 1 && l <= table.length; l += dir) {
      if (table[l - 1]!.kind === "label") {
        const pos = view.state.doc.line(l).from;
        view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 40 }) });
        return true;
      }
    }
    return true;
  };
}

/** プロジェクトコンテキスト拡張と、非日本語シナリオ向けのスペルチェック拡張（台詞・地の文のみ対象: `editor/spell.ts`）を束ねる。 */
function withSpellcheck(ctx: ScriptContext): Extension {
  return [contextExtensions(ctx), spellcheckExtensions(spellcheckFor(ctx.sourceLanguage ?? "ja"))];
}

/** シナリオ用 CodeMirror エディタラッパー。ファイルごとに `EditorState` を切り替えて使用する。 */
export class ScriptEditor {
  readonly view: EditorView;
  private readonly readOnly = new Compartment();
  private readonly context = new Compartment();
  private readonly language = new Compartment();

  constructor(
    parent: HTMLElement,
    private readonly callbacks: EditorCallbacks,
  ) {
    this.view = new EditorView({ parent, state: EditorState.create({ doc: "", extensions: [EditorState.readOnly.of(true)] }) });
  }

  /** 指定ファイルを開くための初期 `EditorState` を構築する。 */
  createState(text: string, ctx: ScriptContext, fold: boolean): EditorState {
    const cb = this.callbacks;
    const touch = coarsePointer();
    const extensions: Extension = [
      this.context.of(withSpellcheck(ctx)),
      this.language.of(limLanguage(() => ctx.speakers)),
      limHighlight,
      EditorState.phrases.of(EDITOR_PHRASES),
      this.readOnly.of([]),
      reviewExtensions((line) => cb.onReview?.(line), S.reviews.markTitle),
      draftDiffExtensions(),
      memoExtensions(
        cb.onExpandMemo ? (range) => cb.onExpandMemo?.(range) : undefined,
        cb.memoExpandState ? (range) => cb.memoExpandState?.(range) ?? "idle" : undefined,
      ),
      breakpointExtensions(S.breakpointTitle, (lines) => cb.onBreakpoints(lines)),
      bookmarkExtensions((lines) => cb.onBookmarks?.(lines)),
      // 行番号の左隣ガターに AI テストプレイの反応マーカーを配置する
      reactionExtensions((line) => cb.onReaction?.(line)),
      // 行番号ガターの右クリックで行コンテキストメニューを開く
      lineNumbers({
        domEventHandlers: {
          contextmenu(view, block, e) {
            if (!cb.onLineMenu) return false;
            e.preventDefault();
            const line = view.state.doc.lineAt(block.from).number;
            const r = selectedLines(view);
            cb.onLineMenu(line, line >= r.from && line <= r.to ? r : { from: line, to: line }, (e as MouseEvent).clientX, (e as MouseEvent).clientY, false);
            return true;
          },
        },
      }),
      // 選択範囲上の右クリックでも同じコンテキストメニューを開く（未選択箇所の右クリックは OS 標準メニューのままにする）
      EditorView.domEventHandlers({
        contextmenu(e, view) {
          const sel = view.state.selection.main;
          if (!cb.onLineMenu || sel.empty) return false;
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos === null || pos < sel.from || pos > sel.to) return false;
          e.preventDefault();
          const r = selectedLines(view);
          cb.onLineMenu(r.from, r, e.clientX, e.clientY, true);
          return true;
        },
      }),
      // 行番号の右隣に持続演出レーンガターを配置する
      bandExtensions(),
      highlightActiveLineGutter(),
      history(),
      lastTextInput,
      highlightActiveLine(),
      inactiveSelectionExtensions(),
      bracketMatching(),
      // タッチ端末では OS の範囲選択操作が途切れないよう同一語ハイライトや括弧自動補完・選択ポップアップを無効化する
      touch ? [] : [closeBrackets(), highlightSelectionMatches(), ...(cb.selectionMenuItems ? [selectionMenuExtensions(cb.selectionMenuItems)] : [])],
      search({ top: true }),
      EditorView.lineWrapping,
      lintExtensions((count, list) => cb.onDiagnostics(count, list), touch),
      completionExtensions(touch),
      cardExtensions(),
      cardHandler.of((t) => cb.onCard(t)),
      gotoLinkExtensions((line, offset) => cb.onGoto?.(line, offset) ?? false),
      keymap.of([
        ...cb.keys,
        // ⌥↑ / ⌥↓ は VS Code と同じ行移動（defaultKeymap）のまま残し、前後のシーンラベル移動には ⌥PageUp / ⌥PageDown を割り当てる
        { key: "Alt-PageUp", run: labelNav(-1) },
        { key: "Alt-PageDown", run: labelNav(1) },
        // VS Code 互換の ⌘L（現在行を選択し、連続押下で次の行へ選択を広げる）
        { key: "Mod-l", run: selectLine, preventDefault: true },
        ...(touch ? [] : closeBracketsKeymap),
        ...(touch ? [] : [{ key: "Escape", run: clearDialogueHint }]),
        // タッチ端末では Enter が IME 変換確定にも使われるため、補完候補の確定はタップ操作のみに限定する
        ...(touch ? [] : completionKeymap),
        // 補完ポップアップ表示中の Tab は候補確定に使い、非表示時は通常のインデント動作へ委ねる
        ...(touch ? [] : [{ key: "Tab", run: (view: EditorView) => !view.composing && (acceptCompletion(view) || (completionStatus(view.state) === "active" && selectedCompletionIndex(view.state) !== null)) }]),
        // 改行時に前行の行頭空白を自動コピーしない（本文の字下げは全角空白で行い、行頭の半角空白は構文上の意味を持たないため）
        { key: "Enter", run: (view) => newlineWithDialogue(view, touch) },
        ...searchKeymap,
        ...historyKeymap,
        ...lintKeymap,
        ...defaultKeymap,
        indentWithTab,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.transactions.length > 0) cb.onUpdate?.(u.state);
        if (u.docChanged && !u.transactions.some((t) => t.annotation(externalChange))) cb.onEdit();
        if (u.docChanged || u.selectionSet) {
          const typing = u.view.composing || (u.docChanged && u.transactions.some((t) => t.isUserEvent("input.type") || t.isUserEvent("delete")));
          cb.onCursor(caretLine(u.state), typing);
        }
        if (u.selectionSet && !u.docChanged && !u.transactions.some((t) => t.annotation(quietMove))) {
          const from = caretLine(u.startState);
          if (Math.abs(caretLine(u.state) - from) >= JUMP_LINES) cb.onJump?.(from);
        }
      }),
    ];
    const state = EditorState.create({ doc: text, extensions });
    return fold ? state.update({ effects: setFold.of(true) }).state : state;
  }

  setState(state: EditorState): void {
    this.view.setState(state);
    this.callbacks.onUpdate?.(state);
    this.callbacks.onCursor(this.cursorLine());
  }

  get state(): EditorState {
    return this.view.state;
  }

  text(): string {
    return this.view.state.doc.toString();
  }

  file(): string {
    return ctxOf(this.view.state).file;
  }

  /**
   * `change` によるパネル開閉等でエディタの位置・高さが変わっても、指定座標（`null` なら現在のカーソル行）の画面上の高さを維持する。
   * エディタが非表示の場合は何もしない。
   */
  keepInPlace(point: { x: number; y: number } | null, change: () => void): void {
    const view = this.view;
    const visible = view.dom.getClientRects().length > 0;
    const pos = !visible ? null : point ? view.posAtCoords(point) : view.state.selection.main.head;
    const before = pos === null ? undefined : view.coordsAtPos(pos)?.top;
    change();
    if (pos === null || before === undefined) return;
    const after = view.coordsAtPos(pos)?.top;
    if (after !== undefined) view.scrollDOM.scrollTop += after - before;
    view.requestMeasure();
  }

  /** エディタにフォーカスがありカーソル行が画面外に隠れている場合のみ、見える位置までスクロールする。 */
  revealCursor(): void {
    if (!this.view.hasFocus) return;
    this.view.dispatch({ effects: EditorView.scrollIntoView(this.view.state.selection.main.head, { y: "nearest", yMargin: 48 }) });
  }

  /** IME 変換中、またはタッチ端末で範囲選択操作中か（外部からのテキスト反映を一時待機すべき状態）。 */
  get busy(): boolean {
    return this.view.composing || (coarsePointer() && !this.view.state.selection.main.empty);
  }

  cursorLine(): number {
    return caretLine(this.view.state);
  }

  /** ディスク上の外部更新テキストを差分適用する（変更行のみ置換するためカーソル・スクロールが維持され、Undo 履歴にも積まない）。 */
  applyExternal(text: string): void {
    const changes = textChanges(this.text(), text);
    if (changes.length === 0) return;
    const { doc, selection } = this.view.state;
    const set = this.view.state.changes(changes);
    // 行頭のカーソルの直前に行が挿入されると、既定ではカーソルが挿入された行へ移り、見ていた行とプレビューがずれる。元の行に留める
    const heldLine = (pos: number) => doc.lineAt(pos).from === pos && changes.some((c) => c.from === pos && c.to === pos && c.insert.endsWith("\n"));
    const ranges = selection.ranges.map((r) => (r.empty && heldLine(r.head) ? EditorSelection.cursor(set.mapPos(r.head, 1)) : r.map(set)));
    this.view.dispatch({ changes: set, selection: EditorSelection.create(ranges, selection.mainIndex), annotations: [externalChange.of(true), Transaction.addToHistory.of(false)] });
  }

  /** プロジェクトコンテキスト（キャスト・コマンド仕様・素材一覧など）の更新を反映し、ローカル構文チェックを再実行する。 */
  setContext(ctx: ScriptContext): void {
    this.view.dispatch({ effects: [this.context.reconfigure(withSpellcheck(ctx)), this.language.reconfigure(limLanguage(() => ctx.speakers))] });
  }

  setReadOnly(readOnly: boolean): void {
    if (this.view.state.readOnly === readOnly) return;
    this.view.dispatch({ effects: this.readOnly.reconfigure(readOnly ? [EditorState.readOnly.of(true)] : []) });
  }

  /** 指定行のブレークポイントをトグルする。 */
  toggleBreakpoint(line: number): void {
    toggleBreakpointAt(this.view, line);
  }

  /** 現在開いているファイルのブレークポイント行一覧を一括設定する（ファイルオープン時）。 */
  setBreakpoints(lines: readonly number[]): void {
    this.view.dispatch({ effects: setBreakpoints.of(lines) });
  }

  /** 指定行のブックマークをトグルする。 */
  toggleBookmark(line: number): void {
    toggleBookmarkAt(this.view, line);
  }

  /** 現在開いているファイルのブックマーク行一覧を一括設定する（ファイルオープン時）。 */
  setBookmarks(lines: readonly number[]): void {
    this.view.dispatch({ effects: setBookmarks.of(lines) });
  }

  setFold(fold: boolean): void {
    if (this.view.state.field(foldField) !== fold) this.view.dispatch({ effects: setFold.of(fold) });
  }

  /** 現在位置の実行状態（`sweep`）を反映する。`savedText` 基準の行番号から現在の未保存ドキュメントへ差分マッピングして位置を合わせる。 */
  setSweep(sweep: Sweep | null, savedText: string, window: { from: number; to: number } = { from: 1, to: Number.MAX_SAFE_INTEGER }): void {
    if (!sweep) {
      if (this.view.state.field(sweepField, false) === null) return;
      this.view.dispatch({ effects: setSweep.of(null) });
      return;
    }
    const current = this.text();
    const lineCount = savedText.split("\n").length;
    let info: SweepInfo = {
      sweep,
      byLine: new Map<number, LineState>(Object.entries(sweep.lines).map(([l, s]) => [Number(l), s])),
      afterByLine: new Map<number, AfterState>(Object.entries(sweep.after).map(([l, s]) => [Number(l), s])),
      window: { from: Math.max(1, window.from), to: Math.min(window.to, lineCount) },
    };
    if (current !== savedText) {
      // 保存済みテキストから現在のエディタ本文への変更差分を適用して行番号をシフトする
      const tmp = EditorState.create({ doc: savedText, extensions: [sweepField] });
      const seeded = tmp.update({ effects: setSweep.of(info) }).state;
      info = seeded.update({ changes: textChanges(savedText, current) }).state.field(sweepField)!;
    }
    this.view.dispatch({ effects: setSweep.of(info) });
  }

  /** ファイル全体の持続演出トラック（`track`）を反映する。`savedText` 基準の行番号から現在のドキュメントへ差分マッピングする。 */
  setTrack(track: StageTrack | null, savedText: string): void {
    if (!track) {
      this.view.dispatch({ effects: setTrack.of(null) });
      return;
    }
    let info: TrackInfo = { track, byLine: new Map<number, StageMarks>(Object.entries(track.lines).map(([l, i]) => [Number(l), track.states[i]!])) };
    const current = this.text();
    if (current !== savedText) {
      const tmp = EditorState.create({ doc: savedText, extensions: [trackField] });
      info = tmp.update({ effects: setTrack.of(info) }).state.update({ changes: textChanges(savedText, current) }).state.field(trackField)!;
    }
    this.view.dispatch({ effects: setTrack.of(info) });
  }

  /** 現在ビューポートに表示されている行番号範囲を返す。 */
  visibleLines(): { from: number; to: number } {
    const { from, to } = this.view.viewport;
    const doc = this.view.state.doc;
    return { from: doc.lineAt(from).number, to: doc.lineAt(to).number };
  }

  scrollAnchor(): ScriptScrollAnchor {
    const top = this.view.scrollDOM.getBoundingClientRect().top;
    const block = this.view.lineBlockAtHeight(Math.max(0, top - this.view.documentTop));
    return { line: this.state.doc.lineAt(block.from).number, offset: Math.max(0, this.view.documentTop + block.top - top) };
  }

  /** カーソル位置を変えずに指定アンカー行のスクロール位置を復元する（CodeMirror の計測完了後に適用）。 */
  restoreScrollAnchor(anchor: ScriptScrollAnchor): void {
    const line = this.state.doc.line(Math.max(1, Math.min(anchor.line, this.state.doc.lines)));
    this.view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "start", yMargin: anchor.offset }) });
  }

  /** AI テストプレイ反応マーカー一覧を更新する（非表示時は空配列）。 */
  setReactionMarks(marks: readonly ReactionMark[]): void {
    this.view.dispatch({ effects: setReactionMarks.of(marks) });
  }

  /** レビューコメントの行マーカー一覧を更新する。 */
  setReviewMarks(marks: readonly ReviewMark[]): void {
    this.view.dispatch({ effects: setReviewMarks.of(marks) });
  }

  /** 未適用のインライン変更差分（AI 提案差分など: `draft-diff.tsx`）を更新する（`null` で解除、`reveal` 指定時は該当箇所へスクロール）。 */
  setDraftMarks(marks: readonly DraftMark[] | null, reveal?: string): void {
    this.view.dispatch({ effects: setDraftMarks.of(marks) });
    if (reveal) revealDraftMark(this.view, reveal);
  }

  /** AI 入力欄にピン留めされた参照行範囲のハイライトを設定する（空配列で解除）。 */
  setPinnedLines(spans: readonly LineSpan[]): void {
    this.view.dispatch({ effects: setPinnedLines.of(spans) });
  }

  setSavedDiagnostics(list: Diagnostic[]): void {
    this.view.dispatch({ effects: setSavedDiagnostics.of(list) });
  }

  /** 指定行へカーソルを移動してスクロールする（`quiet: true` の場合は「戻る」履歴に記録しない）。 */
  gotoLine(line: number, focus = true, quiet = false): void {
    const doc = this.view.state.doc;
    const pos = doc.line(Math.min(Math.max(line, 1), doc.lines)).from;
    this.view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: "center" }), annotations: quiet ? quietMove.of(true) : [] });
    if (focus) this.view.focus();
  }

  /** ドキュメント全文を `text` に更新する（変更行のみ差分置換し、1回のユーザー編集として Undo 可能）。 */
  replaceAll(text: string): void {
    const changes = textChanges(this.text(), text);
    if (changes.length > 0) this.view.dispatch({ changes, userEvent: "input.restore" });
  }

  /** ドキュメント全文を `text` に更新し、カーソルを `cursor` 行頭へ移動する（1回の Undo でまとめて戻せる）。 */
  replaceLines(text: string, cursor: number): void {
    const changes = textChanges(this.text(), text);
    const lines = text.split("\n");
    const line = Math.max(1, Math.min(cursor, lines.length));
    let pos = 0;
    for (let i = 0; i < line - 1; i++) pos += lines[i]!.length + 1;
    this.view.dispatch({ changes, selection: { anchor: pos }, userEvent: "input.block" });
  }

  /** 変更前のドキュメントオフセット基準の編集配列を一括適用する（プラグインからの書き換え用。1回の操作として Undo 可能）。 */
  applyChanges(changes: readonly { from: number; to: number; insert: string }[]): void {
    if (changes.length > 0) this.view.dispatch({ changes: [...changes], userEvent: "input.plugin", scrollIntoView: true });
  }

  /** 指定行内の `[from, to)` 範囲を置換する（ユーザー編集として Undo 可能）。 */
  replaceInLine(line: number, from: number, to: number, insert: string): void {
    const l = this.view.state.doc.line(line);
    this.view.dispatch({ changes: { from: l.from + from, to: l.from + to, insert }, userEvent: "input.card" });
  }

  /** 指定行（省略時はカーソル行）に演出メモ `// @memo ` を挿入して入力を開始する。 */
  insertDirectionMemo(line?: number): boolean {
    return insertDirectionMemoAt(this.view, line);
  }

  /** カーソルが演出メモ（`// @memo` / `// @dir`）上にあればコマンド展開を起動する。 */
  expandDirectionMemo(): boolean {
    return expandDirectionMemoAtCursor(this.view, this.callbacks.onExpandMemo);
  }
}
