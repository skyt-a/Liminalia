import type { UiConfig } from "@liminalia/lang";

/**
 * カスタムアニメーションカーソルおよびタップエフェクト描画（liminalia.json の ui.cursor.animated および ui.tap）。
 * - アニメーションカーソル: OS 標準カーソルは GIF / APNG アニメーション非対応のため、OS カーソルを非表示にしてステージ最前面に追従画像を描画する
 *   （タッチ操作時およびステージ外へ出た際は非表示）。
 * - タップ／クリックエフェクト: 押下位置にエフェクト画像を配置し、拡大フェードアウトさせながら効果音を再生する。
 * ステージは表示領域に合わせてスケーリングされているため、クライアント座標をステージ論理座標へ変換して配置する。
 */
export interface UiPointerTargets {
  stage: HTMLElement;
  asset(kind: "images", path: string): string;
  /** 効果音を1回再生する（sound ディレクトリからの相対パス）。 */
  playSe(file: string): void;
}

const TAP_TIME = 400;

export class UiPointer {
  private cursor: HTMLImageElement | null = null;
  private hot = { x: 0, y: 0 };
  private tap: NonNullable<UiConfig["tap"]> | null = null;

  constructor(private readonly t: UiPointerTargets) {
    const stage = t.stage;
    stage.addEventListener("pointermove", (e) => this.move(e));
    stage.addEventListener("pointerdown", (e) => {
      this.move(e);
      this.pressed(e);
    });
    stage.addEventListener("pointerleave", () => {
      if (this.cursor) this.cursor.hidden = true;
    });
  }

  set(ui: UiConfig | undefined): void {
    const c = ui?.cursor;
    if (c?.image && c.animated) {
      if (!this.cursor) {
        this.cursor = document.createElement("img");
        this.cursor.className = "lm-soft-cursor";
        this.cursor.alt = "";
        this.cursor.hidden = true;
        this.t.stage.append(this.cursor);
      }
      this.cursor.src = this.t.asset("images", c.image);
      this.hot = { x: c.x ?? 0, y: c.y ?? 0 };
    } else {
      this.cursor?.remove();
      this.cursor = null;
    }
    this.t.stage.classList.toggle("lm-cursor-hidden", this.cursor !== null);
    this.tap = ui?.tap && (ui.tap.image || ui.tap.se) ? ui.tap : null;
  }

  /** ポインタのクライアント座標をステージ内の論理ピクセル座標へ変換する。 */
  private local(e: PointerEvent): { x: number; y: number } {
    const r = this.t.stage.getBoundingClientRect();
    const scale = r.width / (this.t.stage.offsetWidth || 1);
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  }

  private move(e: PointerEvent): void {
    const c = this.cursor;
    if (!c) return;
    if (e.pointerType === "touch") {
      c.hidden = true;
      return;
    }
    const p = this.local(e);
    c.hidden = false;
    c.style.transform = `translate(${p.x - this.hot.x}px, ${p.y - this.hot.y}px)`;
  }

  private pressed(e: PointerEvent): void {
    const tap = this.tap;
    if (!tap || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (tap.se) this.t.playSe(tap.se);
    if (!tap.image) return;
    const p = this.local(e);
    const img = document.createElement("img");
    img.className = "lm-tap";
    img.alt = "";
    img.src = this.t.asset("images", tap.image);
    if (tap.size) img.style.width = `${tap.size}px`;
    img.style.left = `${p.x}px`;
    img.style.top = `${p.y}px`;
    this.t.stage.append(img);
    const time = tap.time ?? TAP_TIME;
    const anim = img.animate(
      [
        { opacity: 1, transform: "translate(-50%, -50%) scale(0.6)" },
        { opacity: 0, transform: "translate(-50%, -50%) scale(1.15)" },
      ],
      { duration: time, easing: "ease-out", fill: "forwards" },
    );
    anim.onfinish = () => img.remove();
    // アニメーションが中断された場合（Studio プレビューの停止など）でも DOM に要素が残らないようタイマーで確実に除去する
    setTimeout(() => img.remove(), time + 1000);
  }
}
