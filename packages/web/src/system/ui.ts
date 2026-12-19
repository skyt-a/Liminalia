import { button as uiButton, type UiSoundKind } from "../ui-parts.ts";
import { TEXT } from "./strings.ts";

/** 指定タグの HTML 要素を生成するヘルパー。cls は空白区切りのクラス名。 */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...children);
  return e;
}

/**
 * 標準システム画面用のボタン要素を生成する（ヘッドレス UI コンポーネントの button を適用し、クリックが背面のステージへ伝播しないようにする）。
 * 押下時の UI 効果音（ui.sound.ui）は、閉じるボタン（lm-close）が cancel、タブ（lm-tab）が page、それ以外は select となる。
 */
export function button(cls: string, label: string, action: () => void, sound?: UiSoundKind): HTMLButtonElement {
  const b = el("button", cls, label);
  b.type = "button";
  const classes = cls.split(/\s+/);
  uiButton(b, { onPress: () => action(), sound: sound ?? (classes.includes("lm-close") ? "cancel" : classes.includes("lm-tab") ? "page" : "select") });
  return b;
}

/** モーダル画面内の click / wheel イベントが背面のステージ（テキスト送り・バックログ）へ伝播しないよう遮断する（右クリックはシステム側の画面クローズ用に通す）。 */
export function swallow(root: HTMLElement): void {
  for (const type of ["click", "wheel"] as const) root.addEventListener(type, (e) => e.stopPropagation());
}

/** 閉じるボタン付きのモーダル画面ヘッダー要素を生成する。 */
export function header(title: string, onClose: () => void, ...extra: Node[]): HTMLElement {
  return el("header", "lm-screen-header", el("h2", "lm-screen-title", title), ...extra, button("lm-button lm-close", TEXT.close, onClose));
}

/** 画面上に一時的なトースト通知を表示する。 */
export function toast(parent: HTMLElement, message: string, ms = 1600): void {
  parent.querySelector(".lm-toast")?.remove();
  const t = el("div", "lm-toast", message);
  t.setAttribute("role", "status");
  parent.append(t);
  setTimeout(() => t.classList.add("lm-leaving"), ms);
  setTimeout(() => t.remove(), ms + 400);
}
