import { appearanceKey, type Cast } from "@liminalia/lang";
import { createMemo, createSignal, For, Show } from "solid-js";
import { pushLayer } from "./ui/layers.tsx";
import type { JSX } from "@solidjs/web";
import { closeOnOutside, Modal } from "./ui/modal.tsx";
import { middleTruncated } from "./dom.ts";
import { S } from "./strings.ts";

/**
 * `characters/` 素材フォルダ内の既存画像をキャラクターの表情差分として登録する際の選択ダイアログ。
 * キャラクター画面の「素材から選ぶ」（画像複数選択）と、素材画面の「キャラクターの差分にする」（登録先キャラクター・立ち絵セット選択）で使用する。
 */

/** 選択候補の画像アイテム（`note` は他キャラクターの差分で使用中などの補足ラベル）。 */
export interface ImageChoice {
  path: string;
  url: string;
  note?: string;
}

/*
 * コンポーネント構成:
 * - `PickDialog`: 外側クリックで閉じる共通 `<dialog>` ラッパー
 * - `PickImages`: 検索・複数選択対応の立ち絵画像グリッドピッカー
 * - `PickCharacter`: 追加先キャラクターおよび立ち絵セットの選択フォーム
 * 関数ヘルパー `pickImages`・`pickCharacter` は `ui/layers.tsx` のレイヤーホストに `Modal` を積んで結果 Promise を返す。
 */

/** 選択ピッカー共通の `<dialog>` 外枠（バックドロップクリックでクローズ）。 */
export function PickDialog(props: { class: string; title: string; children: JSX.Element }) {
  return (
    <dialog class={props.class} aria-label={props.title} onMouseDown={closeOnOutside}>
      {props.children}
    </dialog>
  );
}

/**
 * ピッカーモーダルを開き、閉じたら選択結果 `answer()` を返す（Esc・外側クリック・「キャンセル」時は `null`）。
 */
function modal<T>(cls: string, title: string, view: (close: () => void) => JSX.Element, answer: () => T | null, focus: () => HTMLElement | null): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let dialog: HTMLDialogElement | null = null;
    // Studio ルートのレイヤーホスト（ui/layers.tsx）にモーダルを積み、閉じたら破棄して結果を返す
    const remove = pushLayer(() => {
      const el = <PickDialog class={cls} title={title}>{view(() => dialog?.close())}</PickDialog>;
      if (el instanceof HTMLDialogElement) dialog = el;
      const closed = () => {
        const result = answer();
        remove();
        resolve(result);
      };
      // モバイル版では戻る操作でもキャンセルと同様に閉じる
      return (
        <Modal closed={closed} back focus={() => focus()}>
          {el}
        </Modal>
      );
    });
  });
}

/** 立ち絵画像を複数選択するモーダルを開き、選択されたパス配列（選択順）を返す（ダブルクリック時はその1枚で即確定）。 */
export function pickImages(title: string, choices: readonly ImageChoice[]): Promise<string[] | null> {
  let result: string[] | null = null;
  const refs: { search?: HTMLInputElement; cancel?: HTMLButtonElement; grid?: HTMLElement } = {};
  return modal(
    "dialog pick-dialog",
    title,
    (close) => (
      <PickImages
        title={title}
        choices={choices}
        finish={(picked) => {
          result = picked.length > 0 ? [...picked] : null;
          close();
        }}
        cancel={close}
        refs={refs}
      />
    ),
    () => result,
    () => (choices.length > 8 ? refs.search : (refs.grid?.querySelector<HTMLElement>(".pick-tile") ?? refs.cancel)) ?? null,
  );
}

export function PickImages(props: {
  title: string;
  choices: readonly ImageChoice[];
  finish(picked: readonly string[]): void;
  cancel(): void;
  /** オープン直後の初期フォーカス先決定に使う内部 DOM 参照。 */
  refs: { search?: HTMLInputElement; cancel?: HTMLButtonElement; grid?: HTMLElement };
}) {
  const [picked, setPicked] = createSignal<readonly string[]>([]);
  const [query, setQuery] = createSignal("");
  const q = createMemo(() => query().trim().toLowerCase());
  const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const siblings = createMemo(() => props.choices.map((c) => baseName(c.path)));
  const toggle = (path: string) => setPicked((list) => (list.includes(path) ? list.filter((p) => p !== path) : [...list, path]));
  return (
    <>
      <h3>{props.title}</h3>
      <input type="search" class="pick-search" placeholder={S.cast.pickSearch} aria-label={S.cast.pickSearch} ref={(el) => (props.refs.search = el)} onInput={(e) => setQuery(e.currentTarget.value)} />
      <div class="pick-grid" ref={(el) => (props.refs.grid = el)}>
        <For each={props.choices}>
          {(c) => (
            <button
              type="button"
              class="pick-tile"
              aria-pressed={picked().includes(c.path) ? "true" : "false"}
              title={c.path}
              data-path={c.path}
              hidden={q() !== "" && !c.path.toLowerCase().includes(q())}
              onClick={() => toggle(c.path)}
              onDblClick={() => props.finish(picked().includes(c.path) ? picked() : [...picked(), c.path])}
            >
              <span class="pick-image">
                <img src={c.url} alt="" loading="lazy" decoding="async" draggable="false" />
              </span>
              {/* 同一フォルダの画像が並ぶことも多いため表示ラベルはファイル名のみとし、フルパスは title ツールチップに出す */}
              <span class="pick-name mono" title={c.path}>{middleTruncated(baseName(c.path), siblings())}</span>
              <Show when={c.note}>
                <span class="pick-note">{c.note}</span>
              </Show>
            </button>
          )}
        </For>
      </div>
      <footer>
        <button type="button" class="ghost" ref={(el) => (props.refs.cancel = el)} onClick={() => props.cancel()}>
          {S.confirm.cancel}
        </button>
        <button type="button" class="primary" disabled={picked().length === 0} onClick={() => props.finish(picked())}>
          {S.cast.pickAdd(picked().length)}
        </button>
      </footer>
    </>
  );
}

/** 差分登録先のキャラクターと立ち絵セットを選択するモーダルを開く（`first` は初期選択するキャラクター ID）。 */
export function pickCharacter(title: string, cast: Cast, first?: string): Promise<{ key: string; app: string } | null> {
  let done = false;
  const refs: { who?: HTMLSelectElement; set?: HTMLSelectElement } = {};
  return modal(
    "dialog pick-dialog pick-character",
    title,
    (close) => (
      <PickCharacter
        title={title}
        cast={cast}
        first={first}
        ok={() => {
          done = true;
          close();
        }}
        cancel={close}
        refs={refs}
      />
    ),
    () => (done && refs.who?.value && refs.set?.value ? { key: refs.who.value, app: refs.set.value } : null),
    () => refs.who ?? null,
  );
}

export function PickCharacter(props: {
  title: string;
  cast: Cast;
  first: string | undefined;
  ok(): void;
  cancel(): void;
  /** 確定時に現在の選択値を読み取るセレクト要素参照。 */
  refs: { who?: HTMLSelectElement; set?: HTMLSelectElement };
}) {
  const keys = createMemo(() => Object.keys(props.cast));
  // 初期選択キャラクター（first が有効ならその ID、未指定なら一覧先頭）
  const [who, setWho] = createSignal(() => (props.first !== undefined && Object.hasOwn(props.cast, props.first) ? props.first : (Object.keys(props.cast)[0] ?? "")));
  const entry = () => props.cast[who()];
  const apps = createMemo(() => {
    const e = entry();
    return e ? Object.keys(e.appearances) : [];
  });
  return (
    <>
      <h3>{props.title}</h3>
      <label class="pick-field">
        <span class="chars-label">{S.castView}</span>
        <select aria-label={S.castView} ref={(el) => (props.refs.who = el)} onChange={(e) => setWho(e.currentTarget.value)}>
          <For each={keys()}>
            {(k) => (
              <option value={k} selected={k === props.first}>
                {props.cast[k]!.speaker && props.cast[k]!.speaker !== k ? `${props.cast[k]!.speaker}（${k}）` : k}
              </option>
            )}
          </For>
        </select>
      </label>
      {/* 立ち絵セットが1つしかないキャラクターではセット選択欄を非表示にする */}
      <label class="pick-field" hidden={apps().length < 2}>
        <span class="chars-label">{S.cast.sprites}</span>
        <select aria-label={S.cast.sprites} ref={(el) => (props.refs.set = el)}>
          {/* キャラクターを切り替えたら立ち絵セット選択欄を再構築し、そのキャラクターの既定セットを初期選択する */}
          <Show when={entry()} keyed>
            {(e) => (
              <For each={Object.keys(e.appearances)}>
                {(a) => (
                  <option value={a} selected={a === appearanceKey(e)}>
                    {e.appearances[a]!.label ?? a}
                  </option>
                )}
              </For>
            )}
          </Show>
        </select>
      </label>
      <footer>
        <button type="button" class="ghost" onClick={() => props.cancel()}>
          {S.confirm.cancel}
        </button>
        <button type="button" class="primary" onClick={() => props.ok()}>
          {S.cast.addOk}
        </button>
      </footer>
    </>
  );
}
