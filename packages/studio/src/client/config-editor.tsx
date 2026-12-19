import { createSignal, flush } from "solid-js";
import { Portal } from "@solidjs/web";
import { pushLayer } from "./ui/layers.tsx";
import { disposeWidgetDom, widgetDom } from "./editor/widget-dom.ts";
import type { Api } from "./api.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { errorText } from "./errors.ts";
import { studioLanguage } from "./strings.ts";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { bracketMatching, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, search, SearchQuery, searchKeymap, setSearchQuery } from "@codemirror/search";
import { EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView, keymap, lineNumbers, highlightActiveLine, type DecorationSet } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { Diagnostic } from "@liminalia/lang";
import { diagnosticText } from "./diagnostic-text.ts";

/** 設定エディタ用のシンプルな検索パネルを生成する（Enter / Shift+Enter で前後の一致箇所へ移動）。 */
function searchPanel(view: EditorView) {
  const [found, setFound] = createSignal<number | null>(null);
  let input!: HTMLInputElement;
  // CodeMirror パネル用の DOM を生成する（CodeMirror 管理下の DOM のため widgetDom ヘルパーを使用）
  const dom = widgetDom(() => <ConfigSearchPanel view={view} found={found()} inputRef={(el) => (input = el)} />);
  input.value = getSearchQuery(view.state).search;
  // 検索入力中の文字を上書きしないよう input.value は手動同期し、一致件数とボタン状態のみ Signal で更新する
  const refresh = () => {
    const query = getSearchQuery(view.state);
    if (input.value !== query.search) input.value = query.search;
    let n = 0;
    if (query.valid) { const cursor = query.getCursor(view.state); while (!cursor.next().done) n++; }
    setFound(query.search ? n : null);
    // CodeMirror パネルの update コールバック境界で同期描画を完了させる
    flush();
  };
  refresh();
  return { dom, top: true, update: refresh, destroy: () => disposeWidgetDom(dom) };
}

/** 設定エディタ上部の検索バー（`found` は一致件数、検索クエリが空なら `null`）。 */
export function ConfigSearchPanel(props: { view: EditorView; found: number | null; inputRef(el: HTMLInputElement): void }) {
  const en = studioLanguage() === "en";
  const label = en ? "Search in file" : "ファイル内を検索";
  let input!: HTMLInputElement;
  const ref = (el: HTMLInputElement) => { input = el; props.inputRef(el); };
  return (
    <div class="config-search-panel">
      <input type="search" class="config-search-input" placeholder={label} aria-label={label} main-field="true" ref={ref}
        onInput={(e) => props.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: e.currentTarget.value, literal: true })) })}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); (e.shiftKey ? findPrevious : findNext)(props.view); input.focus(); }
          else if (e.key === "Escape") { e.preventDefault(); closeSearchPanel(props.view); props.view.focus(); }
        }} />
      <span class="config-search-count" role="status">{props.found === null ? "" : en ? `${props.found} found` : `${props.found} 件`}</span>
      <button type="button" title={en ? "Previous result" : "前の候補"} aria-label={en ? "Previous result" : "前の候補"} disabled={!props.found} onClick={() => { findPrevious(props.view); input.focus(); }}>↑</button>
      <button type="button" title={en ? "Next result" : "次の候補"} aria-label={en ? "Next result" : "次の候補"} disabled={!props.found} onClick={() => { findNext(props.view); input.focus(); }}>↓</button>
      <button type="button" title={en ? "Close search" : "検索を閉じる"} aria-label={en ? "Close search" : "検索を閉じる"} onClick={() => closeSearchPanel(props.view)}>×</button>
    </div>
  );
}

/** `liminalia.json` 全文を読み込み時点のハッシュ付きで直接テキスト編集するモーダルを開く。 */
export async function openConfigEditor(api: Api, changed: (restart: boolean) => void, line = 1, diagnostic?: Diagnostic): Promise<void> {
  const en = studioLanguage() === "en";
  const t = en ? { save: "Save", close: "Close", discard: "Discard unsaved changes?", conflict: "The file changed while editing. Your changes have not been saved. Copy them, close this editor, and open it again.", invalid: "Enter a value enclosed in { }.", label: "Edit liminalia.json" } : { save: "保存", close: "閉じる", discard: "保存していない変更を破棄しますか？", conflict: "編集中にファイルが変更されました。保存していません。編集内容をコピーしてから閉じ、開き直してください。", invalid: "{ } で囲んだ形式で入力してください。", label: "liminalia.json を編集" };
  const original = await api.partFile("@config");
  const external = diagnostic?.code === "plugin-replaces-command" || diagnostic?.code === "plugin-function-clash";
  const highlight = syntaxHighlighting(HighlightStyle.define([
    { tag: tags.propertyName, color: "var(--ac)" },
    { tag: tags.string, color: "var(--c-bg-t)" },
    { tag: [tags.number, tags.bool, tags.null], color: "var(--c-ch-t)" },
  ]));
  const markedLine = StateField.define<DecorationSet>({
    create: (state) => diagnostic && !external && line >= 1 && line <= state.doc.lines ? Decoration.set([Decoration.line({ class: "config-diagnostic-line" }).range(state.doc.line(line).from)]) : Decoration.none,
    update: (value, tr) => value.map(tr.changes),
    provide: (field) => EditorView.decorations.from(field),
  });
  const state = EditorState.create({ doc: original.text, extensions: [json(), highlight, bracketMatching(), history(), lineNumbers(), highlightActiveLine(), markedLine, search({ createPanel: searchPanel }), keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap]), EditorView.contentAttributes.of({ "aria-label": t.label, spellcheck: "false" })] });
  const text = diagnostic ? diagnosticText(diagnostic) : null;
  const warning = text ? { message: text.message, hint: text.hint, note: external ? (en ? "Fix this in the plugin's command definition. This file is the project settings." : "修正する場所はプラグインのコマンド定義です。このファイルはプロジェクト設定です。") : en ? `Line ${line}` : `${line} 行目` } : null;
  const [message, setMessage] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const close = async () => { if (editor.state.doc.toString() === original.text || await askConfirm(t.discard)) dialog.close(); };
  async function write(): Promise<void> {
    try {
      const text = editor.state.doc.toString();
      const value: unknown = JSON.parse(text);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t.invalid);
      setSaving(true);
      const result = await api.writePartFile("@config", text, original.hash);
      if (!result.ok) { setMessage(t.conflict); return; }
      dialog.close();
      changed(result.restart);
    } catch (e) { setMessage(errorText(e)); }
    finally { setSaving(false); }
  }
  // Studio ルートのレイヤーホスト（ui/layers.tsx）にモーダルを積み、閉じたら破棄する
  let dialog!: HTMLDialogElement;
  let editorHost!: HTMLElement;
  const remove = pushLayer(() => {
    dialog = (<ConfigEditorDialog label={t.label} saveText={t.save} closeText={t.close} findText={en ? "Find" : "検索"} warning={warning} editorRef={(el) => (editorHost = el)} message={message()} saving={saving()} find={() => openSearchPanel(editor)} close={() => void close()} save={() => void write()} />) as HTMLDialogElement;
    return <Portal>{dialog}</Portal>;
  });
  // pushLayer の同期描画完了後、ダイアログ内のホスト要素に CodeMirror EditorView をマウントする
  const editor = new EditorView({ parent: editorHost, state });
  dialog.addEventListener("close", () => { editor.destroy(); remove(); });
  dialog.addEventListener("cancel", (e) => { e.preventDefault(); void close(); });
  dialog.showModal();
  const target = Math.min(Math.max(1, external ? 1 : line), editor.state.doc.lines);
  const pos = editor.state.doc.line(target).from;
  editor.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  editor.focus();
  requestAnimationFrame(() => editor.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) }));
}

/** 設定ファイル全文編集ダイアログ。エディタコンテナ（`editorRef`）の中身は描画後に呼び出し元が CodeMirror をマウントする。 */
export function ConfigEditorDialog(props: { label: string; saveText: string; closeText: string; findText: string; warning: { message: string; hint?: string | undefined; note: string } | null; editorRef(el: HTMLElement): void; message: string; saving: boolean; find(): void; close(): void; save(): void }) {
  return (
    <dialog class="dialog config-editor" aria-label={props.label}>
      <header class="config-editor-header">
        <h2>liminalia.json</h2>
        <button type="button" class="ghost" onClick={() => props.find()}>{props.findText}</button>
      </header>
      {props.warning ? (
        <div class="config-diagnostic" role="note">
          <strong>{props.warning.message}</strong>
          {props.warning.hint ? <p>{props.warning.hint}</p> : null}
          <p>{props.warning.note}</p>
        </div>
      ) : null}
      <div class="config-editor-text" ref={(el) => props.editorRef(el)} />
      <p class="config-editor-message" role="status">{props.message}</p>
      <footer>
        <button type="button" class="ghost" onClick={() => props.close()}>{props.closeText}</button>
        <button type="button" class="primary" disabled={props.saving} onClick={() => props.save()}>{props.saveText}</button>
      </footer>
    </dialog>
  );
}
