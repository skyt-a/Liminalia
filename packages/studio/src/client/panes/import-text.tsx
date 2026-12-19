import { createSignal, For, onSettled, Show, type Accessor } from "solid-js";
import { importText, type ImportFormat, type ImportResult } from "../model/text-import.ts";
import { S, studioLanguage } from "../strings.ts";
import { errorText } from "../errors.ts";

/*
 * ImportTextDialog コンポーネント（テキストインポートダイアログの本体 div.dialog.import-dialog）
 *   props:
 *     - open（Accessor<boolean>）: ダイアログが開いているか（表示中は Escape キーで close を呼ぶ）
 *     - speakers（Accessor<readonly string[]>）: cast.json に登録済みの話者名一覧
 *     - sourceLanguage（Accessor<string>）: 原文言語（"ja" の場合は地の文の字下げをデフォルト有効にする）
 *     - language（Accessor<string>）: 原文言語（英語の場合は括弧なしのセリフを引用符で囲む）
 *     - file（Accessor<string | null>）: 現在開いているシナリオファイル名
 *     - insert(lines) / createFile(name, text) / addSpeakers(names) / notify(text) / close()
 *     - handle(h): 初期化時に公開するハンドル。h.show() はダイアログ表示時に呼ばれ、未変更なら字下げ初期値を言語から設定し、再変換して入力欄へフォーカスする
 *       （フォーカス移動でエディタの blur が走るため createEffect 内ではなく明示呼び出しで行う）
 *   外枠の <div class="overlay"> は呼び出し元（app/file.tsx の ImportTextOverlay）が配置する。
 */

/** フォーム内の各 DOM 入力要素への参照（入力値は Signal に持たず DOM から直接読み取る）。 */
export interface ImportTextFields {
  input: HTMLTextAreaElement;
  format: HTMLSelectElement;
  indent: HTMLInputElement;
  name: HTMLInputElement;
  file: HTMLInputElement;
}

/** テキスト変換結果（empty は入力テキストが空かどうか）。未変換時は null。 */
interface ImportView {
  result: ImportResult;
  empty: boolean;
}

const FORMATS = ["auto", "text", "table", "ink", "yarn", "renpy", "twine"] as const;

/**
 * プレーンテキストや表データ（CSV / TSV）、外部スクリプト形式を `.lim` シナリオ行へ変換してインポートするダイアログ（model/text-import.ts を使用）。
 * ペーストまたはファイルドロップ時に即時プレビューを表示し、未登録の話者名があればキャストへ追加するか選択できる
 * （追加しない場合は地の文として扱われる）。変換結果はカーソル行の直後へ挿入するか新規ファイルとして作成できる。
 */

/** ダイアログを表示した直後に親コンポーネントから呼び出すハンドル。 */
export interface ImportTextHandle {
  show(): void;
}

/** テキストインポートダイアログの本体。 */
export function ImportTextDialog(props: {
  open: Accessor<boolean>;
  speakers: Accessor<readonly string[]>;
  sourceLanguage: Accessor<string>;
  language: Accessor<string>;
  file: Accessor<string | null>;
  insert(lines: string[]): void;
  createFile(name: string, text: string): Promise<void>;
  addSpeakers(names: string[]): Promise<void>;
  notify(text: string): void;
  close(): void;
  handle?(h: ImportTextHandle): void;
}) {
  const fields = {} as ImportTextFields;
  const [view, setView] = createSignal<ImportView | null>(null);
  let result: ImportResult | null = null;
  /** キャストへ新規追加する話者名の集合（チェック解除で除外し、再変換時には新規検出分を再び選択状態に戻す）。 */
  const addNew = new Set<string>();
  /** ユーザーが字下げチェックボックスを手動変更したか（手動変更するまでは開くたびに原文言語に応じた初期値を適用する）。 */
  let indentTouched = false;

  const convert = () => {
    const { input, format, indent } = fields;
    const r = importText(input.value, { speakers: props.speakers(), format: format.value as ImportFormat, indentProse: indent.checked, english: /^en(?:-|$)/i.test(props.language()), language: studioLanguage() });
    result = r;
    for (const n of [...addNew]) if (!r.newSpeakers.includes(n)) addNew.delete(n);
    for (const n of r.newSpeakers) if (!addNew.has(n)) addNew.add(n);
    setView({ result: r, empty: input.value.trim() === "" });
  };

  const loadFile = async (f: File | undefined) => {
    if (!f) return;
    const { input, format, name } = fields;
    input.value = await f.text();
    if (/\.(csv|tsv)$/i.test(f.name)) format.value = "table";
    else if (/\.ink$/i.test(f.name)) format.value = "ink";
    else if (/\.yarn$/i.test(f.name)) format.value = "yarn";
    else if (/\.rpy$/i.test(f.name)) format.value = "renpy";
    else if (/\.(twee|tw)$/i.test(f.name)) format.value = "twine";
    if (!name.value) name.value = f.name.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
    convert();
  };

  const apply = async (where: "insert" | "file") => {
    const r = result;
    if (!r || r.lines.length === 0) return;
    const T = S.importText;
    try {
      if (addNew.size > 0) await props.addSpeakers([...addNew]);
      if (where === "insert") {
        if (!props.file()) return props.notify(T.noFile);
        props.insert(r.lines);
      } else {
        const name = fields.name.value.trim();
        if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(name)) return props.notify(S.files.badName(name));
        await props.createFile(name, `${r.lines.join("\n")}\n`);
      }
      props.notify(T.done(r.lines.length));
      fields.input.value = "";
      props.close();
    } catch (e) {
      props.notify(S.files.failed(errorText(e)));
    }
  };

  props.handle?.({
    show: () => {
      if (!indentTouched) fields.indent.checked = props.sourceLanguage() === "ja";
      convert();
      fields.input.focus();
    },
  });
  onSettled(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && props.open()) {
        e.preventDefault();
        props.close();
      }
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  });

  const T = S.importText;
  const summary = () => {
    const v = view();
    if (!v) return "";
    return v.empty ? T.empty : T.summary(v.result.lines.length, v.result.says, v.result.prose, T.formats[v.result.format]!);
  };
  const preview = () => {
    const r = view()?.result;
    if (!r) return "";
    return r.lines.slice(0, 200).join("\n") + (r.lines.length > 200 ? `\n${T.more(r.lines.length - 200)}` : "");
  };
  return (
    <div class="dialog import-dialog" role="dialog" aria-modal="true" aria-label={T.title}>
      <header class="import-head">
        <h3>{T.title}</h3>
        <span class="spacer" />
        <button type="button" class="ghost" onClick={() => fields.file.click()}>
          {T.chooseFile}
        </button>
        <input ref={(el) => (fields.file = el)} type="file" accept=".txt,.csv,.tsv,.ink,.yarn,.rpy,.twee,.tw,text/plain,text/csv" hidden onChange={(e) => void loadFile(e.currentTarget.files?.[0])} />
        <button type="button" class="ghost" onClick={() => props.close()}>
          {T.close}
        </button>
      </header>
      <div class="import-options">
        <label>
          <span>{T.format}</span>
          <select ref={(el) => (fields.format = el)} onInput={convert} onChange={convert}>
            <For each={FORMATS}>{(f) => <option value={f}>{T.formats[f]!}</option>}</For>
          </select>
        </label>
        <label>
          <input
            ref={(el) => {
              fields.indent = el;
              el.checked = true;
            }}
            type="checkbox"
            onInput={convert}
            onChange={() => (indentTouched = true)}
          />
          <span>{T.indent}</span>
        </label>
      </div>
      <div class="import-body">
        <textarea
          ref={(el) => (fields.input = el)}
          class="import-input"
          placeholder={T.placeholder}
          onInput={convert}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            const f = e.dataTransfer?.files[0];
            if (!f) return;
            e.preventDefault();
            void loadFile(f);
          }}
        />
        <div class="import-side">
          <p class="import-summary">{summary()}</p>
          <div class="import-speakers">
            <Show when={view()?.result}>
              {(r) => (
                <>
                  <Show when={r().notes.length > 0}>
                    <p class="import-note">{T.notes(r().notes.length)}</p>
                    <ul class="import-notes">
                      <For each={r().notes.slice(0, 20)} keyed={false}>
                        {(n) => <li>{n()}</li>}
                      </For>
                    </ul>
                  </Show>
                  <Show when={r().castNames.length > 0}>
                    <p class="import-note">{T.castNames(r().castNames.join(S.listSep))}</p>
                  </Show>
                  <Show when={r().newSpeakers.length > 0}>
                    <p class="import-note">{T.newSpeakers}</p>
                    <For each={r().newSpeakers}>
                      {(n) => (
                        <label class="import-speaker">
                          <input type="checkbox" checked={view() !== null && addNew.has(n)} onChange={(e) => (e.currentTarget.checked ? addNew.add(n) : addNew.delete(n))} />
                          <span>{n}</span>
                        </label>
                      )}
                    </For>
                  </Show>
                </>
              )}
            </Show>
          </div>
          <pre class="import-preview mono">{preview()}</pre>
        </div>
      </div>
      <footer class="import-foot">
        <button type="button" class="primary" onClick={() => void apply("insert")}>
          {T.insert}
        </button>
        <span class="spacer" />
        <input ref={(el) => (fields.name = el)} type="text" class="mono" placeholder={T.fileName} />
        <button type="button" onClick={() => void apply("file")}>
          {T.newFile}
        </button>
      </footer>
    </div>
  );
}
