import { createEffect } from "solid-js";

const POP_GAP = 6;
const POP_PAD = 8;
const POP_MAX_HEIGHT = 480;
const POP_MIN_HEIGHT = 120;

/** ポップアップの位置合わせ基準となるトリガーボタンまたは入力コンテナ要素を返す。 */
function anchorOf(root: HTMLElement): HTMLElement {
  if (root.classList.contains("agents-cmp") || root.classList.contains("agents-inline-ask")) {
    return (
      root.querySelector<HTMLElement>('.agents-mention-chip[aria-expanded="true"]') ??
      root.querySelector<HTMLElement>(".agents-prompt") ??
      root
    );
  }
  return root;
}

/** 祖先のスクロール／クリップコンテナ（`.ai-dock` や `.agents-pane` 等）とビューポートの交差領域から、ポップアップを表示可能な上下端座標を算出する。 */
function visibleBoundsOf(pop: HTMLElement): { top: number; bottom: number } {
  let top = POP_PAD;
  let bottom = (typeof window !== "undefined" ? window.innerHeight : 900) - POP_PAD;
  for (let cur = pop.parentElement; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
    if (cur.classList.contains("ai-col")) {
      const r = cur.getBoundingClientRect();
      top = Math.max(top, r.top + POP_PAD);
      bottom = Math.min(bottom, r.bottom - POP_PAD);
    }
    const st = getComputedStyle(cur);
    if (st.overflowY !== "visible" || st.overflowX !== "visible") {
      const r = cur.getBoundingClientRect();
      top = Math.max(top, r.top + POP_PAD);
      bottom = Math.min(bottom, r.bottom - POP_PAD);
    }
  }
  return { top, bottom };
}

/** トリガー要素の直上または直下にポップアップを配置し、表示可能領域からはみ出さないよう `max-height` を制限する。 */
export function placePopup(root: HTMLElement, pop: HTMLElement): void {
  const parent = (pop.offsetParent as HTMLElement | null) ?? pop.parentElement;
  if (!parent) return;
  const parentRect = parent.getBoundingClientRect();
  const anchor = anchorOf(root);
  const anchorRect = anchor.getBoundingClientRect();
  if (parentRect.height === 0 && anchorRect.height === 0) return;

  const bounds = visibleBoundsOf(pop);
  const spaceAbove = anchorRect.top - POP_GAP - bounds.top;
  const spaceBelow = bounds.bottom - (anchorRect.bottom + POP_GAP);

  const pick = pop.querySelector<HTMLElement>(":scope > .agents-pick");
  const natural = pick ? pop.scrollHeight + Math.max(0, pick.scrollHeight - pick.clientHeight) : pop.scrollHeight;
  const needed = Math.min(POP_MAX_HEIGHT, natural || 320);

  const preferBelow = !!pop.closest(".agents-new-request, .memo-bar, .agents-quick-wrap") || anchor.classList.contains("agents-mention-chip");
  const openBelow = preferBelow
    ? spaceBelow >= Math.min(needed, 220) || spaceBelow >= spaceAbove
    : spaceAbove < Math.min(needed, 200) && spaceBelow > spaceAbove;

  const borderTop = parent.clientTop || 0;
  const borderBottom = Math.max(0, parentRect.height - parent.clientHeight - borderTop);

  if (openBelow) {
    const topPx = anchorRect.bottom + POP_GAP - (parentRect.top + borderTop);
    pop.style.top = `${Math.round(topPx)}px`;
    pop.style.bottom = "auto";
    pop.style.maxHeight = `${Math.max(POP_MIN_HEIGHT, Math.min(POP_MAX_HEIGHT, Math.floor(spaceBelow)))}px`;
  } else {
    const bottomPx = parentRect.bottom - borderBottom - (anchorRect.top - POP_GAP);
    pop.style.bottom = `${Math.round(bottomPx)}px`;
    pop.style.top = "auto";
    pop.style.maxHeight = `${Math.max(POP_MIN_HEIGHT, Math.min(POP_MAX_HEIGHT, Math.floor(spaceAbove)))}px`;
  }
}

/** ポップアップ展開中のみトリガー基準の位置追従と外側クリック／Esc キーによる自動クローズを有効にする。 */
export function closeOnOutside(root: () => HTMLElement | undefined, open: () => boolean, close: () => void): void {
  createEffect(
    () => open(),
    (on) => {
      if (!on) return;
      let frame: number | undefined;
      let ro: ResizeObserver | undefined;
      let mo: MutationObserver | undefined;
      let observedPop: HTMLElement | null = null;

      const sync = () => {
        const el = root();
        const pop = el?.querySelector<HTMLElement>(":scope > .agents-pop") ?? null;
        if (!el || !pop) return;
        if (observedPop !== pop) {
          observedPop = pop;
          mo?.disconnect();
          mo = new MutationObserver(() => schedule());
          mo.observe(pop, { childList: true, subtree: true });
          if (typeof ResizeObserver !== "undefined" && !ro) {
            ro = new ResizeObserver(() => schedule());
            ro.observe(el);
            const parent = (pop.offsetParent as HTMLElement | null) ?? pop.parentElement;
            if (parent && parent !== el) ro.observe(parent);
          }
        }
        placePopup(el, pop);
      };

      const schedule = () => {
        if (frame !== undefined) return;
        frame = requestAnimationFrame(() => {
          frame = undefined;
          sync();
        });
      };

      sync();
      schedule();

      const onScroll = (e: Event) => {
        if (observedPop && e.target instanceof Node && observedPop.contains(e.target)) return;
        schedule();
      };
      const down = (e: PointerEvent) => {
        const el = root();
        if (el && e.target instanceof Node && !el.contains(e.target)) close();
      };
      const key = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        close();
      };
      window.addEventListener("resize", schedule);
      document.addEventListener("scroll", onScroll, true);
      document.addEventListener("pointerdown", down, true);
      document.addEventListener("keydown", key, true);
      // ポップアップ閉鎖時およびコンポーネント破棄時にイベントリスナーと ResizeObserver を解除する
      return () => {
        if (frame !== undefined) cancelAnimationFrame(frame);
        ro?.disconnect();
        mo?.disconnect();
        window.removeEventListener("resize", schedule);
        document.removeEventListener("scroll", onScroll, true);
        document.removeEventListener("pointerdown", down, true);
        document.removeEventListener("keydown", key, true);
      };
    },
  );
}
