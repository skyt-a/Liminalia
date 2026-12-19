import { createRoot, getOwner, runWithOwner, type Owner } from "solid-js";
import type { JSX } from "@solidjs/web";

/**
 * CodeMirror 拡張（Widget・GutterMarker・Tooltip・補完詳細パネル）が返す DOM を Solid JSX で安全に構築するヘルパー。
 * - CodeMirror は `view.dispatch` 内から同期的に `toDOM` を呼ぶが、`dispatch` は Solid の effect 後半や `ref` 内からも呼ばれるため、
 *   Owner なしのルート生成による `PRIMITIVE_IN_EFFECT_CALLBACK` エラーを防ぐよう常にこのモジュール専用のルート Owner 配下で生成する。
 * - CodeMirror は `eq` が `true` の場合に既存 DOM を再利用してインスタンスだけ差し替えるため、`destroy(dom)` は生成時と別インスタンスで呼ばれる。
 *   そのためリアクティブ破棄関数はインスタンスではなく DOM ノード単位（`WeakMap`）で管理する。
 */
const owner: Owner = createRoot(() => getOwner()!);
const roots = new WeakMap<Node, () => void>();

/** Solid JSX から DOM ノードを生成する（破棄時は `destroy` フックで `disposeWidgetDom(dom)` を呼ぶ）。 */
export function widgetDom<T extends Node = HTMLElement>(make: () => JSX.Element): T {
  return runWithOwner(owner, () =>
    createRoot((dispose) => {
      const dom = make() as unknown as T;
      roots.set(dom, dispose);
      return dom;
    }),
  );
}

/** `widgetDom` で生成した DOM に紐づくリアクティブスコープを破棄する（DOM 自体は残し、二重呼び出しや外部生成 DOM では何もしない）。 */
export function disposeWidgetDom(dom: Node): void {
  const dispose = roots.get(dom);
  if (!dispose) return;
  roots.delete(dom);
  dispose();
}

/** 複数ノードと破棄関数を専用 Owner 配下の `createRoot` でまとめて生成する（コンテナ要素の中身を差し替える箇所で使用）。 */
export function widgetRoot<T>(make: (dispose: () => void) => T): T {
  return runWithOwner(owner, () => createRoot(make));
}

/** 破棄フックが存在しない箇所（診断ツールチップ内部など）向けに、生成直後にリアクティブスコープを解放した静的 DOM を構築する。 */
export function staticDom<T extends Node = HTMLElement>(make: () => JSX.Element): T {
  const dom = widgetDom<T>(make);
  disposeWidgetDom(dom);
  return dom;
}
