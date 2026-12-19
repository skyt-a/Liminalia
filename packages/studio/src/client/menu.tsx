import { Portal } from "@solidjs/web";
import { createSignal, Show } from "solid-js";
import { icon, type IconName } from "./icons.tsx";
import { closeOnBackIfMobile } from "./mobile-back.ts";
import { Icon } from "./ui/icon.tsx";
import { pushLayer } from "./ui/layers.tsx";

/** コンテキストメニューの1項目定義（`null` は区切り線、`submenu` はネストメニュー、`icon` は先頭アイコン、`current` は現在表示中の画面チェック、`badge` は件数バッジ）。 */
export type MenuItem =
  | {
      label: string;
      run?: () => void;
      submenu?: readonly MenuItem[];
      icon?: IconName;
      danger?: boolean;
      disabled?: boolean;
      keys?: string;
      current?: boolean;
      badge?: string;
      checked?: boolean;
    }
  | null;

type MenuEntry = NonNullable<MenuItem>;

let open: { el: HTMLElement; close: () => void } | null = null;

/** ドキュメント等の外部 URL を新しいタブで開く（デスクトップ版では既定ブラウザで開く: `projects.ts` の `setWindowOpenHandler`）。 */
export function openSite(url: string): void {
  window.open(url, "_blank", "noopener");
}

/**
 * コンテキストメニューを座標 `(x, y)` に開く（画面端からはみ出す場合は内側へ補正）。
 * 上下矢印キーで移動、左右矢印キーでサブメニュー開閉、Enter で実行、Esc・外側クリック・ホイールスクロールで閉じ、クローズ時は元の要素へフォーカスを戻す。
 */
export function openMenu(x: number, y: number, items: MenuItem[]): void {
  open?.close();
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const buttons: HTMLButtonElement[] = [];
  const subMap = new Map<HTMLButtonElement, MenuEntry>();
  let subButtons: HTMLButtonElement[] = [];
  let el!: HTMLElement;
  let subEl: HTMLElement | null = null;
  const [activeSub, setActiveSub] = createSignal<{ item: MenuEntry; anchor: HTMLButtonElement } | null>(null);
  const clearSub = () => {
    subButtons = [];
    subEl = null;
    setActiveSub(null);
  };
  const showSub = (item: MenuEntry, anchor: HTMLButtonElement, focusFirst = false) => {
    if (!item.submenu || item.submenu.length === 0 || item.disabled) return;
    const prev = activeSub();
    if (prev && prev.anchor === anchor) {
      if (focusFirst) subButtons[0]?.focus();
      return;
    }
    subButtons = [];
    setActiveSub({ item, anchor });
    requestAnimationFrame(() => {
      if (!subEl) return;
      const ar = anchor.getBoundingClientRect();
      const sr = subEl.getBoundingClientRect();
      const rightX = ar.right - 2;
      const leftX = ar.left - sr.width + 2;
      const sx = rightX + sr.width <= innerWidth - 4 ? rightX : Math.max(4, leftX);
      const sy = Math.max(4, Math.min(ar.top - 4, innerHeight - sr.height - 4));
      subEl.style.left = `${sx}px`;
      subEl.style.top = `${sy}px`;
      if (focusFirst) subButtons[0]?.focus();
    });
  };
  const containsTarget = (target: EventTarget | null) => {
    if (!(target instanceof Node)) return false;
    return el.contains(target) || (subEl?.contains(target) ?? false);
  };
  // Studio ルートのレイヤーホスト（ui/layers.tsx）にマウントして document.body 末尾へ描画する
  const remove = pushLayer(() => (
    <Portal>
      <Menu
        items={items}
        ref={(m) => (el = m)}
        buttonRef={(b, item) => {
          buttons.push(b);
          if (item.submenu) subMap.set(b, item);
        }}
        openSubAnchor={() => activeSub()?.anchor ?? null}
        hover={(item, b) => {
          if (item.submenu && item.submenu.length > 0 && !item.disabled) showSub(item, b, false);
          else clearSub();
        }}
        pick={(item, b) => {
          if (item.submenu && item.submenu.length > 0) {
            showSub(item, b, true);
            return;
          }
          close();
          item.run?.();
        }}
      />
      <Show when={activeSub()} keyed>
        {(sub) => (
          <Menu
            items={sub.item.submenu!}
            submenu
            ref={(m) => (subEl = m)}
            buttonRef={(b) => subButtons.push(b)}
            pick={(item) => {
              close();
              item.run?.();
            }}
          />
        )}
      </Show>
    </Portal>
  ));
  // メニューボタンから開かれた場合は、メニューが閉じるまでトリガーボタンをアクティブ外観に保つ
  // （フォーカスを受け取らないツールバーボタンもあるため :hover 状態のトリガーも併せて確認する）
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]:hover') ?? (back instanceof HTMLButtonElement && back.matches(':hover, [aria-haspopup="menu"]') ? back : null);
  trigger?.toggleAttribute("data-open", true);
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;

  const onKey = (e: KeyboardEvent) => {
    const active = document.activeElement as HTMLButtonElement;
    const subIdx = subButtons.indexOf(active);
    if (subIdx >= 0) {
      if (e.key === "Escape" || e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        const anchor = activeSub()?.anchor;
        clearSub();
        anchor?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const n = subButtons.length;
        const down = e.key === "ArrowDown";
        subButtons[(subIdx + (down ? 1 : n - 1)) % n]?.focus();
      }
      return;
    }
    const i = buttons.indexOf(active);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "ArrowRight" && i >= 0) {
      const subItem = subMap.get(active);
      if (subItem) {
        e.preventDefault();
        e.stopPropagation();
        showSub(subItem, active, true);
      }
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      clearSub();
      const n = buttons.length;
      const down = e.key === "ArrowDown";
      buttons[i < 0 ? (down ? 0 : n - 1) : (i + (down ? 1 : n - 1)) % n]?.focus();
    }
  };
  const onDown = (e: Event) => {
    if (!containsTarget(e.target)) close();
  };
  // プログラム的な再描画に伴う内部スクロールでは閉じず、メニュー外部のスクロール操作時のみ閉じる
  const onScroll = (e: Event) => {
    if (!containsTarget(e.target)) close();
  };
  function close(restore = false): void {
    if (open?.el !== el) return;
    open = null;
    clearSub();
    remove();
    release();
    trigger?.removeAttribute("data-open");
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("wheel", onScroll, true);
    window.removeEventListener("blur", onBlur);
    if (restore) back?.focus();
  }
  const onBlur = () => close();
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("wheel", onScroll, true);
  window.addEventListener("blur", onBlur);
  open = { el, close };
  // モバイル版では戻る操作でメニューのみを閉じる（Studio 画面自体から離脱しないようにする）
  const release = closeOnBackIfMobile(() => close());
  const current = buttons.find((b) => b.classList.contains("is-current"));
  (current ?? buttons[0])?.focus();
  current?.scrollIntoView({ block: "nearest" });
}

/** コンテキストメニューを開くキーボード操作（ContextMenu キーまたは Shift+F10）か判定する。 */
export function isMenuKey(e: KeyboardEvent): boolean {
  return e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey);
}

/** 指定要素の左下を起点にキーボード経由でコンテキストメニューイベント（`contextmenu`）を発火させる。 */
export function openMenuOf(el: HTMLElement): void {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: Math.round(r.left + 8), clientY: Math.round(r.bottom + 4) }));
}

/**
 * リスト項目等に添える「…」メニューボタンを生成する。クリック時に対象要素（`of`、省略時はボタン自身から親へバブリング）の `contextmenu` を発火させ、
 * 右クリックや長押しを知らなくても同じ操作メニューへアクセスできるようにする。
 */
export function moreButton(label: string, cls: string, of?: () => HTMLElement): HTMLButtonElement {
  // 非リアクティブ領域（Owner スコープ外）から呼ばれるため effect が生成されないよう定数展開で組み立て、
  // 動的 class 式やリアクティブな <Icon> コンポーネントを使わず素の SVG と classList で構築する
  const svg = icon("more");
  const b = (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-haspopup="menu"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        const b = e.currentTarget;
        const r = b.getBoundingClientRect();
        (of?.() ?? b).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom + 4 }));
      }}
    >
      {svg}
    </button>
  ) as HTMLButtonElement;
  b.className = `ghost icon-btn obj-more ${cls}`;
  return b;
}

/** コンテキストメニューのリスト描画コンポーネント（`null` は区切り線、有効なボタンは矢印移動順に `buttonRef` へ登録）。 */
export function Menu(props: {
  items: readonly MenuItem[];
  submenu?: boolean;
  ref?(el: HTMLElement): void;
  buttonRef(b: HTMLButtonElement, item: MenuEntry): void;
  openSubAnchor?: () => HTMLButtonElement | null;
  hover?: (item: MenuEntry, b: HTMLButtonElement) => void;
  pick(item: MenuEntry, b: HTMLButtonElement): void;
}) {
  return (
    <div class={["ctx-menu", { "ctx-submenu": props.submenu }]} role="menu" ref={(el) => props.ref?.(el)}>
      {props.items.map((item) => {
        if (!item) return <div class="ctx-sep" role="separator" />;
        let btn!: HTMLButtonElement;
        const hasSub = !!(item.submenu && item.submenu.length > 0);
        return (
          <button
            type="button"
            role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={item.checked === undefined ? undefined : item.checked ? "true" : "false"}
            aria-haspopup={hasSub ? "menu" : undefined}
            aria-expanded={hasSub ? (props.openSubAnchor?.() === btn ? "true" : "false") : undefined}
            class={["ctx-item", { danger: item.danger, "is-current": item.current, "has-sub": hasSub }]}
            disabled={item.disabled === true}
            aria-current={item.current ? "page" : undefined}
            ref={(b) => {
              btn = b;
              if (!item.disabled) props.buttonRef(b, item);
            }}
            onPointerEnter={() => props.hover?.(item, btn)}
            onClick={() => props.pick(item, btn)}
          >
            {item.icon ? <Icon name={item.icon} class="ctx-icon" /> : null}
            <span class="ctx-label">{item.label}</span>
            {item.checked ? <Icon name="check" /> : null}
            {item.badge ? <span class="badge">{item.badge}</span> : null}
            {item.keys ? <kbd>{item.keys}</kbd> : null}
            {hasSub ? <Icon name="chevron" class="ctx-arrow" /> : null}
          </button>
        );
      })}
    </div>
  );
}
