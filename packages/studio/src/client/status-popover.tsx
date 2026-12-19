import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import { closeOnBackIfMobile } from "./mobile-back.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/*
 * StatusPopoverPanel コンポーネント（シナリオヘッダーのステータスポップオーバー section.ed-status-popover を body 直下に描画し、非表示時は隠す）:
 *   - button: 起点ボタン要素を返す関数（Signal 経由で後からマウントされてもリスナーを自動アタッチする）。
 *   - title / content: 見出しと本文描画関数（初回オープン時に描画を開始し、閉じた後も次回オープンまで DOM を維持する。refresh() で再構築可能）。
 *   - ホバーで開き、離れると少し待って閉じる。クリックでピン留め固定し、再クリック・外側クリック・Esc・閉じるボタンで閉じる。
 *   - 同時に開くポップオーバーは常に 1 つのみとし、オープン時およびウィンドウリサイズ時に起点ボタン直下へ位置決めする。
 */

/** 外部からステータスポップオーバーを制御するハンドル。 */
export interface StatusPopoverHandle {
  showFrom(anchor: HTMLElement): void;
  /** 表示中であればコンテンツを再構築する（再構築した場合は true）。 */
  refresh(): boolean;
  /** ポップオーバーを閉じる（開いていた場合は true）。 */
  close(): boolean;
}

/** 現在開いているポップオーバーを閉じる関数（同時表示を 1 つに制限するための排他管理用）。 */
let activeClose: (() => void) | null = null;

/** シナリオヘッダー用のステータスポップオーバーコンポーネント（Portal で body 直下に配置し、開閉・ピン留め・座標計算を内包する）。 */
export function StatusPopoverPanel(props: { button: () => HTMLElement | null | undefined; title: string; content: () => JSX.Element; handle?(h: StatusPopoverHandle): void }) {
  let panel!: HTMLElement;
  const [open, setOpen] = createSignal(false);
  /** コンテンツ生成トークン（初回オープン前は null で本文を未描画とし、refresh のたびに新しいオブジェクト参照で再構築する）。 */
  const [made, setMade] = createSignal<object | null>(null);
  let pinned = false;
  let anchor: HTMLElement | null = null;
  let release: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 現在開いているかの同期フラグ（更新直後のイベントハンドラ内から即時参照するため Signal と併用）。 */
  let shown = false;
  const button = () => props.button() ?? null;
  const cancelClose = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const scheduleClose = () => {
    cancelClose();
    if (!pinned) timer = setTimeout(() => close(), 180);
  };
  const position = () => {
    const at = (anchor ?? button())?.getBoundingClientRect();
    if (!at) return;
    const width = Math.min(380, window.innerWidth - 16);
    const top = Math.max(8, Math.min(at.bottom + 6, window.innerHeight - 150));
    panel.style.width = `${width}px`;
    panel.style.left = `${Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8))}px`;
    panel.style.top = `${top}px`;
    panel.style.maxHeight = `${Math.max(120, Math.min(480, window.innerHeight - top - 8))}px`;
  };
  const refresh = () => {
    if (!shown) return false;
    setMade({});
    return true;
  };
  const show = (pin: boolean) => {
    cancelClose();
    if (activeClose && activeClose !== close) activeClose();
    if (!shown) {
      shown = true;
      setOpen(true);
      activeClose = close;
      button()?.setAttribute("aria-expanded", "true");
      release = closeOnBackIfMobile(() => close());
    }
    pinned ||= pin;
    refresh();
    position();
  };
  function close(): boolean {
    cancelClose();
    if (!shown) return false;
    shown = false;
    setOpen(false);
    pinned = false;
    button()?.setAttribute("aria-expanded", "false");
    release?.();
    release = null;
    anchor = null;
    if (activeClose === close) activeClose = null;
    return true;
  }
  /** ポップオーバーを閉じて起点要素へフォーカスを戻す（閉じるボタンおよび Esc キー用）。 */
  const closeToAnchor = () => {
    const back = anchor ?? button();
    close();
    back?.focus();
  };
  props.handle?.({
    showFrom: (at) => {
      close();
      anchor = at;
      show(true);
    },
    refresh,
    close,
  });
  // 起点ボタンに ARIA 属性とイベントリスナーを設定する（ボタン要素が差し替わった場合は再設定）
  createEffect(button, (b) => {
    if (!b) return;
    b.setAttribute("aria-haspopup", "dialog");
    b.setAttribute("aria-expanded", shown ? "true" : "false");
    const enter = (e: PointerEvent) => {
      if (e.pointerType !== "touch") show(false);
    };
    const click = () => {
      if (shown && pinned) close();
      else show(true);
    };
    b.addEventListener("pointerenter", enter);
    b.addEventListener("pointerleave", scheduleClose);
    b.addEventListener("click", click);
    return () => {
      b.removeEventListener("pointerenter", enter);
      b.removeEventListener("pointerleave", scheduleClose);
      b.removeEventListener("click", click);
    };
  });
  onSettled(() => {
    const down = (e: PointerEvent) => {
      const at = anchor ?? button();
      if (shown && !panel.contains(e.target as Node) && !at?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (shown && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeToAnchor();
      }
    };
    const resize = () => shown && position();
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", resize);
    return () => {
      cancelClose();
      release?.();
      if (activeClose === close) activeClose = null;
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", resize);
    };
  });
  return (
    <Portal>
      <section class="ed-status-popover" role="dialog" aria-label={props.title} hidden={!open()} ref={(el) => (panel = el)} onPointerEnter={cancelClose} onPointerLeave={scheduleClose}>
        <Show when={made()} keyed>
          {(_made) => <StatusPopoverBody title={props.title} content={() => props.content()} close={closeToAnchor} />}
        </Show>
      </section>
    </Portal>
  );
}

/** ポップオーバーの内部レイアウト（タイトル、閉じるボタン、および content 本体）。 */
export function StatusPopoverBody(props: { title: string; content: () => JSX.Element; close(): void }) {
  return (
    <>
      <div class="ed-status-popover-head">
        <strong class="ed-status-popover-title">{props.title}</strong>
        <button type="button" class="ghost icon-btn ed-status-popover-close" title={S.statusProblems.close} aria-label={S.statusProblems.close} onClick={() => props.close()}>
          <Icon name="close" />
        </button>
      </div>
      {props.content()}
    </>
  );
}
