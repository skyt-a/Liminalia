import type { PartHit, PartRect, PartsMessage, PartsReply } from "@liminalia/studio/protocol";

/**
 * Studio の「ゲームの画面」タブにおける「パーツ選択」機能のプレビュー（ゲームオリジン）側実装。
 * Studio 側は別オリジンの iframe 内 DOM を直接参照できないため、`postMessage`（`PartsMessage` / `PartsReply`）を介して
 * 指定パーツの矩形座標の計測やクリック位置にあるパーツのヒットテストをここで行う。
 * Studio 側の対応実装は `@liminalia/studio` の `client/screen-parts.tsx`。
 */

const BOX_LIMIT = 40;

function rectOf(el: Element | null | undefined): PartRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function matches(el: Element, selector: string): boolean {
  try {
    return el.matches(selector);
  } catch {
    // 無効な CSS セレクタは不一致として扱う
    return false;
  }
}

function all(selector: string): Element[] {
  try {
    return [...document.querySelectorAll(selector)];
  } catch {
    // 入力途中の構文エラーを含むセレクタは空配列を返す
    return [];
  }
}

/** CSS 色文字列が完全透明（`transparent` またはアルファ値 0）か判定する。 */
function clearColor(color: string): boolean {
  return color === "transparent" || /^rgba\(.*,\s*0\)$/.test(color) || /\/\s*0%?\)$/.test(color);
}

/**
 * 視覚的に何も描画していない空要素か判定する（子要素もテキストもなく、背景・枠線・影・`::before` / `::after` コンテンツも持たない要素）。
 * 非表示中の選択肢レイヤーのように画面全体を覆っていても透明な要素が、背面に見えているパーツより先にヒットするのを防ぐ。
 */
export function paintsNothing(el: Element): boolean {
  if (el.childElementCount > 0 || (el.textContent ?? "").trim() !== "") return false;
  if (/^(img|canvas|video|svg|input|textarea|select|iframe)$/i.test(el.tagName)) return false;
  const s = getComputedStyle(el);
  if (s.backgroundImage !== "none" || !clearColor(s.backgroundColor) || s.boxShadow !== "none") return false;
  if (["top", "right", "bottom", "left"].some((side) => parseFloat(s.getPropertyValue(`border-${side}-width`)) > 0 && s.getPropertyValue(`border-${side}-style`) !== "none")) return false;
  for (const pseudo of ["::before", "::after"]) {
    const content = getComputedStyle(el, pseudo).content;
    if (content !== "none" && content !== "normal") return false;
  }
  return true;
}

/**
 * プレビュー座標 `(x, y)` 上にある UI パーツを特定する。重なり順の前面から順に要素および祖先が候補セレクタに一致するか調べる。
 * 何も描画していない透明要素に一致した場合は、現在選択中の画面（候補先頭の `screen`）に属し、かつ背面に可視パーツが見つからなかった場合のフォールバックとしてのみ返す。
 */
export function partAt(x: number, y: number, candidates: readonly { screen: string; selector: string }[]): PartHit | null {
  if (!document.head) return null;
  // `pointer-events: none` の演出レイヤーや字幕パーツも選択できるよう、計測中のみ一時的に全要素のポインタイベントを有効化する
  const style = document.createElement("style");
  style.textContent = "*{pointer-events:auto!important}";
  document.head.append(style);
  let stack: Element[];
  try {
    stack = document.elementsFromPoint(x, y);
  } finally {
    style.remove();
  }
  let unseen: PartHit | null = null;
  for (const top of stack) {
    for (let a: Element | null = top; a; a = a.parentElement) {
      for (const c of candidates) {
        if (!matches(a, c.selector)) continue;
        const hit: PartHit = { screen: c.screen, selector: c.selector, index: all(c.selector).indexOf(a), rect: rectOf(a) };
        if (!paintsNothing(a)) return hit;
        // 現在選択中の画面（候補先頭の screen）のパーツのみ不可視時のフォールバック候補として保持し、他画面の空レイヤーは無視する
        if (c.screen === candidates[0]?.screen) unseen ??= hit;
      }
    }
  }
  return unseen;
}

/** Studio（`parentOrigin`）からのパーツ監視・ヒットテスト要求を受け付け、監視中は毎フレーム対象パーツの矩形座標を送信する。 */
export function installPartsWatch(parentOrigin: string): void {
  if (window.parent === window) return;
  let watch: Extract<PartsMessage, { type: "liminalia:parts-watch" }> | null = null;
  let raf = 0;
  const post = (m: PartsReply) => window.parent.postMessage(m, parentOrigin);
  const tick = () => {
    raf = 0;
    if (!watch) return;
    const w = watch;
    let hover: PartRect | null = null;
    if (w.hover) {
      const hit = partAt(w.hover.x, w.hover.y, w.candidates);
      hover = hit?.rect ?? null;
    }
    let picked: PartRect | null = null;
    if (w.picked) {
      const list = all(w.picked.selector);
      picked = rectOf(list[Math.min(w.picked.index, list.length - 1)]);
    }
    const related: PartRect[] = [];
    for (const s of w.related) for (const el of all(s)) if (related.length < BOX_LIMIT) related.push(rectOf(el)!);
    let css: PartRect[] = [];
    for (const s of w.css) {
      const list = all(s);
      if (list.length > 0) {
        css = list.slice(0, BOX_LIMIT).map((el) => rectOf(el)!);
        break;
      }
    }
    post({ type: "liminalia:parts-boxes", hover, picked, related, css });
    raf = requestAnimationFrame(tick);
  };
  window.addEventListener("message", (e: MessageEvent<PartsMessage>) => {
    if (e.source !== window.parent || e.origin !== parentOrigin) return;
    const m = e.data;
    if (m?.type === "liminalia:parts-watch") {
      watch = m;
      if (!raf) raf = requestAnimationFrame(tick);
    } else if (m?.type === "liminalia:parts-unwatch") {
      watch = null;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    } else if (m?.type === "liminalia:parts-hit") {
      post({ type: "liminalia:parts-hit", id: m.id, hit: partAt(m.x, m.y, m.candidates) });
    }
  });
}
