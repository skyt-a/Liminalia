import { createSignal, For, Match, onSettled, Show, Switch, type Accessor } from "solid-js";
import { DEFAULT_TODO_WORDS, type TodoItem } from "../model/todos.ts";
import { S } from "../strings.ts";

/*
 * Todos コンポーネント（チェック画面の「TODO コメント」カードの本体）
 *   props:
 *     - items（Accessor<readonly TodoItem[] | null>）: 検出された TODO コメント一覧（未集計時は null）
 *     - error（Accessor<string | null>）: 検索失敗時のエラーメッセージ
 *     - words（Accessor<readonly string[]>）: 検出対象のキーワード一覧
 *     - goto(file, line) / saveWords(text)（対象キーワードの更新コールバック、再検索は呼び出し元が実行）
 *   キーワード編集入力欄の開閉状態は内部で保持し、外枠の <section class="check-card todo-card"> は呼び出し元（app/check.tsx の CheckScreen）が配置する。
 */

/** カード内に一覧表示する TODO 項目の上限件数（超過分は残り件数として表示）。 */
const SHOW_LIMIT = 200;

export interface TodosProps {
  /** 検出された TODO コメント一覧（未取得時は null）。 */
  items: Accessor<readonly TodoItem[] | null>;
  /** 取得失敗時のエラーメッセージ（正常時は null）。 */
  error: Accessor<string | null>;
  /** 検出対象のキーワード配列。 */
  words: Accessor<readonly string[]>;
  goto(file: string, line: number): void;
  /** 編集欄で確定した対象キーワード文字列を保存する（読点またはカンマ区切り、空文字ならデフォルトに戻す）。 */
  saveWords(text: string): void;
}

export function Todos(props: TodosProps) {
  const T = S.todos;
  const [editing, setEditing] = createSignal(false);
  const finish = (save: boolean, text: string) => {
    setEditing(false);
    if (save) props.saveWords(text);
  };
  return (
    <>
      <header>
        <h3 id="todo-title">{T.title}</h3>
        <Show when={props.items()}>{(items) => <span class="check-when mono">{String(items().length)}</span>}</Show>
        <Show when={!editing()}>
          <button type="button" class="ghost todo-words" title={props.words().join(S.listSep)} onClick={() => setEditing(true)}>
            {T.words}
          </button>
        </Show>
      </header>
      <Show when={editing()}>
        <WordsField words={props.words()} finish={finish} />
      </Show>
      <Switch>
        <Match when={props.error()}>{(error) => <p class="check-note is-bad">{T.failed(error())}</p>}</Match>
        <Match when={!props.items()}>
          <p class="check-note">{S.stats.loading}</p>
        </Match>
        <Match when={props.items()?.length === 0}>
          <p class="check-note">{T.none(props.words().join(S.listSep))}</p>
        </Match>
        <Match when={props.items()}>
          {(items) => (
            <>
              <ul class="diag-list todo-list">
                <For each={items().slice(0, SHOW_LIMIT)}>
                  {(t) => (
                    <li>
                      <button type="button" class="diag todo-row" onClick={() => props.goto(t.file, t.line)}>
                        <span class="todo-word mono">{t.word}</span>
                        <span class="diag-text">
                          <span class="msg">{t.text}</span>
                        </span>
                        <span class="where mono">{`${t.file}.lim ${t.line}`}</span>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={items().length > SHOW_LIMIT}>
                <p class="check-note">{S.nav.incomingMore(items().length - SHOW_LIMIT)}</p>
              </Show>
            </>
          )}
        </Match>
      </Switch>
    </>
  );
}

/** 対象キーワードの編集入力欄（読点またはカンマ区切り、Enter で保存、Escape でキャンセル、空欄保存でデフォルト復元）。 */
function WordsField(props: { words: readonly string[]; finish(save: boolean, text: string): void }) {
  const T = S.todos;
  let input: HTMLInputElement | undefined;
  let done = false;
  const finish = (save: boolean) => {
    if (done || !input) return;
    done = true;
    props.finish(save, input.value);
  };
  // マウント時点のキーワード文字列のみを初期値として設定する（編集中にバックグラウンド再集計が完了しても入力中の文字を上書きしない）
  onSettled(() => {
    if (!input) return;
    input.value = props.words.join("、");
    input.focus();
    input.select();
  });
  return (
    <input
      ref={input}
      type="text"
      class="todo-words-input mono"
      placeholder={DEFAULT_TODO_WORDS.join("、")}
      aria-label={T.words}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.isComposing) finish(true);
        else if (e.key === "Escape") finish(false);
      }}
      onBlur={() => finish(true)}
    />
  );
}
