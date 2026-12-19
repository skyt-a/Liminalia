/**
 * 長大なリスト（シーン一覧・変数・チェック結果・素材など）を表示領域と少し先の分だけ段階的に DOM 生成する遅延レンダラ。
 * リスト末尾に番兵要素（sentinel）を置き、スクロールで番兵が近づいたら後続チャンクを追加描画する（行の高さが不均一でも動作する）。
 * 特定行へのジャンプやスクロール位置復元時は `ensure` / `fill` で必要な位置まで先行描画する。
 */

/** 初回に描画する件数と、スクロール追従で1回に追加描画する件数。 */
const FIRST = 80;
const STEP = 120;
/** スクロールコンテナ下端から番兵がこの距離以内に入ったら次チャンクを描画する先読みマージン。 */
const AHEAD = "800px";

export interface LazyList {
  /** 現在までに DOM 生成済みの項目数。 */
  readonly rendered: number;
  /** インデックス `i`（0始まり）の項目が含まれる位置まで同期的に先行生成する。 */
  ensure(i: number): void;
  /** スクロールコンテナのコンテンツ高が `px`（＋コンテナ表示高）に達するまで項目を先行生成する（スクロール位置復元用）。 */
  fill(px: number): void;
  /** `IntersectionObserver` の監視を解除してクリーンアップする（リスト再構築前に呼ぶ）。 */
  dispose(): void;
}

/**
 * `container` の末尾に `items` を `make` で段階的に生成して追加する（`make` は単一ノードまたはノード配列を返せる）。
 * `container` 内に既存の子要素（ヘッダー行など）がある場合はそのまま先頭に残す。
 */
export function lazyList<T>(container: HTMLElement, items: readonly T[], make: (item: T, index: number) => Node | readonly Node[], first = FIRST): LazyList {
  let done = 0;
  const sentinel = document.createElement(container.tagName === "UL" || container.tagName === "OL" ? "li" : "div");
  sentinel.className = "lazy-more";
  sentinel.setAttribute("aria-hidden", "true");
  let observer: IntersectionObserver | null = null;
  let disposed = false;

  const grow = (to: number) => {
    const end = Math.min(items.length, to);
    if (end <= done) return;
    const frag = document.createDocumentFragment();
    for (; done < end; done++) {
      const made = make(items[done]!, done);
      if (Array.isArray(made)) frag.append(...made);
      else frag.append(made as Node);
    }
    if (sentinel.isConnected) container.insertBefore(frag, sentinel);
    else container.append(frag);
    if (done >= items.length) {
      sentinel.remove();
      observer?.disconnect();
      observer = null;
    }
  };

  grow(first);
  if (done < items.length) {
    container.append(sentinel);
    // コンテナが実 DOM に接続された後（生成直後は未接続の場合がある）、最寄りのスクロール親を特定して監視を開始する
    const watch = () => {
      if (disposed || done >= items.length) return;
      if (!sentinel.isConnected) {
        requestAnimationFrame(watch);
        return;
      }
      observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          grow(done + STEP);
          // チャンク追加後もまだ番兵が先読み範囲内にある場合、継続して次チャンクが発火するよう一度監視を張り直す
          if (observer && sentinel.isConnected) {
            observer.unobserve(sentinel);
            observer.observe(sentinel);
          }
        },
        { root: scrollParent(container), rootMargin: `0px 0px ${AHEAD} 0px` },
      );
      observer.observe(sentinel);
    };
    requestAnimationFrame(watch);
  }

  return {
    get rendered() {
      return done;
    },
    ensure(i) {
      if (i >= done) grow(i + 1 + STEP);
    },
    fill(px) {
      if (done >= items.length) return;
      const scroller = scrollParent(container) ?? document.scrollingElement;
      while (done < items.length && scroller && scroller.scrollHeight < px + scroller.clientHeight * 2) grow(done + STEP);
    },
    dispose() {
      disposed = true;
      observer?.disconnect();
      observer = null;
    },
  };
}

/** `el` を内包する最も近いスクロール可能祖先要素を返す（該当がなければビューポート基準の `null`）。 */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p: HTMLElement | null = el; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if ((overflowY === "auto" || overflowY === "scroll") && p !== document.body) return p;
  }
  return null;
}
