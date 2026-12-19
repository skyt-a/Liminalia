import { createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { closeOnOutside, Modal } from "./ui/modal.tsx";
import { pushLayer } from "./ui/layers.tsx";
import { S } from "./strings.ts";

/*
 * 共通ダイアログコンポーネント群（いずれも `<dialog>` 要素を返し、`ui/modal.tsx` の `Modal` でラップして表示中のみマウントする）:
 * - `AskTextDialog`: 1行テキスト入力（オプションで選択肢 `pick` を併設）
 * - `SceneMarkerDialog`: 作中の日付・出来事マーカー入力
 * - `SceneInfoDialog`: シーン情報（視点人物・作中日付・場所）入力
 * - `ConfirmDialog`: はい / キャンセル確認ダイアログ（外側クリックでキャンセル）
 * - `ChoiceDialog`: 複数選択肢ボタンのダイアログ（外側クリックでキャンセル）
 * 関数型ヘルパー（`askText`・`askTextPick`・`askSceneMarker`・`askSceneInfo`・`askConfirm`・`askChoice`・`openDialog`）は
 * Studio ルートのレイヤーホスト（`ui/layers.tsx`）に `Modal` を積んで同期描画・初期フォーカスを行い、閉じたら破棄して Promise で結果を返す。
 */

/**
 * Solid コンポーネントで構築した `<dialog>` を `Modal` として開き、閉じたらクリーンアップして結果を返す。
 * `make` には確定用の `answer` とキャンセル用の `cancel` を渡し、未確定のまま閉じた場合は `fallback` を返す。
 * `back: true` の場合、モバイル版の戻る操作でもキャンセル扱いで閉じる。`focus` はオープン直後の初期フォーカス先を返す関数。
 */
export function openDialog<T>(
  make: (answer: (value: T) => void, cancel: () => void) => JSX.Element,
  o: { fallback: T; back?: boolean; focus?: (dialog: HTMLDialogElement) => HTMLElement | null | undefined },
): Promise<T> {
  return new Promise<T>((resolve) => {
    let answer = o.fallback;
    let dialog: HTMLDialogElement | null = null;
    // Studio ルートのレイヤーホストにマウントし（レイヤー側 Owner スコープで描画）、クローズ時にアンマウントして Promise を解決する
    const remove = pushLayer(() => {
      const view = make(
        (value) => {
          answer = value;
          dialog?.close();
        },
        () => dialog?.close(),
      );
      if (view instanceof HTMLDialogElement) dialog = view;
      const closed = () => {
        remove();
        resolve(answer);
      };
      return (
        <Modal closed={closed} back={o.back} focus={o.focus}>
          {view}
        </Modal>
      );
    });
  });
}

export { closeOnOutside };

/**
 * 1行テキスト入力ダイアログ（分岐名や新規ファイル名など）。「OK」で前後空白を除いた入力文字列を返し、「キャンセル」または Esc で `null` を返す。
 */
export async function askText(title: string, o: { ok: string; placeholder?: string; value?: string }): Promise<string | null> {
  return (await askTextPick(title, o))?.text ?? null;
}

/** `askTextPick` に添える追加の選択肢オプション定義。 */
export interface TextPick {
  label: string;
  options: readonly { value: string; label: string }[];
  value: string;
}

/**
 * テキスト入力欄に選択肢（`pick`）を1つ添えたダイアログ（同名マクロが複数ある場合のリネーム対象選択など）。
 * 「OK」で入力文字列と選択値を返し、「キャンセル」または Esc で `null` を返す。
 */
export function askTextPick(title: string, o: { ok: string; placeholder?: string; value?: string; pick?: TextPick }): Promise<{ text: string; pick: string | null } | null> {
  return openDialog<{ text: string; pick: string | null } | null>(
    (answer, cancel) => <AskTextDialog title={title} ok={o.ok} placeholder={o.placeholder} value={o.value} pick={o.pick} answer={answer} cancel={cancel} />,
    { fallback: null, back: true, focus: (d) => d.querySelector<HTMLInputElement>("input") },
  );
}

export function AskTextDialog(props: { title: string; ok: string; placeholder?: string | undefined; value?: string | undefined; pick?: TextPick | undefined; answer(value: { text: string; pick: string | null }): void; cancel(): void }) {
  let input!: HTMLInputElement;
  let select: HTMLSelectElement | undefined;
  // OK ボタンの disabled 切替による再描画で入力中の文字が初期値に戻らないよう、input は非制御のまま空判定のみ Signal で管理する
  const [empty, setEmpty] = createSignal(() => (props.value ?? "").trim() === "");
  const submit = () => props.answer({ text: input.value.trim(), pick: select?.value ?? null });
  return (
    <dialog class="dialog confirm-dialog ask-text" aria-label={props.title}>
      <p class="confirm-dialog-text">{props.title}</p>
      <Show when={props.pick}>
        {(pick) => (
          <label class="scene-info-field">
            <span>{pick().label}</span>
            <select ref={select} class="mono ask-text-pick" aria-label={pick().label}>
              <For each={pick().options}>
                {(x) => (
                  <option value={x.value} selected={x.value === pick().value}>
                    {x.label}
                  </option>
                )}
              </For>
            </select>
          </label>
        )}
      </Show>
      <input
        ref={(el) => {
          input = el;
          el.value = props.value ?? "";
        }}
        type="text"
        class="mono"
        placeholder={props.placeholder ?? ""}
        aria-label={props.title}
        spellcheck="false"
        onInput={(e) => setEmpty(e.currentTarget.value.trim() === "")}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.isComposing && input.value.trim() !== "") {
            e.preventDefault();
            submit();
          }
        }}
      />
      <footer>
        <button type="button" class="ghost" onClick={() => props.cancel()}>
          {S.confirm.cancel}
        </button>
        <button type="button" class="primary" disabled={empty()} onClick={submit}>
          {props.ok}
        </button>
      </footer>
    </dialog>
  );
}

/** シーンのメタ情報（視点人物・作中の日付・場所）。 */
export interface SceneInfoValue {
  pov: string;
  date: string;
  place: string;
}

/** 作中の日付と出来事のいずれか1つ以上を入力させるシーンマーカーダイアログを開く。 */
export function askSceneMarker(): Promise<{ date: string; event: string } | null> {
  return openDialog<{ date: string; event: string } | null>((answer, cancel) => <SceneMarkerDialog answer={answer} cancel={cancel} />, {
    fallback: null,
    back: true,
    focus: (d) => d.querySelector<HTMLInputElement>("input"),
  });
}

export function SceneMarkerDialog(props: { answer(value: { date: string; event: string }): void; cancel(): void }) {
  const L = S.sceneMarkers;
  let date!: HTMLInputElement;
  let event!: HTMLInputElement;
  const [empty, setEmpty] = createSignal(true);
  const isEmpty = () => !date.value.trim() && !event.value.trim();
  const submit = () => props.answer({ date: date.value.trim(), event: event.value.trim() });
  const keydown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.isComposing && !isEmpty()) {
      e.preventDefault();
      submit();
    }
  };
  return (
    <dialog class="dialog confirm-dialog scene-marker-dialog" aria-label={L.prompt}>
      <p class="confirm-dialog-text">{L.prompt}</p>
      <label class="scene-info-field">
        <span>{L.date}</span>
        <input ref={date} type="text" placeholder={L.datePlaceholder} spellcheck="false" onInput={() => setEmpty(isEmpty())} onKeyDown={keydown} />
      </label>
      <label class="scene-info-field">
        <span>{L.event}</span>
        <input ref={event} type="text" placeholder={L.eventPlaceholder} spellcheck="false" onInput={() => setEmpty(isEmpty())} onKeyDown={keydown} />
      </label>
      <footer>
        <button type="button" class="ghost" onClick={() => props.cancel()}>
          {S.confirm.cancel}
        </button>
        <button type="button" class="primary" disabled={empty()} onClick={submit}>
          {L.insert}
        </button>
      </footer>
    </dialog>
  );
}

/**
 * シーン情報（視点人物・作中日付・場所）を編集するダイアログ（シーン一覧・フローチャートの「シーンの情報」用）。
 * 「保存」で前後空白を除いた値を返し、「キャンセル」または Esc で `null` を返す。`people` は視点人物の入力補完候補。
 */
export function askSceneInfo(title: string, value: SceneInfoValue, people: readonly string[]): Promise<SceneInfoValue | null> {
  return openDialog<SceneInfoValue | null>((answer, cancel) => <SceneInfoDialog title={title} value={value} people={people} answer={answer} cancel={cancel} />, {
    fallback: null,
    back: true,
    focus: (d) => d.querySelector<HTMLInputElement>("input"),
  });
}

export function SceneInfoDialog(props: { title: string; value: SceneInfoValue; people: readonly string[]; answer(value: SceneInfoValue): void; cancel(): void }) {
  const L = S.sceneInfo;
  const listId = "scene-info-people";
  let pov!: HTMLInputElement;
  let date!: HTMLInputElement;
  let place!: HTMLInputElement;
  const save = () => props.answer({ pov: pov.value.trim(), date: date.value.trim(), place: place.value.trim() });
  const keydown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      save();
    }
  };
  // 再描画で入力途中の文字列がリセットされないよう、初期値は ref コールバックで1回だけセットする
  const field = (label: string, initial: () => string, set: (el: HTMLInputElement) => void, list?: string) => (
    <label class="scene-info-field">
      <span>{label}</span>
      <input
        ref={(el) => {
          set(el);
          el.value = initial();
        }}
        type="text"
        spellcheck="false"
        list={list}
        onKeyDown={keydown}
      />
    </label>
  );
  return (
    <dialog class="dialog confirm-dialog scene-info" aria-label={props.title}>
      <p class="confirm-dialog-text">{props.title}</p>
      <datalist id={listId}>
        <For each={props.people}>{(p) => <option value={p} />}</For>
      </datalist>
      {field(L.pov, () => props.value.pov, (el) => (pov = el), listId)}
      {field(L.date, () => props.value.date, (el) => (date = el))}
      {field(L.place, () => props.value.place, (el) => (place = el))}
      <footer>
        <button type="button" class="ghost" onClick={() => props.cancel()}>
          {S.confirm.cancel}
        </button>
        <button type="button" class="primary" onClick={save}>
          {L.save}
        </button>
      </footer>
    </dialog>
  );
}

/**
 * 確認ダイアログ（ブラウザ標準 `confirm()` の代替。Studio 共通スタイルと現在の表示言語で「はい」「キャンセル」を表示）。
 * 「はい」で `true`、「キャンセル」・Esc・外側クリックで `false` を返す。`message` 内の改行はそのまま表示される。
 */
export function askConfirm(message: string, o: { ok?: string } = {}): Promise<boolean> {
  return openDialog<boolean>((answer, cancel) => <ConfirmDialog message={message} ok={o.ok ?? S.confirm.ok} answer={() => answer(true)} cancel={cancel} />, {
    fallback: false,
    back: true,
    focus: (d) => d.querySelector<HTMLButtonElement>("footer .primary"),
  });
}

export function ConfirmDialog(props: { message: string; ok: string; answer(): void; cancel(): void }) {
  return (
    <dialog class="dialog confirm-dialog" role="alertdialog" aria-describedby="confirm-dialog-text" onMouseDown={closeOnOutside}>
      <p id="confirm-dialog-text" class="confirm-dialog-text">
        {props.message}
      </p>
      <footer>
        <button type="button" class="ghost" onClick={() => props.cancel()}>
          {S.confirm.cancel}
        </button>
        <button type="button" class="primary" onClick={() => props.answer()}>
          {props.ok}
        </button>
      </footer>
    </dialog>
  );
}

/**
 * 複数の処理方針から1つを選ばせる選択ダイアログ（キャラクター ID 変更時に表示名も連動変更するかなど）。
 * 押されたボタンの `value` を返し、「キャンセル」・Esc・外側クリックで `null` を返す。`choices` の末尾項目をプライマリボタンとして強調する。
 */
export function askChoice<T extends string>(message: string, choices: readonly { label: string; value: T }[]): Promise<T | null> {
  return openDialog<T | null>((answer, cancel) => <ChoiceDialog<T> message={message} choices={choices} answer={(v) => answer(v)} cancel={cancel} />, {
    fallback: null,
    back: true,
    focus: (d) => (choices.length > 0 ? d.querySelector<HTMLButtonElement>("footer button:last-child") : null),
  });
}

export function ChoiceDialog<T extends string>(props: { message: string; choices: readonly { label: string; value: T }[]; answer(value: T): void; cancel(): void }) {
  return (
    <dialog class="dialog confirm-dialog" role="alertdialog" aria-describedby="confirm-dialog-text" onMouseDown={closeOnOutside}>
      <p id="confirm-dialog-text" class="confirm-dialog-text">
        {props.message}
      </p>
      <footer>
        <button type="button" class="ghost" onClick={() => props.cancel()}>
          {S.confirm.cancel}
        </button>
        <For each={props.choices}>
          {(c, i) => (
            <button type="button" class={i() === props.choices.length - 1 ? "primary" : ""} onClick={() => props.answer(c.value)}>
              {c.label}
            </button>
          )}
        </For>
      </footer>
    </dialog>
  );
}
