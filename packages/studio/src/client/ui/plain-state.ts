import { createSignal, type Accessor } from "solid-js";

/**
 * オブジェクトを Proxy 化せずプレーンな値のまま保持する状態フック（単一オブジェクトを格納する Signal）。
 * 開発サーバーから届く診断一覧や統計結果など、丸ごと差し替えるデータを `createStore` に入れると遅延リスト描画時のプロパティ参照が
 * 未追跡読み取り警告になるため、リアクティブプロキシで包まずに保持する箇所で使用する。
 *
 * `update` に渡される `draft` はトップレベルの浅いコピーであるため、ネストされた配列やオブジェクトは破壊的変更（`push` 等）せず新しい参照を代入すること。
 */
export function createPlainState<T extends object>(initial: T): [Accessor<T>, (fn: (draft: T) => void) => void] {
  const [get, set] = createSignal<T>(initial as Exclude<T, Function>);
  const update = (fn: (draft: T) => void) =>
    set((prev) => {
      const next = { ...prev };
      fn(next);
      return next;
    });
  return [get, update];
}
