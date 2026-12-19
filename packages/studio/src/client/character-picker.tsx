import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import type { CharacterRef } from "./agents-shared.ts";
import { closeOnBackIfMobile } from "./mobile-back.ts";
import { filterCharacters } from "./model/character-picker.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { pushLayer } from "./ui/layers.tsx";

/** キャラクター選択ポップオーバーの起動オプション。 */
export interface CharacterPickerOptions {
  characters: readonly CharacterRef[];
  /** 現在選択中のキャラクター ID（チェックマークとハイライトを表示）。 */
  currentId?: string | undefined;
  /** 現在のシーンに登場しているキャラクター ID 一覧（未検索時に先頭グループへ優先表示）。 */
  preferredIds?: readonly string[] | undefined;
  /** ポップオーバーのアクセシビリティラベル。 */
  title?: string | undefined;
  /** 顔アイコンを描画するレンダラ（省略時はテーマカラーの丸アイコンを表示）。 */
  face?: ((who: string) => JSX.Element) | undefined;
  /** ポップオーバーを開く基準ボタンの矩形（下側に収まらない場合は上側へ開く）。 */
  anchor?: DOMRect | undefined;
  pick(who: CharacterRef): void;
}

let shown: { el: HTMLElement; close: () => void } | null = null;

/**
 * 検索欄と顔アイコン付きのキャラクター選択ポップオーバーを座標 `(x, y)` に表示する。
 * テキスト検索で絞り込み、上下キーと Enter で選択、Esc または外側クリックで閉じる。
 */
export function openCharacterPicker(x: number, y: number, opts: CharacterPickerOptions): void {
  shown?.close();
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const trigger =
    document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]:hover, button[aria-haspopup="dialog"]:hover') ??
    (back instanceof HTMLButtonElement && back.matches(':hover, [aria-haspopup="menu"], [aria-haspopup="dialog"]') ? back : null);
  trigger?.toggleAttribute("data-open", true);

  let el!: HTMLElement;
  let searchInput: HTMLInputElement | undefined;
  let listEl: HTMLDivElement | undefined;

  const remove = pushLayer(() => (
    <Portal>
      <CharacterPickerBody
        opts={opts}
        ref={(node) => (el = node)}
        inputRef={(node) => (searchInput = node)}
        listRef={(node) => (listEl = node)}
        onPick={(who) => {
          close(true);
          opts.pick(who);
        }}
        onCancel={() => close(true)}
      />
    </Portal>
  ));

  // ビューポート内に収まるよう位置を調整する（anchor 指定時に下側へ入り切らない場合は上側へ開く）
  const r = el.getBoundingClientRect();
  const margin = 8;
  const left = Math.max(margin, Math.min(x, innerWidth - r.width - margin));
  let top = y;
  if (top + r.height > innerHeight - margin && opts.anchor) {
    const above = opts.anchor.top - r.height - 4;
    if (above >= margin) top = above;
  }
  top = Math.max(margin, Math.min(top, innerHeight - r.height - margin));
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;

  const onDown = (e: Event) => {
    if (!el.contains(e.target as Node)) close(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  };
  const onBlur = () => close(false);

  function close(restore: boolean): void {
    if (shown?.el !== el) return;
    shown = null;
    remove();
    release();
    trigger?.removeAttribute("data-open");
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
    if (restore) back?.focus({ preventScroll: true });
  }

  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onBlur);
  shown = { el, close: () => close(false) };
  const release = closeOnBackIfMobile(() => close(false));

  searchInput?.focus();
  // 現在選択中の項目が表示領域に入るよう初期スクロールする
  requestAnimationFrame(() => {
    listEl?.querySelector<HTMLElement>(".char-pop-item.is-current")?.scrollIntoView({ block: "nearest" });
  });
}

function CharacterPickerBody(props: {
  opts: CharacterPickerOptions;
  ref(el: HTMLElement): void;
  inputRef(el: HTMLInputElement): void;
  listRef(el: HTMLDivElement): void;
  onPick(who: CharacterRef): void;
  onCancel(): void;
}) {
  const C = () => S.agents.character;
  const [query, setQuery] = createSignal("");
  const groups = createMemo(() => filterCharacters(props.opts.characters, query(), props.opts.preferredIds));
  const flat = createMemo(() => [...groups().primary, ...groups().rest]);
  const showGroups = createMemo(() => groups().primary.length > 0 && groups().rest.length > 0);
  const [activeIndex, setActiveIndex] = createSignal(0);
  let listNode: HTMLDivElement | undefined;

  // 検索クエリや候補数が変わったらアクティブ項目を更新する（未検索時は現在の選択項目、なければ先頭）
  createEffect(
    () => [query(), flat().length] as const,
    () => {
      const items = flat();
      if (!query().trim() && props.opts.currentId) {
        const idx = items.findIndex((c) => c.id === props.opts.currentId);
        setActiveIndex(idx >= 0 ? idx : 0);
      } else {
        setActiveIndex(0);
      }
    },
  );

  const move = (delta: number) => {
    const items = flat();
    if (items.length === 0) return;
    const next = (activeIndex() + delta + items.length) % items.length;
    setActiveIndex(next);
    const id = items[next]?.id;
    if (id) {
      listNode?.querySelector<HTMLElement>(`[data-char-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
    }
  };

  const renderItem = (c: CharacterRef, idx: () => number) => {
    const isCurrent = c.id === props.opts.currentId;
    const isActive = () => activeIndex() === idx();
    return (
      <button
        type="button"
        role="option"
        aria-selected={isCurrent ? "true" : "false"}
        data-char-id={c.id}
        class={["char-pop-item", { "is-current": isCurrent, "is-active": isActive() }]}
        onMouseEnter={() => setActiveIndex(idx())}
        onClick={() => props.onPick(c)}
      >
        <span class="ca-face s20" aria-hidden="true">
          {props.opts.face ? props.opts.face(c.id) : <i class="ca-face-dot" />}
        </span>
        <span class="char-pop-name">{c.name}</span>
        <Show when={isCurrent}>
          <Icon name="check" />
        </Show>
      </button>
    );
  };

  return (
    <div class="char-pop" role="dialog" aria-label={props.opts.title ?? C().pickWho} ref={(el) => props.ref(el)}>
      <div class="char-pop-search">
        <Icon name="search" />
        <input
          ref={(el) => props.inputRef(el)}
          type="search"
          class="char-pop-input"
          placeholder={C().searchCharacters}
          aria-label={C().searchCharacters}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.isComposing) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              move(1);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              move(-1);
            } else if (e.key === "Enter") {
              const target = flat()[activeIndex()];
              if (target) {
                e.preventDefault();
                props.onPick(target);
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              props.onCancel();
            }
          }}
        />
      </div>
      <div
        class="char-pop-list"
        role="listbox"
        aria-label={props.opts.title ?? C().pickWho}
        ref={(el) => {
          listNode = el;
          props.listRef(el);
        }}
      >
        <Show
          when={flat().length > 0}
          fallback={<div class="char-pop-empty">{C().noCharacters}</div>}
        >
          <Show when={showGroups()}>
            <div class="char-pop-group">{C().inScene}</div>
          </Show>
          <For each={groups().primary} keyed={(c) => c.id}>
            {(c, i) => renderItem(c(), i)}
          </For>
          <Show when={showGroups()}>
            <div class="char-pop-group">{C().otherCharacters}</div>
          </Show>
          <For each={groups().rest} keyed={(c) => c.id}>
            {(c, i) => renderItem(c(), () => groups().primary.length + i())}
          </For>
        </Show>
      </div>
    </div>
  );
}
