import { createEffect, createRoot, getOwner, runWithOwner, type Owner } from "solid-js";
import type { JSX } from "@solidjs/web";
import { lazyList, type LazyList } from "../lazy-list.ts";

/**
 * 遅延リスト描画（`lazy-list.ts`）を Solid コンポーネントから `ref` ディレクティブとして利用するヘルパー。
 * 例: `<ul class="diag-list" ref={lazyRows(() => shown(), (d) => <li>…</li>, (list) => (lazy = list))} />`
 * `items` が更新されるたびに既存行とそのリアクティブスコープを破棄して再構築し、スクロールで後から追加生成される行も
 * 専用の子 Owner（`createRoot`）配下で生成することで確実にクリーンアップされるようにする。
 */
export function lazyRows<T>(items: () => readonly T[], make: (item: T, index: number) => JSX.Element, handle?: (list: LazyList | null) => void, first?: number): (el: HTMLElement) => void {
  let el: HTMLElement | null = null;
  // effect コールバック実行時には Owner が外れているため、ref 登録時点の親コンポーネント Owner を保持しておく
  const parent = getOwner();
  createEffect(
    () => items(),
    (list) => {
      const host = el;
      if (!host) return;
      const keep = host.childNodes.length;
      let disposeRows = () => {
    // 初回構築前の初期ダミー破棄関数
  };
      const lazy = rowsRoot(parent, (dispose, owner) => {
        disposeRows = dispose;
        return lazyList(host, list, (item, i) => runWithOwner(owner, () => make(item, i)) as Node | Node[], first);
      });
      handle?.(lazy);
      return () => {
        handle?.(null);
        lazy.dispose();
        disposeRows();
        while (host.childNodes.length > keep) host.lastChild?.remove();
      };
    },
  );
  return (next) => {
    el = next;
  };
}

/**
 * スクロール等の非リアクティブイベント内で動的生成され、破棄時にまとめてクリーンアップされる行リスト専用のルートスコープを生成する。
 * `lazyRows` のほか、シーン一覧（`panes/toc.tsx`）やフローチャートの仮想化ノード描画（`map-view.tsx`）で共用する。
 */
export function rowsRoot<T>(parent: Owner | null, make: (dispose: () => void, owner: Owner) => T): T {
  return runWithOwner(parent, () => createRoot((dispose) => make(dispose, getOwner()!)));
}
