import type { SplitterOptions } from "./api.ts";
import { PS } from "./strings.ts";

/**
 * ペイン境界をドラッグして幅を変更するスプリッター実装。幅は親コンテナの CSS 変数（px）に設定し localStorage に保存する。ダブルクリックでデフォルト幅に戻す。
 * プレビュー用 iframe 上をポインタが通過してもドラッグが途切れないよう setPointerCapture を使用する。
 * 保存幅がコンテナに収まらない場合（狭いウィンドウでの起動やリサイズ時）は収まる幅にクランプして適用し、ウィンドウが広がれば保存幅へ復帰する。
 */
export class Splitter {
  readonly el: HTMLElement;
  /** ユーザーが指定した希望幅（0 の場合は CSS 側のデフォルト幅を使用）。 */
  private wanted = 0;

  constructor(private readonly o: SplitterOptions) {
    this.el = document.createElement("div");
    this.el.className = `splitter splitter-${o.side}`;
    this.el.setAttribute("role", "separator");
    this.el.setAttribute("aria-orientation", "vertical");
    this.el.title = PS.splitterTitle;
    this.el.addEventListener("pointerdown", (e) => this.drag(e));
    this.el.addEventListener("dblclick", () => this.reset());
    o.host.append(this.el);
    this.restore();
    new ResizeObserver(() => this.fit()).observe(o.host);
  }

  /** 保存済みの幅を CSS 変数に適用する（「拡大」切替で対象 CSS 変数が変わった際にも呼ぶ）。 */
  restore(): void {
    const v = this.o.variable();
    let px = 0;
    try {
      px = Number(localStorage.getItem(this.o.storageKey(v)));
    } catch {
      // localStorage が使えない環境ではデフォルト幅を使用する
    }
    this.wanted = px > 0 ? px : 0;
    this.fit();
  }

  /** 希望幅をコンテナ幅に収まるようクランプして適用する（コンテナが未レイアウトの場合はそのまま適用）。 */
  private fit(): void {
    const v = this.o.variable();
    if (this.wanted <= 0) {
      this.o.host.style.removeProperty(v);
      return;
    }
    const width = this.o.host.getBoundingClientRect().width;
    const px = `${width > 0 ? this.clamp(this.wanted, width) : this.wanted}px`;
    if (this.o.host.style.getPropertyValue(v) === px) return;
    this.o.host.style.setProperty(v, px);
    this.o.onChange?.();
  }

  private clamp(px: number, hostWidth: number): number {
    return Math.round(Math.max(this.o.min, Math.min(this.o.max(hostWidth), px)));
  }

  private set(px: number): number {
    const w = this.clamp(px, this.o.host.getBoundingClientRect().width);
    this.o.host.style.setProperty(this.o.variable(), `${w}px`);
    this.o.onChange?.();
    return w;
  }

  private drag(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    this.el.setPointerCapture(e.pointerId);
    this.el.classList.add("dragging");
    document.documentElement.classList.add("resizing");
    const rect = this.o.host.getBoundingClientRect();
    let last = 0;
    const move = (ev: PointerEvent) => {
      last = this.set(this.o.side === "left" ? ev.clientX - rect.left : rect.right - ev.clientX);
    };
    const up = () => {
      this.el.classList.remove("dragging");
      document.documentElement.classList.remove("resizing");
      this.el.removeEventListener("pointermove", move);
      if (last > 0) {
        this.wanted = last;
        try {
          localStorage.setItem(this.o.storageKey(this.o.variable()), String(last));
        } catch {
          // localStorage に保存できない環境では現在の画面セッション中のみ保持する
        }
      }
    };
    this.el.addEventListener("pointermove", move);
    this.el.addEventListener("pointerup", up, { once: true });
    this.el.addEventListener("pointercancel", up, { once: true });
  }

  private reset(): void {
    const v = this.o.variable();
    this.wanted = 0;
    this.o.host.style.removeProperty(v);
    try {
      localStorage.removeItem(this.o.storageKey(v));
    } catch {
      // localStorage が使えない環境では無視する
    }
    this.o.onChange?.();
  }
}
