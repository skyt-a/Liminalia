import { createEffect, createSignal } from "solid-js";
import type { PickDetailKind, PickKind } from "@liminalia/editor/pick";
import type { PickController } from "./model/pick.ts";
import { S } from "./strings.ts";

/** プレイヤー側のホバーラベルに表示する大分類名のローカライズマップを返す。 */
export function pickLabels(): Record<PickKind, string> {
  const k = S.agents.pointAt.kinds;
  return { message: k.message ?? "", background: k.background ?? "", sprite: k.sprite ?? "", choice: k.choice ?? "" };
}

/** 細かい DOM 要素のホバーラベルに表示する詳細種別名のローカライズマップを返す。 */
export function pickDetailLabels(): Record<PickDetailKind, string> {
  const k = S.agents.pointAt.kinds;
  return {
    message: k.message ?? "",
    name: k.name ?? "",
    face: k.face ?? "",
    background: k.background ?? "",
    sprite: k.sprite ?? "",
    choice: k.choice ?? "",
    menu: k.menu ?? "",
    image: k.image ?? "",
    ui: k.ui ?? "",
  };
}

/**
 * 要素選択待機中にプレビュー iframe 上へ重ねる透明な入力捕捉レイヤー（`docs/design/ai-mode.md` 第 10 章 4）。
 * マウス移動とクリックをここで捕捉し、フレーム内の正規化座標のみをプレイヤーへ送信する（`client/model/pick.ts`）。
 * ゲーム側にはクリックが渡らないため本文進行が起きず、一時停止中でも要素を選択できる。Esc キーで選択モードを終了する。
 * `over` 指定時は対象コンテナの位置に `position: fixed` で重ね（iframe の再マウントを避けるため）、未指定時は親要素全体に広げる。
 */
export function PickLayer(props: { picker: PickController; active: boolean; over?: () => HTMLElement | null }) {
  let layer: HTMLDivElement | undefined;
  const [rect, setRect] = createSignal<{ left: number; top: number; width: number; height: number } | null>(null);
  const at = (e: MouseEvent) => {
    const r = layer!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / (r.width || 1), y: (e.clientY - r.top) / (r.height || 1) };
  };
  createEffect(
    () => props.active,
    (on) => {
      if (!on) return;
      // Esc キーを受け取れるよう、表示直後のフレームでレイヤーにフォーカスを移す
      requestAnimationFrame(() => layer?.focus());
      const target = props.over?.() ?? null;
      if (!target) return;
      const measure = () => {
        const r = target.getBoundingClientRect();
        setRect({ left: r.left, top: r.top, width: r.width, height: r.height });
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(target);
      window.addEventListener("resize", measure);
      window.addEventListener("scroll", measure, true);
      return () => {
        observer.disconnect();
        window.removeEventListener("resize", measure);
        window.removeEventListener("scroll", measure, true);
      };
    },
  );
  return (
    <div
      ref={(el) => (layer = el)}
      class={["pick-layer", { "is-fixed": !!props.over }]}
      hidden={!props.active}
      tabindex="0"
      role="application"
      aria-label={S.agents.pointAt.layer}
      style={props.over && rect() ? { left: `${rect()!.left}px`, top: `${rect()!.top}px`, width: `${rect()!.width}px`, height: `${rect()!.height}px` } : undefined}
      onMouseMove={(e) => props.picker.hover(at(e))}
      onMouseLeave={() => props.picker.hover(null)}
      onClick={(e) => {
        e.preventDefault();
        props.picker.click(at(e));
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        props.picker.stop();
      }}
    />
  );
}
