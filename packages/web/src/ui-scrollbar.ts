import { button } from "./ui-parts.ts";

export interface ScrollbarOptions {
  /** つまみが移動するトラック要素。クリック位置へスクロールする。 */
  track: HTMLElement;
  /** track 内に配置するつまみ要素。ドラッグでスクロールする。 */
  thumb: HTMLElement;
  /** 上または左へスクロールするボタン。端に達したときは data-lm-disabled（button 要素では disabled 属性も）を付与する。 */
  back?: HTMLElement;
  /** 下または右へスクロールするボタン。 */
  forward?: HTMLElement;
  /** スクロール方向（デフォルトは "vertical"）。 */
  orientation?: "vertical" | "horizontal";
  /** つまみの最小サイズ（px、デフォルトは 24）。 */
  minThumb?: number;
  /** ボタン押下時のスクロール量（px、デフォルトは表示幅・高さの 80%）。 */
  step?: number;
}

export interface ScrollbarHandle {
  /** コンテンツサイズ変更後につまみの位置・サイズを再計算する（通常は ResizeObserver で自動追従するため呼び出し不要）。 */
  update(): void;
  dispose(): void;
}

/**
 * スクロール可能な要素（overflow: auto など）にカスタムのトラックとつまみをバインドする。
 * つまみ（トラック内で position: absolute）のサイズと位置を px で更新し（縦は height/top、横は width/left）、
 * スクロール率を content の --lm-value（0〜1）に、スクロール可否を track の data-lm-scrollable に反映する。
 * ステージが拡縮表示されていてもドラッグ操作がつまみに追従する。ネイティブのスクロールバーは CSS（scrollbar-width: none）で非表示にする前提。
 */
export function scrollbar(content: HTMLElement, o: ScrollbarOptions): ScrollbarHandle {
  const vertical = o.orientation !== "horizontal";
  const minThumb = o.minThumb ?? 24;
  const pos = () => (vertical ? content.scrollTop : content.scrollLeft);
  const max = () => Math.max(0, vertical ? content.scrollHeight - content.clientHeight : content.scrollWidth - content.clientWidth);
  const view = () => (vertical ? content.clientHeight : content.clientWidth);
  const trackLength = () => (vertical ? o.track.clientHeight : o.track.clientWidth);
  const thumbLength = () => {
    const total = vertical ? content.scrollHeight : content.scrollWidth;
    const t = trackLength();
    return total > 0 ? Math.min(t, Math.max(minThumb, Math.round((t * view()) / total))) : t;
  };
  const scrollTo = (v: number, smooth = false) => {
    const to = Math.max(0, Math.min(max(), v));
    content.scrollTo({ [vertical ? "top" : "left"]: to, behavior: smooth ? "smooth" : "auto" });
    // scroll イベントを待たずに即座に反映する（scrollTo 非対応環境や同一位置へのスクロールに対応）
    if (!smooth) update();
  };
  const update = () => {
    const m = max();
    const t = trackLength();
    const len = thumbLength();
    const at = m > 0 ? Math.round(((t - len) * pos()) / m) : 0;
    if (vertical) Object.assign(o.thumb.style, { height: `${len}px`, top: `${at}px` });
    else Object.assign(o.thumb.style, { width: `${len}px`, left: `${at}px` });
    content.style.setProperty("--lm-value", String(m > 0 ? pos() / m : 0));
    o.track.toggleAttribute("data-lm-scrollable", m > 0);
    const ends: [HTMLElement | undefined, boolean][] = [
      [o.back, pos() <= 1],
      [o.forward, pos() >= m - 1],
    ];
    for (const [b, off] of ends) {
      if (!b) continue;
      b.toggleAttribute("data-lm-disabled", off);
      if (b instanceof HTMLButtonElement) b.disabled = off;
    }
  };
  /** 画面上の px を要素ローカルの px に換算する（ステージの拡縮率を補正）。 */
  const scale = () => {
    const r = o.track.getBoundingClientRect();
    const shown = vertical ? r.height : r.width;
    return shown > 0 ? trackLength() / shown : 1;
  };
  const step = () => o.step ?? Math.max(16, Math.round(view() * 0.8));
  const cleanups: (() => void)[] = [];
  const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
    el.addEventListener(type, fn, opts);
    cleanups.push(() => el.removeEventListener(type, fn, opts));
  };
  on(content, "scroll", update, { passive: true });
  // トラック押下時はクリック位置につまみの中央が来るようスクロールする
  on(o.track, "pointerdown", (e) => {
    if (e.target !== o.track) return;
    e.stopPropagation();
    const r = o.track.getBoundingClientRect();
    const at = (vertical ? e.clientY - r.top : e.clientX - r.left) * scale() - thumbLength() / 2;
    const room = trackLength() - thumbLength();
    scrollTo(room > 0 ? (at / room) * max() : 0, true);
  });
  on(o.thumb, "pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const start = vertical ? e.clientY : e.clientX;
    const from = pos();
    const k = scale();
    const room = Math.max(1, trackLength() - thumbLength());
    o.thumb.setPointerCapture?.(e.pointerId);
    o.thumb.setAttribute("data-lm-pressed", "");
    const move = (m: PointerEvent) => scrollTo(from + (((vertical ? m.clientY : m.clientX) - start) * k * max()) / room);
    const up = () => {
      o.thumb.removeAttribute("data-lm-pressed");
      o.thumb.removeEventListener("pointermove", move);
      o.thumb.removeEventListener("pointerup", up);
      o.thumb.removeEventListener("pointercancel", up);
    };
    o.thumb.addEventListener("pointermove", move);
    o.thumb.addEventListener("pointerup", up);
    o.thumb.addEventListener("pointercancel", up);
  });
  // トラックとつまみのクリックが本文送りに伝播しないよう止める
  for (const el of [o.track, o.thumb]) on(el, "click", (e) => e.stopPropagation());
  const buttons = [o.back ? button(o.back, { onPress: () => scrollTo(pos() - step(), true) }) : null, o.forward ? button(o.forward, { onPress: () => scrollTo(pos() + step(), true) }) : null];
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => update()) : null;
  observer?.observe(content);
  observer?.observe(o.track);
  for (const child of Array.from(content.children)) observer?.observe(child);
  update();
  return {
    update,
    dispose() {
      for (const c of cleanups.splice(0)) c();
      for (const b of buttons) b?.dispose();
      observer?.disconnect();
    },
  };
}
